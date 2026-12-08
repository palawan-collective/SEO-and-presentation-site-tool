import React,{useEffect,useRef,useState} from 'react';
import type {FullProjectBundle} from '../types/tour';
import {DraftVersion,draftById,saveVersion,versions,workspaceId} from '../lib/projectDrafts';

export function ProjectRecovery({bundle,onRestore,onLoadingChange}:{bundle:FullProjectBundle;onRestore:(value:FullProjectBundle)=>Promise<void>;onLoadingChange:(loading:boolean)=>void}){
  const [workspace]=useState(workspaceId),[ready,setReady]=useState(false),[history,setHistory]=useState<DraftVersion[]>([]),[status,setStatus]=useState('Loading project recovery…');
  const restore=useRef(onRestore);restore.current=onRestore;
  const current=useRef(bundle);current.current=bundle;
  const last=useRef(''),saving=useRef(false);
  useEffect(()=>{let cancelled=false;void(async()=>{
    try{
      const snapshot=new URLSearchParams(location.search).get('draft');
      if(snapshot){const data=await draftById(snapshot);if(!data)throw Error('Saved version is unavailable on this device. Import an exported JSON backup.');if(cancelled)return;await restore.current(data.bundle);setHistory(await versions(workspace));window.history.replaceState(null,'','/');}
      else{const saved=await versions(workspace);if(cancelled)return;setHistory(saved);if(saved[0]){await restore.current(saved[0].bundle);last.current=JSON.stringify({...saved[0].bundle,exportedAt:''});}}
      if(!cancelled){setReady(true);setStatus('Recovery ready. Changes save automatically on this device.');}
    }catch(e){if(!cancelled)setStatus(e instanceof Error?e.message:'Recovery could not load. Existing versions were not changed.');}
    finally{if(!cancelled)onLoadingChange(false);}
  })();return()=>{cancelled=true;};},[workspace]);
  const save=async()=>{
    const payload=current.current,encoded=JSON.stringify({...payload,exportedAt:''});if(!ready||saving.current||encoded===last.current)return;
    saving.current=true;try{const saved=await saveVersion(workspace,payload);last.current=encoded;setHistory(await versions(workspace));setStatus(`Saved on this device at ${new Date(saved.savedAt).toLocaleTimeString()}.`);}catch{setStatus('Project could not be saved on this device. Export JSON now; previous versions are retained.');}finally{saving.current=false;}
  };
  useEffect(()=>{if(!ready)return;const timer=setTimeout(()=>void save(),700);return()=>clearTimeout(timer);},[bundle,ready]);
  return <aside className="no-print rounded-lg border border-slate-300 p-3 text-sm dark:border-slate-700" aria-label="Project recovery">
    <p role="status">{status}</p><div className="mt-2 flex flex-wrap items-center gap-3">
      <button onClick={()=>void save()} disabled={!ready}>Save now</button>
      <label>Restore version <select className="ml-2 rounded bg-white p-1 text-slate-900" value="" onChange={async e=>{const item=history.find(v=>v.id===e.target.value);if(item){setReady(false);try{await restore.current(item.bundle);setStatus('Selected version restored. New edits create a new version.');}finally{setReady(true);}}}}><option value="">Choose saved version</option>{history.map(v=><option key={v.id} value={v.id}>{v.name} · {new Date(v.savedAt).toLocaleString()}</option>)}</select></label>
      <button onClick={async()=>{await save();location.assign('/backoffice');}}>Open Backoffice</button>
    </div>
    <p className="mt-2 text-xs">Device recovery retains 20 versions per workspace. Credentials are excluded; export JSON for an independent backup.</p>
  </aside>;
}
