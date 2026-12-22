// The missing-links digest must skip bookings the automation itself ignores (TBC, cancelled, hold).
const fs=require('fs'),vm=require('vm'),path=require('path');
const dir=process.argv[2]||path.join(__dirname,"..","..","apps-script");
const stub=new Proxy(function(){},{get:(t,k)=>k===Symbol.toPrimitive?()=>'' : stub,apply:()=>stub});
const ev=(title,loc,desc)=>({isAllDayEvent:()=>false,getDescription:()=>desc||'',getTitle:()=>title,getLocation:()=>loc||'',
  getStartTime:()=>new Date(2030,0,2,10),getId:()=>'x'+title.length+'@google.com'});
const events=[ev('(TBC) Sample - Tech 10-11','12 Example St, Toronto'),ev('Sample - Tech 11-1','12 Example St, Toronto'),
  ev('Cancelled Sample - Tech','12 Example St, Toronto'),ev('Linked Sample','12 Example St, Toronto','TaskID=123')];
const ctx={console,Logger:stub,PropertiesService:stub,CacheService:stub,UrlFetchApp:stub,Utilities:stub,ScriptApp:stub,MailApp:stub,
  LockService:stub,Session:stub,HtmlService:stub,DriveApp:stub,GmailApp:stub,Calendar:stub,SpreadsheetApp:stub,
  CalendarApp:{getCalendarById:()=>({getEvents:()=>events})}};
vm.createContext(ctx);
vm.runInContext(fs.readdirSync(dir).filter(f=>f.endsWith('.gs')).sort().map(f=>fs.readFileSync(path.join(dir,f),'utf8')).join('\n;\n')+
  ';tmv3_verticalCalendars_=function(){return [{calendarId:"c",calendarName:"Tech"}];};this.__scan=tmv3_missingLinksScan_;',ctx,{filename:'all.gs'});
const rows=ctx.__scan().rows;let fails=0;const ok=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m);if(!c)fails++;};
const svc=rows.filter(r=>r.vertical==='Service').map(r=>r.title);
ok(svc.length===1&&svc[0]==='Sample - Tech 11-1','Service: only the confirmed, unlinked booking is listed ('+JSON.stringify(svc)+')');
const pi=rows.filter(r=>r.vertical==='PreInspection').map(r=>r.title);
ok(pi.indexOf('(TBC) Sample - Tech 10-11')>=0,'Pre-Inspection: unchanged (automation does not skip TBC there)');
process.exit(fails?1:0);
