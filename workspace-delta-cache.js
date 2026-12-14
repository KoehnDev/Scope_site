/* Disposable, account-scoped cache of confirmed cloud records.
 * Never used without a fresh authorized server directory. Pending drafts
 * remain in the separate durable ProjectJournal. No database schema change. */
(function(root){
  'use strict';
  const copy=x=>JSON.parse(JSON.stringify(x));
  const identity=r=>JSON.stringify([String(r.id),String(r.owner_id),String(r.family_id),String(r.updated_at)]);
  const valid=r=>r&&r.id&&r.owner_id&&r.family_id&&r.updated_at;
  const matches=(a,b)=>valid(a)&&valid(b)&&identity(a)===identity(b)&&a.project_data&&String(a.project_data.id)===String(b.id);
  async function loadDelta({directory,details,cached=[],known=()=>null,checkActor=()=>{},batchSize=20}){
    const stored=new Map(cached.filter(valid).map(r=>[String(r.id),r]));
    for(let attempt=0;attempt<2;attempt++){
      checkActor();
      const meta=await directory();checkActor();
      const seen=new Set(),resolved=new Map(),missing=[];
      for(const row of meta){
        if(!valid(row)||seen.has(String(row.id)))throw Error('Cloud project directory is incomplete or invalid.');
        seen.add(String(row.id));
        const memory=known(row),disk=stored.get(String(row.id));
        const candidate=matches(memory,row)?memory:matches(disk,row)?disk:null;
        if(candidate)resolved.set(String(row.id),{...row,project_data:copy(candidate.project_data)});
        else missing.push(row);
      }
      let raced=false,downloaded=0;
      for(let i=0;i<missing.length;i+=batchSize){
        const group=missing.slice(i,i+batchSize);
        const rows=await details(group.map(r=>r.id));checkActor();
        const byId=new Map(rows.map(r=>[String(r.id),r]));
        for(const expected of group){
          const row=byId.get(String(expected.id));
          // If an owner or revision changed during loading, repeat the
          // directory once; never turn a missing row into an empty project.
          if(!matches(row,expected)){raced=true;break;}
          resolved.set(String(row.id),copy(row));downloaded++;
          stored.set(String(row.id),copy(row));
        }
        if(raced)break;
      }
      if(raced)continue;
      return {rows:meta.map(r=>resolved.get(String(r.id))),directoryCount:meta.length,downloaded,reused:meta.length-downloaded};
    }
    throw Error('Cloud projects changed during loading. Refresh Projects to retry; local drafts have not been replaced.');
  }
  function createStorage(){
    const open=()=>new Promise((resolve,reject)=>{
      const req=indexedDB.open('koehn_verified_project_cache_v1',1);
      req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('workspaces'))req.result.createObjectStore('workspaces',{keyPath:'actor'});};
      req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
    });
    async function tx(mode,fn){
      const db=await open();
      try{return await new Promise((resolve,reject)=>{
        const t=db.transaction('workspaces',mode),r=fn(t.objectStore('workspaces'));
        t.oncomplete=()=>resolve(r.result);t.onerror=()=>reject(t.error);t.onabort=()=>reject(t.error||Error('Cache transaction aborted.'));
      });}finally{db.close();}
    }
    return {read:async actor=>(await tx('readonly',s=>s.get(actor)))?.rows||[],
      write:(actor,rows)=>tx('readwrite',s=>s.put({actor,rows}))};
  }
  const api={loadDelta,createStorage,matches};
  if(typeof module==='object'&&module.exports)module.exports=api;else root.ScopeWorkspaceCache=api;
})(typeof globalThis!=='undefined'?globalThis:this);
