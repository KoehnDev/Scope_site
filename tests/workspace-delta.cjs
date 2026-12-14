// Run: node tests/workspace-delta.cjs
const api=require('../workspace-delta-cache.js');

async function run({loadDelta}){
 const assert=(condition,message)=>{if(!condition)throw Error(message);};
 const clone=x=>JSON.parse(JSON.stringify(x));
 const row=(id,owner,stamp,scope='original')=>({id,owner_id:owner,family_id:id,updated_at:stamp,project_data:{id,familyId:id,scope}});
 let server=[row('a','one','v1'),row('b','one','v2'),row('c','two','v3')],calls=[],directoryCalls=0;
 const dir=async()=>{directoryCalls++;return server.map(({project_data,...r})=>r);};
 const details=async ids=>{calls.push(ids);return server.filter(r=>ids.includes(r.id)).map(clone);};
 const load=opts=>loadDelta({directory:dir,details,batchSize:2,...opts});
 let r=await load({});assert(r.downloaded===3&&r.reused===0&&calls.length===2,'cold recovery incomplete');
 let cache=r.rows;calls=[];r=await load({cached:cache});assert(r.downloaded===0&&r.reused===3&&calls.length===0,'unchanged warm refresh downloaded contents');
 server[1]=row('b','one','v4','new scope');calls=[];r=await load({cached:cache});assert(r.downloaded===1&&calls.length===1&&calls[0][0]==='b'&&r.rows[1].project_data.scope==='new scope','changed row not loaded');cache=r.rows;
 server[0]=row('a','two','v1','owner transferred');calls=[];r=await load({cached:cache});assert(r.downloaded===1&&r.rows[0].owner_id==='two'&&r.rows[0].project_data.scope==='owner transferred','owner mismatch reused');cache=r.rows;
 server=server.filter(r=>r.id!=='c');calls=[];r=await load({cached:cache});assert(r.rows.length===2&&!r.rows.some(r=>r.id==='c')&&calls.length===0,'inaccessible/deleted row returned from cache');
 const justSaved=row('b','one','v5','confirmed edit');server[1]=justSaved;calls=[];r=await load({cached:cache,known:m=>m.id==='b'?justSaved:null});assert(r.downloaded===0&&r.rows[1].project_data.scope==='confirmed edit'&&calls.length===0,'verified in-memory save not reused');
 calls=[];r=await load({cached:[{...server[0],project_data:{id:'wrong'}}]});assert(r.downloaded===2,'invalid cached identity reused');
 let first=true;const before=directoryCalls;r=await load({details:async ids=>{if(first){first=false;server[0]=row('a','two','v6','concurrent change');}return details(ids);}});assert(directoryCalls-before===2&&r.rows[0].project_data.scope==='concurrent change','version race not retried');
 let rejected=false;try{await load({details:async()=>[]});}catch(e){rejected=true;}assert(rejected,'missing details silently accepted');
 rejected=false;try{await load({directory:async()=>[{id:'a'}]});}catch(e){rejected=true;}assert(rejected,'invalid metadata accepted');
 rejected=false;try{await load({checkActor:()=>{throw Error('account switched');}});}catch(e){rejected=true;}assert(rejected,'account switch accepted');
 return 'PASS: cold load, zero-download warm refresh, changed records, ownership transfer, inaccessible rows, acknowledged saves, cache validation, bounded race retry, missing data and account isolation';
}

run(api).then(console.log).catch(e=>{console.error(e);process.exitCode=1;});
