// Pre-Inspection: auto-share order check, repeating events, deleted pending events, one web app
// entry point, one failure alert per day. Fictional data; every Google and Striven call is stubbed.
const fs=require('fs'),vm=require('vm'),path=require('path'),crypto=require('crypto');
const dir=process.argv[2]||path.join(__dirname,'..','..','apps-script');
const files=fs.readdirSync(dir).filter(f=>f.endsWith('.gs')).sort();
const source=files.map(f=>fs.readFileSync(path.join(dir,f),'utf8')).join('\n;\n');
let fails=0;const ok=(c,m)=>{console.log((c?'PASS ':'FAIL ')+m);if(!c)fails++;};
const check=(name,fn)=>{try{fn();}catch(e){ok(false,name+' threw '+(e&&e.message));}};
const DAY=864e5,at=n=>{const d=new Date(Date.now()+n*DAY);d.setUTCHours(16,0,0,0);return d;};

function load(){
  const props={},cache={},mail=[],patches=[],cals={};
  const lock=()=>({tryLock:()=>true,releaseLock(){}});
  const parts=(d,tz)=>{const p={};new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(d)).forEach(x=>p[x.type]=x.value);return p;};
  const ctx={props,cache,mail,patches,cals,remote:{},console:{log(){},error(){}},Logger:{log(){}},
    PropertiesService:{getScriptProperties:()=>({getProperty:k=>k in props?props[k]:null,setProperty:(k,v)=>{props[k]=String(v);},deleteProperty:k=>{delete props[k];}})},
    CacheService:{getScriptCache:()=>({get:k=>k in cache?cache[k]:null,put:(k,v)=>{cache[k]=String(v);},remove:k=>{delete cache[k];}})},
    LockService:{getScriptLock:lock,getDocumentLock:lock},Session:{getActiveUser:()=>({getEmail:()=>''})},
    Utilities:{sleep(){},getUuid:()=>'u',Charset:{UTF_8:1},DigestAlgorithm:{SHA_256:1},
      formatDate:(d,tz,f)=>{const p=parts(d,tz);return f.replace('yyyy',p.year).replace('MM',p.month).replace('dd',p.day).replace('HH',p.hour).replace('mm',p.minute).replace('ss',p.second);},
      computeDigest:(a,s)=>[...crypto.createHash('sha256').update(String(s)).digest()].map(b=>b>127?b-256:b),
      computeHmacSha256Signature:(s,k)=>[...crypto.createHmac('sha256',k).update(s).digest()],base64EncodeWebSafe:b=>Buffer.from(b).toString('base64url')},
    MailApp:{getRemainingDailyQuota:()=>50,sendEmail:m=>mail.push(m)},
    ScriptApp:{getOAuthToken:()=>'t',getProjectTriggers:()=>[]},SpreadsheetApp:{openById(){throw Error('NO_SHEET');}},
    HtmlService:{createHtmlOutput:h=>({html:h,setTitle(){return this;},addMetaTag(){return this;}})},
    CalendarApp:{getCalendarById:id=>({getEvents:()=>cals[id]||[],getEventById:()=>null,getName:()=>id})},
    UrlFetchApp:{fetch:(u,o)=>{let body=ctx.remote;
      if(o.method==='patch'){body=JSON.parse(o.payload);patches.push(body.attendees);}
      return {getResponseCode:()=>200,getContentText:()=>JSON.stringify(body)};}}};
  vm.createContext(ctx);vm.runInContext(source,ctx,{filename:'all.gs'});
  ctx.run=s=>vm.runInContext(s,ctx);
  ctx.run('var AUD=[];tmv3_audit_=function(){AUD.push([].slice.call(arguments));};tmv3_rows_=function(){return [];};tmv3_employeeDirectory_=function(){return [];};');
  ctx.primary=ctx.run('TMV3.VERTICALS.PreInspection.primaryCalendarId');
  ctx.stephen=ctx.run('TMV3.VERTICALS.PreInspection.secondaryCalendarIds[0]');
  return ctx;
}
const event=(id,start,o={})=>({getId:()=>id,getTitle:()=>o.title||'90001 - Sample Customer - (416) 555-0100',getDescription:()=>o.desc||'',
  getLocation:()=>'10 Example St, Toronto, ON',getStartTime:()=>start,getEndTime:()=>new Date(+start+36e5),isAllDayEvent:()=>false,
  getCreators:()=>['adam@classicfireplace.ca'],getGuestList:()=>[],getDateCreated:()=>new Date(Date.now()-5*DAY),getLastUpdated:()=>new Date(0),
  getOriginalCalendarId:()=>'x',getMyStatus:()=>null,getVisibility:()=>null,getTag:()=>null,isRecurringEvent:()=>false});

