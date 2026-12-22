const fs=require('fs'),vm=require('vm'),path=require('path');
const dir=process.argv[2]||path.join(__dirname,"..","..","apps-script");
const stub=new Proxy(function(){},{get:(t,k)=>k===Symbol.toPrimitive?()=>'' : stub,apply:()=>stub});
let sheetData={},writes=[];
function fakeSheet(name){const v=sheetData[name];return {getLastRow:()=>v.length,getLastColumn:()=>v[0]?v[0].length:0,
  getRange:(r,c,nr,nc)=>({getValues:()=>v.slice(r-1,r-1+nr).map(row=>row.slice(c-1,c-1+nc)),
    setValues:(vals)=>{vals.forEach((row,i)=>{v[r-1+i]=v[r-1+i]||[];row.forEach((x,j)=>v[r-1+i][c-1+j]=x);});writes.push(name);}}),
  getDataRange:()=>({getValues:()=>v.map(r=>r.slice())})};}
const ctx={console,Logger:stub,PropertiesService:stub,CacheService:stub,UrlFetchApp:stub,Utilities:{computeDigest:()=>[1,2,3],DigestAlgorithm:{},Charset:{}},ScriptApp:stub,
  CalendarApp:stub,MailApp:stub,LockService:stub,Session:stub,HtmlService:stub,DriveApp:stub,GmailApp:stub,Calendar:stub,
  SpreadsheetApp:{openById:()=>({getSheetByName:(n)=>sheetData[n]?fakeSheet(n):null}),getUi:()=>stub}};
vm.createContext(ctx);
const files=fs.readdirSync(dir).filter(f=>f.endsWith('.gs')).sort();
vm.runInContext(files.map(f=>fs.readFileSync(path.join(dir,f),'utf8')).join('\n;\n')+`
;tmv3_taskFirstFreshOrderOwnershipById_=function(){return {status:'In Progress',contactId:'',locationId:'91002'};};
tmv3_preInspectionCustomerLocationsFresh_=function(){return [{'Location ID':'91002','Customer ID':'81001','Address 1':'12 Example St, Toronto','Address 2':'','City':'','Province':'','Postal Code':'A1A 1A1','Phone':'','Fingerprint':'fp2'}];};
this.__t={TMV3,tmv3_verticalEnrichEvidence_,tmv3_hash_,memo:()=>TMV3_SOURCE_ROWS_MEMO,touched:()=>TMV3_SOURCE_ROWS_TOUCHED,tmv3_rows_};`,ctx,{filename:'all.gs'});
const T=ctx.__t,O=T.TMV3.SHEETS.ORDERS,L=T.TMV3.SHEETS.LOCATIONS;let fails=0;
const ok=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m);if(!c)fails++;};
const OH=['Order ID','Order Number','Customer ID','Location ID','Contact ID','Status','Name','Order Type','URL','Fingerprint'];
const LH=['Location ID','Customer ID','Address 1','Address 2','City','Province','Postal Code','Phone','Fingerprint'];
function orderRow(status){const r=[71001,'600001',81001,91002,'',status,'Sample Customer','SALES_ORDER|WORK_ORDER',T.TMV3.ORDER_URL_BASE+'71001'];r.push(T.tmv3_hash_(r.map(String).join('|')));return r;}
function reset(status){sheetData={[O]:[OH,orderRow(status)],[L]:[LH,[91002,81001,'12 Example St, Toronto','','','','A1A 1A1','','fp2']]};writes=[];
  Object.keys(T.memo()).forEach(k=>delete T.memo()[k]);Object.keys(T.touched()).forEach(k=>delete T.touched()[k]);T.tmv3_rows_(O);T.tmv3_rows_(L);}
const rec={orderNumber:'600001',location:'12 Example St, Toronto, ON A1A 1A1'};
const plans=[{expectedCustomerId:'81001',expectedOrderId:'71001'}];
reset('In Progress');let r=T.tmv3_verticalEnrichEvidence_('Service',rec,plans);
ok(r.status==='EVIDENCE_UNCHANGED','unchanged order+location: EVIDENCE_UNCHANGED ('+r.status+')');
ok(writes.length===0,'unchanged: no sheet writes');ok(!!T.memo()[O]&&!!T.memo()[L]&&!T.touched()[O],'unchanged: saved copies kept');
reset('Approved');r=T.tmv3_verticalEnrichEvidence_('Service',rec,plans);
ok(r.status==='EVIDENCE_REFRESHED','status changed: EVIDENCE_REFRESHED ('+r.status+')');
ok(writes.join()===O&&sheetData[O][1][5]==='In Progress','status changed: Orders row rewritten');ok(T.touched()[O]===true,'status changed: Orders saved copy dropped');
reset('In Progress');sheetData[L][1][7]='old';r=T.tmv3_verticalEnrichEvidence_('Service',rec,plans);
ok(r.status==='EVIDENCE_REFRESHED'&&writes[0]===L,'location changed only: location written first, re-plan requested (Orders rewrite as before) ('+r.status+' '+writes+')');
process.exit(fails?1:0);
