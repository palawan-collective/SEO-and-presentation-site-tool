import express, { Router } from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { WorkstationStore } from './store.ts';
import { authentication, createVault, hashPassword, tokenHash, verifyPassword } from './auth.ts';
import { Actor, assertHuman, digest, pathsConflict, ProjectSchema, ProviderSchema, ReleaseSchema, ReviewSchema, stripCredentials, TaskSchema } from './model.ts';
import { Providers } from './providers.ts';
import { ReleaseEngine } from './engine.ts';
import { migrateImportedBundle } from '../src/audit/bundleMigration.ts';
import { createWalkthroughSchema } from '../src/types/tour.ts';
import { SlidingWindowRateLimiter } from '../serverShared.ts';

const fail=(message:string,status=400)=>Object.assign(new Error(message),{status});
const getActor=(req:express.Request):Actor=>{if(!req.workstationActor)throw fail('Authentication required.',401);return req.workstationActor;};
const id=(value:unknown)=>z.string().uuid().parse(value);
const write=(req:express.Request)=>{if(getActor(req).role==='viewer')throw fail('Read-only account.',403);};
export async function createBackoffice(options:{store?:WorkstationStore;providers?:Providers;startWorker?:boolean}={}){
  const router=Router();
  if(!options.store&&!process.env.BACKOFFICE_DATABASE_URL){router.use((_req,res)=>res.status(503).json({error:'Backoffice storage has not been configured.'}));return {router,store:undefined as WorkstationStore|undefined,engine:undefined as ReleaseEngine|undefined,close:async()=>{}};}
  const store=options.store||new WorkstationStore(process.env.BACKOFFICE_DATABASE_URL!);
  await store.initialize();
  const vault=createVault(process.env.BACKOFFICE_VAULT_KEY||'');
  const providers=options.providers||new Providers(async provider=>{
    const secret=(await store.pool.query('SELECT ciphertext FROM bo_secrets WHERE provider=$1',[provider])).rows[0];return secret?vault.open(secret.ciphertext):'';
  });
  const engine=new ReleaseEngine(store,providers,options.startWorker!==false);
  const stop=options.startWorker===false?()=>{}:await engine.initialize();
  if(process.env.BACKOFFICE_ADMIN_PASSWORD_HASH)await store.seedHuman(process.env.BACKOFFICE_ADMIN_EMAIL||'agent-for-hire@agentmail.to',process.env.BACKOFFICE_ADMIN_PASSWORD_HASH);
  const limiter=new SlidingWindowRateLimiter({windowMs:15*60*1000,maxKeys:1000});
  router.get('/status',(_req,res)=>res.json({configured:true,login:'password',approval:'human-session-only',storageSchemaVersion:1,previewMode:process.env.BACKOFFICE_PREVIEW_MODE==='true'}));
  router.post('/login',(req,res,next)=>{
    const origin=req.get('origin');const expected=process.env.BACKOFFICE_ORIGIN||`${req.protocol}://${req.get('host')}`;
    if(origin!==expected||req.get('x-workstation-request')!=='1'){res.status(403).json({error:'Cross-origin login blocked.'});return;}
    if(!limiter.check('all-logins',100)||!limiter.check(req.ip||req.socket.remoteAddress||'unknown',10)){res.status(429).json({error:'Too many login attempts. Try again later.'});return;}next();
  },express.json({limit:'8kb'}),async(req,res)=>{
    const input=z.object({email:z.string().email().max(200),password:z.string().min(1).max(200)}).parse(req.body);
    const user=(await store.pool.query('SELECT * FROM bo_users WHERE email=$1 AND NOT disabled',[input.email.toLowerCase()])).rows[0];
    const valid=await verifyPassword(input.password,user?.password_hash||'invalid');
    if(!user||!valid||user.role!=='human'){res.status(401).json({error:'Email or password is incorrect.'});return;}
    const token=randomBytes(32).toString('base64url');
    await store.pool.query("INSERT INTO bo_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '12 hours')",[tokenHash(token),user.id]);
    res.cookie('bo_session',token,{httpOnly:true,secure:expectedHttps(req),sameSite:'strict',path:'/backoffice',maxAge:12*60*60*1000});
    await store.event(user,'session.created',user.id);res.json({id:user.id,email:user.email,role:user.role});
  });
  router.use(authentication(store));
  router.use((req,res,next)=>{if(process.env.BACKOFFICE_PREVIEW_MODE==='true'&&req.method!=='GET'&&(/^\/providers\//.test(req.path)||/^\/releases\/[^/]+\/(publish|rollback-pr|preview)$/.test(req.path))){res.status(403).json({error:'Preview mode cannot store production provider credentials, deploy or publish.'});return;}next();});
  router.use((req,res,next)=>{if(!limiter.check(`api:${getActor(req).id}`,300)){res.status(429).json({error:'Workstation rate limit reached.'});return;}next();});
  router.use(express.json({limit:'50mb'}));
  router.get('/me',(req,res)=>res.json(getActor(req)));
  router.post('/logout',async(req,res)=>{
    const token=req.headers.cookie?.split(';').map(v=>v.trim()).find(v=>v.startsWith('bo_session='))?.slice(11);
    if(token)await store.pool.query('DELETE FROM bo_sessions WHERE token_hash=$1',[tokenHash(token)]);
    res.clearCookie('bo_session',{path:'/backoffice',httpOnly:true,sameSite:'strict',secure:expectedHttps(req)});res.json({ok:true});
  });
  router.post('/password',async(req,res)=>{
    const actor=getActor(req);assertHuman(actor);
    const input=z.object({current:z.string().max(200),password:z.string().min(14).max(200)}).parse(req.body);
    const user=(await store.pool.query('SELECT password_hash FROM bo_users WHERE id=$1',[actor.id])).rows[0];
    if(!await verifyPassword(input.current,user.password_hash))throw fail('Current password is incorrect.',403);
    await store.transaction(async client=>{await client.query('UPDATE bo_users SET password_hash=$2 WHERE id=$1',[actor.id,await hashPassword(input.password)]);await client.query('DELETE FROM bo_sessions WHERE user_id=$1',[actor.id]);await store.event(actor,'account.password_changed',actor.id,{},client);});res.json({ok:true,signInAgain:true});
  });
  router.get('/keys',async(req,res)=>{assertHuman(getActor(req));res.json((await store.pool.query('SELECT k.id,k.name,k.expires_at,k.revoked,u.email FROM bo_keys k JOIN bo_users u ON u.id=k.user_id ORDER BY k.expires_at DESC')).rows);});
  router.post('/keys',async(req,res)=>{
    const actor=getActor(req);assertHuman(actor);const input=z.object({name:z.string().min(2).max(100),days:z.number().int().min(1).max(90).default(30),role:z.enum(['agent','viewer']).default('agent')}).parse(req.body);
    const keyId=randomUUID(),userId=randomUUID(),token='tf_agent_'+randomBytes(32).toString('base64url');
    await store.transaction(async client=>{await client.query('INSERT INTO bo_users(id,email,password_hash,role) VALUES($1,$2,$3,$4)',[userId,`${keyId}@agents.local`,'key-only',input.role]);await client.query("INSERT INTO bo_keys(id,token_hash,user_id,name,expires_at) VALUES($1,$2,$3,$4,now()+$5*interval '1 day')",[keyId,tokenHash(token),userId,input.name,input.days]);await store.event(actor,'agent_key.created',keyId,{name:input.name,role:input.role},client);});res.status(201).json({id:keyId,token,note:'Copy once into your agent credential store. It cannot approve or publish releases.'});
  });
  router.post('/keys/:id/revoke',async(req,res)=>{const actor=getActor(req);assertHuman(actor);await store.pool.query('UPDATE bo_keys SET revoked=true WHERE id=$1',[id(req.params.id)]);await store.event(actor,'agent_key.revoked',String(req.params.id));res.json({ok:true});});
  router.get('/providers',async(req,res)=>{assertHuman(getActor(req));res.json((await store.pool.query('SELECT provider,updated_at FROM bo_secrets')).rows);});
  router.put('/providers/:provider',async(req,res)=>{const actor=getActor(req);assertHuman(actor);const provider=ProviderSchema.parse(req.params.provider);const token=z.string().min(10).max(12000).parse(req.body.token);await store.pool.query('INSERT INTO bo_secrets(provider,ciphertext) VALUES($1,$2) ON CONFLICT(provider) DO UPDATE SET ciphertext=excluded.ciphertext,updated_at=now()',[provider,vault.seal(token)]);await store.event(actor,'provider.credential_updated',provider);res.json({configured:true});});
  router.get('/projects',async(_req,res)=>res.json((await store.pool.query('SELECT * FROM bo_projects ORDER BY updated_at DESC')).rows));
  router.post('/projects',async(req,res)=>{const actor=getActor(req);assertHuman(actor);const config=ProjectSchema.parse(req.body);const projectId=randomUUID();await store.pool.query('INSERT INTO bo_projects(id,config) VALUES($1,$2)',[projectId,JSON.stringify(config)]);await store.event(actor,'project.created',projectId);res.status(201).json({id:projectId,config,revision:1});});
  router.put('/projects/:id',async(req,res)=>{
    const actor=getActor(req);assertHuman(actor);const config=ProjectSchema.parse(req.body);const revision=z.coerce.number().int().positive().parse(req.get('if-match'));
    const result=await store.pool.query('UPDATE bo_projects SET config=$2,revision=revision+1,updated_at=now() WHERE id=$1 AND revision=$3 RETURNING *',[id(req.params.id),JSON.stringify(config),revision]);if(!result.rows.length)throw fail('Project changed elsewhere. Reload before saving.',409);await store.event(actor,'project.updated',String(req.params.id));res.json(result.rows[0]);
  });
  router.get('/projects/:id/inspect',async(req,res)=>{const row=(await store.pool.query('SELECT config FROM bo_projects WHERE id=$1',[id(req.params.id)])).rows[0];if(!row)throw fail('Project not found.',404);res.json(await providers.inspect(ProjectSchema.parse(row.config)));});
  router.post('/projects/:id/baseline',async(req,res)=>{
    const actor=getActor(req);assertHuman(actor);const note=z.string().min(10).max(2000).parse(req.body.note),projectId=id(req.params.id);
    const row=(await store.pool.query('SELECT * FROM bo_projects WHERE id=$1',[projectId])).rows[0];if(!row)throw fail('Project not found.',404);
    const state=await providers.inspect(ProjectSchema.parse(row.config));if(!state.verified)throw fail('Actual repository, hosting and data/DNS mappings must be verified first.',409);
    const result=await store.pool.query("UPDATE bo_projects SET config=jsonb_set(config,'{approvedCommit}',to_jsonb($2::text)),revision=revision+1,updated_at=now() WHERE id=$1 AND revision=$3 RETURNING id",[projectId,state.sourceCommit,row.revision]);if(!result.rows.length)throw fail('Mapping changed during review. Verify it again.',409);
    await store.event(actor,'baseline.approved',projectId,{commit:state.sourceCommit,note});res.json({approvedCommit:state.sourceCommit});
  });
  router.get('/projects/:id/snapshots',async(req,res)=>res.json((await store.pool.query('SELECT id,revision,created_at,author_id,pg_column_size(bundle) AS bytes FROM bo_snapshots WHERE project_id=$1 ORDER BY revision DESC',[id(req.params.id)])).rows));
  router.get('/snapshots/:id',async(req,res)=>{const row=(await store.pool.query('SELECT id,project_id,revision,bundle,created_at FROM bo_snapshots WHERE id=$1',[id(req.params.id)])).rows[0];if(!row)throw fail('Snapshot not found.',404);res.json(row);});
  router.post('/projects/:id/snapshots',async(req,res)=>{
    const actor=getActor(req);write(req);const projectId=id(req.params.id);const raw=stripCredentials(req.body.bundle);const bundle=migrateImportedBundle(raw);
    if(!bundle.project)throw fail('A project bundle is required.');
    if(bundle.walkthrough)createWalkthroughSchema(Math.max(0,(bundle.screenshots?.length||6)-1)).parse(bundle.walkthrough);
    const expected=z.number().int().min(0).parse(req.body.expectedRevision);
    const result=await store.transaction(async client=>{
      const project=await client.query('SELECT id FROM bo_projects WHERE id=$1 FOR UPDATE',[projectId]);if(!project.rows.length)throw fail('Project not found.',404);
      const last=(await client.query('SELECT coalesce(max(revision),0)::integer AS revision,coalesce(sum(pg_column_size(bundle)),0) AS bytes FROM bo_snapshots WHERE project_id=$1',[projectId])).rows[0];
      if(last.revision!==expected)throw fail('A newer project version exists. Reload versions before saving; nothing was overwritten.',409);
      const payload=JSON.stringify(bundle);if(Number(last.bytes)+Buffer.byteLength(payload)>256*1024*1024)throw fail('Project archive quota reached. Export versions before requesting more storage.',507);
      const snapshotId=randomUUID();await client.query('INSERT INTO bo_snapshots(id,project_id,revision,bundle,author_id) VALUES($1,$2,$3,$4,$5)',[snapshotId,projectId,last.revision+1,payload,actor.id]);
      await client.query('DELETE FROM bo_snapshots WHERE project_id=$1 AND id NOT IN (SELECT id FROM bo_snapshots WHERE project_id=$1 ORDER BY revision DESC LIMIT 20)',[projectId]);
      await store.event(actor,'snapshot.created',snapshotId,{projectId,revision:last.revision+1},client);return {id:snapshotId,revision:last.revision+1};
    });res.status(201).json(result);
  });
  router.get('/projects/:id/tasks',async(req,res)=>res.json((await store.pool.query('SELECT * FROM bo_tasks WHERE project_id=$1 ORDER BY created_at DESC',[id(req.params.id)])).rows));
  router.post('/projects/:id/tasks',async(req,res)=>{
    const actor=getActor(req);write(req);const projectId=id(req.params.id),input=TaskSchema.parse(req.body);
    const result=await store.transaction(async client=>{await client.query('SELECT id FROM bo_projects WHERE id=$1 FOR UPDATE',[projectId]);const active=(await client.query("SELECT title,paths FROM bo_tasks WHERE project_id=$1 AND status='working'",[projectId])).rows;if(active.some(t=>pathsConflict(t.paths,input.paths)))throw fail('Another active task owns overlapping files. Coordinate before editing.',409);const taskId=randomUUID();await client.query('INSERT INTO bo_tasks(id,project_id,owner_id,title,paths) VALUES($1,$2,$3,$4,$5)',[taskId,projectId,actor.id,input.title,JSON.stringify(input.paths)]);await store.event(actor,'task.claimed',taskId,{paths:input.paths},client);return {id:taskId,...input};});res.status(201).json(result);
  });
  router.post('/tasks/:id/close',async(req,res)=>{const actor=getActor(req);write(req);const taskId=id(req.params.id);const result=await store.pool.query("UPDATE bo_tasks SET status='closed',updated_at=now() WHERE id=$1 AND (owner_id=$2 OR $3='human') RETURNING id",[taskId,actor.id,actor.role]);if(!result.rows.length)throw fail('Task not found or owned by another agent.',403);await store.event(actor,'task.closed',taskId);res.json({ok:true});});
  router.get('/projects/:id/releases',async(req,res)=>res.json((await store.pool.query('SELECT * FROM bo_releases WHERE project_id=$1 ORDER BY created_at DESC',[id(req.params.id)])).rows));
  router.post('/projects/:id/releases',async(req,res)=>{
    const actor=getActor(req);write(req);const input=ReleaseSchema.parse(req.body),projectId=id(req.params.id);
    const task=(await store.pool.query("SELECT id FROM bo_tasks WHERE id=$1 AND project_id=$2 AND status='working' AND (owner_id=$3 OR $4='human')",[input.taskId,projectId,actor.id,actor.role])).rows[0];if(!task)throw fail('Claim an active task for this project first.',403);
    const releaseId=randomUUID();await store.pool.query('INSERT INTO bo_releases(id,project_id,task_id,pr,preview_url,created_by) VALUES($1,$2,$3,$4,$5,$6)',[releaseId,projectId,input.taskId,input.pr,input.previewUrl,actor.id]);await store.event(actor,'release.created',releaseId,{pr:input.pr});res.status(201).json({id:releaseId});
  });
  router.post('/releases/:id/preview',async(req,res)=>{write(req);const release=await engine.load(id(req.params.id));if(release.merge_sha||release.status==='publishing')throw fail('Published or publishing releases are immutable.');await store.pool.query("UPDATE bo_releases SET status='draft',review=NULL,approved_by=NULL WHERE id=$1 AND status!='publishing' AND merge_sha IS NULL",[release.id]);const result=await providers.requestPreview(ProjectSchema.parse(release.config),release.pr);await store.event(getActor(req),'preview.requested',release.id);res.json(result);});
  router.post('/releases/:id/verify',async(req,res)=>{write(req);const release=await engine.load(id(req.params.id));const result=await store.pool.query("UPDATE bo_releases SET status='verifying',review=NULL,approved_by=NULL,updated_at=now() WHERE id=$1 AND merge_sha IS NULL AND status NOT IN ('verifying','publishing','published') RETURNING id",[release.id]);if(!result.rows.length)throw fail('This release is already running or published.',409);await engine.queue(release.id,'verify');await store.event(getActor(req),'verification.requested',release.id);res.status(202).json({queued:true});});
  router.post('/releases/:id/approve',async(req,res)=>{
    const actor=getActor(req);assertHuman(actor);const review=ReviewSchema.parse(req.body);const release=await engine.load(id(req.params.id));
    if(release.status!=='ready'||review.evidenceDigest!==release.evidence?.digest||digest(release.config)!==release.evidence?.configDigest)throw fail('Evidence changed, is incomplete or is not ready. Verify again before approval.',409);
    const approved=await store.pool.query("UPDATE bo_releases SET status='approved',approved_by=$2,review=$3,updated_at=now() WHERE id=$1 AND status='ready' RETURNING id",[release.id,actor.id,JSON.stringify({...review,approvedAt:new Date().toISOString()})]);if(!approved.rows.length)throw fail('Release state changed during review.',409);await store.event(actor,'release.approved',release.id,{evidenceDigest:review.evidenceDigest});res.json({approved:true});
  });
  router.post('/releases/:id/publish',async(req,res)=>{
    const actor=getActor(req);assertHuman(actor);const release=await engine.load(id(req.params.id));
    if(release.status!=='approved'||release.review?.evidenceDigest!==release.evidence?.digest||Date.now()-Date.parse(release.evidence?.checkedAt)>15*60*1000)throw fail('Fresh verification and human approval are required.',409);
    const current=await engine.identity(release),e=release.evidence;
    if(!current.registry.verified||current.registry.drift||!current.ciPassed||!current.preview.verified||current.head!==e.head||current.base!==e.base||current.deployedCommit!==e.deployedCommit||current.preview.id!==e.preview.id||current.configDigest!==e.configDigest){await store.pool.query("UPDATE bo_releases SET status='draft',review=NULL,approved_by=NULL WHERE id=$1",[release.id]);throw fail('Source, deployment, preview or data mapping changed. Approval was invalidated.',409);}
    const claimed=await store.pool.query("UPDATE bo_releases SET status='publishing',updated_at=now() WHERE id=$1 AND status='approved' RETURNING id",[release.id]);if(!claimed.rows.length)throw fail('Another release action is already running.',409);
    try {const merge=await providers.merge(ProjectSchema.parse(release.config),release.pr,current.head);if(!merge.merged||!merge.sha)throw Error('GitHub did not merge the approved commit.');await store.pool.query('UPDATE bo_releases SET merge_sha=$2 WHERE id=$1',[release.id,merge.sha]);await store.event(actor,'release.merge_requested',release.id,{commit:merge.sha});await engine.queue(release.id,'reconcile');res.status(202).json({publishing:true,commit:merge.sha});}
    catch(error){await store.pool.query("UPDATE bo_releases SET status='failed',review=NULL,approved_by=NULL WHERE id=$1",[release.id]);throw error;}
  });
  router.post('/releases/:id/rollback-pr',async(req,res)=>{
    const actor=getActor(req);assertHuman(actor);const release=await engine.load(id(req.params.id));if(release.status!=='published'||!release.evidence?.deployedCommit)throw fail('Select a published release with a recorded previous version.');
    const config=ProjectSchema.parse(release.config),state=await providers.inspect(config);if(!state.verified)throw fail('Production identity is not verified.',409);
    const previous=await providers.request('github',`/repos/${config.repo}/git/commits/${release.evidence.deployedCommit}`);
    const commit=await providers.request('github',`/repos/${config.repo}/git/commits`,'POST',{message:`Restore approved source before release ${release.id}`,tree:previous.tree.sha,parents:[state.sourceCommit]});
    const branch=`rollback/tourforge-${randomUUID()}`;await providers.request('github',`/repos/${config.repo}/git/refs`,'POST',{ref:`refs/heads/${branch}`,sha:commit.sha});
    const pr=await providers.request('github',`/repos/${config.repo}/pulls`,'POST',{title:'Restore previous approved source version',head:branch,base:config.defaultBranch,body:'Code-only recovery request. No customer data has been restored or replaced. Review schema compatibility, CI and a new preview before publishing.'});
    await store.event(actor,'rollback.pr_created',release.id,{url:pr.html_url});res.status(201).json({url:pr.html_url,requiresNewPreviewAndApproval:true,dataRestored:false});
  });
  router.get('/events',async(_req,res)=>res.json((await store.pool.query('SELECT e.*,u.email AS actor_email FROM bo_events e LEFT JOIN bo_users u ON u.id=e.actor_id ORDER BY e.id DESC LIMIT 100')).rows));
  router.use((error:any,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{
    const status=error instanceof z.ZodError?400:error.type==='entity.too.large'?413:error.status|| (error.code==='23505'?409:500);
    res.status(status).json({error:status===500?'Backoffice operation failed safely. Check service access and retry.':error instanceof z.ZodError?'Invalid request fields.':error.message});
  });
  return {router,store,engine,close:async()=>{stop();if(!options.store)await store.pool.end();}};
}
function expectedHttps(req:express.Request){return process.env.BACKOFFICE_ORIGIN?.startsWith('https:')||req.secure||false;}
