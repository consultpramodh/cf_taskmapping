const fs=require('fs'),vm=require('vm'),path=require('path');
const dir=process.argv[2]||path.join(__dirname,"..","..","apps-script");
const stub=new Proxy(function(){},{get:(t,k)=>k===Symbol.toPrimitive?()=>'' : stub,apply:()=>stub});
let sheetData={};
function fakeSheet(name){const v=sheetData[name];return {
  getLastRow:()=>v.length,getLastColumn:()=>v[0]?v[0].length:0,
  getRange:(r,c,nr,nc)=>({getValues:()=>v.slice(r-1,r-1+nr).map(row=>row.slice(c-1,c-1+nc)),
    setValues:(vals)=>{vals.forEach((row,i)=>{v[r-1+i]=v[r-1+i]||[];row.forEach((x,j)=>v[r-1+i][c-1+j]=x);});writes.push(name);}}),
  getDataRange:()=>({getValues:()=>v.map(r=>r.slice())})};}
let writes=[];
const ctx={console,Logger:stub,PropertiesService:stub,CacheService:stub,UrlFetchApp:stub,Utilities:stub,ScriptApp:stub,
  CalendarApp:stub,MailApp:stub,LockService:stub,Session:stub,HtmlService:stub,DriveApp:stub,GmailApp:stub,Calendar:stub,
  SpreadsheetApp:{openById:()=>({getSheetByName:(n)=>sheetData[n]?fakeSheet(n):null}),getUi:()=>stub}};
vm.createContext(ctx);
const files=fs.readdirSync(dir).filter(f=>f.endsWith('.gs')).sort();
vm.runInContext(files.map(f=>fs.readFileSync(path.join(dir,f),'utf8')).join('\n;\n')+`
;this.__t={TMV3,tmv3_cacheRowSame_,tmv3_locationCacheHasRow_,tmv3_upsertLocationCacheObject_,tmv3_rows_,
  memo:()=>TMV3_SOURCE_ROWS_MEMO,touched:()=>TMV3_SOURCE_ROWS_TOUCHED};`,ctx,{filename:'all.gs'});
const T=ctx.__t,L=T.TMV3.SHEETS.LOCATIONS;let fails=0;
const ok=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m);if(!c)fails++;};
const H=['Location ID','Customer ID','Address 1','Address 2','City','Province','Postal Code','Phone','Fingerprint'];
const reset=()=>{sheetData={[L]:[H,[91001,81001,'12 Example St, Sampletown','','','','A1A 1A1','','fp1'],[91002,81001,'12 Example St, Toronto','','','','A1A 1A1','','fp2']]};writes=[];
  Object.keys(T.memo()).forEach(k=>delete T.memo()[k]);Object.keys(T.touched()).forEach(k=>delete T.touched()[k]);};
const loc=(o)=>Object.assign({'Location ID':'91002','Customer ID':'81001','Address 1':'12 Example St, Toronto','Address 2':'','City':'','Province':'','Postal Code':'A1A 1A1','Phone':'','Fingerprint':'fp2'},o);
ok(T.tmv3_cacheRowSame_([1,'a',' b'],['1','a','b']),'cacheRowSame: number vs text and spaces');
ok(!T.tmv3_cacheRowSame_([1,'a'],['1','a','c']),'cacheRowSame: shorter existing row is different');
ok(!T.tmv3_cacheRowSame_([1,'a','x'],['1','a','y']),'cacheRowSame: changed value');
reset();ok(T.tmv3_locationCacheHasRow_(loc()),'hasRow: identical row found');
reset();ok(!T.tmv3_locationCacheHasRow_(loc({'Postal Code':'A1A 1A2'})),'hasRow: changed postal code');
reset();ok(!T.tmv3_locationCacheHasRow_(loc({'Location ID':'99999'})),'hasRow: unknown id');
reset();sheetData[L].push(sheetData[L][2].slice());ok(!T.tmv3_locationCacheHasRow_(loc()),'hasRow: duplicate id rows are not "same"');
reset();T.tmv3_rows_(L);T.tmv3_upsertLocationCacheObject_(loc());
ok(writes.length===0,'upsert unchanged: no write');ok(!T.touched()[L]&&!!T.memo()[L],'upsert unchanged: saved copy kept');
reset();T.tmv3_rows_(L);T.tmv3_upsertLocationCacheObject_(loc({'Phone':'5550000000'}));
ok(writes.length===1&&String(sheetData[L][2][7])==='5550000000','upsert changed: row updated in place');ok(T.touched()[L]===true&&!T.memo()[L],'upsert changed: saved copy dropped');
reset();T.tmv3_upsertLocationCacheObject_(loc({'Location ID':'60000'}));ok(sheetData[L].length===4&&String(sheetData[L][3][0])==='60000','upsert new: row appended');
process.exit(fails?1:0);
