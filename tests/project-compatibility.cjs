// Run: node tests/project-compatibility.cjs
const fs = require('node:fs');
const path = require('node:path');

async function run(source) {
  function assert(condition, message) { if (!condition) throw new Error(message); }
  const extract=(start,end)=>{
    const a=source.indexOf(start),z=source.indexOf(end,a+start.length);
    assert(a>=0&&z>a,"Missing test boundary: "+start);
    return source.slice(a,z);
  };
  new Function(source);
  const normalize=new Function("CSI_DIVISIONS","DEFAULT_COMPANY","getOfficeContact","getDisclaimers","uid","sanitizeScopeHtml","plainTextToRichHtml",extract("const PROJECT_DATA_VERSION","function ownerKey(")+"return normalizeProject;")(
    [["03","Concrete"],["04","Masonry"]],{},()=>({id:"fredonia",name:"Fredonia"}),()=>[{id:"default"}],()=>"generated",x=>x,x=>x);
  // HTML sanitizer and browser DOM are intentionally stubbed: this test
  // checks the compatibility data path, not the browser's rich-text renderer.
  const fixture={id:"project-test",familyId:"family-test",version:2,parentRevisionId:"old",locked:true,archived:true,accepted:true,updatedAt:"2025-01-01T00:00:00Z",clientName:"Example",customTop:"keep",
    kickoff:{projectInfo:{revenue:"$10",selfPerformEnabled:true},divisions:[{number:"03",notesHtml:"<s>Old</s>",futureField:"keep",budget:0}],quotes:[{id:"q1",pages:["file-1"],futureField:"keep"}]},
    alternateScopes:[{text:"Alt",futureField:7}],priceItems:[{id:"base",name:"Base Bid",price:"$100",description:"preserve"}],
    summary:{basicDivisions:{"03":{amount:"0",custom:1}},divisionCosts:{"03":{amount:0,subRows:[{label:"Test",amount:0,custom:2}],custom:3}},extraRows:[{amount:0,custom:4}],customDivisions:[{amount:0,custom:5}]}};
  const clone=x=>JSON.parse(JSON.stringify(x));
  const p=normalize(clone(fixture),"owner");
  assert(p.projectDataVersion===1,"version marker");
  assert(p.version===2&&p.locked&&p.archived&&p.accepted&&p.familyId==="family-test"&&p.parentRevisionId==="old"&&p.updatedAt===fixture.updatedAt,"revision identity");
  assert(p.kickoff.divisions[0].futureField==="keep"&&p.kickoff.divisions[0].budget==="0"&&p.kickoff.divisions[0].notesHtml==="<s>Old</s>","Kickoff fields");
  assert(p.kickoff.quotes[0].pages[0]==="file-1","attachment reference");
  assert(p.alternateScopes[0].futureField===7&&p.priceItems[0].description==="preserve","alternate and pricing data");
  assert(p.summary.divisionCosts["03"].subRows[0].custom===2&&p.summary.divisionCosts["03"].amount===0&&p.summary.extraRows[0].custom===4,"summary data");
  assert(p.summary.basicDivisions["03"].custom===1&&p.summary.customDivisions[0].custom===5,"other fields");
  const before=JSON.stringify(p);
  assert(JSON.stringify(normalize(clone(p),"owner"))===before,"idempotent repeated normalization");
  assert(JSON.stringify(normalize(clone(fixture),"owner"))===before,"stable legacy nested IDs");
  assert(normalize({...clone(fixture),projectDataVersion:99},"owner").projectDataVersion===99,"no version downgrade");
  const legacy=normalize({id:"old",alternates:"Legacy alternate",kickoff:{divisions:[{notes:"legacy"},{notes:"do not restore",notesHtml:""}]}},"owner");
  assert(legacy.alternateScopes[0].text==="Legacy alternate"&&legacy.kickoff.divisions[0].notesHtml==="legacy","legacy text migration");
  assert(legacy.kickoff.divisions[1].notesHtml==="","cleared notes stay cleared");
  const current={id:"a",familyId:"a",accepted:true,acceptedAt:"2025-01-01",kickoff:{notes:"same"}};
  let rows=[current,{...current,id:"b"}],writes=0;
  const save=new Function("getCurrentKickoffProject","state","getProjectsForUser","cloneJson","nowIso","saveProjectsForUser","normalizeProject",extract("function saveKickoffFamilyData(","function mutateKickoff(")+"return saveKickoffFamilyData;")(
    ()=>current,{currentKickoffOwner:"owner",currentKickoffProjectId:"a"},()=>rows,clone,()=>"new stamp",(_,next)=>{writes++;rows=next;},x=>x);
  save({notes:"same"});assert(writes===0,"unchanged accepted family triggers no save");
  rows=[current,{...current,id:"b",kickoff:{notes:"different"}}];
  save({notes:"same"});assert(writes===1&&rows[1].kickoff.notes==="same","existing family propagation retained");
  save({notes:"edited"});assert(writes===2&&rows.every(r=>r.kickoff.notes==="edited"),"real edit saved to family");
  // Stop at the PDF-library guard. The preamble is the part that formerly
  // saved every preview. Confirm that it neither calls save nor mutates input.
  const preamble=extract("async function buildKickoffPdf(","  if(!window.jspdf)");
  let saveCalls=0,formReads=0;
  const project={kickoff:{projectInfo:{owner:"old"},divisions:[{id:"d"}]}};
  const render=new Function("getCurrentKickoffProject","cloneJson","readKickoffInfoFromForm","readKickoffDivisionsFromDom","saveKickoffInfoFromForm","collectKickoffDivisionsFromDom","document",preamble+"return p;} return buildKickoffPdf;")(
    ()=>project,clone,info=>{formReads++;info.owner="unsaved edit";return info;},()=>[{id:"d",notesHtml:"draft"}],()=>saveCalls++,()=>saveCalls++,{querySelector:()=>({})});
  const preview=await render({preview:true});
  assert(saveCalls===0&&formReads===1,"preview must not invoke cloud-saving functions");
  assert(project.kickoff.projectInfo.owner==="old"&&preview.kickoff.projectInfo.owner==="unsaved edit","preview uses isolated current form data");
  await render({preview:false});assert(saveCalls===2,"explicit export retains previous save behavior");
  return "PASS: syntax, legacy compatibility, stable IDs, retained fields, family synchronization, read-only Kickoff preview";
}

run(fs.readFileSync(path.join(__dirname,'..','app.js'),'utf8')).then(console.log).catch(err=>{console.error(err);process.exitCode=1;});