// --- Auto-share needs a completed live order check -------------------------------------------
function share(mode,count,prepare){
  const c=load();c.MODE=mode;c.remote={attendees:[]};
  c.cals[c.stephen]=Array.from({length:count||1},(_,i)=>event('job'+i+'@google.com',at(2),{title:'90001 - Sample Customer - (416) 555-0100 SO# 500001',desc:'gas fireplace'}));
  c.run(`tmv3_step4IdentityIndex_=function(){return {};};
    tmv3_step4ResolveCustomerFromCalendarEvidence_=function(){return {customer:MODE==='unknownCustomer'?null:{'Customer ID':5}};};
    tmv3_preInspectionCustomerLocationsFresh_=function(){return [{'Location ID':9,'Customer ID':5}];};tmv3_addressStrongMatch_=function(){return true;};
    tmv3_fetchJson_=function(u){if(MODE==='500')throw Error('Striven request failed HTTP 500');if(/search/.test(u))return {TotalCount:1,Data:[{Id:7,Number:'500001'}]};
      var s={approved:{Id:22,Name:'Approved'},inProgress:{Id:25,Name:'In Progress'},quoted:{Id:19,Name:'Quoted'}}[MODE];
      return {Id:7,OrderNumber:'500001',Customer:{Id:5},ShipToLocation:{Id:9},Status:s};};`);
  if(prepare)prepare(c);
  return {c,r:c.run('tmv3_piAutoShareProvenOffShared_()')};
}
check('auto-share',()=>{
  ok(share('quoted').r.shared===1,'auto-share: Quoted order is still shared');
  ok(share('unknownCustomer').r.shared===1,'auto-share: customer not in Striven yet is still shared');
  ok(share('approved').r.shared===0,'auto-share: Approved order is not shared');
  ok(share('inProgress').r.shared===0,'auto-share: In Progress order is not shared');
  const down=share('500');
  ok(down.r.shared===0&&(down.r.held||[]).length===1,'auto-share: failed Striven check holds the booking');
  const many=share('approved',15);
  ok(many.r.shared===0,'auto-share: bookings past the 12-check limit are not shared ('+many.r.shared+')');
  const next=share('quoted',15);
  ok(next.r.shared===12&&(next.r.held||[]).length===3,'auto-share: past the limit waits ('+next.r.shared+' shared)');
  ok(next.c.run('tmv3_piAutoShareProvenOffShared_().candidates')===15&&next.c.run('tmv3_piAutoShareProvenOffShared_().held.length')===0,
    'auto-share: saved answers do not use up the limit, so the rest get checked next time');
  const yes=share('500',1,c=>c.run("tmv3_piVisitConfirmation_=function(){return {answer:'YES',by:'a'};}"));
  ok(yes.r.shared===1,'auto-share: a booker YES still shares');
});
check('guests',()=>{
  const g=share('quoted',1,c=>{c.remote={attendees:[{email:'guest@example.com',displayName:'Guest',comment:'side door',additionalGuests:1,responseStatus:'accepted'}]};}).c.patches[0];
  ok(g[0].comment==='side door'&&g[0].additionalGuests===1&&g[0].displayName==='Guest'&&g.length===2,'auto-share: guest comment, name and extra guests kept');
  const s=share('quoted',1,c=>{c.remote={attendees:[],recurrence:['RRULE:FREQ=WEEKLY']};});
  ok(s.r.shared===0&&s.c.patches.length===0,'auto-share: a repeating series is not shared');
});

// --- A repeating event must not stop the run -------------------------------------------------
check('repeating',()=>{
  const c=load();c.cals[c.primary]=[event('one@google.com',at(1)),event('rep@google.com',at(2)),event('rep@google.com',at(9)),event('two@google.com',at(3))];
  c.skipped=[];
  const ids=c.run('tmv3_preInspectionIntakeRecords_({skipped:skipped}).map(function(r){return r.eventId;}).join()');
  ok(ids==='one@google.com,two@google.com','repeating event: the other events are still read ('+ids+')');
  ok(c.skipped.length===1&&c.skipped[0].eventId==='rep@google.com','repeating event: reported once');
  c.run(`var done=[];tmv3_slotSourceRefresh_=function(){};tmv3_strivenApiBudgetStatus_=function(){return {remaining:999};};tmv3_operationWritesEnabled_=function(){return true;};
    tmv3_preInspectionSendMissingDetails_=function(){return {sent:0};};tmv3_piProcessCycleEvent_=function(c,r,o){done.push(r.eventId);return 'PUSH';};`);
  c.props.TMV3_PI_PENDING_EVENTS=JSON.stringify(['rep@google.com']);
  const r=c.run("tmv3_preInspectionAutomationCycle_({force:true,sweepStart:true})");
  ok(c.run('done.join()')==='one@google.com,two@google.com','repeating event: cycle processes the others ('+c.run('done.join()')+')');
  ok(r.status==='ATTENTION'&&c.mail.length===1&&/repeating/i.test(c.mail[0].body),'repeating event: operator told once, in plain English');
  ok(JSON.parse(c.props.TMV3_PI_PENDING_EVENTS).length===0,'repeating event: not re-queued through the pending list');
});

