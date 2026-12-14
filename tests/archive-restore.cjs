// Run: node tests/archive-restore.cjs
const fs=require('node:fs');const path=require('node:path');const api=require('../project-cloud-journal.js');

async function run(api,archiveSource){
  const {ProjectJournal,stable}=api;
  const clone=x=>JSON.parse(JSON.stringify(x));
  const assert=(condition,message)=>{if(!condition)throw Error(message);};
  const start=archiveSource.indexOf("  importKoehnProjectArchive = async function(file) {"),end=archiveSource.indexOf("  window.importKoehnProjectArchive = importKoehnProjectArchive;",start);
  assert(start>=0&&end>start,"import source missing");
  const source=archiveSource.slice(start,end);
  const owner='estimator@example.invalid',actor='test-account';
  const project=(id,familyId,scope)=>({id,familyId,ownerUsername:owner,scope,updatedAt:'2024-01-01T00:00:00Z',archived:false,projectDataVersion:1});
  const normalize=(p,o)=>({...p,ownerUsername:o,archived:Boolean(p.archived),projectDataVersion:Math.max(1,p.projectDataVersion||0)});
  const row=(p,stamp)=>({id:p.id,family_id:p.familyId,owner_id:'owner-id',project_data:clone(p),updated_at:stamp});
  const makeEnv=async({server=[],local=[],drafts=[],failAsset=false,changeAfterRead=false,admin=false}={})=>{
    const cloud=new Map(server.map(r=>[r.id,clone(r)])),disk=new Map();let ids=0,stamps=0,requests=[],notices=[],prompts=[],uploads=[],cacheWrites=0,verified=0;
    const storage={list:async a=>[...disk.values()].filter(d=>d.actor===a).map(clone),put:async d=>disk.set(d.key,clone(d)),remove:async(key,gen)=>{if(disk.get(key)?.generation===gen)disk.delete(key);}};
    const journal=new ProjectJournal({storage,normalize,makeId:()=> 'draft-'+(++ids),transport:{async write(d){
      requests.push({id:d.project.id,kind:d.baseKind,stamp:d.baseStamp});
      if(changeAfterRead){changeAfterRead=false;const existing=cloud.get(d.project.id);if(existing){existing.updated_at='concurrent';existing.project_data.scope='other-device change';}}
      const existing=cloud.get(d.project.id);
      if((d.baseKind==='existing'&&existing?.updated_at!==d.baseStamp)||(d.baseKind==='new'&&existing))return {reason:'Concurrent cloud change — retained archive'};
      const stamp='saved-'+(++stamps);cloud.set(d.project.id,{...row(d.project,stamp),owner_id:d.owner===owner?'owner-id':'employee-id'});return {stamp};
    }}});
    await journal.prepare(actor);await journal.reconcile(owner,server);journal.remember(owner,local);journal.ready=true;
    for(const d of drafts)journal.retainLegacy(owner,d,'prior retained conflict');await journal.io;
    const state={user:{id:actor,username:owner},dashboardMode:'active'},data={projects:{[owner]:clone(local)}};
    const env={cloudProjectEditingReady:()=>true,state,cloudJournal:journal,renderCloudSaveStatus:()=>{},
      authClient:{from:()=>({select:()=>({in:async(_key,ids)=>({data:[...cloud.values()].filter(r=>ids.includes(r.id)).map(clone),error:null})})})},
      readKoehnArchiveFile:async file=>clone(file),isAdmin:()=>admin,getUserRecord:()=>null,getAllUsers:()=>[{id:'employee-id',username:'employee@example.invalid',authProvider:'supabase'}],document:{getElementById:()=>({value:''})},nowIso:()=> '2026-12-14T15:00:00Z',normalizeProject:normalize,cloneJson:clone,
      resolveCloudOwnerId:async o=>o===owner?'owner-id':'employee-id',cloudFamilyRows:async(o,f)=>[...cloud.values()].filter(r=>r.family_id===f&&r.owner_id===(o===owner?'owner-id':'employee-id')).map(clone),
      getProjectsForUser:()=>clone(data.projects[owner]||[]),confirm:msg=>{prompts.push(msg);return true;},getDisclaimers:()=>[],saveDisclaimers:()=>{},
      verifyCloudImport:async(o,f,expected)=>{verified++;const rows=[...cloud.values()].filter(r=>r.family_id===f);for(const p of expected){assert(stable(normalize(clone(rows.find(r=>r.id===p.id)?.project_data),o))===stable(normalize(clone(p),o)),'readback mismatch');}return rows.map(clone);},
      base64ToBlob:()=>({size:1}),putQuoteAssetLocal:async()=>{},uploadQuoteAssetToCloud:async(record,opts)=>{uploads.push({record,opts});return !failAsset;},
      readDataStore:()=>data,ownerKey:x=>x.toLowerCase(),recordCloudProjectConfirmation:(o,p,s)=>journal.noteCloud(o,p,s),writeDataStore:()=>{cacheWrites++;},
      refreshDashboardNav:()=>{},renderProjects:()=>{},toast:s=>notices.push(s),scheduleCloudProjectSync:()=>{},console:{error(){}}
    };
    const call=new Function(...Object.keys(env),"let cloudArchiveImportBusy=false;let importKoehnProjectArchive;"+source+"return importKoehnProjectArchive;")(...Object.values(env));
    return {journal,cloud,disk,requests,notices,prompts,uploads,data,call,verified:()=>verified,cacheWrites:()=>cacheWrites};
  };
  const file=(projects,assets=[])=>({familyId:projects[0].familyId,projects,assets,projectName:'Test project'});
  const original=project('a','a','legacy scope'),unrelated=project('u','u','unrelated unsynced work');
  // Explicit reimport of a previously archived/missing cloud project should
  // insert it even when the old autosave journal regards it as a conflict.
  let e=await makeEnv({drafts:[{...original,updatedAt:'2025-01-01T00:00:00Z'},unrelated]});
  await e.call(file([original],[{key:'q1',familyId:'a',data:'AA=='}]));
  assert(e.requests.length===1&&e.requests[0].kind==='new','missing archived project not explicitly inserted');
  assert(e.cloud.get('a').project_data.scope==='legacy scope','legacy scope changed');
  assert(e.journal.forProject(owner,'a').length===0,'equivalent prior import conflict not cleared');
  assert(e.journal.forProject(owner,'u').length===1,'unrelated draft lost');
  assert(e.uploads.length===1&&e.uploads[0].opts.skipProjectSync&&e.uploads[0].opts.archiveOwner===owner,'archive asset upload wrongly depends on unrelated queue');
  assert(e.notices.some(s=>s.includes('uploads confirmed'))&&e.verified()===2,'import success not confirmed');
  // A replacement uses a fresh token; a different draft survives separately,
  // and revisions absent from the old archive remain in the cloud and UI.
  const current=project('a','a','current cloud scope'),revision=project('a2','a','newer revision');
  e=await makeEnv({server:[row(current,'fresh-token'),row(revision,'rev-token')],local:[current,revision],drafts:[project('a','a','different unsynced work')]});
  await e.call(file([original]));
  assert(e.requests.length===1&&e.requests[0].kind==='existing'&&e.requests[0].stamp==='fresh-token','restore did not use fresh server token');
  assert(e.cloud.get('a2').project_data.scope==='newer revision'&&e.data.projects[owner].some(p=>p.id==='a2'),'unlisted revision removed');
  assert(e.journal.entries().length===0&&e.journal.recoveryCopies().length===1&&e.journal.recoveryCopies()[0].project.scope==='different unsynced work','different draft not retained separately');
  assert(e.prompts.some(s=>s.includes('downloadable recovery copies')),'differing draft replacement not disclosed');
  // Failed attachment upload must not clear the old conflict or claim success.
  e=await makeEnv({drafts:[original],failAsset:true});
  await e.call(file([original],[{key:'q1',familyId:'a',data:'AA=='}]));
  assert(e.journal.forProject(owner,'a').length===1,'draft cleared before attachment confirmation');
  assert(!e.notices.some(s=>s.includes('uploads confirmed'))&&e.cacheWrites()===0,'partial import reported as complete');
  // A cloud edit occurring after the fresh read is not overwritten.
  e=await makeEnv({server:[row(current,'fresh-token')],local:[current],drafts:[original],changeAfterRead:true});
  await e.call(file([original]));
  assert(e.cloud.get('a').project_data.scope==='other-device change'&&e.journal.forProject(owner,'a').length===1,'concurrent change overwritten or draft lost');
  assert(!e.notices.some(s=>s.includes('uploads confirmed')),'failed conditional restore reported success');
  // Admin imports an older archive whose actual owner is another estimator.
  const employee='employee@example.invalid';
  const owned={...original,ownerUsername:employee,archived:true,archiveTombstone:true};
  e=await makeEnv({admin:true,server:[{...row(owned,'employee-token'),owner_id:'employee-id'}],local:[original],drafts:[original]});
  await e.call(file([original]));
  assert(e.requests.length===1&&e.requests[0].kind==='existing'&&e.requests[0].stamp==='employee-token','wrong-owner archive was not restored with original owner token');
  assert(e.cloud.get('a').owner_id==='employee-id'&&!e.cloud.get('a').project_data.archived,'original owner lost or archive not activated');
  assert(e.data.projects[employee].some(p=>p.id==='a')&&!e.data.projects[owner].some(p=>p.id==='a'),'wrong-owner local copy not removed');
  assert(e.prompts.some(s=>s.includes('Ownership will not change')),'owner correction not disclosed');
  assert(e.journal.forProject(owner,'a').length===0,'wrong-owner draft not resolved');
  // Explicit conflict resolution must preserve the draft, without any write.
  e=await makeEnv({drafts:[original,unrelated]});
  await e.journal.retainConflictFamily(owner,'a');
  assert(e.requests.length===0&&e.journal.forProject(owner,'a').length===0&&e.journal.recoveryCopies().some(d=>d.project.id==='a'),'cloud-copy resolution did not preserve draft');
  assert(e.journal.forProject(owner,'u').length===1,'unrelated conflict was cleared');
  return 'PASS: legacy archive restoration, wrong-owner identity resolution, retained conflicts, newer revisions, attachment failure, concurrent-write protection and non-destructive cloud-copy recovery';
}

run(api,fs.readFileSync(path.join(__dirname,'..','archive-sync-fix.js'),'utf8')).then(console.log).catch(e=>{console.error(e);process.exitCode=1;});
