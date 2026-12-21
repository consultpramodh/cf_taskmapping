// A Location whose Address 1 already holds city/province/postal must still match the Calendar
// address exactly, so a near-duplicate Location does not make the match ambiguous.
const fs=require('fs'),vm=require('vm'),path=require('path');
const dir=process.argv[2]||path.join(__dirname,"..","..","apps-script");
const stub=new Proxy(function(){},{get:(t,k)=>k===Symbol.toPrimitive?()=>'' : stub,apply:()=>stub});
const ctx={console,Logger:stub,PropertiesService:stub,CacheService:stub,UrlFetchApp:stub,Utilities:stub,ScriptApp:stub,MailApp:stub,
  LockService:stub,Session:stub,HtmlService:stub,DriveApp:stub,GmailApp:stub,Calendar:stub,SpreadsheetApp:stub,CalendarApp:stub};
vm.createContext(ctx);
vm.runInContext(fs.readdirSync(dir).filter(f=>f.endsWith('.gs')).sort().map(f=>fs.readFileSync(path.join(dir,f),'utf8')).join('\n;\n')+
  ';this.__full=tmv3_locationFullAddress_;this.__resolve=tmv3_resolveOwnedLocation_;',ctx,{filename:'all.gs'});
let fails=0;const ok=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m);if(!c)fails++;};
const loc=(id,a1,city,prov,pc)=>({'Location ID':id,'Customer ID':'91001','Address 1':a1,'Address 2':'','City':city||'','Province':prov||'','Postal Code':pc||''});
const a=loc('81001','12 Example Rd, East District, Toronto, ON A1A 1A1, CANADA','','','A1A 1A1');
const b=loc('81002','12 Example Rd, Toronto, ON A1A 1A1, CANADA','','','A1A 1A1');
const cust={'Customer ID':'91001'};
const r=ctx.__resolve(cust,'12 Example Rd, Toronto, ON A1A 1A1',[a,b]);
ok(r.status==='MATCHED'&&r.location['Location ID']==='81002','exact Location chosen over near-duplicate ('+r.status+' '+(r.errorCode||'')+')');
ok(ctx.__full(b)==='12 Example Rd, Toronto, ON A1A 1A1, CANADA','postal code not repeated: '+ctx.__full(b));
const split=loc('81003','5 Sample Ave','Toronto','ON','A1A 1A1');
ok(ctx.__full(split)==='5 Sample Ave Toronto ON A1A 1A1','split-field Location unchanged: '+ctx.__full(split));
const r2=ctx.__resolve(cust,'5 Sample Ave, Toronto, ON A1A 1A1',[split]);
ok(r2.status==='MATCHED'&&r2.evidence[0]==='CUSTOMER_LOCATION_EXACT','split-field exact match still works');
const r3=ctx.__resolve(cust,'12 Example Rd, Toronto, ON',[a,b]);
ok(r3.status==='REVIEW','no postal on Calendar: still ambiguous, no guess ('+r3.errorCode+')');
process.exit(fails?1:0);
