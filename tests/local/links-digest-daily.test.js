// The missing-links digest: every day, when the 08:00 slot run finishes, with a 13:00/17:00 fallback.
const fs=require('fs'),vm=require('vm'),path=require('path');
const dir=process.argv[2]||path.join(__dirname,'..','..','apps-script');
const stub=new Proxy(function(){},{get:(t,k)=>k===Symbol.toPrimitive?()=>'':stub,apply:()=>stub});
let now,store,sent,mailFails,rows,unreadable;
class FakeDate extends Date{constructor(...a){super(...(a.length?a:[now]));}static now(){return now;}}
const props={getProperty:k=>k in store?store[k]:null,setProperty:(k,v)=>{store[k]=String(v);},deleteProperty:k=>{delete store[k];}};
const parts=(d,f)=>{const o={timeZone:'America/Toronto'};
  if(f==='H')return String(Number(d.toLocaleString('en-US',{...o,hour:'2-digit',hourCycle:'h23'})));
  if(f==='yyyy-MM-dd')return d.toLocaleDateString('en-CA',o);return d.toISOString();};
const ctx={console,Date:FakeDate,Logger:stub,CacheService:stub,UrlFetchApp:stub,Session:stub,HtmlService:stub,DriveApp:stub,GmailApp:stub,
  Calendar:stub,SpreadsheetApp:stub,CalendarApp:stub,PropertiesService:{getScriptProperties:()=>props},
  Utilities:new Proxy({formatDate:(d,z,f)=>parts(d,f)},{get:(t,k)=>t[k]||stub}),
  ScriptApp:new Proxy({getProjectTriggers:()=>[]},{get:(t,k)=>t[k]||stub}),
  LockService:{getDocumentLock:()=>null,getScriptLock:()=>stub},
  MailApp:{sendEmail:m=>{if(mailFails)throw Error('mail down');sent.push(m);}}};
vm.createContext(ctx);
vm.runInContext(fs.readdirSync(dir).filter(f=>f.endsWith('.gs')).sort().map(f=>fs.readFileSync(path.join(dir,f),'utf8')).join('\n;\n')+
  ';tmv3_audit_=function(){};tmv3_refreshAutomationSheets=function(){return {};};tmv3_missingLinksScan_=function(){return __scan();};'+
  'this.chain=tmv3_slotChainRunCurrent_;this.refresh=tmv3_scheduledSheetRefresh;',Object.assign(ctx,{__scan:()=>({rows,unreadable})}),{filename:'all.gs'});
let fails=0;const ok=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m);if(!c)fails++;};
const reset=iso=>{now=Date.parse(iso);store={};sent=[];mailFails=false;unreadable=[];
  rows=[{vertical:'Service',calendar:'Tech',title:'Sample',start:new Date(now),location:'',url:'https://example.com'}];};
const finish=slot=>ctx.chain({slot,day:'d',order:[],index:0,steps:[]});
reset('2026-12-23T14:00:00Z');finish('08:00');
ok(sent.length===1&&/^\[ALL WORKFLOWS\] 1 event\(s\) missing Striven links \| SERVICE 1$/.test(sent[0].subject),'sent when the 08:00 run finishes');
now=Date.parse('2026-12-23T18:06:00Z');ctx.refresh();ok(sent.length===1,'13:00 does not send a second one');
now=Date.parse('2026-12-24T14:00:00Z');finish('08:00');ok(sent.length===2,'sent again the next day');
reset('2026-12-26T14:00:00Z');finish('08:00');ok(sent.length===1,'sent on Saturday');
reset('2026-12-27T14:00:00Z');finish('08:00');ok(sent.length===1,'sent on Sunday');
reset('2026-12-23T19:00:00Z');finish('13:00');ok(sent.length===0,'a 13:00 chain does not trigger it');
reset('2026-12-23T13:06:00Z');ctx.refresh();ok(sent.length===0,'08:00 sheet refresh does not send before the run finishes');
reset('2026-12-23T18:06:00Z');ctx.refresh();ok(sent.length===1,'13:00 fallback sends when the morning run never finished');
reset('2026-12-23T14:00:00Z');mailFails=true;const r=finish('08:00');mailFails=false;
ok(r.status==='SLOT_CHAIN_COMPLETE'&&sent.length===0,'a failed send does not break the run');
now=Date.parse('2026-12-23T18:06:00Z');ctx.refresh();ok(sent.length===1,'a failed morning send is retried at 13:00');
reset('2026-12-23T14:00:00Z');rows=[];finish('08:00');
ok(sent.length===1&&/0 event\(s\).*ALL LINKED/.test(sent[0].subject)&&/Every upcoming/.test(sent[0].body),'sent with an all-linked note when nothing is missing');
reset('2026-12-23T14:00:00Z');rows=[];unreadable=['Service: Tech'];finish('08:00');
ok(/CHECK INCOMPLETE/.test(sent[0].subject)&&/Could not read: Service: Tech/.test(sent[0].body),'an unreadable calendar is not reported as all linked');
ok(sent.every(m=>m.to==='pramodh@classicfireplace.ca'&&!m.cc&&!m.bcc),'operator is the only recipient');
process.exit(fails?1:0);
