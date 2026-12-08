import {useEffect,useState} from 'react';
import {z} from 'zod';
import type {DraftVersion} from '../lib/projectDrafts';

const progressSchema=z.record(z.string(),z.object({status:z.enum(['open','working','retest']),notes:z.string().max(10000)}));
type Progress=z.infer<typeof progressSchema>;
type ProjectLink={name:string;repo:string;live:string;preview:string};
function siteKey(url:string){try{const u=new URL(url);return u.origin+u.pathname.replace(/\/$/,'');}catch{return url;}}
function sameSite(a:string,b:string){return !!a&&!!b&&siteKey(a)===siteKey(b);}
export function RepairQueue({history,projects}:{history:DraftVersion[];projects:ProjectLink[]}){
  const [chosen,setChosen]=useState(new URLSearchParams(location.search).get('draft')||'');
  const [progress,setProgress]=useState<Progress>({}),[repository,setRepository]=useState(''),[brief,setBrief]=useState(''),[notice,setNotice]=useState('');
  const version=history.find(v=>v.id===chosen)||history[0];
  const bundle=version?.bundle;
  const url=bundle?.audit?.finalUrl||bundle?.project.websiteUrl||'';
  const storageKey='tourforge-repairs-v1:'+siteKey(url);
  const matching=projects.find(p=>sameSite(p.live,url));
  const repo=repository||matching?.repo||'';
  const linked=projects.find(p=>p.repo===repo);
  const findings=[...(bundle?.scorecard?.allFindings||bundle?.audit?.findings||[])].sort((a,b)=>{
    const rank={fail:0,warn:1,unknown:2,pass:3};
    const severity={high:0,medium:1,low:2,info:3};
    return rank[a.status]-rank[b.status]||(severity[a.severity||'info']-severity[b.severity||'info'])||b.weight-a.weight;
  });
  const queue=findings.filter(f=>f.status!=='pass');
  const resolved=findings.filter(f=>f.status==='pass'&&progress[f.id]);
  useEffect(()=>{setRepository('');setBrief('');try{const raw=localStorage.getItem(storageKey);setProgress(raw?progressSchema.parse(JSON.parse(raw)):{});}catch{setProgress({});setNotice('Repair progress could not load. Export a brief before continuing.');}},[storageKey]);
  const update=(id:string,patch:Partial<Progress[string]>)=>{const next={...progress,[id]:{status:progress[id]?.status||'open',notes:progress[id]?.notes||'',...patch}};try{localStorage.setItem(storageKey,JSON.stringify(next));setProgress(next);setNotice('Repair progress saved on this device.');}catch{setNotice('Repair progress could not save. Copy the brief for a backup.');}};
  if(!version)return <section className="rounded-xl border border-slate-700 bg-slate-900 p-5"><h2 className="text-lg font-semibold">Repair workspace</h2><p className="mt-2">Finish your scan and report in TourForge to bring the findings here.</p></section>;
  const agentBrief=(id?:string)=>{
    const items=id?queue.filter(f=>f.id===id):queue;
    return [`Repair task: ${bundle?.project.clientName||url||version.name}`,`Website: ${url||'Confirm target website before editing.'}`,`Repository: ${repo||'UNASSIGNED - confirm the correct repository before editing.'}`,`Preview: ${linked?.preview||'Create an isolated preview before publishing.'}`,`Audit: ${bundle?.audit?.auditedAt||'No live audit recorded'}`,`Saved report: ${version.id}`,'',
      ...items.flatMap(f=>[`## ${f.label} [${f.status}${f.severity?', '+f.severity:''}]`,`Finding: ${f.id} (${f.category})`,`Evidence: ${f.evidence}`,`Recommended change: ${f.fix}`,`Business impact: ${f.businessImpact}`,`Work notes: ${progress[f.id]?.notes||'None'}`,'']),
      'Execution: inspect the current GitHub source and deployed commit first. Confirm that the finding still applies. Claim the affected files, implement a focused change on a branch, and open a PR with the relevant tests. Create a preview and compare it with this audit. Keep customer database data intact. Record the PR, preview URL and verification results in the work notes. A change is ready for review only after the affected checks and important user journeys have been retested. Unknown findings require investigation; they are not confirmed defects.'].join('\n');
  };
  const prepare=async(id?:string)=>{const text=agentBrief(id);setBrief(text);try{await navigator.clipboard.writeText(text);setNotice('Repair brief copied. Paste it into your coding agent to begin the work.');}catch{setNotice('Repair brief is ready below. Select and copy it into your coding agent.');}};
  return <section className="space-y-4 rounded-xl border border-teal-700 bg-slate-900 p-5" aria-label="Repair workspace">
    <div><h2 className="text-xl font-semibold">Repair workspace</h2><p className="mt-1 text-slate-300">{bundle?.project.clientName||version.name} · {url||'Website not provided'}</p><p className="mt-1 text-sm">{queue.filter(f=>f.status==='fail').length} failed checks · {queue.filter(f=>f.status==='warn').length} warnings · {queue.filter(f=>f.status==='unknown').length} checks to investigate</p></div>
    <label className="block text-sm">Report to work on<select aria-label="Report to work on" value={version.id} onChange={e=>{setChosen(e.target.value);setBrief('');}} className="ml-2 max-w-full rounded bg-slate-950 p-2">{history.map(v=><option key={v.id} value={v.id}>{v.name} · {new Date(v.savedAt).toLocaleString()}</option>)}</select></label>
    <label className="block text-sm">Repository for this website<select aria-label="Repository for this website" value={repo} onChange={e=>{setRepository(e.target.value);setBrief('');}} className="ml-2 max-w-full rounded bg-slate-950 p-2"><option value="">Choose the correct project repository</option>{projects.map(p=><option key={p.repo} value={p.repo}>{p.name} / {p.repo}</option>)}</select></label>
    {!repo&&<p className="text-sm text-amber-200">Add this website's project links below, then select its repository before asking an agent to edit code.</p>}
    <div className="flex flex-wrap gap-3"><button disabled={!queue.length} onClick={()=>void prepare()} className="rounded bg-teal-700 px-4 py-2 font-semibold disabled:opacity-50">Copy full repair plan for agent</button><a href={'/?draft='+version.id} className="rounded border border-slate-600 px-4 py-2">Open saved report</a>{repo&&<a href={'https://github.com/'+repo+'/pulls'} target="_blank" rel="noreferrer" className="rounded border border-slate-600 px-4 py-2">Review code changes</a>}{linked?.preview&&<a href={linked.preview} target="_blank" rel="noreferrer" className="rounded border border-slate-600 px-4 py-2">Test preview</a>}</div>
    {notice&&<p role="status" className="text-sm text-teal-300">{notice}</p>}
    {!bundle?.audit&&<p className="text-amber-200">This version has no live scan. Run an audit in TourForge before treating the repair plan as measured evidence.</p>}
    {queue.length===0&&<p>No actionable findings in this version. Review the scan coverage and manual checks before declaring the site complete.</p>}
    {queue.map(f=><article key={f.id} className="space-y-2 rounded border border-slate-700 bg-slate-950 p-4"><div className="flex flex-wrap justify-between gap-2"><h3 className="font-semibold">{f.label}</h3><span className="text-sm">{f.status==='unknown'?'Investigate':f.status==='fail'?'Fix required':'Improvement'} · {f.category}{f.severity?' · '+f.severity:''}</span></div><p className="text-sm"><strong>Evidence:</strong> {f.evidence}</p><p className="text-sm"><strong>Next action:</strong> {f.fix}</p><p className="text-sm text-slate-300">{f.businessImpact}</p><div className="flex flex-wrap items-center gap-3"><label className="text-sm">Work status<select aria-label={'Work status: '+f.label} value={progress[f.id]?.status||'open'} onChange={e=>update(f.id,{status:e.target.value as Progress[string]['status']})} className="ml-2 rounded bg-slate-800 p-2"><option value="open">To do</option><option value="working">In progress</option><option value="retest">Ready for retest</option></select></label><button onClick={()=>{update(f.id,{status:'working'});void prepare(f.id);}} className="rounded bg-teal-700 px-3 py-2 text-sm">Prepare agent task</button></div><label className="block text-sm">Work notes / PR / preview<textarea aria-label={'Work notes: '+f.label} value={progress[f.id]?.notes||''} maxLength={10000} onChange={e=>update(f.id,{notes:e.target.value})} className="mt-1 block w-full rounded border border-slate-700 bg-slate-900 p-2"/></label></article>)}
    {!!resolved.length&&<details><summary>{resolved.length} previously tracked checks now pass in this scan</summary>{resolved.map(f=><p key={f.id} className="mt-2 text-sm">{f.label}: {f.evidence}</p>)}</details>}
    {brief&&<div className="space-y-2"><h3 className="font-semibold">Agent repair brief</h3><p className="text-sm">Paste this into your coding agent. Code execution happens in the agent's repository session; this page tracks the work and evidence.</p><textarea aria-label="Agent repair brief" readOnly value={brief} rows={16} className="block w-full rounded border border-slate-600 bg-slate-950 p-3 font-mono text-xs"/></div>}
    {bundle?.siteAnalysisReport&&<details><summary>AI improvement recommendations · review against scan evidence</summary><p className="mt-2 text-sm">{bundle.siteAnalysisReport.executiveSummary}</p><ul className="mt-2 list-inside list-disc text-sm">{bundle.siteAnalysisReport.quickWins30Days.map((item,i)=><li key={i}>{item}</li>)}</ul></details>}
    <p className="text-xs text-slate-400">Repair progress is local to this device. Retest changes against a new scan and preview; marking work in progress does not establish that a defect is fixed.</p>
  </section>;
}
