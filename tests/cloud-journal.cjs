// Run: node tests/cloud-journal.cjs
const api=require('../project-cloud-journal.js');

async function run({ProjectJournal,projectTransport,stable}){
  const assert=(x,msg)=>{if(!x)throw new Error(msg);};
  const clone=x=>JSON.parse(JSON.stringify(x));
  let ids=0,stamp=0,actor='account-a',offline=false,loseResponse=false,waitWrite=null;
  const records=new Map(),disk=new Map(),requests=[];
  const storage={list:async who=>[...disk.values()].filter(d=>d.actor===who).map(clone),put:async d=>{const old=disk.get(d.key);if(!old||old.generation<=d.generation)disk.set(d.key,clone(d));},remove:async(key,generation)=>{if(disk.get(key)?.generation===generation)disk.delete(key);}};
  const initial=(id,scope)=>({id,ownerUsername:'owner',familyId:id,scope,projectDataVersion:1,updatedAt:'2026-01-01'});
  const row=(p,token)=>({id:p.id,owner_id:'owner-id',project_data:clone(p),updated_at:token});
  const start=()=>{records.clear();disk.clear();requests.length=0;stamp=0;actor='account-a';offline=false;loseResponse=false;waitWrite=null;records.set('a',row(initial('a','original'),'server-0'));records.set('b',row(initial('b','other project'),'server-b'));};
  function api(){
    return {from(table){
      assert(table==='projects','wrong table');
      let mode='read',body,filters={},cols;
      const execute=async()=>{
        requests.push({mode,filters:{...filters},cols});
        if(offline)throw new Error('offline simulation');
        if(waitWrite&&mode==='update'){const wait=waitWrite;waitWrite=null;await wait;}
        const found=records.get(filters.id);
        if(mode==='read')return {data:found&&(!filters.owner_id||found.owner_id===filters.owner_id)?clone(found):null,error:null};
        if(mode==='insert'){
          if(records.has(body.id))return {error:{code:'23505'},data:null};
          const saved=row(body.project_data,'server-'+(++stamp));records.set(body.id,saved);
          return {data:[{id:saved.id,updated_at:saved.updated_at}],error:null};
        }
        if(!found||found.owner_id!==filters.owner_id||found.updated_at!==filters.updated_at)return {data:[],error:null};
        const saved=row(body.project_data,'server-'+(++stamp));records.set(found.id,saved);
        if(loseResponse){loseResponse=false;throw new Error('response lost after commit');}
        return {data:[{id:saved.id,updated_at:saved.updated_at}],error:null};
      };
      const q={update(x){mode='update';body=x;return q;},insert(x){mode='insert';body=x;return q;},eq(k,v){filters[k]=v;return q;},select(c){cols=c;return q;},maybeSingle(){return execute();},then(ok,fail){return execute().then(ok,fail);}};
      return q;
    }};
  }
  const normalize=p=>p;
  const transport=projectTransport({client:api,ownerId:async()=> 'owner-id',rowFor:(p,o)=>({id:p.id,owner_id:o,project_data:p}),normalize,activeActor:()=>actor});
  const journal=()=>new ProjectJournal({storage,transport,makeId:()=> 'draft-'+(++ids),normalize});
  const init=async j=>{await j.prepare(actor);await j.reconcile('owner',[...records.values()]);const projects=j.overlay('owner',[...records.values()].map(r=>clone(r.project_data)));j.remember('owner',projects);j.ready=true;return projects;};
  start();let j=journal(),p=await init(j);
  j.capture('owner',clone(p));assert(j.entries().length===0,'unchanged project queued');
  p[0].scope='edited';j.capture('owner',p);await j.io;
  assert(disk.size===1&&j.entries().length===1,'draft not persisted before cloud save');
  assert(requests.length===0,'capture performed cloud request');
  assert(await j.flush('owner'),'confirmed save remained pending');
  assert(records.get('a').project_data.scope==='edited'&&records.get('b').project_data.scope==='other project','wrong project updated');
  assert(requests.length===1&&requests[0].mode==='update'&&requests[0].filters.id==='a'&&requests[0].filters.updated_at==='server-0'&&requests[0].cols==='id,updated_at','did not issue narrow conditional write');
  assert(disk.size===0,'confirmed draft not removed');
  start();j=journal();p=await init(j);p[0].scope='offline edit';j.capture('owner',p);offline=true;
  assert(!await j.flush(),'offline falsely confirmed');assert(disk.size===1,'offline draft lost');
  offline=false;j=journal();p=await init(j);assert(p.find(x=>x.id==='a').scope==='offline edit','recovered draft not overlaid');
  assert(await j.flush(),'offline retry failed');assert(records.get('a').project_data.scope==='offline edit','offline edit did not reach cloud');
  start();j=journal();p=await init(j);p[0].scope='local';j.capture('owner',p);
  records.set('a',row(initial('a','other device'),'different-server-token'));
  assert(!await j.flush(),'conflict falsely acknowledged');assert(j.hasConflict('owner','a')&&disk.size===1,'conflict not retained');
  assert(records.get('a').project_data.scope==='other device','other device overwritten');
  start();j=journal();p=await init(j);p[0].scope='before archive';j.capture('owner',p);records.delete('a');
  assert(!await j.flush()&&j.hasConflict('owner','a')&&!records.has('a'),'archived project resurrected');
  start();j=journal();p=await init(j);p.push(initial('new','new project'));j.capture('owner',p);
  assert(await j.flush()&&records.get('new').project_data.scope==='new project','new project failed');
  start();j=journal();p=await init(j);p[0].scope='committed';j.capture('owner',p);loseResponse=true;
  assert(!await j.flush(),'lost response falsely acknowledged');assert(disk.size===1,'lost response draft discarded');
  assert(await j.flush(),'could not reconcile exact saved payload');assert(disk.size===0,'confirmed exact draft retained');
  start();j=journal();p=await init(j);p[0].scope='first edit';j.capture('owner',p);
  let unblock;waitWrite=new Promise(r=>{unblock=r;});
  const first=j.flush();for(let i=0;i<100&&!requests.length;i++)await Promise.resolve();
  assert(requests.length===1,'first write not started');p[0].scope='second edit';j.capture('owner',p);unblock();await first;
  assert(j.entries().length===1&&j.entries()[0].project.scope==='second edit','in-flight edit was discarded');
  assert(await j.flush()&&records.get('a').project_data.scope==='second edit','later edit not saved with new server token');
  start();j=journal();await init(j);j.retainLegacy('owner',initial('old','legacy data'),'unverified old cache');
  assert(!await j.flush()&&requests.length===0&&disk.size===1,'legacy draft overwritten or lost');
  start();j=journal();p=await init(j);p[0].scope='tab one';j.capture('owner',p);await j.io;
  const second=journal();const p2=await init(second);assert(second.hasRecoveredDraft('owner','a'),'foreign draft not recognized');
  p2.find(x=>x.id==='a').scope='tab two';second.capture('owner',p2);await second.io;
  assert(second.entries().length===2&&disk.size===2,'separate tab drafts lost');
  actor='account-b';const other=journal();await other.prepare(actor);assert(other.entries().length===0,'another account saw pending drafts');
  return 'PASS: narrow saves, durable offline recovery, conditional conflict protection, archived-row protection, new projects, lost-response recovery, in-flight edits, legacy draft quarantine, multiple-tab drafts, account isolation';
}

run(api).then(console.log).catch(err=>{console.error(err);process.exitCode=1;});
