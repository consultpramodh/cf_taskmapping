// Standalone Node check of the Service appointment confirmation flow (stubs Google services).
// Run: node tests/service-appointment-confirmation.test.js
const fs=require('fs'),vm=require('vm');
const dir=require('path').join(__dirname,'../apps-script/');
const props={};const sent=[];const audits=[];
const tzFmt=(d,tz,f)=>{const o=new Intl.DateTimeFormat('en-US',{timeZone:tz,weekday:'long',year:'numeric',month:'long',day:'numeric',hour:'numeric',minute:'2-digit',hour12:true,hourCycle:'h12'}).formatToParts(d).reduce((a,p)=>(a[p.type]=p.value,a),{});
 const p2=new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).formatToParts(d).reduce((a,p)=>(a[p.type]=p.value,a),{});
 if(f==='EEEE, MMMM d, yyyy')return `${o.weekday}, ${o.month} ${o.day}, ${o.year}`;
 if(f==='h:mm a')return `${o.hour}:${o.minute} ${o.dayPeriod}`;
 if(f==='yyyy-MM-dd')return `${p2.year}-${p2.month}-${p2.day}`;
 return `${p2.year}-${p2.month}-${p2.day}T${p2.hour}:${p2.minute}:${p2.second}-05:00`;};
const ctx={console,Logger:{log:()=>{}},
 Utilities:{formatDate:tzFmt,computeDigest:()=>[1,2,3],DigestAlgorithm:{SHA_256:1},Charset:{UTF_8:1}},
 PropertiesService:{getScriptProperties:()=>({getProperty:k=>props[k]||null,setProperty:(k,v)=>{props[k]=v}})},
 MailApp:{getRemainingDailyQuota:()=>100,sendEmail:m=>sent.push(m)},
};
vm.createContext(ctx);
for(const f of ['00_Configuration.gs','10_Shared_Core.gs','60_Service.gs'])vm.runInContext(fs.readFileSync(dir+f,'utf8'),ctx,{filename:f});
// stubs over real helpers
const order={Id:30123,OrderNumber:'54321',Status:{Id:25,Name:'In Progress'},Customer:{Id:777,Name:'Jane Doe'},Contact:{Id:888},
 ShipToLocation:{Id:5,Address:{Address1:'29 Hilling Dr',City:'Ajax',State:{Abbreviation:'ON'},PostalCode:'L1S 4Z7'}}};
vm.runInContext(`
 tmv3_hash_=function(v){return String(v).length+'_'+String(v).split('').reduce((a,c)=>(a*31+c.charCodeAt(0))|0,0)};
 tmv3_audit_=function(){__audits.push([].slice.call(arguments))};
 tmv3_sheet_=function(){return {getDataRange:()=>({getValues:()=>[['Order ID','Order Number','Customer ID','Location ID','Contact ID','Status','Name','Order Type','URL','Fingerprint'],[30123,'54321',777,'','','','','WORK_ORDER','','']]})}};
 tmv3_fetchJson_=function(url){return JSON.parse(JSON.stringify(__order))};
 tmv3_getContactById_=function(){return {Name:'Jane Doe',Email:'Jane@Example.com',__ownershipVerified:true}};
 tmv3_calendarEvent_=function(v,cfg,cal,ev){return ev.rec};
`,Object.assign(ctx,{__audits:audits,__order:order}));
const start=new Date(Date.now()+3*86400000);start.setUTCHours(14,0,0,0);const end=new Date(start.getTime()+2*3600000);
const rec={eventId:'ev1@google.com',title:'SO#54321 Jane Doe',start,end,isAllDay:false,existingOrderId:'30123',location:'cal loc'};
ctx.CalendarApp={getCalendarById:id=>id.indexOf('a7v0')>=0?{getEvents:()=>[{rec}]}:{getEvents:()=>[]}};
const assert=require('assert');
let p=ctx.tmv3_previewServiceAppointmentConfirmations();
assert.equal(p.items[0].status,'WOULD_SEND');assert.equal(sent.length,0);assert.equal(Object.keys(props).length,0);
console.log('PREVIEW',JSON.stringify(p.items[0]));
let r=ctx.tmv3_serviceAppointmentConfirmationCheck();assert.equal(r.status,'CONFIRMATIONS_GATED');
// enable via a non-frozen copy
vm.runInContext(`TMV3_TEST_OPS=Object.assign({},TMV3.OPERATIONS,{serviceAppointmentEmailsEnabled:true});`,ctx);
vm.runInContext(`var __T=Object.assign({},TMV3,{OPERATIONS:TMV3_TEST_OPS});`,ctx);
// rebind TMV3 in the service file by re-evaluating it with a shadowed const isn't possible; instead patch via Function scope:
const svc=fs.readFileSync(dir+'60_Service.gs','utf8').replace(/const TMV3_SERVICE_CONFIRMATION_\w+ =/g,m=>m.replace('const','var'));
vm.runInContext('(function(TMV3){'+svc+';this.__send=tmv3_serviceAppointmentConfirmationCheck;}).call(this,__T)',ctx);
r=ctx.__send();assert.equal(r.sent,1,JSON.stringify(r));
console.log('SENT to',sent[0].to,'|',sent[0].subject);console.log(sent[0].body);
r=ctx.__send();assert.equal(r.sent,0);assert.equal(r.already,1);
rec.start=new Date(start.getTime()+86400000);rec.end=new Date(end.getTime()+86400000);
r=ctx.__send();assert.equal(r.sent,0);assert.ok(audits.some(a=>a[3]==='APPOINTMENT_CONFIRMATION_RESCHEDULED'));
// holds
const rec2=Object.assign({},rec,{eventId:'ev2'});ctx.CalendarApp={getCalendarById:()=>({getEvents:()=>[{rec:rec2}]})};
order.Status={Id:22,Name:'Approved'};r=ctx.__send();assert.equal(r.items[0].status,'NOT_IN_PROGRESS');
order.Status={Id:25,Name:'In Progress'};delete order.ShipToLocation;r=ctx.__send();assert.equal(r.items.filter(i=>i.status==='SENT')[0].address,'cal loc');
assert.throws(()=>ctx.tmv3_serviceConfirmationEmail_({customerName:'<b>x',dateText:'d',windowText:'w',address:''}));
const h=ctx.tmv3_serviceConfirmationEmail_({customerName:'<b>x',dateText:'d',windowText:'w',address:'a'}).htmlBody;assert.ok(h.includes('&lt;b&gt;x'));
console.log('ALL PASS');
