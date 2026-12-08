import type { FullProjectBundle } from '../types/tour';

export interface DraftVersion {id:string;workspace:string;savedAt:number;name:string;bundle:FullProjectBundle}
let database:Promise<IDBDatabase>|undefined;
function open(){
  if(!database)database=new Promise((resolve,reject)=>{
    const request=indexedDB.open('tourforge-project-recovery',1);
    request.onupgradeneeded=()=>{const store=request.result.createObjectStore('versions',{keyPath:'id'});store.createIndex('workspace','workspace');};
    request.onsuccess=()=>resolve(request.result);request.onerror=()=>{database=undefined;reject(request.error);};request.onblocked=()=>reject(Error('Close older TourForge tabs to update project recovery storage.'));
  });return database;
}
export function workspaceId(){try{let id=sessionStorage.getItem('tourforge_workspace')||localStorage.getItem('tourforge_workspace');if(!id)id=crypto.randomUUID();sessionStorage.setItem('tourforge_workspace',id);localStorage.setItem('tourforge_workspace',id);return id;}catch{return crypto.randomUUID();}}
export async function draftById(id:string):Promise<DraftVersion|undefined>{const db=await open();return new Promise((resolve,reject)=>{const request=db.transaction('versions').objectStore('versions').get(id);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});}
export async function versions(workspace:string):Promise<DraftVersion[]>{
  const db=await open();return new Promise((resolve,reject)=>{const request=db.transaction('versions').objectStore('versions').index('workspace').getAll(workspace);request.onsuccess=()=>resolve((request.result as DraftVersion[]).sort((a,b)=>b.savedAt-a.savedAt));request.onerror=()=>reject(request.error);});
}
export async function saveVersion(workspace:string,bundle:FullProjectBundle):Promise<DraftVersion>{
  const db=await open();const version={id:crypto.randomUUID(),workspace,savedAt:Date.now(),name:bundle.project.clientName||bundle.project.websiteUrl||'Untitled project',bundle};
  return new Promise((resolve,reject)=>{const transaction=db.transaction('versions','readwrite'),store=transaction.objectStore('versions');store.add(version);const request=store.index('workspace').getAll(workspace);request.onsuccess=()=>{(request.result as DraftVersion[]).sort((a,b)=>b.savedAt-a.savedAt).slice(20).forEach(old=>store.delete(old.id));};transaction.oncomplete=()=>resolve(version);transaction.onerror=()=>reject(transaction.error);transaction.onabort=()=>reject(transaction.error||Error('Project recovery save was interrupted.'));});
}
