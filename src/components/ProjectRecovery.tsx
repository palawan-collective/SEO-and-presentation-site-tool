import React,{useEffect,useRef,useState} from 'react';
import type {FullProjectBundle} from '../types/tour';
import {DraftVersion,saveVersion,versions,workspaceId} from '../lib/projectDrafts';

export function ProjectRecovery({bundle,onRestore}:{bundle:FullProjectBundle;onRestore:(value:FullProjectBundle)=>Promise<void>}){
  const [workspace]=useState(workspaceId),[ready,setReady]=useState(false),[history,setHistory]=useState<DraftVersion[]>([]),[status,setStatus]=useState('Loading project recovery…');
  const [projects,setProjects]=useState<any[]>([]),[selectedProject,setSelectedProject]=useState(''),[cloudRevision,setCloudRevision]=useState(0);
  const restore=useRef(onRestore);restore.current=onRestore;
  const current=useRef(bundle);current.current=bundle;
  const last=useRef(''),saving=useRef(false);
  useEffect(()=>{let cancelled=false;void(async()=>{
    try{
      const snapshot=new URLSearchParams(location.search).get('snapshot');
      if(snapshot){const response=await fetch(`/backoffice/api/snapshots/${encodeURIComponent(snapshot)}`);if(!response.ok)throw Error('Sign in to Backoffice before opening this saved project.');const data=await response.json();if(cancelled)return;await restore.current(data.bundle);setSelectedProject(data.project_id);setCloudRevision(data.revision);window.history.replaceState(null,'','/');}
      else{const saved=await versions(workspace);if(cancelled)return;setHistory(saved);if(saved[0]){await restore.current(saved[0].bundle);last.current=JSON.stringify({...saved[0].bundle,exportedAt:''});}}
      if(!cancelled){setReady(true);setStatus('Recovery ready. Changes save automatically on this device.');}
    }catch(e){if(!cancelled)setStatus(e instanceof Error?e.message:'Recovery could not load. Existing versions were not changed.');}
  })();return()=>{cancelled=true;};},[workspace]);
  const save=async()=>{
    const payload=current.current,encoded=JSON.stringify({...payload,exportedAt:''});if(!ready||saving.current||encoded===last.current)return;
    saving.current=true;try{const saved=await saveVersion(workspace,payload);last.current=encoded;setHistory(await versions(workspace));setStatus(`Saved on this device at ${new Date(saved.savedAt).toLocaleTimeString()}.`);}catch{setStatus('Project could not be saved on this device. Export JSON now; previous versions are retained.');}finally{saving.current=false;}
  };
  useEffect(()=>{if(!ready)return;const timer=setTimeout(()=>void save(),700);return()=>clearTimeout(timer);},[bundle,ready]);
  const cloud=async()=>{try{await save();const response=await fetch('/backoffice/api/projects');if(!response.ok)throw Error('Sign in to Backoffice to save a server version.');const list=await response.json();setProjects(list);setStatus('Choose the registered project, then save a server version.');}catch(e){setStatus(e instanceof Error?e.message:'Backoffice is unavailable.');}};
  const saveCloud=async()=>{try{
    const response=await fetch(`/backoffice/api/projects/${selectedProject}/snapshots`,{method:'POST',headers:{'Content-Type':'application/json','X-Workstation-Request':'1'},body:JSON.stringify({bundle:current.current,expectedRevision:cloudRevision})});const data=await response.json();if(!response.ok)throw Error(data.error);setCloudRevision(data.revision);setStatus(`Server version ${data.revision} saved. Previous versions remain available in Backoffice.`);
  }catch(e){setStatus(e instanceof Error?e.message:'Server save failed.');}};
  return <aside className="no-print rounded-lg border border-slate-300 p-3 text-sm dark:border-slate-700" aria-label="Project recovery">
    <p role="status">{status}</p><div className="mt-2 flex flex-wrap items-center gap-3">
      <button onClick={()=>void save()} disabled={!ready}>Save now</button>
      <label>Restore version <select className="ml-2 rounded bg-white p-1 text-slate-900" value="" onChange={async e=>{const item=history.find(v=>v.id===e.target.value);if(item){setReady(false);try{await restore.current(item.bundle);setStatus('Selected version restored. New edits create a new version.');}finally{setReady(true);}}}}><option value="">Choose saved version</option>{history.map(v=><option key={v.id} value={v.id}>{v.name} · {new Date(v.savedAt).toLocaleString()}</option>)}</select></label>
      <button onClick={()=>void cloud()}>Save to Backoffice</button>
      <button onClick={async()=>{await save();location.assign('/backoffice');}}>Open Backoffice</button>
    </div>
    {!!projects.length&&<div className="mt-3 flex flex-wrap gap-2"><select aria-label="Backoffice project" className="rounded bg-white p-2 text-slate-900" value={selectedProject} onChange={async e=>{const value=e.target.value;setSelectedProject(value);setCloudRevision(0);if(value){const r=await fetch(`/backoffice/api/projects/${value}/snapshots`);if(r.ok){const list=await r.json();setCloudRevision(list[0]?.revision||0);}}}}><option value="">Choose project</option>{projects.map(p=><option key={p.id} value={p.id}>{p.config.name}</option>)}</select><button disabled={!selectedProject} onClick={()=>void saveCloud()}>Save server version</button></div>}
    <p className="mt-2 text-xs">Device recovery retains 20 versions per workspace. Server archives require sign-in. Credentials are excluded; export JSON for an independent backup.</p>
  </aside>;
}
