/* Durable project drafts. Supabase is authoritative; IndexedDB is a temporary
 * recovery journal, separate from the disposable workspace cache. */
(function(root){
  'use strict';
  const clone=x=>JSON.parse(JSON.stringify(x));
  const stable=x=>JSON.stringify(x,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
  const ownerKey=x=>String(x||'').toLowerCase();
  const projectKey=(owner,id)=>JSON.stringify([ownerKey(owner),String(id)]);
  const equal=(a,b)=>stable(a)===stable(b);
  function archiveComparable(project,owner,normalize){
    const copy=normalize({...clone(project),ownerUsername:owner,archived:false},owner);
    // These fields are changed deliberately by archive restoration, not edits.
    delete copy.updatedAt;
    delete copy.archiveImportedAt;
    delete copy.archiveOriginalUpdatedAt;
    delete copy.archivedAt;
    delete copy.archivedBy;
    delete copy.archiveTombstone;
    delete copy.archiveRestoredAt;
    return stable(copy);
  }
  class ProjectJournal {
    constructor({storage,transport,makeId,changed=()=>{},normalize=x=>x}){
      Object.assign(this,{storage,transport,makeId,changed,normalize});
      this.writer=makeId();this.actor='';this.ready=false;this.loading=null;this.drafts=new Map();
      this.base=new Map();this.observed=new Map();this.io=Promise.resolve();
      this.flushing=null;this.storageError=false;this.loadError=false;
    }
    async prepare(actor){
      if(this.actor===actor){if(this.loading)await this.loading;return;}
      if(this.flushing)await this.flushing;
      await this.io;
      this.actor=actor;this.ready=false;this.drafts.clear();this.base.clear();this.observed.clear();
      this.storageError=false;this.loadError=false;
      const work=(async()=>{
        try{for(const d of await this.storage.list(actor))if(d.actor===actor&&d.project?.id)this.drafts.set(d.key,d);}
        catch(err){this.storageError=true;this.loadError=true;console.error('Project recovery journal could not be read.',err);}
        this.flagDuplicates();this.changed();
      })();
      this.loading=work;await work;if(this.loading===work)this.loading=null;
    }
    flagDuplicates(){
      const groups=new Map();
      for(const d of this.entries()){const k=projectKey(d.owner,d.project.id);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(d);}
      for(const list of groups.values())if(list.length>1)for(const d of list){d.conflict=true;d.reason='Multiple local drafts exist for this project.';}
    }
    entries(owner){return [...this.drafts.values()].filter(d=>!d.superseded&&(!owner||ownerKey(d.owner)===ownerKey(owner)));}
    recoveryCopies(){return [...this.drafts.values()].filter(d=>d.superseded);}
    archiveDraftMatches(owner,project,draft){
      return String(project.id)===String(draft.project.id)&&archiveComparable(project,owner,this.normalize)===archiveComparable(draft.project,owner,this.normalize);
    }
    // Called only after an explicit archive restore, exact server readback,
    // and attachment uploads succeed. A different local draft is never
    // silently deleted: keep it as a downloadable non-queued recovery copy.
    async completeArchiveRestore(owner,projects,priorDrafts){
      const byId=new Map(projects.map(p=>[String(p.id),p]));
      for(const prior of priorDrafts){
        const current=this.drafts.get(prior.key),saved=byId.get(String(prior.project.id));
        if(!current||!saved||current.generation!==prior.generation||stable(current.project)!==stable(prior.project))continue;
        if(this.archiveDraftMatches(owner,saved,current)){
          await this.remove(current);
        }else{
          const retained={...clone(current),key:this.makeId(),generation:1,superseded:true,
            reason:'Retained before explicit archive replacement. Not queued for automatic upload.'};
          // Use a new ID so a stale tab's acknowledgement cannot remove it.
          try{
            await this.storage.put(retained);
            this.drafts.set(retained.key,retained);
            await this.remove(current);
          }catch(err){this.storageError=true;console.error('Could not preserve prior archive recovery draft.',err);}
        }
      }
      await this.io;this.changed();
    }
    // The original .koehn file is the durable source for this explicit
    // operation. Use fresh server tokens, never the stale autosave baseline.
    async restoreArchiveRecords(owner,projects,rows){
      const byId=new Map((rows||[]).map(r=>[String(r.id),r]));
      const confirmed=[];
      for(const project of projects){
        const row=byId.get(String(project.id));
        if(row&&!row.updated_at)throw new Error('Archive restore has no verified cloud version.');
        const result=await this.transport.write({actor:this.actor,owner,project:clone(project),
          baseKind:row?'existing':'new',baseStamp:row?.updated_at||null});
        if(!result?.stamp)throw new Error(result?.reason||'Archive restore could not be confirmed. Keep the original archive and retry.');
        this.noteCloud(owner,project,result.stamp);confirmed.push({id:project.id,stamp:result.stamp});
      }
      return confirmed;
    }
    // Explicit "use cloud" resolution: preserve every pending local draft
    // separately before removing it from the active queue. No cloud write.
    async retainConflictFamily(owner,familyId){
      if(this.flushing)await this.flushing;
      await this.io;
      const drafts=this.entries(owner).filter(d=>String(d.project.familyId||d.project.id)===String(familyId));
      for(const d of drafts){
        const copy={...clone(d),key:this.makeId(),generation:1,superseded:true,
          reason:'Retained when user chose the verified cloud version. Not queued for automatic upload.'};
        await this.storage.put(copy);
        this.drafts.set(copy.key,copy);
        // Storage must acknowledge removal before clearing the in-memory draft.
        await this.storage.remove(d.key,d.generation);
        this.drafts.delete(d.key);
      }
      this.changed();
      return drafts.length;
    }
    forProject(owner,id){return this.entries(owner).filter(d=>String(d.project.id)===String(id));}
    hasConflict(owner,id){return this.forProject(owner,id).some(d=>d.conflict);}
    hasRecoveredDraft(owner,id){return this.forProject(owner,id).some(d=>d.writer!==this.writer);}
    retainLegacy(owner,project,reason){
      if(!project?.id||this.forProject(owner,project.id).length)return;
      const d={key:this.makeId(),writer:this.writer,actor:this.actor,owner,project:clone(project),baseKind:'unknown',baseStamp:null,generation:1,conflict:true,reason};
      this.drafts.set(d.key,d);this.persist(d);this.changed();
    }
    remember(owner,projects){
      this.observed.set(ownerKey(owner),new Map((projects||[]).map(p=>[String(p.id),stable(p)])));
    }
    rememberIfMissing(owner,projects){if(!this.observed.has(ownerKey(owner)))this.remember(owner,projects);}
    noteCloud(owner,project,stamp){
      if(!stamp||!project?.id)return;
      this.base.set(projectKey(owner,project.id),{stamp,raw:clone(project),project:stable(this.normalize(clone(project),owner))});
    }
    forgetFamily(owner,familyId,projects){
      for(const p of projects||[])if((p.familyId||p.id)===familyId)this.base.delete(projectKey(owner,p.id));
    }
    persist(d){
      const copy=clone(d);
      this.io=this.io.then(()=>this.storage.put(copy)).catch(err=>{this.storageError=true;console.error('Pending project could not be saved to browser recovery storage.',err);this.changed();});
      return this.io;
    }
    remove(d){
      this.drafts.delete(d.key);
      this.io=this.io.then(()=>this.storage.remove(d.key,d.generation)).catch(err=>{this.storageError=true;console.error('Could not clear confirmed recovery draft.',err);this.changed();});
      return this.io;
    }
    capture(owner,projects){
      if(!this.actor||!this.ready)return;
      const old=this.observed.get(ownerKey(owner))||new Map();
      for(const project of projects||[]){
        const id=String(project.id||'');if(!id)continue;
        const fingerprint=stable(project);
        if(old.get(id)===fingerprint)continue;
        const known=this.base.get(projectKey(owner,id));
        const prior=this.forProject(owner,id);
        if(prior.length>1||prior.some(d=>d.conflict||d.writer!==this.writer)){
          // Do not overwrite a retained conflicting draft. If the open editor
          // receives another edit, preserve it separately for manual recovery.
          if(!prior.some(d=>stable(d.project)===fingerprint)){
            const conflict={key:this.makeId(),writer:this.writer,actor:this.actor,owner,project:clone(project),baseKind:'unknown',baseStamp:null,generation:1,conflict:true,reason:'Additional edit while a cloud conflict is unresolved.'};
            this.drafts.set(conflict.key,conflict);this.persist(conflict);
          }
          continue;
        }
        const previous=prior[0];
        if(!previous&&known?.project===fingerprint)continue;
        const d={key:previous?.key||this.makeId(),writer:this.writer,actor:this.actor,owner,project:clone(project),
          baseKind:previous?.baseKind||(known&&old.get(id)===known.project?'existing':known||old.has(id)?'unknown':'new'),
          baseStamp:previous?.baseStamp??known?.stamp??null,
          generation:(previous?.generation||0)+1,conflict:false,reason:''};
        this.drafts.set(d.key,d);this.persist(d);
      }
      this.remember(owner,projects);this.changed();
    }
    // Every dashboard response is a new authoritative observation. Do not
    // change the expected base stamp on an outstanding edit.
    async reconcile(owner,rows){
      const byId=new Map((rows||[]).map(r=>[String(r.id),r]));
      for(const k of this.base.keys()){const [who,id]=JSON.parse(k);if(who===ownerKey(owner)&&!byId.has(id))this.base.delete(k);}
      for(const r of rows||[])if(r.project_data)this.noteCloud(owner,r.project_data,r.updated_at);
      for(const d of this.entries(owner)){
        const row=byId.get(String(d.project.id));
        if(row?.project_data&&equal(this.normalize(clone(row.project_data),owner),this.normalize(clone(d.project),owner))){
          this.noteCloud(owner,d.project,row.updated_at);this.remove(d);continue;
        }
        if(d.conflict)continue;
        if(d.baseKind==='existing'&&row?.updated_at===d.baseStamp)continue;
        if(d.baseKind==='new'&&!row)continue;
        d.conflict=true;d.reason='Cloud project changed or is missing. Local draft retained; no automatic overwrite.';this.persist(d);
      }
      this.changed();
    }
    overlay(owner,projects){
      const map=new Map((projects||[]).map(p=>[String(p.id),p]));
      for(const d of this.entries(owner))if(!d.conflict)map.set(String(d.project.id),clone(d.project));
      return [...map.values()];
    }
    async flush(owner){
      if(!this.ready||!this.actor)return false;
      if(this.flushing){await this.flushing;return !this.entries(owner).length;}
      const actor=this.actor;
      const run=async()=>{
        for(const original of this.entries(owner)){
          if(this.actor!==actor)break;
          const d=this.drafts.get(original.key);
          if(!d||d.conflict)continue;
          await this.io; // durable draft first, then cloud request
          if(this.actor!==actor)break;
          try{
            const result=await this.transport.write(clone(d));
            if(this.actor!==actor)break;
            const current=this.drafts.get(d.key);
            if(result?.stamp){
              this.noteCloud(d.owner,d.project,result.stamp);
              if(current?.generation===d.generation)this.remove(current);
              else if(current){ // edits made while previous request was in flight
                current.baseKind='existing';current.baseStamp=result.stamp;
                this.persist(current);
              }
            }else if(current){
              current.conflict=true;current.reason=result?.reason||'Cloud version could not be confirmed.';
              this.persist(current);
            }
          }catch(err){console.error('Cloud project save pending.',err);break;}
          finally{this.changed();}
        }
        await this.io;
        return !this.entries(owner).length;
      };
      const work=run();this.flushing=work;this.changed();
      try{return await work;}finally{if(this.flushing===work)this.flushing=null;this.changed();}
    }
  }
  function indexedDbJournal(){
    const open=()=>new Promise((resolve,reject)=>{
      const request=indexedDB.open('koehn_project_save_journal_v1',1);
      request.onupgradeneeded=()=>{const db=request.result;if(!db.objectStoreNames.contains('drafts'))db.createObjectStore('drafts',{keyPath:'key'}).createIndex('actor','actor',{unique:false});};
      request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
    });
    const transaction=async(mode,operation)=>{
      const db=await open();
      try{return await new Promise((resolve,reject)=>{
        const tx=db.transaction('drafts',mode),request=operation(tx.objectStore('drafts'));
        tx.oncomplete=()=>resolve(request.result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('Recovery storage transaction aborted.'));
      });}finally{db.close();}
    };
    // Different tabs have distinct draft IDs. A late acknowledgement from
    // an older tab must not erase or overwrite a newer journal generation.
    const conditional=async(key,apply)=>{
      const db=await open();
      try{return await new Promise((resolve,reject)=>{
        const tx=db.transaction('drafts','readwrite'),store=tx.objectStore('drafts'),get=store.get(key);
        get.onsuccess=()=>apply(store,get.result);
        tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('Recovery journal transaction aborted.'));
      });}finally{db.close();}
    };
    return {list:actor=>transaction('readonly',s=>s.index('actor').getAll(actor)),
      put:d=>conditional(d.key,(store,old)=>{if(!old||old.generation<=d.generation)store.put(d);}),
      remove:(key,generation)=>conditional(key,(store,old)=>{if(old&&old.generation===generation)store.delete(key);})};
  }
  // Conditional writes use the database's own updated_at trigger, not the
  // computer clock. No upsert is used for existing records.
  function projectTransport({client,ownerId,rowFor,normalize,activeActor}){
    return {async write(d){
      if(activeActor()!==d.actor)throw new Error('Account changed before cloud save.');
      const api=client(),owner=await ownerId(d.owner);
      if(!owner)throw new Error('Could not identify cloud project owner.');
      if(activeActor()!==d.actor)throw new Error('Account changed before cloud save.');
      const row=rowFor(clone(d.project),owner,d.owner);
      const read=async()=>{
        const {data,error}=await api.from('projects').select('id,project_data,updated_at').eq('owner_id',owner).eq('id',row.id).maybeSingle();
        if(error)throw error;return data;
      };
      let result;
      if(d.baseKind==='existing'&&d.baseStamp){
        const {id,owner_id,...patch}=row;
        result=await api.from('projects').update(patch).eq('owner_id',owner).eq('id',id).eq('updated_at',d.baseStamp).select('id,updated_at');
      }else if(d.baseKind==='new'){
        result=await api.from('projects').insert(row).select('id,updated_at');
      }
      if(result?.error&&result.error.code!=='23505')throw result.error;
      const acknowledged=result?.data?.find(r=>String(r.id)===String(row.id)&&r.updated_at);
      if(acknowledged)return {stamp:acknowledged.updated_at};
      // Lost HTTP response, stale server token, or a previously unknown base:
      // only an exact match is considered confirmed. Never recreate a missing
      // previously existing project or silently overwrite another editor.
      const existing=await read();
      if(existing?.project_data&&equal(normalize(clone(existing.project_data),d.owner),normalize(clone(row.project_data),d.owner)))return {stamp:existing.updated_at};
      return {reason:'Cloud copy changed, is missing, or was not verified. Download the retained draft before resolving.'};
    }};
  }
  const exported={ProjectJournal,indexedDbJournal,projectTransport,stable};
  if(typeof module==='object'&&module.exports)module.exports=exported;
  else root.ScopeProjectJournal=exported;
})(typeof globalThis!=='undefined'?globalThis:this);
