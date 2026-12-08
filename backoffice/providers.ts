import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import type { ProjectConfig, Provider } from './model.ts';

const execute = promisify(execFile);
export type Credentials = (provider: Provider) => Promise<string>;
export class Providers {
  constructor(private credentials: Credentials) {}
  async request(provider: Provider, route: string, method = 'GET', body?: unknown): Promise<any> {
    const bases: Partial<Record<Provider,string>> = { github: 'https://api.github.com', coolify: process.env.BACKOFFICE_COOLIFY_URL || 'http://coolify:8080/api/v1', vercel: 'https://api.vercel.com', supabase: 'https://api.supabase.com/v1', neon: 'https://console.neon.tech/api/v2' };
    const token = await this.credentials(provider);
    if(!token || !bases[provider]) throw new Error(`${provider} management access is not configured.`);
    const result = await fetch(bases[provider]+route,{method,headers:{Authorization:`Bearer ${token}`,Accept:'application/json','Content-Type':'application/json',...(provider==='github'?{'X-GitHub-Api-Version':'2022-11-28'}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000),redirect:'error'});
    if(!result.ok) throw new Error(`${provider} returned HTTP ${result.status}; management access or the resource needs review.`);
    if(result.status===204)return null;
    return result.json();
  }
  async inspect(project: ProjectConfig) {
    const observations: Array<{provider:string;verified:boolean;detail:string;commit?:string}> = [];
    let sourceCommit='';let deployedCommit='';
    try {
      const repo=await this.request('github',`/repos/${project.repo}`);
      const head=await this.request('github',`/repos/${project.repo}/commits/${encodeURIComponent(project.defaultBranch)}`);
      sourceCommit=head.sha;
      observations.push({provider:'github',verified:repo.full_name.toLowerCase()===project.repo.toLowerCase(),detail:`${repo.full_name}, branch ${project.defaultBranch}`,commit:sourceCommit});
    }catch{observations.push({provider:'github',verified:false,detail:'Repository/branch access could not be verified.'});}
    try {
      if(project.hosting.provider==='coolify'){
        const app=await this.request('coolify',`/applications/${project.hosting.projectId}`);
        const all=await this.request('coolify',`/deployments/applications/${project.hosting.projectId}`);
        const deployed=(all.deployments||[]).find((d:any)=>d.status==='finished'&&!Number(d.pull_request_id));
        deployedCommit=deployed?.commit||'';
        const repo=String(app.git_repository||'').replace(/^https:\/\/github.com\//,'').replace(/\.git$/,'');
        const domains=String(app.fqdn||'').split(',').map((v:string)=>{try{return new URL(v).hostname}catch{return ''}});
        const verified=repo.toLowerCase()===project.repo.toLowerCase()&&app.git_branch===project.defaultBranch&&domains.includes(new URL(project.productionUrl).hostname)&&String(app.status).includes('healthy')&&!!deployedCommit;
        observations.push({provider:'coolify',verified,detail:verified?'Repository, branch, domain and healthy deployment verified.':'Hosting identity or health does not match the registered project.',commit:deployedCommit});
      }else{
        const app=await this.request('vercel',`/v9/projects/${project.hosting.projectId}`);
        const deployments=await this.request('vercel',`/v6/deployments?projectId=${encodeURIComponent(project.hosting.projectId)}&target=production&limit=10`);
        const deployed=deployments.deployments?.find((d:any)=>d.state==='READY');
        deployedCommit=deployed?.meta?.githubCommitSha||'';
        observations.push({provider:'vercel',verified:!!deployedCommit&&`${app.link?.org}/${app.link?.repo}`.toLowerCase()===project.repo.toLowerCase(),detail:'Production project and GitHub link checked.',commit:deployedCommit});
      }
    }catch{observations.push({provider:project.hosting.provider,verified:false,detail:'Hosting access could not be verified.'});}
    if(project.dns){
      try{
        const token=await this.credentials('cloudflare');if(!token)throw Error('Missing credential');
        const result=await execute(process.env.CF_EXECUTABLE||path.join(process.cwd(),'node_modules/.bin/cf'),['dns','records','list','--zone',project.dns.zoneId,'--name',project.dns.name],{env:{...process.env,CLOUDFLARE_API_TOKEN:token},timeout:20000,maxBuffer:2*1024*1024});
        const parsed=JSON.parse(result.stdout);const records=Array.isArray(parsed)?parsed:parsed.result||[];
        const matches=records.filter((r:any)=>r.name===project.dns!.name&&['A','AAAA','CNAME'].includes(r.type));
        observations.push({provider:'cloudflare',verified:matches.length>0&&matches.every((r:any)=>r.type==='CNAME'||!process.env.BACKOFFICE_ORIGIN_IP||r.content===process.env.BACKOFFICE_ORIGIN_IP),detail:matches.length?'DNS record identity checked with cf CLI.':'No matching DNS record found.'});
      }catch{observations.push({provider:'cloudflare',verified:false,detail:'DNS management access or the registered record could not be verified.'});}
    }
    const db=project.database;
    if(db.provider!=='none'){
      try{
        if(!db.projectId||!db.expectedHost)throw Error('Database identity incomplete');
        if(db.provider==='supabase'){
          const resource=await this.request('supabase',`/projects/${encodeURIComponent(db.projectId)}`);
          observations.push({provider:'supabase',verified:resource.id===db.projectId&&resource.status==='ACTIVE_HEALTHY'&&(resource.database?.host||`db.${resource.id}.supabase.co`)===db.expectedHost,detail:'Supabase project identity and reported database host checked; grants and migrations still require database review.'});
        }else{
          const resource=await this.request('neon',`/projects/${encodeURIComponent(db.projectId)}`);
          const endpoints=await this.request('neon',`/projects/${encodeURIComponent(db.projectId)}/endpoints`);
          observations.push({provider:'neon',verified:resource.project?.id===db.projectId&&!!db.branchId&&endpoints.endpoints?.some((e:any)=>e.branch_id===db.branchId&&e.host===db.expectedHost),detail:'Neon project, branch and endpoint identity checked; grants and migrations still require database review.'});
        }
      }catch{observations.push({provider:db.provider,verified:false,detail:'Database project/branch/host identity could not be verified. No database contents were modified.'});}
    }
    return {observations,sourceCommit,deployedCommit,drift:!!project.approvedCommit&&sourceCommit!==project.approvedCommit,verified:observations.every(o=>o.verified)&&!!sourceCommit&&sourceCommit===deployedCommit,checkedAt:new Date().toISOString()};
  }
  async pullRequest(project: ProjectConfig, number: number) {
    const pr=await this.request('github',`/repos/${project.repo}/pulls/${number}`);
    if(pr.state!=='open'||pr.base.ref!==project.defaultBranch||pr.head.repo.full_name.toLowerCase()!==project.repo.toLowerCase())throw new Error('The pull request must be open, target the registered branch and belong to this repository.');
    const checks=await this.request('github',`/repos/${project.repo}/commits/${pr.head.sha}/check-runs?per_page=100`);
    const runs=checks.check_runs||[];
    const ciPassed=runs.some((r:any)=>r.name==='verify'&&r.conclusion==='success')&&runs.every((r:any)=>r.status==='completed'&&['success','neutral','skipped'].includes(r.conclusion));
    return {head:pr.head.sha,base:pr.base.sha,branch:pr.head.ref,ciPassed,url:pr.html_url};
  }
  async preview(project: ProjectConfig, pr: number, head: string, url: string) {
    if(new URL(url).origin===new URL(project.productionUrl).origin)throw new Error('Use an isolated preview origin, not the production site.');
    if(project.hosting.provider==='vercel'){
      const result=await this.request('vercel',`/v6/deployments?projectId=${encodeURIComponent(project.hosting.projectId)}&limit=30`);
      const found=result.deployments?.find((d:any)=>d.target!=='production'&&d.state==='READY'&&d.meta?.githubCommitSha===head&&new URL('https://'+d.url).origin===new URL(url).origin);
      return {verified:!!found,id:found?.uid||'',commit:found?.meta?.githubCommitSha||''};
    }
    const result=await this.request('coolify',`/deployments/applications/${project.hosting.projectId}`);
    const found=result.deployments?.find((d:any)=>Number(d.pull_request_id)===pr&&d.commit===head&&d.status==='finished');
    // Verify the provider's preview URL too; a matching commit elsewhere is not evidence.
    const previews=await this.request('coolify',`/applications/${project.hosting.projectId}/previews`);
    const list=Array.isArray(previews)?previews:previews.previews||[];
    const preview=list.find((p:any)=>Number(p.pull_request_id)===pr&&String(p.fqdn||'').split(',').some((v:string)=>{try{return new URL(v).origin===new URL(url).origin}catch{return false}}));
    return {verified:!!found&&!!preview,id:found?.deployment_uuid||'',commit:found?.commit||''};
  }
  async merge(project:ProjectConfig, pr:number, sha:string){return this.request('github',`/repos/${project.repo}/pulls/${pr}/merge`,'PUT',{sha,merge_method:'squash'});}
  async requestPreview(project:ProjectConfig,pr:number){
    if(project.hosting.provider==='vercel')return {message:'Push the PR branch; the existing Vercel GitHub integration creates its preview. Refresh evidence once ready.'};
    return this.request('coolify','/deploy','POST',{uuid:project.hosting.projectId,pull_request_id:pr,force:false});
  }
}
