// Run: node tests/service-intake-locations-skip.test.js — loads the Apps Script files with stubbed Google services.
const vm=require('vm'),fs=require('fs'),path=require('path');
const dir=path.join(__dirname,'..','apps-script');
const store={};
const props={getProperty:k=>k in store?store[k]:null,setProperty:(k,v)=>{store[k]=String(v)},deleteProperty:k=>{delete store[k]},getProperties:()=>Object.assign({},store)};
const ctx={console,PropertiesService:{getScriptProperties:()=>props,getUserProperties:()=>props,getDocumentProperties:()=>props},
 CacheService:{getScriptCache:()=>({get:()=>null,put:()=>{},remove:()=>{}})},Logger:{log:()=>{}},
 Utilities:{computeDigest:(a,s)=>Array.from(require('crypto').createHash('sha256').update(String(s)).digest()).map(b=>b>127?b-256:b),DigestAlgorithm:{SHA_256:1},Charset:{UTF_8:1},formatDate:()=>''},
 SpreadsheetApp:{},CalendarApp:{},ScriptApp:{},LockService:{},MailApp:{},UrlFetchApp:{},Session:{getScriptTimeZone:()=>'America/Toronto'},HtmlService:{},ContentService:{}};
vm.createContext(ctx);
for(const f of fs.readdirSync(dir).filter(f=>f.endsWith('.gs')).sort()) vm.runInContext(fs.readFileSync(path.join(dir,f),'utf8'),ctx,{filename:f});
let fail=0;const ok=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m);if(!c)fail++;};
vm.runInContext('this.__t={allowed:tmv3_serviceStep1LegacyAllowed_,recov:tmv3_serviceExternalCreatorRecoveryAllowed_,loc:tmv3_step4ResolveLocation_,un:tmv3_verticalUnchangedSinceClean_,mark:tmv3_verticalMarkCleanIfNoWrite_,prune:tmv3_verticalPruneCleanStamps_,key:tmv3_verticalCleanKey_,ttl:tmv3_verticalCleanTtlMs_}',ctx);
const t=ctx.__t,cr='office@classicfireplace.ca';
// C
ok(t.allowed('MATT UNAVAILABLE',false,cr)===false,'C: MATT UNAVAILABLE skipped');
ok(t.allowed('Matt - unavailable 2-4pm',false,cr)===false,'C: lowercase variant skipped');
ok(t.allowed('Smith SO#123456 416-555-1212 gas fireplace service',false,cr)===true,'C: normal job still allowed');
ok(t.recov({title:'MATT UNAVAILABLE',taskNumber:'123'})===false,'C: external recovery refuses unavailable');
// A
const L=(id,a1,pc,cust='100',a2='')=>({'Location ID':String(id),'Customer ID':cust,'Address 1':a1,'Address 2':a2,City:'Toronto',Province:'ON','Postal Code':pc});
const cust={'Customer ID':'100'};
function refs(locs,tasks=[],orders={}){const r={locationsByCustomer:{},locationById:{},tasks,orderById:orders,taskById:{}};locs.forEach(l=>{(r.locationsByCustomer[l['Customer ID']]=r.locationsByCustomer[l['Customer ID']]||[]).push(l);r.locationById[l['Location ID']]=l;});return r;}
const rec=(v='Service',order='')=>({vertical:v,location:'404 Palmerston Blvd, Toronto, ON M6G 2N8',step3:{anchor:{orderId:order}}});
const recNP={vertical:'Service',location:'404 Palmerston Blvd Toronto',step3:{anchor:{}}};
const dups=[L(59300,'404 Palmerston Blvd','M6G 2N8'),L(59191,'404 Palmerston Blvd','M6G 2N8'),L(59250,'404 Palmerston Blvd','M6G2N8')];
let r=t.loc(recNP,refs(dups),cust,'');ok(r.status==='MATCHED'&&r.location['Location ID']==='59191','A: identical copies -> oldest ('+r.location?.['Location ID']+')');
r=t.loc(recNP,refs([L(1,'404 Palmerston Blvd','M6G 2N8'),L(2,'404 Palmerston Blvd','M6G 2N8',undefined,'Unit 2'),L(3,'404 Palmerston Blvd','M6G 2N8')]),cust,'');ok(r.status==='REVIEW','A: two copies plus a different unit -> review ('+r.errorCode+')');
r=t.loc(rec(),refs([L(1,'404 Palmerston Blvd','M6G 2N8','100'),L(2,'404 Palmerston Blvd','M6G 2N8','200')]),cust,'');ok(r.status==='MATCHED'&&r.location['Location ID']==='1','A: other customer\'s copy never considered');
r=t.loc(rec('Service','777'),refs(dups,[],{'777':{'Location ID':'59250'}}),cust,'');ok(r.status==='MATCHED'&&r.location['Location ID']==='59250','A: Order Location preferred');
r=t.loc(rec('Service','777'),refs(dups,[{'Customer ID':'100','Location ID':'59300','Order ID':'777'}],{'777':{'Location ID':'59250'}}),cust,'');ok(r.location&&r.location['Location ID']==='59300','A: this order\'s Task copy beats Order Location');
r=t.loc(rec('Service','777'),refs(dups,[{'Customer ID':'100','Location ID':'59300','Order ID':'555'}]),cust,'');ok(r.location&&r.location['Location ID']==='59300','A: other Task copy beats oldest');
r=t.loc(recNP,refs([L(1,'404 Palmerston Blvd','M6G 2N8'),L(2,'404 Palmerston Blvd','M6G 2N8',undefined,'Unit 2')]),cust,'');ok(r.status==='REVIEW','A: different unit -> review ('+r.errorCode+')');
r=t.loc(recNP,refs([L(1,'404 Palmerston Blvd','M6G 2N8'),L(2,'404 Palmerston Blvd','')]),cust,'');ok(r.status==='REVIEW','A: missing postal -> review ('+r.errorCode+')');
r=t.loc(rec('PreInspection'),refs(dups),cust,'');ok(r.status==='REVIEW','A: PreInspection unchanged ('+r.errorCode+')');
r=t.loc(rec(),refs([L(5,'404 Palmerston Blvd','M6G 2N8')]),cust,'');ok(r.status==='MATCHED'&&r.location['Location ID']==='5','A: single Location unaffected');
r=t.loc(recNP,refs([L(1,'404 Palmerston Blvd','M6G 2N8'),L(2,'404 Palmerston Blvd','M6G 2N9')]),cust,'');ok(r.status!=='MATCHED','A: different postal not auto-picked ('+r.status+' '+r.errorCode+')');
// B
const future=new Date(Date.now()+5*86400000).toISOString(),soon=new Date(Date.now()+3600000).toISOString();
const er={eventId:'e1',fingerprint:'fp1',start:future};
ok(Math.abs(t.ttl()-12*3600000)<1,'B: default window 12h');
t.mark('Service',er,{status:'FULFILLED_NO_RECREATE'});ok(t.un('Service',er,null)===true,'B: clean unchanged event skipped');
ok(t.un('Service',Object.assign({},er,{fingerprint:'fp2'}),null)===false,'B: changed event re-checked');
ok(t.un('Service',er,'{"state":"INTENT"}')===false,'B: held event re-checked');
ok(t.un('Service',Object.assign({},er,{start:soon}),null)===false,'B: event within 36h re-checked');
const k=t.key('Service','e1');store[k]=JSON.stringify({fp:'fp1',at:new Date(Date.now()-11*3600000).toISOString()});ok(t.un('Service',er,null)===true,'B: 11h-old stamp still skips');
store[k]=JSON.stringify({fp:'fp1',at:new Date(Date.now()-13*3600000).toISOString()});ok(t.un('Service',er,null)===false,'B: 13h-old stamp expired');
ok(t.prune()===1&&!(k in store),'B: prune removes expired stamp');
t.mark('Service',er,{status:'FULFILLED_NO_RECREATE'});t.mark('Service',er,{status:'REVIEW'});ok(!(k in store),'B: review outcome clears stamp');
console.log(fail?fail+" FAILED":"ALL PASSED");process.exit(fail?1:0);
