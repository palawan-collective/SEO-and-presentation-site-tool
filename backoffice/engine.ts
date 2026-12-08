import { randomUUID } from 'node:crypto';
import type { WorkstationStore } from './store.ts';
import { Providers } from './providers.ts';
import { digest, pathsConflict, ProjectSchema } from './model.ts';
import { enqueueAudit } from '../serverAudit.ts';
import { comparePreviewAudits } from '../src/audit/verification.ts';
import { computeScorecard } from '../src/audit/scorecard.ts';
import { createDefaultAssumptions, createEmptyManualFootprint } from '../src/audit/types.ts';
import {captureVisualComparison} from './visuals.ts';

export class ReleaseEngine {
  private running=false;
  constructor(private store:WorkstationStore, readonly providers:Providers, private autostart=true){}
  async queue(releaseId:string,kind:'verify'|'reconcile'){
    await this.store.pool.query("INSERT INTO bo_jobs(id,release_id,kind) VALUES($1,$2,$3) ON CONFLICT(release_id,kind) WHERE state IN ('queued','running') DO NOTHING",[randomUUID(),releaseId,kind]);
    if(this.autostart)void this.tick();
  }
  async initialize(){
    await this.store.pool.query("UPDATE bo_jobs SET state='queued' WHERE state='running'");
    const timer=setInterval(()=>void this.tick(),10000);timer.unref();void this.tick();return ()=>clearInterval(timer);
  }
  async load(id:string){
    const result=await this.store.pool.query('SELECT r.*,p.config,p.revision AS project_revision,t.paths,t.status AS task_status FROM bo_releases r JOIN bo_projects p ON p.id=r.project_id LEFT JOIN bo_tasks t ON t.id=r.task_id WHERE r.id=$1',[id]);
    if(!result.rows[0])throw new Error('Release not found.');return result.rows[0];
  }
  async identity(release:any){
    if(release.task_status!=='working')throw Error('The task is no longer active. Claim the work before releasing it.');
    const config=ProjectSchema.parse(release.config);
    const [registry,pr]=await Promise.all([this.providers.inspect(config),this.providers.pullRequest(config,release.pr)]);
    const preview=await this.providers.preview(config,release.pr,pr.head,release.preview_url);
    const files=await this.providers.request('github',`/repos/${config.repo}/pulls/${release.pr}/files?per_page=100`);
    if(!Array.isArray(files)||files.length>=100)throw new Error('Large changes require splitting into focused pull requests.');
    if(files.some((f:any)=>!pathsConflict(release.paths||[],[f.filename])||/(^|\/)\.env(?:\.|$)|\.(?:pem|key)$/.test(f.filename)))throw new Error('Changed files exceed the task scope or contain protected credential paths.');
    return {head:pr.head,base:registry.sourceCommit,deployedCommit:registry.deployedCommit,ciPassed:pr.ciPassed,registry,preview,previewUrl:release.preview_url,configDigest:digest(release.config)};
  }
  async verify(release:any){
    const identity=await this.identity(release);
    if(!identity.registry.verified||identity.registry.drift||!release.config.approvedCommit||!identity.ciPassed||!identity.preview.verified)throw new Error('Approved baseline, repository, deployment, database/DNS identity, CI or preview provenance has not passed verification.');
    const baseline=await enqueueAudit(release.config.productionUrl);
    const preview=await enqueueAudit(release.preview_url);
    const assumptions={...createDefaultAssumptions(),auditProfile:release.config.profile};
    const manual=createEmptyManualFootprint();
    const comparison=comparePreviewAudits({...baseline,findings:computeScorecard(baseline,manual,assumptions).allFindings},{...preview,findings:computeScorecard(preview,manual,assumptions).allFindings});
    const complete=!!preview.verification&&!!baseline.verification&&!preview.fetchError&&!baseline.fetchError&&preview.contentSource==='rendered'&&baseline.contentSource==='rendered';
    const highRisk=(preview.security?.highSeverityCount??1)>0;
    const ready=complete&&!highRisk&&comparison.regressions.length===0;
    const visuals=await captureVisualComparison(release.config.productionUrl,release.preview_url);
    const current=await this.identity(await this.load(release.id));
    if(current.head!==identity.head||current.base!==identity.base||current.preview.id!==identity.preview.id||current.configDigest!==identity.configDigest)throw Error('Source or preview changed during verification. Run verification again.');
    const evidence={...identity,baseline,previewAudit:preview,comparison,visuals,ready,checkedAt:new Date().toISOString()};
    const evidenceDigest=digest(evidence);
    await this.store.pool.query("UPDATE bo_releases SET evidence=$2,status=$3,review=NULL,approved_by=NULL,updated_at=now() WHERE id=$1",[release.id,JSON.stringify({...evidence,digest:evidenceDigest}),ready?'ready':'needs-review']);
    await this.store.event(null,'release.verified',release.id,{ready,evidenceDigest});
  }
  async reconcile(release:any){
    const state=await this.providers.inspect(ProjectSchema.parse(release.config));
    if(state.deployedCommit===release.merge_sha&&state.verified){
      await this.store.transaction(async client=>{
        await client.query("UPDATE bo_releases SET status='published',updated_at=now() WHERE id=$1",[release.id]);
        await client.query("UPDATE bo_tasks SET status='done',updated_at=now() WHERE id=$1",[release.task_id]);
        await client.query("UPDATE bo_projects SET config=jsonb_set(config,'{approvedCommit}',to_jsonb($2::text)),revision=revision+1,updated_at=now() WHERE id=$1",[release.project_id,release.merge_sha]);
        await this.store.event(null,'release.published',release.id,{commit:release.merge_sha},client);
      });return true;
    }
    return false;
  }
  async tick(){
    if(this.running)return;this.running=true;
    const lock=await this.store.pool.connect().catch(()=>null);
    if(!lock){this.running=false;return;}
    let job:any;
    try{
      const acquired=await lock.query("SELECT pg_try_advisory_lock(hashtext('tourforge-backoffice-worker')) AS acquired");
      if(!acquired.rows[0].acquired)return;
      job=(await this.store.pool.query("UPDATE bo_jobs SET state='running',attempts=attempts+1 WHERE id=(SELECT id FROM bo_jobs WHERE state='queued' AND available_at<=now() ORDER BY created_at LIMIT 1) RETURNING *")).rows[0];
      if(!job)return;
      const release=await this.load(job.release_id);
      if(job.kind==='verify')await this.verify(release);
      else if(!await this.reconcile(release)){
        if(job.attempts>=60)throw new Error('Production did not reach the approved commit. Investigate hosting; customer data was not rolled back.');
        await this.store.pool.query("UPDATE bo_jobs SET state='queued',available_at=now()+interval '10 seconds' WHERE id=$1",[job.id]);return;
      }
      await this.store.pool.query("UPDATE bo_jobs SET state='done' WHERE id=$1",[job.id]);
    }catch(error){
      if(job){
        const message=error instanceof Error?error.message:'Verification failed.';
        await this.store.pool.query("UPDATE bo_jobs SET state='failed' WHERE id=$1",[job.id]).catch(()=>{});
        await this.store.pool.query("UPDATE bo_releases SET status='failed',review=NULL,approved_by=NULL,evidence=coalesce(evidence,'{}'::jsonb)||jsonb_build_object('error',$2::text),updated_at=now() WHERE id=$1",[job.release_id,message]).catch(()=>{});
        await this.store.event(null,'release.failed',job.release_id,{message}).catch(()=>{});
      }
    }finally{await lock.query("SELECT pg_advisory_unlock(hashtext('tourforge-backoffice-worker'))").catch(()=>{});lock.release();this.running=false;}
  }
}
