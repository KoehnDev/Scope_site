// Run: node tests/archive-loader.cjs
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const read=f=>fs.readFileSync(path.join(__dirname,'..',f),'utf8');
const journal=require('../project-cloud-journal.js');
const w={ScopeProjectJournal:journal};
// No DOM, timers, or legacy handler globals: the legacy script must exit
// before touching any of them, regardless of when an old loader runs.
new Function('window',read('archive-tombstone-fix.js'))(w);
assert.equal(w.__scopeArchiveTombstoneVersion,'journal-native');
assert.ok(read('currency-autoformat.js').includes("!window.ScopeProjectJournal && !document.querySelector('script[data-archive-tombstone-fix]')"));
const html=read('index.html');
assert.ok(html.indexOf('project-cloud-journal.js')<html.indexOf('app.js?v='));
assert.ok(read('app.js').includes('includeArchived=includeDeleted'));
const archive=read('archive-sync-fix.js');
const start=archive.indexOf('  archiveFamilyToKoehn = async function('),end=archive.indexOf('  window.archiveFamilyToKoehn = archiveFamilyToKoehn;',start);
const native=archive.slice(start,end);
assert.ok(native.includes('archiveTombstone:true')&&native.includes('restoreArchiveRecords'));
assert.ok(!native.includes('deleteCloudProjectFamily')&&!native.includes('deleteFamilyQuoteAssets'));
console.log('PASS: old archive override cannot install; native archive markers and attachments retained.');