check('operator view',()=>{
  const c=load();c.cals[c.primary]=[event('rep@google.com',at(2)),event('rep@google.com',at(9))];
  c.run(`var rowsOut=null,drop=false;['tmv3_step3AnchorIndex_','tmv3_step4IdentityIndex_','tmv3_step5TaskIndex_'].forEach(function(n){this[n]=function(){return {};};},this);
    ['tmv3_step3BusinessAnchorRecords_','tmv3_step4IdentityRecords_','tmv3_step5TaskRecords_','tmv3_step6DecisionRecords_'].forEach(function(n){this[n]=function(r){return r;};},this);
    tmv3_sheet_=function(){return {getLastRow:function(){return 1;}};};tmv3_step1FormatOperatorView_=function(){};tmv3_step6OperatorRow_=function(r){return {'Event ID':r.eventId};};
    tmv3_replaceRows_=function(s,h,r){rowsOut=r;};tmv3_rows_=function(){return drop?rowsOut.slice(1):rowsOut;};`);
  ok(c.run('tmv3_preInspectionRefreshOperatorView_().events')===2,'operator view: both occurrences listed, no error');
  let msg='';try{c.run('drop=true;tmv3_preInspectionRefreshOperatorView_()');}catch(e){msg=e.message;}
  ok(/READBACK_MISMATCH/.test(msg),'operator view: a missing row is still caught');
});

// --- Deleted events leave the pending list ---------------------------------------------------
check('pending',()=>{
  const c=load();c.cy={now:Date.now(),pending:['gone@google.com']};
  c.run('tmv3_piRecoverPendingEvents_(cy,[]);tmv3_piRecoverPendingEvents_(cy,[]);');
  ok(c.cy.pending.length===0&&c.run('AUD.length')===1,'deleted event: dropped with one audit row');
  c.cy={now:Date.now(),pending:['later@google.com']};
  c.run("tmv3_preInspectionRecoveryRecord_=function(){throw Error('Service invoked too many times');};tmv3_piRecoverPendingEvents_(cy,[]);");
  ok(c.cy.pending.length===1,'other read errors: event stays pending');
});

// --- One web app entry point -----------------------------------------------------------------
check('doGet',()=>{
  ok((source.match(/^function doGet\(/gm)||[]).length===1,'web app: exactly one doGet in the project');
  const c=load();
  const page=c.run("doGet({parameter:{pi:'confirm',e:'a@google.com',a:'NO',s:tmv3_piConfirmSig_('a@google.com','NO',false)}})").html;
  ok(/Recorded: NO/.test(page)&&c.run("(tmv3_piVisitConfirmation_('a@google.com')||{}).answer")==='NO','web app: a Pre-Inspection answer is recorded');
  c.run("doGet({parameter:{pi:'confirm',e:'b@google.com',a:'NO',s:'forged'}})");
  ok(c.run("tmv3_piVisitConfirmation_('b@google.com')")===null,'web app: a forged link records nothing');
  c.run("tmv3_serviceResponsePage_=function(){return 'SERVICE';}");
  ok(c.run("doGet({parameter:{sn:'x'}})")==='SERVICE','web app: Service links still open the Service page');
  ok(/running/.test(c.run("doGet({parameter:{ping:'1'}})").html),'web app: ping still answers');
});

// --- One failure alert per event and error per day -------------------------------------------
check('alerts',()=>{
  const c=load();c.run('tmv3_piAlertEvent_=function(){return null;}');
  const send=(e,x)=>c.run(`tmv3_preInspectionFailureAlert_('${e}','${x}').status`);
  send('a@google.com','X');Object.keys(c.cache).forEach(k=>delete c.cache[k]);
  ok(send('a@google.com','X')==='ALREADY_ALERTED'&&c.mail.length===1,'alerts: no repeat the same day after the cache expires');
  send('a@google.com','Y');send('b@google.com','X');
  ok(c.mail.length===3,'alerts: a different error or event still alerts');
  const key=Object.keys(c.props).find(k=>/ALERT/.test(k));
  if(key){const s=JSON.parse(c.props[key]);s.day='2020-01-01';c.props[key]=JSON.stringify(s);}
  send('a@google.com','X');
  ok(!!key&&c.mail.length===4&&Object.keys(JSON.parse(c.props[key]).sent).length===1,'alerts: next day alerts again and old entries are cleared');
});
process.exit(fails?1:0);
