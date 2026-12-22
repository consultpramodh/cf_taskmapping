// Pre-Inspection never reads the SO#: no Sales Order request before CREATE or for Location repair.
const fs=require('fs'),vm=require('vm'),path=require('path');
const dir=process.argv[2]||path.join(__dirname,"..","..","apps-script");
const stub=new Proxy(function(){},{get:(t,k)=>k===Symbol.toPrimitive?()=>'' : stub,apply:()=>stub});
const ctx={console,Logger:stub,PropertiesService:stub,CacheService:stub,UrlFetchApp:stub,Utilities:stub,ScriptApp:stub,MailApp:stub,
  LockService:stub,Session:stub,HtmlService:stub,DriveApp:stub,GmailApp:stub,Calendar:stub,SpreadsheetApp:stub,CalendarApp:stub};
vm.createContext(ctx);
vm.runInContext(fs.readdirSync(dir).filter(f=>f.endsWith('.gs')).sort().map(f=>fs.readFileSync(path.join(dir,f),'utf8')).join('\n;\n')+
  ';this.__calls=[];tmv3_fetchJson_=function(u){__calls.push(u);throw new Error("Striven request failed HTTP 500");};'+
  'tmv3_piStagingDisabled_=function(){return null;};'+
  'this.__before=tmv3_preInspectionOrderBeforeCreate_;this.__evidence=tmv3_preInspectionOptionalOrderLocationEvidence_;',ctx,{filename:'all.gs'});
let fails=0;const ok=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m);if(!c)fails++;};
const rec={vertical:'PreInspection',orderNumber:'500001',eventId:'x@google.com',location:'12 Example Rd'};
const b=ctx.__before(rec,{expectedCustomerId:'91001'});
ok(b.status==='SO_NOT_CHECKED_FOR_PREINSPECTION','before CREATE: SO# not checked ('+b.status+')');
const e=ctx.__evidence(rec);
ok(e.status==='NOT_REQUIRED','Location repair: SO# not used ('+e.status+')');
ok(ctx.__calls.length===0,'no Striven Sales Order request made ('+ctx.__calls.length+')');
process.exit(fails?1:0);
