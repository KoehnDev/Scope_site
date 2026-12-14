// Run: node tests/asset-confirmation.cjs
const fs=require('node:fs');const path=require('node:path');

async function run(source){
 const assert=(x,m)=>{if(!x)throw Error(m);};
 const start=source.indexOf('async function uploadQuoteAssetToCloud('),end=source.indexOf('\n}',start)+2;
 assert(start>=0&&end>start,'attachment function not found');
 let uploadMode='ok',metaMode='ok',writeCalls=0,removeCalls=0;
 const api={storage:{from:()=>({upload:async(path)=>uploadMode==='bad'?{data:{path:'wrong'},error:null}:{data:{path},error:null},remove:async()=>{removeCalls++;}})},from:()=>({upsert:row=>{writeCalls++;return {select:()=>({single:async()=>metaMode==='error'?{error:new Error('metadata failed')}:{data:{...row,byte_size:metaMode==='wrong'?999:row.byte_size},error:null}})};}})};
 const env={authBackendConfigured:true,authClient:api,state:{user:{id:'actor'}},assetOwnerUsername:()=> 'owner',resolveCloudOwnerId:async()=> 'owner-id',cloudJournal:{ready:true},flushCloudProjectQueue:async()=>true,assetFileExtension:()=> 'png',safeFilePart:x=>x,CLOUD_ASSET_BUCKET:'assets',nowIso:()=> '2026-12-14'};
 const upload=new Function(...Object.keys(env),source.slice(start,end)+'\nreturn uploadQuoteAssetToCloud;')(...Object.values(env));
 const record={key:'image',familyId:'family',blob:{size:12,type:'image/png'},mime:'image/png'};
 assert(await upload(record)===true&&writeCalls===1,'upload not confirmed');
 let rejected=false;metaMode='error';try{await upload(record);}catch{rejected=true;}assert(rejected&&removeCalls===0,'metadata failure deleted stored attachment or falsely confirmed');
 rejected=false;metaMode='wrong';try{await upload(record);}catch{rejected=true;}assert(rejected&&removeCalls===0,'incorrect byte count accepted');
 rejected=false;uploadMode='bad';const prior=writeCalls;try{await upload(record);}catch{rejected=true;}assert(rejected&&writeCalls===prior,'wrong storage path accepted');
 const history=source.slice(source.indexOf('async function openProjectRecoveryHistory('),source.indexOf('\n}',source.indexOf('async function openProjectRecoveryHistory('))+2);
 assert(!history.includes('snapshot_data')&&history.includes('.limit(10)'),'recovery list still fetches complete snapshots');
 return 'PASS: attachment path/metadata acknowledgement, failure protection, lightweight recovery list';
}

run(fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8')).then(console.log).catch(e=>{console.error(e);process.exitCode=1;});
