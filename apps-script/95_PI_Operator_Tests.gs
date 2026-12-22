// Google Apps Script — PreInspection operator tools. Keep ONLY ONE copy of this file in the project.
// Never edit 00_Configuration or 30_PreInspection to test. Run from the editor (no arguments):
//
//   piTest_EndToEndCheck()            READ-ONLY: checks the whole live setup, PASS / WARN / FAIL per item
//   piTest_TriggerAudit()             READ-ONLY: installed triggers vs schedule + did each slot run (last 3 days)
//   piTest_SimulateSlot()             READ-ONLY: emulates the 08:00/13:00/17:00 trigger for all events
//   piTest_PreviewNotices()           READ-ONLY: who would get a missing-details email now
//   piTest_SendTestEmails()           sends next-slot missing-details emails to Pramodh only, TEST subject
//   piTest_SendQuestionTest()         missing-details email with YES/NO buttons, to Pramodh only, TEST subject
//   piTest_ConfirmationAnswers()      READ-ONLY: recorded YES/NO answers
//   piTest_LastState()                READ-ONLY: last run result and pending queue
//   piTest_PropertyInventory()        READ-ONLY: Script Properties as KEEP / JUNK / OTHER
//   piTest_WRITE_CleanupProperties()  deletes JUNK properties only
//   piTest_CheckEvent()               READ-ONLY: why one event (settings.eventId) has or lacks Task links
//   piTest_WRITE_FixEvent()           WRITES: reconciles that one event now (same safety checks as the slots)
//   piTest_PreviewInstallNotices()    READ-ONLY: Install events that would get the Install notice, and why
//   piTest_SendInstallNoticeTest()    sends those Install notices to Pramodh only, TEST subject
//   piTest_PreviewMissingLinks()      READ-ONLY: events in all 4 workflows with no Striven Task link
//   piTest_SendMissingLinksNow()      sends that list to Pramodh now (same email as the daily 13:00 one)
//   piTest_WRITE_CreateSpecialInstallTasks()  one Installation Task per special-project event (preview unless write:true)
//   piTest_AuditPreinspects120()      READ-ONLY: 120 days of CF Preinspects vs Striven (links, date/time, customer #, address)
//   piTest_WRITE_FixAudit120()        fixes Task dates/times + plain-text Task links (preview unless write:true)
//   piTest_HeldRecords()              READ-ONLY: unfinished writes + duplicate-Task guards, checked in Striven
//   piTest_WRITE_ClearResolvedHeld()  deletes held records that are past or proven resolved in Striven

// Settings live inside a function (no top-level variables), so this file can never
// clash with another file's declarations.
function piTest_settings_() {
  return {
    simulate: {
      slot: '13:00',      // label only; all three slots run the same code
      fromStart: true     // true: evaluate every event; false: continue the real saved sweep position
    },
    emailTo: 'pramodh@classicfireplace.ca',  // test emails go ONLY here
    // One event for piTest_CheckEvent / piTest_WRITE_FixEvent (Calendar event ID, with or without @google.com).
    eventId: '1c5o71kgartm6q3j1ooj43d12d@google.com'   // 63267 James & Nadia Nickelo, Nov 13
  };
}

/** READ-ONLY emulation of a scheduled slot. Nothing is written to Striven, Calendar,
 * email, the audit log or cache sheets; PreInspection Script Properties are restored. */
function piTest_SimulateSlot() {
  const cfg = piTest_settings_().simulate || {};
  const props = PropertiesService.getScriptProperties();
  const isPiKey = function(k) { return /^TMV3_(?:PI_|PREINSPECTION_)/.test(k); };
  const before = props.getProperties();
  const titles = {};
  const would = {executions:[],emails:[],emailRecords:[],alerts:[],audit:0,cacheWrites:0};
  const names = ['tmv3_executeFreshStep7Selection_','tmv3_piSendMissingDetailsAfterRelease_','tmv3_preInspectionFailureAlert_',
    'tmv3_audit_','tmv3_upsertTaskCacheRow_','tmv3_preInspectionOptionalOrderLocationEvidence_','tmv3_piCalendarReviewRefresh_',
    'tmv3_preInspectionRefreshOperatorView_','tmv3_refreshAutomationSheetsAfter_'];
  const saved = {gate:TMV3_PI_CLEANED_RELEASE_APPROVED};
  names.forEach(function(n) { saved[n] = globalThis[n]; });
  let result = null, error = '';
  try {
    TMV3_PI_CLEANED_RELEASE_APPROVED = true;
    if (cfg.fromStart !== false) { props.deleteProperty('TMV3_PI_SWEEP_STATE'); props.deleteProperty('TMV3_PI_CURSOR'); }
    tmv3_executeFreshStep7Selection_ = function(selection) {
      const c = selection && selection.contract || {};
      would.executions.push({eventId:c.eventId,plan:c.plan,actions:c.actions,taskId:c.taskId || ''});
      return {status:'SIMULATED_NO_CHANGE'};
    };
    tmv3_piSendMissingDetailsAfterRelease_ = function(record) {
      const row = piTest_noticeRow_(record);
      if (row.missing.length && !would.emails.some(function(e) { return e.title === row.title && e.start === row.start; })) {
        would.emails.push(row);
        would.emailRecords.push(record);
      }
      return {status:'SIMULATED_NOT_SENT',sent:0};
    };
    tmv3_preInspectionFailureAlert_ = function(eventId, err) { would.alerts.push({eventId:eventId,error:String(err).slice(0, 200)}); return {status:'SIMULATED'}; };
    tmv3_audit_ = function() { would.audit++; };
    tmv3_upsertTaskCacheRow_ = function() { would.cacheWrites++; };
    tmv3_preInspectionOptionalOrderLocationEvidence_ = function() { return {status:'SIMULATED_SKIPPED_CACHE_REPAIR'}; };
    tmv3_piCalendarReviewRefresh_ = function() { return {status:'PI_REVIEW_UNCHANGED',simulated:true}; };
    tmv3_preInspectionRefreshOperatorView_ = function() { return {status:'PI_OPERATOR_VIEW_REFRESHED',simulated:true}; };
    tmv3_refreshAutomationSheetsAfter_ = function() { return {status:'SIMULATED_SKIPPED'}; };
    try { tmv3_preInspectionIntakeRecords_().forEach(function(r) { titles[r.eventId] = r.title + ' | ' + r.start; }); } catch (e) {}
    result = tmv3_runPreInspectionDailySlot_(cfg.slot || 'SIM');
  } catch (e) {
    error = String(e && e.message || e);
  } finally {
    TMV3_PI_CLEANED_RELEASE_APPROVED = saved.gate;
    names.forEach(function(n) { globalThis[n] = saved[n]; });
    const after = props.getProperties();
    Object.keys(after).forEach(function(k) { if (isPiKey(k) && !(k in before)) props.deleteProperty(k); });
    Object.keys(before).forEach(function(k) { if (isPiKey(k) && after[k] !== before[k]) props.setProperty(k, before[k]); });
  }
  const perEvent = (result && result.results || []).map(function(one) {
    const exec = would.executions.filter(function(x) { return x.eventId === one.eventId; })[0];
    return {event:titles[one.eventId] || one.eventId,eventId:one.eventId,
      outcome:exec ? ((exec.actions || []).some(function(a) { return a !== 'VERIFY_CALENDAR_LINKS'; }) ? 'WOULD_WRITE' : 'LINK_CHECK_ONLY') :
        one.error ? 'BLOCKED' : one.blocker ? 'NEEDS_REVIEW' : (one.status || one.plan || one.intake || ''),
      plan:one.plan || '',actions:exec ? exec.actions : [],taskId:one.taskId || '',blocker:one.blocker || '',
      guard:one.error || '',recreate:one.recreateAuthorized || '',orderCheck:one.orderStatusBeforeCreate && one.orderStatusBeforeCreate.status || ''};
  });
  const out = {status:error ? 'SIMULATION_ERROR' : 'SIMULATED_NO_WRITES',error:error,slot:cfg.slot,fromStart:cfg.fromStart !== false,
    slotStatus:result && result.status,sweep:result && result.sweep,batches:result && result.batchStatuses,
    wouldWriteTasks:would.executions.filter(function(x) { return (x.actions || []).some(function(a) { return a !== 'VERIFY_CALENDAR_LINKS'; }); }).length,
    wouldSendEmails:would.emails.filter(function(x) { return x.wouldSendNow; }).length,
    wouldAlert:would.alerts.length,offShared:result && result.offShared && {checked:result.offShared.checked,candidates:result.offShared.candidates,
      reviewNoEmail:result.offShared.reviewNoEmail || []},
    events:perEvent,emails:would.emails,emailRecords:would.emailRecords,alerts:would.alerts,propertiesRestored:true};
  Logger.log('PI_SIM_SUMMARY=' + JSON.stringify({status:out.status,slotStatus:out.slotStatus,events:perEvent.length,
    wouldWriteTasks:out.wouldWriteTasks,wouldSendEmails:out.wouldSendEmails,wouldAlert:out.wouldAlert,sweep:out.sweep,error:error}));
  perEvent.forEach(function(e) { Logger.log('PI_SIM_EVENT=' + JSON.stringify(e)); });
  would.emails.forEach(function(e) { Logger.log('PI_SIM_EMAIL=' + JSON.stringify(e)); });
  if (would.alerts.length) Logger.log('PI_SIM_ALERTS=' + JSON.stringify(would.alerts));
  if (out.offShared) Logger.log('PI_SIM_OFF_SHARED=' + JSON.stringify(out.offShared));
  return out;
}

/** Email preview row shared by the notice preview and the slot simulation. */
function piTest_noticeRow_(record) {
  const a = tmv3_preInspectionMissingDetailAssessment_(record);
  let state = null;
  const raw = PropertiesService.getScriptProperties().getProperty('TMV3_PI_NOTIFICATION_' + tmv3_hash_(record.eventId));
  if (raw && raw !== 'SENT') { try { state = JSON.parse(raw); } catch (e) {} }
  const d = a.shouldNotify ? tmv3_preInspectionNotificationDecision_(record, raw === 'SENT' ? {status:'SENT',lastSentAt:new Date().toISOString()} : state) : {status:'NO_MISSING_DETAILS',send:false};
  const blocked = !a.shouldNotify ? '' : !tmv3_normEmail_(a.creatorEmail) ? 'CREATOR_UNVERIFIED' :
    tmv3_piCreatorEmailExcluded_(a.creatorEmail) ? 'CREATOR_EXCLUDED' : '';
  return {title:record.title,start:record.start,creator:a.creatorEmail,onShared:!record.piOffSharedCandidate,
    missing:a.missing.map(function(m) { return m.message; }),wouldSendNow:!!d.send && !blocked,
    decision:blocked || d.status,eligibleAt:d.eligibleAt || ''};
}

function piTest_LastState() {
  const props = PropertiesService.getScriptProperties();
  const out = {lastResult:piTest_json_(tmv3_piEphemeral_().get('TMV3_PI_LAST_RESULT') || props.getProperty('TMV3_PI_LAST_RESULT')),
    pending:piTest_json_(props.getProperty('TMV3_PI_PENDING_EVENTS')),
    releaseGateInCode:TMV3_PI_CLEANED_RELEASE_APPROVED};
  Logger.log('PI_TEST_LAST_STATE=' + JSON.stringify(out));
  return out;
}

function piTest_norm_(id) { return String(id || '').trim().toLowerCase().replace(/@google\.com$/, ''); }

function piTest_json_(raw) { try { return raw ? JSON.parse(raw) : null; } catch (e) { return raw; } }

/** READ-ONLY: who would get a missing-details email right now, and why. Sends nothing. */
function piTest_PreviewNotices() {
  const saved = tmv3_piSendMissingDetailsAfterRelease_;
  const rows = [];
  const previewOne = piTest_noticeRow_;
  try {
    tmv3_piSendMissingDetailsAfterRelease_ = function(record) { rows.push(previewOne(record)); return {status:'PREVIEW_ONLY',sent:0}; };
    const off = tmv3_piNotifyOffSharedCandidates_({maxLiveChecks:12});
    tmv3_preInspectionIntakeRecords_().forEach(function(r) {
      if (tmv3_preInspectionMissingDetailAssessment_(r).shouldNotify) rows.push(previewOne(r));
    });
    const out = {status:'PREVIEW_ONLY_NO_EMAILS',offSharedChecked:off.checked,offSharedCandidates:off.candidates,
      skippedLiveCap:off.skippedLiveCap,sourceErrors:off.sourceErrors,reviewNoEmail:off.reviewNoEmail || [],wouldSendNow:rows.filter(function(r) { return r.wouldSendNow; }).length,rows:rows};
    Logger.log('PI_NOTICE_PREVIEW=' + JSON.stringify(out));
    return out;
  } finally { tmv3_piSendMissingDetailsAfterRelease_ = saved; }
}


/**
 * TEST SEND: every missing-details email the next slot would produce, rendered with the
 * approved template and sent ONLY to 'pramodh@classicfireplace.ca' with "TEST " added to the subject.
 * No CC/BCC. Does not touch the real notification state, so live sends are unaffected.
 */
function piTest_SendTestEmails() {
  if (piTest_settings_().emailTo !== 'pramodh@classicfireplace.ca') throw new Error('PI_TEST_RECIPIENT_CHANGED');
  const sim = piTest_SimulateSlot();
  if (sim.status !== 'SIMULATED_NO_WRITES') throw new Error('PI_TEST_SIMULATION_FAILED: ' + sim.error);
  const records = (sim.emailRecords || []).filter(function(r) {
    const a = tmv3_preInspectionMissingDetailAssessment_(r);
    return a.shouldNotify && tmv3_normEmail_(a.creatorEmail) && !tmv3_piCreatorEmailExcluded_(a.creatorEmail);
  });
  if (MailApp.getRemainingDailyQuota() < records.length + 1) throw new Error('PI_TEST_EMAIL_QUOTA_LOW');
  const sent = [];
  records.forEach(function(record) {
    let email = tmv3_preInspectionMissingDetailEmailPreview_(Object.assign({}, record, {notificationFollowupNumber:0}));
    if (!email) return;
    email = tmv3_brandNotification_('PreInspection', email);
    const assessment = tmv3_preInspectionMissingDetailAssessment_(record);
    const message = {to:'pramodh@classicfireplace.ca',subject:'TEST ' + email.subject,
      body:'Please update the missing Pre-Inspection details: ' + assessment.missing.map(function(x) { return x.message; }).join('; '),
      htmlBody:email.htmlBody,name:'Classic Fireplace & BBQ Store'};
    if (message.to !== 'pramodh@classicfireplace.ca' || message.cc || message.bcc) throw new Error('PI_TEST_RECIPIENT_GUARD');
    MailApp.sendEmail(message);
    sent.push({subject:message.subject,wouldGoTo:tmv3_piCreatorRecipients_(email.recipient).join(','),wouldCc:email.cc});
  });
  const out = {status:'TEST_EMAILS_SENT',to:'pramodh@classicfireplace.ca',count:sent.length,emails:sent};
  Logger.log('PI_TEST_EMAILS=' + JSON.stringify(out));
  return out;
}

/** TEST: the missing-details email WITH the YES/NO box, for every booking on Stephen's calendar that looks like a
 * pre-inspection but is missing CF Preinspects, to Pramodh only.
 * Clicking a TEST button records a test answer and never changes the appointment's classification. */
function piTest_SendQuestionTest() {
  if (piTest_settings_().emailTo !== 'pramodh@classicfireplace.ca') throw new Error('PI_TEST_RECIPIENT_CHANGED');
  const saved = tmv3_piSendMissingDetailsAfterRelease_;
  let off;
  try {
    tmv3_piSendMissingDetailsAfterRelease_ = function() { return {status:'SUPPRESSED_FOR_QUESTION_TEST',sent:0}; };
    off = tmv3_piNotifyOffSharedCandidates_({maxLiveChecks:12});
  } finally { tmv3_piSendMissingDetailsAfterRelease_ = saved; }
  // Same rule as live: looks like a pre-inspection, CF Preinspects not a guest, not yet answered.
  const sent = (off.candidateRecords || []).filter(function(r) { return !tmv3_piVisitConfirmation_(r.eventId); }).map(function(record) {
    const r = Object.assign({}, record, {piOffSharedCandidate:true, notificationFollowupNumber:0});
    const q = tmv3_brandNotification_('PreInspection', tmv3_piAddVisitQuestion_(tmv3_preInspectionMissingDetailEmailPreview_(r), r, true));
    if (!q.questionAdded) throw new Error('PI_TEST_QUESTION_SECTION_NOT_ADDED');
    const message = {to:'pramodh@classicfireplace.ca',subject:'TEST ' + q.subject,
      body:'Please update the missing Pre-Inspection details.' + (q.bodySuffix || ''),htmlBody:q.htmlBody,name:'Classic Fireplace & BBQ Store'};
    if (message.to !== 'pramodh@classicfireplace.ca' || message.cc || message.bcc) throw new Error('PI_TEST_RECIPIENT_GUARD');
    MailApp.sendEmail(message);
    return {subject:message.subject,wouldGoTo:tmv3_piCreatorRecipients_(q.recipient).join(','),wouldCc:q.cc};
  });
  const out = {status:'TEST_QUESTIONS_SENT',to:'pramodh@classicfireplace.ca',count:sent.length,emails:sent};
  Logger.log('PI_TEST_QUESTIONS=' + JSON.stringify(out));
  return out;
}

/** READ-ONLY: answers recorded from TEST question emails (and any live answers). */
function piTest_ConfirmationAnswers() {
  const props = PropertiesService.getScriptProperties().getProperties();
  const rows = Object.keys(props).filter(function(k) { return /^TMV3_PI_CONFIRM_(?:TEST_)?[0-9a-f]+$/.test(k); })
    .map(function(k) { return Object.assign({kind:k.indexOf('_TEST_') > 0 ? 'TEST' : 'LIVE'}, piTest_json_(props[k])); });
  Logger.log('PI_CONFIRM_ANSWERS=' + JSON.stringify(rows));
  return rows;
}

/** Classify a Script Property key: KEEP (needed state), JUNK (safe to delete) or OTHER (not PreInspection: never touched). */
function piTest_propertyClass_(key, value, todayIso, upcoming) {
  const json = piTest_json_(value);
  // Records tied to one appointment: useful only while that appointment is still ahead.
  // upcoming = hashes of every event from yesterday on (CF Preinspects + Stephen); null = calendars unreadable, keep all.
  const eventKey = /^TMV3_(?:PI_(?:NOTIFICATION|QUESTION|ORIGIN|ASSIGNMENT_OVERRIDE)|INSTALL_NOTICE)_([0-9a-f]{64})$/.exec(key);
  if (eventKey) {
    if (upcoming && !upcoming[eventKey[1]]) return {cls:'JUNK',why:'appointment is in the past'};
    return {cls:'KEEP',why:/NOTIFICATION|QUESTION/.test(key) ? 'stops repeat emails (appointment ahead)' : 'needed for an upcoming appointment'};
  }
  const unfinished = json && ['INTENT','UNCERTAIN','SENDING'].indexOf(json.state) >= 0;
  if (/^TMV3_(?:TASK|LOCATION)_CREATE_GUARD_/.test(key) && json && json.eventId) {
    if (unfinished) return {cls:'KEEP',why:'unfinished write: check Striven for this appointment first'};
    if (upcoming && !upcoming.ids[json.eventId]) return {cls:'JUNK',why:'duplicate-create guard for a past appointment'};
    return {cls:'KEEP',why:'stops a duplicate Task/Location for an upcoming appointment'};
  }
  const vEvent = /^TMV3_VERTICAL_EVENT_([0-9a-f]{64})$/.exec(key);
  if (vEvent) {
    if (unfinished) return {cls:'KEEP',why:'unfinished write: check Striven for this appointment first'};
    if (json && json.state === 'VERIFIED') return {cls:'JUNK',why:'log of a finished write (TM Audit has it)'};
    if (upcoming && !upcoming.byVertical[vEvent[1]]) return {cls:'JUNK',why:'write record for a past appointment'};
    return {cls:'KEEP',why:'write record for an upcoming appointment'};
  }
  if (/^TMV3_VERTICAL_ALERT_/.test(key)) return value === 'SENT' ? {cls:'JUNK',why:'failure-alert "sent today" flag'} : {cls:'KEEP',why:'alert being sent'};
  if (/^TMV3_VERTICAL_(?:LAST|CURSOR)_/.test(key) || key === 'TMV3_STANDARD_SCHEDULE')
    return {cls:'JUNK',why:'old status/cursor no code reads'};
  if (/^TMV3_VERTICAL_RESULT_/.test(key) || /^TMV3_SHEET_REFRESH_LAST_(?:SUCCESS|ERROR)$/.test(key))
    return {cls:'JUNK',why:'status log (now kept in cache; TM Audit has it)'};
  if (key === 'TMV3_STRIVEN_API_BUDGET_EXHAUSTED_DATE' || key === 'TMV3_STRIVEN_API_BUDGET_EXHAUSTED_REASON') {
    const d = String((piTest_json_(props_exhaustedDate_()) || '')).slice(0, 10);
    return d === todayIso ? {cls:'KEEP',why:'Striven daily limit hit today: pauses calls'} : {cls:'JUNK',why:'old "Striven limit reached" note from a past day'};
  }
  if (/^TMV3_SD_ORDER_BACKFILL_20261020_/.test(key))
    return typeof TMV3_SD_ORDER_BACKFILL_RETIRED !== 'undefined' && TMV3_SD_ORDER_BACKFILL_RETIRED === true ?
      {cls:'JUNK',why:'one-time Oct 20 order backfill (retired)'} : {cls:'KEEP',why:'Oct 20 order backfill still running (retire it in 10_Shared_Core first)'};
  const sentOn = /^TMV3_INSTALL_SO_REMINDER_/.test(key) && /^(\d{4}-\d{2}-\d{2})T/.exec(String(value || ''));
  if (sentOn) return sentOn[1] < todayIso ? {cls:'JUNK',why:'"already reminded today" flag from a past day'} : {cls:'KEEP',why:'stops a second reminder today'};
  if (/^TMV3_OWNER_BUDGET_RESET_/.test(key)) return {cls:'JUNK',why:'one-off budget reset note (no code reads it)'};
  if (key === 'TMV3_INSTALL_VIEW_LAST_SUCCESS') return {cls:'JUNK',why:'status note no code reads (now kept in cache)'};
  const junkExact = ['TMV3_PI_LAST_RESULT','TMV3_PI_BUDGET_PAUSE_DATE','TMV3_PI_RETRY_SWEEP_START','TMV3_PI_DISCOVERY',
    'TMV3_PI_LAST_PENDING_RECONCILIATION','TMV3_PI_VERIFY_CURSOR'];
  if (junkExact.indexOf(key) >= 0) return {cls:'JUNK',why:'cache/diagnostic now kept in CacheService or unused'};
  if (/^TMV3_PI_(?:DONE|FAILURE|OFFSHARED_INTENT|INFERRED)_/.test(key)) return {cls:'JUNK',why:'short-lived cache'};
  if (/^TMV3_PI_CONFIRM_TEST_/.test(key)) return {cls:'JUNK',why:'test answer'};
  const dated = /^TMV3_PI_(?:ELIGIBLE|TODAY)_CURSOR_(\d{4}-\d{2}-\d{2})$/.exec(key);
  if (dated) return dated[1] < todayIso ? {cls:'JUNK',why:'cursor for a past day'} : {cls:'KEEP',why:'PreInspection run state'};
  // Finished one-off fixes (Oct 2026). No code reads these keys any more.
  if (/^TMV3_(?:SD_REQUESTED_BY_2026|OPEN_REFRESH_2026|SD_CACHE_REPAIR_PRE_|JIM_[A-Z_]*PATCH_)/.test(key))
    return {cls:'JUNK',why:'finished one-off fix marker (no code reads it)'};
  const range = /^TMV3_VERTICAL_SWEEP_[A-Za-z]+_RANGE_\d{4}-\d{2}-\d{2}_(\d{4}-\d{2}-\d{2})(?:_|$)/.exec(key);
  if (range && range[1] < todayIso) return {cls:'JUNK',why:'repair sweep for a past week'};
  if (/^TMV3_(?:PI_|PREINSPECTION_)/.test(key)) return {cls:'KEEP',why:'PreInspection run state'};
  return {cls:'OTHER',why:'shared V3 / other vertical — not touched'};
}

/** Every appointment from yesterday on, on every workflow calendar (PreInspection incl. Stephen,
 * Install, Delivery, Service technicians). Returns null if any calendar can't be read, so nothing
 * appointment-linked is deleted on a bad read. */
function piTest_upcomingEventHashes_() {
  const from = new Date(); from.setDate(from.getDate() - 1); from.setHours(0, 0, 0, 0);
  const to = new Date(from); to.setDate(to.getDate() + 400);
  const out = {ids:{}, byVertical:{}};
  const verticals = ['PreInspection', 'Install', 'Delivery', 'Service'];
  for (let v = 0; v < verticals.length; v++) {
    const name = verticals[v], cfg = TMV3.VERTICALS[name];
    const ids = tmv3_verticalCalendars_(name, cfg).map(function(c) { return c.calendarId; })
      .concat(name === 'PreInspection' ? (cfg.secondaryCalendarIds || []) : []);
    for (let i = 0; i < ids.length; i++) {
      let cal = null;
      try { cal = CalendarApp.getCalendarById(ids[i]); } catch (e) {}
      if (!cal) return null;
      cal.getEvents(from, to).forEach(function(ev) {
        const id = ev.getId();
        out[tmv3_hash_(id)] = true; out.ids[id] = true;
        verticals.forEach(function(vv) { out.byVertical[tmv3_hash_(vv + '|' + id)] = true; });
      });
    }
  }
  return out;
}

function props_exhaustedDate_() {
  try { return PropertiesService.getScriptProperties().getProperty('TMV3_STRIVEN_API_BUDGET_EXHAUSTED_DATE') || ''; } catch (e) { return ''; }
}

/** Group label: collapses hashes, IDs and dates so similar keys show as one line. */
function piTest_propertyGroup_(k) {
  return k.replace(/_[0-9a-f]{16,}/ig, '_*').replace(/_\d{4}-\d{2}-\d{2}/g, '_<date>').replace(/_\d{8}_\d+$/, '_<date>_*')
    .replace(/_\d{4,}$/, '_*').replace(/(_<date>)+/g, '_<date>');
}

/** READ-ONLY: every Script Property grouped by prefix with KEEP / JUNK / OTHER. */
function piTest_PropertyInventory() {
  const props = PropertiesService.getScriptProperties().getProperties();
  const today = Utilities.formatDate(new Date(), TMV3_TIMEZONE, 'yyyy-MM-dd');
  const upcoming = piTest_upcomingEventHashes_();
  if (!upcoming) Logger.log('PI_PROPS_NOTE=calendars unreadable: appointment-linked records kept');
  const groups = {};
  Object.keys(props).forEach(function(k) {
    const c = piTest_propertyClass_(k, props[k], today, upcoming);
    const prefix = piTest_propertyGroup_(k);
    const g = groups[prefix] || (groups[prefix] = {prefix:prefix,count:0,KEEP:0,JUNK:0,OTHER:0,why:{}});
    g.count++; g[c.cls]++; g.why[c.why] = true;
  });
  const list = Object.keys(groups).map(function(k) { const g = groups[k]; g.why = Object.keys(g.why).join('; '); return g; })
    .sort(function(a, b) { return b.count - a.count; });
  const totals = list.reduce(function(t, g) { t.total += g.count; t.KEEP += g.KEEP; t.JUNK += g.JUNK; t.OTHER += g.OTHER; return t; },
    {total:0,KEEP:0,JUNK:0,OTHER:0});
  Logger.log('PI_PROPS_TOTALS=' + JSON.stringify(totals));
  const backfill = {};
  Object.keys(props).forEach(function(k) {
    if (!/^TMV3_SD_ORDER_BACKFILL_20261020_\d+$/.test(k)) return;
    const st = (piTest_json_(props[k]) || {}).state || 'UNKNOWN'; backfill[st] = (backfill[st] || 0) + 1;
  });
  if (Object.keys(backfill).length) Logger.log('PI_PROPS_BACKFILL_STATES=' + JSON.stringify(backfill));
  const unfinished = list.filter(function(g) { return /unfinished write/.test(g.why); });
  if (unfinished.length) Logger.log('PI_PROPS_UNFINISHED=' + JSON.stringify(unfinished.map(function(g) { return g.prefix; })));
  list.forEach(function(g) { Logger.log('PI_PROPS_GROUP=' + JSON.stringify(g)); });
  return {totals:totals,groups:list};
}

/** WRITES (deletes): removes only PreInspection keys classified JUNK. Never touches OTHER or KEEP. */
function piTest_WRITE_CleanupProperties() {
  const store = PropertiesService.getScriptProperties();
  const props = store.getProperties();
  const today = Utilities.formatDate(new Date(), TMV3_TIMEZONE, 'yyyy-MM-dd');
  const upcoming = piTest_upcomingEventHashes_();
  const deleted = {};
  Object.keys(props).forEach(function(k) {
    const c = piTest_propertyClass_(k, props[k], today, upcoming);
    if (c.cls !== 'JUNK') return;
    store.deleteProperty(k);
    const prefix = piTest_propertyGroup_(k);
    deleted[prefix] = (deleted[prefix] || 0) + 1;
  });
  const out = {status:'CLEANED',deleted:deleted,deletedTotal:Object.keys(deleted).reduce(function(n, k) { return n + deleted[k]; }, 0),
    remaining:Object.keys(store.getProperties()).length};
  Logger.log('PI_PROPS_CLEANUP=' + JSON.stringify(out));
  return out;
}


/** Map each held record (unfinished write or duplicate-Task guard) to its appointment and check
 * Striven fresh: RESOLVED when the Task exists, is linked and needs no further action; PAST when the
 * appointment is no longer on any calendar; OPEN otherwise (left alone). Read-only. */
function piTest_heldRecords_() {
  const props = PropertiesService.getScriptProperties().getProperties();
  const upcoming = piTest_upcomingEventHashes_();
  if (!upcoming) throw new Error('PI_TEST_CALENDARS_UNREADABLE_NOTHING_CHECKED');
  const reverse = {};
  Object.keys(upcoming.ids).forEach(function(id) {
    ['PreInspection', 'Install', 'Delivery', 'Service'].forEach(function(v) { reverse[tmv3_hash_(v + '|' + id)] = {vertical:v, eventId:id}; });
  });
  const rows = [];
  Object.keys(props).forEach(function(key) {
    const json = piTest_json_(props[key]) || {};
    let target = null, kind = '';
    const ev = /^TMV3_VERTICAL_EVENT_([0-9a-f]{64})$/.exec(key);
    if (ev && ['INTENT','UNCERTAIN'].indexOf(json.state) >= 0) { kind = 'UNFINISHED_WRITE'; target = reverse[ev[1]] || null; }
    else if (/^TMV3_TASK_CREATE_GUARD_/.test(key) && json.eventId) {
      kind = 'TASK_GUARD'; target = upcoming.ids[json.eventId] ? {vertical:json.vertical, eventId:json.eventId} : null;
    } else return;
    const row = {key:key, kind:kind, state:json.state || '', error:String(json.error || '').slice(0, 160),
      vertical:target && target.vertical || json.vertical || '', eventId:target && target.eventId || json.eventId || ''};
    if (!target) { row.verdict = 'PAST'; rows.push(row); return; }
    try {
      const plans = tmv3_step7FreshPlansForEvent_(target.vertical, target.eventId);
      row.plans = plans.map(function(p) { return {taskId:p.taskId || '', plan:p.plan, actions:p.actions || [], blocker:p.blocker || ''}; });
      const done = plans.length > 0 && plans.every(function(p) {
        return p.taskId && !p.blocker && (p.actions || []).every(function(a) { return a === 'VERIFY_CALENDAR_LINKS'; });
      });
      const guardTask = kind === 'TASK_GUARD' && Number(json.taskId || 0);
      row.verdict = done && (!guardTask || plans.some(function(p) { return Number(p.taskId) === guardTask; })) ? 'RESOLVED' : 'OPEN';
    } catch (e) { row.verdict = 'OPEN'; row.checkError = String(e && e.message || e).slice(0, 160); }
    rows.push(row);
  });
  return rows;
}

/** READ-ONLY: list unfinished writes and duplicate-Task guards with a verdict for each. */
function piTest_HeldRecords() {
  const rows = piTest_heldRecords_();
  rows.forEach(function(r) { Logger.log('PI_HELD=' + JSON.stringify(r)); });
  const count = {};
  rows.forEach(function(r) { count[r.verdict] = (count[r.verdict] || 0) + 1; });
  Logger.log('PI_HELD_SUMMARY=' + JSON.stringify(count));
  return rows;
}

/** WRITES (deletes): removes held records whose appointment is past, or whose Task Striven shows
 * exists, is linked and needs nothing more. OPEN records are left for a person to check. */
function piTest_WRITE_ClearResolvedHeld() {
  const store = PropertiesService.getScriptProperties();
  const rows = piTest_heldRecords_();
  const cleared = [];
  rows.forEach(function(r) {
    if (r.verdict !== 'RESOLVED' && r.verdict !== 'PAST') return;
    store.deleteProperty(r.key);
    cleared.push({kind:r.kind, verdict:r.verdict, vertical:r.vertical, eventId:r.eventId});
  });
  const out = {status:'CLEARED', cleared:cleared.length, open:rows.filter(function(r) { return r.verdict === 'OPEN'; }).length,
    remaining:Object.keys(store.getProperties()).length, details:cleared};
  Logger.log('PI_HELD_CLEARED=' + JSON.stringify(out));
  return out;
}

/** READ-ONLY end-to-end check of the live setup. Each line is PASS / WARN / FAIL with what to do.
 * Writes nothing to Striven, Calendar, email or sheets (the slot simulation restores its state). */
function piTest_EndToEndCheck() {
  const rows = [];
  const add = function(area, status, detail, fix) { rows.push({area:area, status:status, detail:detail, fix:fix || ''}); };
  const safe = function(area, fn) { try { fn(); } catch (e) { add(area, 'FAIL', String(e && e.message || e).slice(0, 200), 'See detail'); } };
  const src = function(fn) { try { return String(fn); } catch (e) { return ''; } };

  // 1. Code version: the files pasted into the project are the current ones.
  safe('Code: 30_PreInspection', function() {
    const ok = typeof tmv3_piAddVisitQuestion_ === 'function' && typeof tmv3_piCreatorRecipients_ === 'function' &&
      src(tmv3_piSendMissingDetailsAfterRelease_).indexOf('piOffSharedCandidate === true') >= 0;
    add('Code: 30_PreInspection', ok ? 'PASS' : 'FAIL', ok ? 'current version' : 'older version in the project', 'Paste the latest 30_PreInspection');
  });
  safe('Code: 10_Shared_Core', function() {
    const ok = typeof tmv3_statusNotePut_ === 'function' && typeof TMV3_SD_ORDER_BACKFILL_RETIRED !== 'undefined' &&
      src(tmv3_operationNormalizeCalendarTitle_).indexOf('PROPAGATED_FROM_ORGANIZER_VERIFIED') >= 0;
    add('Code: 10_Shared_Core', ok ? 'PASS' : 'FAIL', ok ? 'current version' : 'older version in the project', 'Paste the latest 10_Shared_Core');
  });
  safe('Code: 40_Installation', function() {
    const ok = src(tmv3_installStandardDailyTriggers).indexOf('tmv3_statusNotePut_') >= 0;
    add('Code: 40_Installation', ok ? 'PASS' : 'WARN', ok ? 'current version' : 'still writes status notes to Script Properties', 'Paste the latest 40_Installation');
  });
  safe('Code: no old operator file', function() {
    const old = typeof piTest_DryRun === 'function' || typeof piTest_WRITE_Reconcile === 'function';
    add('Code: no old operator file', old ? 'FAIL' : 'PASS', old ? 'an old copy of the operator tests is still in the project' : 'one operator file',
      'Delete the old operator block (search every file for "operator test runner")');
  });
  safe('Email template', function() {
    tmv3_piAssertLockedStandard_();
    add('Email template', 'PASS', 'approved template unchanged (fingerprint ' + TMV3_HARD_RULES.PreInspection.notificationRendererFingerprint + ')');
  });

  // 2. Switches.
  safe('Switches', function() {
    const on = function(v) { return v === true ? 'ON' : 'OFF'; };
    const live = TMV3.MODE === 'PRODUCTION_WRITE' && TMV3_PI_CLEANED_RELEASE_APPROVED === true;
    add('Switch: automation writes', live ? 'PASS' : 'FAIL', 'mode ' + TMV3.MODE + ', release gate ' + on(TMV3_PI_CLEANED_RELEASE_APPROVED),
      'Set TMV3_PI_CLEANED_RELEASE_APPROVED = true in 30');
    const mail = TMV3.OPERATIONS.preInspectionMissingDetailEmailsEnabled === true && TMV3_PI_CREATOR_EMAILS_ENABLED === true;
    add('Switch: missing-details emails', mail ? 'PASS' : 'FAIL', 'config ' + on(TMV3.OPERATIONS.preInspectionMissingDetailEmailsEnabled) +
      ', 30 ' + on(TMV3_PI_CREATOR_EMAILS_ENABLED), 'Turn both on');
    add('Switch: emails for bookings missing CF Preinspects', TMV3_PI_OFF_SHARED_NOTICES_ENABLED === true ? 'PASS' : 'WARN', on(TMV3_PI_OFF_SHARED_NOTICES_ENABLED));
    add('Switch: YES/NO box', TMV3_PI_VISIT_QUESTIONS_ENABLED === true ? 'PASS' : 'WARN', on(TMV3_PI_VISIT_QUESTIONS_ENABLED),
      TMV3_PI_VISIT_QUESTIONS_ENABLED === true ? '' : 'Off by choice until approved: set TMV3_PI_VISIT_QUESTIONS_ENABLED = true in 30');
    add('Switch: Steve + Colleen paired', tmv3_piCreatorRecipients_('steve@classicfireplace.ca').length === 2 ? 'PASS' : 'FAIL',
      tmv3_piCreatorRecipients_('steve@classicfireplace.ca').join(', '));
  });

  // 3. Triggers: exactly the standard daily schedule, no duplicates, nothing obsolete.
  safe('Triggers', function() {
    // One trigger per slot runs PreInspection, Install, Delivery, Service in order (2026-11-20).
    const expected = tmv3_standardSlotHandlers_().map(function(x) { return x.handler; });
    const legacy = tmv3_legacyVerticalSlotHandlers_();
    const have = {};
    ScriptApp.getProjectTriggers().forEach(function(t) { const h = t.getHandlerFunction(); have[h] = (have[h] || 0) + 1; });
    const missing = expected.filter(function(h) { return !have[h]; });
    const dupes = Object.keys(have).filter(function(h) { return have[h] > 1 && h !== 'tmv3_scheduledSheetRefresh' && h !== 'tmv3_sourceRefreshSlot'; });
    // A pending one-off follow-on run (unfinished sweep) is expected, not extra.
    const extra = Object.keys(have).filter(function(h) { return expected.indexOf(h) < 0 && h !== 'tmv3_scheduledSheetRefresh' && h !== 'tmv3_sourceRefreshSlot' &&
      !(h === TMV3_SLOT_CHAIN_NEXT_HANDLER && have[h] === 1) &&
      !(h === 'tmv3_preInspectionContinueEligibleSweep' && have[h] === 1 && TMV3_PI_CONTINUE_SWEEP_UNTIL_DONE === true) &&
      !(h === 'tmv3_installSweepContinue' && have[h] === 1 && typeof TMV3_VERTICAL_FOLLOW_ON !== 'undefined' && TMV3_VERTICAL_FOLLOW_ON.Install); });
    const pi = expected.filter(function(h) { return !have[h]; });
    add('Triggers: ordered slots 08:00 / 13:00 / 17:00 (PreInspection first)', pi.length ? 'FAIL' : 'PASS', pi.length ? 'missing ' + pi.join(', ') : 'all three installed',
      'Run tmv3_installStandardDailyTriggers');
    const old = legacy.filter(function(h) { return have[h]; });
    add('Triggers: no per-workflow slot triggers', old.length ? 'FAIL' : 'PASS', old.length ? 'still installed (run out of order): ' + old.join(', ') : 'none',
      'Run tmv3_installStandardDailyTriggers');
    add('Triggers: all workflows', missing.length || dupes.length ? 'WARN' : 'PASS',
      'expected ' + expected.length + ', missing [' + missing.join(', ') + '], duplicated [' + dupes.join(', ') + ']', 'Run tmv3_installStandardDailyTriggers');
    add('Triggers: nothing extra', extra.length ? 'WARN' : 'PASS', extra.length ? 'extra: ' + extra.join(', ') : 'none', 'Delete the extra triggers listed');
    add('Triggers: sheet refresh', (have.tmv3_scheduledSheetRefresh || 0) === 3 ? 'PASS' : 'WARN', (have.tmv3_scheduledSheetRefresh || 0) + ' of 3');
  });

  // 4. Calendars readable.
  safe('Calendars', function() {
    const bad = [];
    let n = 0;
    ['PreInspection', 'Install', 'Delivery', 'Service'].forEach(function(v) {
      const cfg = TMV3.VERTICALS[v];
      const ids = tmv3_verticalCalendars_(v, cfg).map(function(c) { return c.calendarId; })
        .concat(v === 'PreInspection' ? (cfg.secondaryCalendarIds || []) : []);
      ids.forEach(function(id) { n++; let cal = null; try { cal = CalendarApp.getCalendarById(id); } catch (e) {} if (!cal) bad.push(v + ': ' + id); });
    });
    add('Calendars readable', bad.length ? 'FAIL' : 'PASS', bad.length ? bad.join('; ') : n + ' calendars', 'Share the listed calendars with the script owner');
  });

  // 5. YES/NO web app.
  safe('Web app', function() {
    const p = PropertiesService.getScriptProperties();
    const url = p.getProperty('TMV3_PI_CONFIRM_WEBAPP_URL') || '';
    add('Web app URL', /^https:\/\/script\.google\.com\/.+\/exec$/.test(url) ? 'PASS' : 'FAIL', url ? url.replace(/\/s\/[^/]+\//, '/s/…/') : 'not set',
      'Deploy → Web app, then set TMV3_PI_CONFIRM_WEBAPP_URL to the /exec URL');
    add('Web app signing key', p.getProperty('TMV3_PI_CONFIRM_SECRET') ? 'PASS' : 'WARN', p.getProperty('TMV3_PI_CONFIRM_SECRET') ? 'present' : 'created on first send');
    const answers = Object.keys(p.getProperties()).filter(function(k) { return /^TMV3_PI_CONFIRM_TEST_/.test(k); }).length;
    add('Web app click test', answers ? 'PASS' : 'WARN', answers ? answers + ' test answer(s) recorded' : 'no test click recorded', 'Run piTest_SendQuestionTest and click a button');
  });

  // 6. Striven connection and budget.
  safe('Striven', function() {
    const b = tmv3_strivenApiBudgetStatus_();
    add('Striven API budget', b.exhausted ? 'FAIL' : (b.limitMode === 'ENFORCED' && b.remaining < 200) || b.count > 0.8 * b.planDailyLimit ? 'WARN' : 'PASS', 'used ' + b.count + ' today' + (b.limitMode === 'ENFORCED' ? ', remaining ' + b.remaining : ' (tracking only; Striven plan limit ' + b.planDailyLimit + '/day)'),
      b.exhausted ? 'Daily limit reached; resumes after reset' : '');
    const pr = PropertiesService.getScriptProperties();
    add('Striven credentials', pr.getProperty('CLIENT_ID') && pr.getProperty('CLIENT_SECRET') ? 'PASS' : 'FAIL', 'CLIENT_ID / CLIENT_SECRET', 'Restore the Striven credentials');
  });

  // 7. Script Properties stay clean.
  safe('Script Properties', function() {
    const props = PropertiesService.getScriptProperties().getProperties();
    const today = Utilities.formatDate(new Date(), TMV3_TIMEZONE, 'yyyy-MM-dd');
    const upcoming = piTest_upcomingEventHashes_();
    const junk = Object.keys(props).filter(function(k) { return piTest_propertyClass_(k, props[k], today, upcoming).cls === 'JUNK'; }).length;
    add('Script Properties', junk ? 'WARN' : 'PASS', Object.keys(props).length + ' total, ' + junk + ' junk', 'Run piTest_WRITE_CleanupProperties');
  });

  // 8. Dry run of a scheduled slot (no writes, no emails).
  safe('Slot simulation', function() {
    const sim = piTest_SimulateSlot();
    const blocked = (sim.events || []).filter(function(e) { return e.outcome === 'BLOCKED'; }).length;
    add('Slot simulation', sim.status !== 'SIMULATED_NO_WRITES' ? 'FAIL' : blocked ? 'WARN' : 'PASS',
      (sim.events || []).length + ' events, would write ' + sim.wouldWriteTasks + ' Task(s), send ' + sim.wouldSendEmails + ' email(s), alert ' +
      sim.wouldAlert + ', blocked ' + blocked + (sim.error ? ', error ' + sim.error : ''), blocked ? 'See PI_SIM_EVENT lines for the blocked events' : '');
  });

  const count = {PASS:0, WARN:0, FAIL:0};
  rows.forEach(function(r) { count[r.status]++; Logger.log('PI_E2E ' + r.status + ' | ' + r.area + ' | ' + r.detail + (r.status !== 'PASS' && r.fix ? ' | FIX: ' + r.fix : '')); });
  Logger.log('PI_E2E_SUMMARY=' + JSON.stringify(count));
  return {summary:count, rows:rows};
}

function piTest_eventId_() {
  const id = String(piTest_settings_().eventId || '').trim();
  if (!/^[a-z0-9_]+(@google\.com)?$/i.test(id)) throw new Error('PI_TEST_EVENT_ID_INVALID: ' + id);
  return /@google\.com$/i.test(id) ? id : id + '@google.com';
}

/** READ-ONLY: is the event on CF Preinspects, is it in the queue, and what would the automation do. */
function piTest_CheckEvent() {
  const id = piTest_eventId_();
  const cfg = TMV3.VERTICALS.PreInspection;
  const out = {eventId:id};
  const shared = CalendarApp.getCalendarById(cfg.primaryCalendarId);
  const ev = shared && shared.getEventById(id);
  out.onCfPreinspects = !!ev;
  if (ev) {
    out.title = ev.getTitle(); out.start = ev.getStartTime().toISOString();
    out.hasTaskLink = /TaskID=\d+/.test(ev.getDescription() || '');
  } else {
    const stephen = CalendarApp.getCalendarById((cfg.secondaryCalendarIds || [])[0]);
    const s2 = stephen && stephen.getEventById(id);
    if (s2) { out.title = s2.getTitle(); out.start = s2.getStartTime().toISOString(); }
    out.why = 'CF Preinspects is not a guest: automation only emails the booker; no Task or links until it is added.';
  }
  let state = null; try { state = JSON.parse(PropertiesService.getScriptProperties().getProperty('TMV3_PI_SWEEP_STATE') || 'null'); } catch (e) {}
  out.sweep = state ? {status:state.status, remaining:state.remaining, total:state.total} : null;
  out.inPendingQueue = (piTest_json_(PropertiesService.getScriptProperties().getProperty('TMV3_PI_PENDING_EVENTS')) || []).indexOf(id) >= 0;
  if (ev) {
    try { out.dryRun = tmv3_preInspectionDryRun(id); } catch (e) { out.dryRunError = String(e && e.message || e).slice(0, 300); }
  }
  Logger.log('PI_TEST_CHECK_EVENT=' + JSON.stringify(out));
  return out;
}

/** WRITES: reconcile only settings.eventId now — create/link/update its Task with the slot's safety checks.
 * Missing-details emails and failure alerts are not sent from this run. */
function piTest_WRITE_FixEvent() {
  const id = piTest_eventId_();
  const saved = {send:tmv3_preInspectionSendMissingDetails_, alert:tmv3_preInspectionFailureAlert_};
  let r;
  try {
    tmv3_preInspectionSendMissingDetails_ = function() { return {status:'SUPPRESSED_BY_OPERATOR_FIX',sent:0}; };
    tmv3_preInspectionFailureAlert_ = function() { return {status:'SUPPRESSED_BY_OPERATOR_FIX',sent:0}; };
    // Another run may hold the lock: keep asking (each try waits 30 s) for up to 4 minutes.
    const began = Date.now();
    r = tmv3_preInspectionAutomationCycle_({force:true, eventId:id, skipSourceRefresh:true, reason:'OPERATOR_FIX_EVENT'});
    while (r.status === 'LOCK_BUSY' && Date.now() - began < 240000) {
      r = tmv3_preInspectionAutomationCycle_({force:true, eventId:id, skipSourceRefresh:true, reason:'OPERATOR_FIX_EVENT'});
    }
  } finally {
    tmv3_preInspectionSendMissingDetails_ = saved.send; tmv3_preInspectionFailureAlert_ = saved.alert;
  }
  const one = (r.results || [])[0] || {};
  const out = {eventId:id, status:r.status, writes:r.writes, plan:one.plan || '', taskId:one.taskId || '',
    blocker:one.blocker || '', error:one.error || r.error || '', recreate:one.recreateAuthorized || ''};
  if (r.status === 'LOCK_BUSY') out.note = 'Another automation run held the lock for 4 minutes: nothing changed. Run again.';
  else if (!r.results || !r.results.length) out.note = 'Event not found on CF Preinspects (or before today): nothing reconciled.';
  // A CREATE plan has no Task ID until it runs: read the link the run wrote back onto the event.
  try {
    const ev = CalendarApp.getCalendarById(TMV3.VERTICALS.PreInspection.primaryCalendarId).getEventById(id);
    const m = ev && /TaskID=(\d+)/.exec(ev.getDescription() || '');
    out.linkedTaskOnEvent = m ? m[1] : '';
    if (!out.taskId && m) out.taskId = m[1];
  } catch (ignored) {}
  try { tmv3_refreshAutomationSheetsAfter_(Date.now() - 600000); } catch (ignored) {}
  Logger.log('PI_TEST_FIX_EVENT=' + JSON.stringify(out));
  return out;
}

/** READ-ONLY trigger audit: (1) what is installed vs the standard schedule, (2) whether every
 * workflow slot actually ran on each of the last 3 days and how it ended (from TM Audit). */
function piTest_TriggerAudit() {
  const schedule = tmv3_standardDailySchedule_();
  const expected = {};
  tmv3_standardSlotHandlers_().forEach(function(x) {
    expected[x.handler] = {vertical:schedule.verticals.join(' > '), hour:x.hour};
  });
  const installed = {};
  ScriptApp.getProjectTriggers().forEach(function(t) {
    const h = t.getHandlerFunction();
    (installed[h] = installed[h] || []).push(String(t.getEventType()));
  });
  const rows = [];
  Object.keys(expected).forEach(function(h) {
    const n = (installed[h] || []).length;
    rows.push({handler:h, kind:'SCHEDULED ' + expected[h].vertical + ' ' + expected[h].hour + ':00', installed:n,
      functionExists:typeof globalThis[h] === 'function', status:n === 1 && typeof globalThis[h] === 'function' ? 'PASS' : 'FAIL'});
  });
  Object.keys(installed).filter(function(h) { return !expected[h]; }).forEach(function(h) {
    const n = installed[h].length;
    let kind = 'EXTRA', status = 'WARN';
    if (h === 'tmv3_scheduledSheetRefresh') { kind = 'SHEET REFRESH 8/13/17'; status = n === 3 ? 'PASS' : 'WARN'; }
    else if (h === 'tmv3_sourceRefreshSlot') { kind = 'STRIVEN SOURCE REFRESH ' + TMV3_SOURCE_REFRESH_HOURS.join('/'); status = n === TMV3_SOURCE_REFRESH_HOURS.length ? 'PASS' : 'WARN'; }
    else if (h === TMV3_SLOT_CHAIN_NEXT_HANDLER) { kind = 'ORDERED SLOT NEXT STEP (one-off, removes itself)'; status = n === 1 ? 'PASS' : 'WARN'; }
    else if (h === 'tmv3_preInspectionContinueEligibleSweep' && TMV3_PI_CONTINUE_SWEEP_UNTIL_DONE === true) {
      kind = 'PI FOLLOW-ON (one-off, removes itself)'; status = n === 1 ? 'PASS' : 'WARN';
    }
    else if (h === 'tmv3_installSweepContinue' && typeof TMV3_VERTICAL_FOLLOW_ON !== 'undefined' && TMV3_VERTICAL_FOLLOW_ON.Install) {
      kind = 'INSTALL FOLLOW-ON (one-off, removes itself)'; status = n === 1 ? 'PASS' : 'WARN';
    }
    rows.push({handler:h, kind:kind, installed:n, functionExists:typeof globalThis[h] === 'function', status:status});
  });
  rows.forEach(function(r) { Logger.log('PI_TRIGGER ' + r.status + ' | ' + r.handler + ' | ' + r.kind + ' | installed ' + r.installed +
    (r.functionExists ? '' : ' | FUNCTION MISSING')); });

  // Run history from TM Audit (slot result rows only).
  const sh = tmv3_sheet_(TMV3.SHEETS.AUDIT);
  const last = sh.getLastRow(), from = Math.max(2, last - 1500);
  const data = sh.getRange(from, 1, last - from + 1, 7).getValues();
  const days = [];
  for (let i = 2; i >= 0; i--) { const d = new Date(); d.setDate(d.getDate() - i);
    days.push(Utilities.formatDate(d, TMV3_TIMEZONE, 'yyyy-MM-dd')); }
  const runs = {};
  data.forEach(function(r) {
    const action = String(r[4] || ''), vertical = String(r[1] || '');
    if (action !== 'STANDARD_DAILY_SLOT' && action !== 'PREINSPECTION_SWEEP') return;
    const at = r[0] instanceof Date ? r[0] : new Date(r[0]);
    if (!isFinite(at.getTime())) return;
    const day = Utilities.formatDate(at, TMV3_TIMEZONE, 'yyyy-MM-dd'), time = Utilities.formatDate(at, TMV3_TIMEZONE, 'HH:mm');
    let slot = ''; try { slot = String(JSON.parse(r[6] || '{}').slot || ''); } catch (e) {}
    const hour = /^\d\d:00$/.test(slot) ? Number(slot.slice(0, 2)) : Number(time.slice(0, 2));
    const key = day + '|' + vertical + '|' + (/FOLLOW_ON|RECOVERY/.test(slot) ? 'FOLLOW_ON' : hour);
    (runs[key] = runs[key] || []).push(time + ' ' + String(r[5] || ''));
  });
  const now = Utilities.formatDate(new Date(), TMV3_TIMEZONE, 'yyyy-MM-dd HH:mm');
  const gaps = [];
  days.forEach(function(day) {
    schedule.verticals.forEach(function(v) {
      const cells = schedule.hours.map(function(h) {
        // Workflows now run one after another, so the last one can finish late in the hour.
        const due = day + ' ' + ('0' + (h + 1)).slice(-2) + ':00' <= now;
        const got = runs[day + '|' + v + '|' + h] || runs[day + '|' + v + '|' + (h - 1)] || [];
        if (!got.length && due) gaps.push(day + ' ' + v + ' ' + h + ':00');
        return h + ':00 ' + (got.length ? got.join(', ') : due ? 'NO RUN' : 'not yet');
      });
      const follow = runs[day + '|' + v + '|FOLLOW_ON'];
      Logger.log('PI_SLOT_RUNS ' + day + ' | ' + v + ' | ' + cells.join(' | ') + (follow ? ' | follow-ons: ' + follow.join(', ') : ''));
    });
  });
  const summary = {triggersPass:rows.filter(function(r) { return r.status === 'PASS'; }).length,
    triggersWarnOrFail:rows.filter(function(r) { return r.status !== 'PASS'; }).map(function(r) { return r.handler + ' ' + r.status; }),
    missedSlots:gaps};
  Logger.log('PI_TRIGGER_AUDIT=' + JSON.stringify(summary));
  return {triggers:rows, missedSlots:gaps, summary:summary};
}

/** READ-ONLY: which Install events would get the Install notice now, what is wrong, and the timing decision. */
function piTest_PreviewInstallNotices() {
  const props = PropertiesService.getScriptProperties();
  const rows = tmv3_installNoticeRecords_().map(function(x) {
    const r = x.record;
    const row = {title:r.title, start:r.start, creator:tmv3_preInspectionCreatorEmail_(r), so:r.orderNumber || ''};
    if (x.error) { row.status = 'SO_READ_FAILED'; row.error = x.error; return row; }
    row.missing = x.assessment.missing.map(function(m) { return m.message; });
    row.soStatus = x.assessment.order ? (x.assessment.order.statusName || x.assessment.order.status) : '';
    if (!x.assessment.shouldNotify) { row.status = 'OK_NOTHING_TO_SEND'; return row; }
    let state = null; try { state = JSON.parse(props.getProperty('TMV3_INSTALL_NOTICE_' + tmv3_hash_(r.eventId)) || 'null'); } catch (e) {}
    const d = tmv3_preInspectionNotificationDecision_(r, state);
    row.status = d.send ? 'WOULD_SEND' : d.status; row.followup = d.followupNumber || 0;
    row.wouldGoTo = tmv3_piCreatorRecipients_(row.creator).join(',');
    row.wouldCc = tmv3_preInspectionNotificationCc_().join(','); row.wouldBcc = TMV3_INSTALL_NOTICE_BCC.join(',');
    return row;
  });
  rows.filter(function(r) { return r.status !== 'OK_NOTHING_TO_SEND'; })
    .forEach(function(r) { Logger.log('PI_INSTALL_NOTICE=' + JSON.stringify(r)); });
  Logger.log('PI_INSTALL_NOTICE_SUMMARY=' + JSON.stringify({checked:rows.length,
    wouldSend:rows.filter(function(r) { return r.status === 'WOULD_SEND'; }).length,
    needAttention:rows.filter(function(r) { return r.missing && r.missing.length; }).length}));
  return rows;
}

/** TEST: the Install notice for every install that has an issue, sent ONLY to Pramodh with TEST in the subject. */
function piTest_SendInstallNoticeTest() {
  const to = 'pramodh@classicfireplace.ca';
  if (piTest_settings_().emailTo !== to) throw new Error('PI_TEST_RECIPIENT_CHANGED');
  const list = tmv3_installNoticeRecords_().filter(function(x) { return !x.error && x.assessment.shouldNotify; }).slice(0, 10);
  if (MailApp.getRemainingDailyQuota() < list.length + 1) throw new Error('PI_TEST_EMAIL_QUOTA_LOW');
  const sent = list.map(function(x) {
    const e = tmv3_installNoticeEmail_(x.record, x.assessment, 0);
    const message = {to:to, subject:'TEST ' + e.subject, body:e.body, htmlBody:e.htmlBody, name:'Classic Fireplace & BBQ Store'};
    if (message.to !== to || message.cc || message.bcc) throw new Error('PI_TEST_RECIPIENT_GUARD');
    MailApp.sendEmail(message);
    return {subject:message.subject, wouldGoTo:tmv3_piCreatorRecipients_(e.recipient).join(','), wouldCc:e.cc.join(',')};
  });
  Logger.log('PI_TEST_INSTALL_NOTICES=' + JSON.stringify({to:to, count:sent.length, emails:sent}));
  return sent;
}

/** READ-ONLY: upcoming events across all four workflows that have no Striven Task link. */
function piTest_PreviewMissingLinks() {
  const scan = tmv3_missingLinksScan_();
  scan.rows.forEach(function(r) { Logger.log('PI_MISSING_LINK ' + r.vertical + ' | ' + Utilities.formatDate(r.start, TMV3_TIMEZONE, 'EEE MMM d h:mm a') +
    ' | ' + r.title + (r.calendar ? ' | ' + r.calendar : '')); });
  Logger.log('PI_MISSING_LINKS_SUMMARY=' + JSON.stringify({count:scan.rows.length, unreadable:scan.unreadable}));
  return scan;
}

/** Sends the missing-links email to Pramodh now (only recipient), even if today's was already sent. */
function piTest_SendMissingLinksNow() {
  const r = tmv3_sendMissingLinksDigest_(true);
  Logger.log('PI_MISSING_LINKS_SENT=' + JSON.stringify(r));
  return r;
}

/** Special-project Installation Tasks (no Sales Order): one Task per matching Install event,
 * then the Task link goes on that event. Settings below; previews unless write is true.
 * Skips any event that already has a Striven Task link (safe to re-run). */
function piTest_specialInstallSettings_() {
  return {
    titleStartsWith: 'Times - Chatsworth',
    customerId: 61681,                 // 33 Chatsworth Limited Partnership
    templateTaskId: 19491,             // an existing Installation Task: copies its Task Type only
    lookaheadDays: 120,
    locationMatch: 'Chatsworth',       // when the customer has several locations
    write: false                       // set true to create the Tasks and link them
  };
}

function piTest_WRITE_CreateSpecialInstallTasks() {
  const cfgS = piTest_specialInstallSettings_();
  const cfg = TMV3.VERTICALS.Install, calId = cfg.calendarIds[0];
  const cal = CalendarApp.getCalendarById(calId);
  const from = new Date(); from.setHours(0, 0, 0, 0);
  const to = new Date(from); to.setDate(to.getDate() + cfgS.lookaheadDays);
  const events = cal.getEvents(from, to).filter(function(ev) {
    return String(ev.getTitle() || '').trim().toLowerCase().indexOf(cfgS.titleStartsWith.toLowerCase()) === 0;
  });
  // Task Type from an existing Installation Task (never guessed).
  const tpl = tmv3_getTaskById_(cfgS.templateTaskId) || {};   // the same Task read the automation uses
  const typeId = Number(tpl['Task Type ID'] || 0), typeName = String(tpl['Task Type'] || '');
  if (!typeId || !/install/i.test(typeName))
    throw new Error('TEMPLATE_IS_NOT_AN_INSTALLATION_TASK: Task ' + cfgS.templateTaskId + ' type ' + typeId + ' "' + typeName + '"');
  const cust = tmv3_fetchJson_(TMV3.API_BASE + '/v1/customers/' + cfgS.customerId, {method:'get'}) || {};
  if (Number(tmv3_first_(cust, ['Id','id'])) !== cfgS.customerId) throw new Error('CUSTOMER_NOT_FOUND: ' + cfgS.customerId);
  const custName = String(tmv3_first_(cust, ['Name','name']) || '');
  // Location only when the customer has exactly one in the cache.
  const locs = tmv3_rows_(TMV3.SHEETS.LOCATIONS).filter(function(r) { return String(r['Customer ID']) === String(cfgS.customerId); });
  // Several locations: use the one whose name/address contains locationMatch (only if exactly one does).
  const text = function(r) { return Object.keys(r).map(function(k) { return String(r[k] || ''); }).join(' '); };
  const matched = cfgS.locationMatch ? locs.filter(function(r) { return text(r).toLowerCase().indexOf(cfgS.locationMatch.toLowerCase()) >= 0; }) : [];
  const loc = locs.length === 1 ? locs[0] : matched.length === 1 ? matched[0] : null;
  const out = [];
  events.forEach(function(ev) {
    const desc = String(ev.getDescription() || '');
    const start = ev.getStartTime(), end = ev.getEndTime();
    const row = {eventId:ev.getId(), title:ev.getTitle(), date:Utilities.formatDate(start, TMV3_TIMEZONE, 'yyyy-MM-dd')};
    if (/TaskID=\d+/i.test(desc)) { row.status = 'ALREADY_LINKED'; out.push(row); return; }
    const payload = {
      Title: cfgS.titleStartsWith + ' - Special Project - ' + Utilities.formatDate(start, TMV3_TIMEZONE, 'MMM d, yyyy'),
      Type: {Id:typeId, Name:typeName},
      Description: 'One-off special project (no Sales Order). Calendar: ' + ev.getTitle(),
      Budget: 0,
      StartDateTime: tmv3_strivenTaskDateTime_(start),
      DueDateTime: tmv3_strivenTaskDateTime_(end),
      UseSubContractor: false,
      Customer: {Id:cfgS.customerId, Number:String(cfgS.customerId), Name:custName}
    };
    if (loc) payload.Location = {Id:Number(loc['Location ID']), Name:String(loc['Name'] || loc['Location Name'] || '')};
    // Requested By = the employee who created the event (the sales rep), matched exactly in Striven.
    const creator = String((ev.getCreators && ev.getCreators() || [])[0] || '').toLowerCase();
    const emp = creator ? tmv3_resolveOrganizerEmployee_({organizer:creator}) : null;
    if (!emp || emp.status !== 'MATCHED') { row.status = 'REQUESTED_BY_NOT_AN_EMPLOYEE: ' + (creator || 'no creator'); out.push(row); return; }
    payload.RequestedBy = {Id:Number(emp.employee.id), Name:String(emp.employee.name || ''), Type:'employee'};
    row.requestedBy = emp.employee.name + ' (' + emp.employee.id + ')';
    row.payload = payload;
    if (cfgS.write !== true) { row.status = 'PREVIEW_ONLY'; out.push(row); return; }
    const json = tmv3_fetchJson_(TMV3.API_BASE + '/v2/tasks', {method:'post', contentType:'application/json', payload:JSON.stringify(payload)});
    const taskId = Number(tmv3_extractCreatedTaskId_(json) || 0);
    if (!taskId) { row.status = 'CREATE_NO_ID_CHECK_STRIVEN'; out.push(row); return; }
    row.taskId = taskId;
    tmv3_audit_('Install', ev.getId(), String(taskId), 'SPECIAL_PROJECT_TASK_CREATE', 'PASS', JSON.stringify({customer:cfgS.customerId, title:payload.Title}));
    const url = 'https://classicfireplace.striven.com/Tasks/TaskInfo.aspx?TaskID=' + taskId;
    const label = 'Task #' + taskId + ' – ' + payload.Title;
    const updated = tmv3_verticalClickableDescription_(desc, {vertical:'Install', links:[{key:'TASK', url:url, label:label}]});
    ev.setDescription(updated);
    row.linked = String(ev.getDescription() || '').indexOf('TaskID=' + taskId) >= 0;
    row.status = row.linked ? 'CREATED_AND_LINKED' : 'CREATED_LINK_NOT_VERIFIED';
    out.push(row);
  });
  Logger.log('PI_SPECIAL_INSTALL=' + JSON.stringify({customer:cfgS.customerId + ' ' + custName, taskType:typeId + ' ' + typeName,
    location:loc ? loc['Location ID'] + ' ' + text(loc).replace(/\s+/g, ' ').slice(0, 120) : 'none (customer has ' + locs.length + ', ' + matched.length + ' match "' + cfgS.locationMatch + '")',
    allLocations:locs.map(function(r) { return r['Location ID'] + ' ' + text(r).replace(/\s+/g, ' ').slice(0, 90); }), write:cfgS.write === true, events:out.map(function(r) {
      return {date:r.date, title:r.title, status:r.status, taskId:r.taskId || '', requestedBy:r.requestedBy || '', payloadTitle:r.payload && r.payload.Title};
    })}));
  return out;
}


/** READ-ONLY: every CF Preinspects event in the last 120 days (+30 ahead) against its Striven Task,
 * read fresh: missing link, Task date/time not matching the event, missing customer # / address. */
function piTest_AuditPreinspects120() {
  const cal = CalendarApp.getCalendarById(TMV3.VERTICALS.PreInspection.primaryCalendarId);
  const from = new Date(); from.setDate(from.getDate() - 120);
  const to = new Date(); to.setDate(to.getDate() + 30);
  const fmt = function(d) { return d ? Utilities.formatDate(d, TMV3_TIMEZONE, 'MMM d HH:mm') : 'none'; };
  const started = Date.now(), out = [];
  let checked = 0, stoppedEarly = false;
  cal.getEvents(from, to).forEach(function(ev) {
    if (Date.now() - started > 300000) { stoppedEarly = true; return; }
    const title = String(ev.getTitle() || ''), desc = String(ev.getDescription() || '');
    if (ev.isAllDayEvent() || /meeting|do not book|lunch|holiday/i.test(title)) return;
    checked++;
    const issues = [];
    const ids = (desc.match(/TaskID=(\d+)/g) || []).map(function(x) { return x.replace('TaskID=', ''); });
    if (!ids.length) issues.push('NO TASK LINK' + (/Task #\d{4,6}/.test(desc) ? ' (plain-text Task #)' : ''));
    if (!/^\s*(?:#|C#|Cust#)?\s*\d{4,6}\b/.test(title)) issues.push('title: no customer #');
    if (!String(ev.getLocation() || '').trim()) issues.push('no address');
    ids.slice(0, 2).forEach(function(id) {
      let t = null;
      try { t = tmv3_getTaskById_(id); } catch (e) { issues.push('#' + id + ' read failed: ' + String(e.message || e).slice(0, 60)); return; }
      const ts = t['Start'] ? new Date(t['Start']) : null, te = t['Due'] ? new Date(t['Due']) : null;
      if (!ts || !isFinite(ts)) issues.push('#' + id + ' has NO start date/time');
      else if (Math.abs(ts - ev.getStartTime()) > 60000) issues.push('#' + id + ' start ' + fmt(ts) + ' vs event ' + fmt(ev.getStartTime()));
      if (!te || !isFinite(te)) issues.push('#' + id + ' has NO due date/time');
      else if (Math.abs(te - ev.getEndTime()) > 60000) issues.push('#' + id + ' due ' + fmt(te) + ' vs event end ' + fmt(ev.getEndTime()));
      if (Number(t['Task Type ID']) !== 105) issues.push('#' + id + ' type ' + t['Task Type']);
    });
    if (issues.length) out.push({when:fmt(ev.getStartTime()), title:title.slice(0, 60), by:String((ev.getCreators() || [])[0] || '').split('@')[0], issues:issues});
  });
  out.forEach(function(r) { Logger.log('PI_AUDIT120 ' + r.when + ' | ' + r.title + ' | ' + r.by + ' | ' + r.issues.join('; ')); });
  Logger.log('PI_AUDIT120_SUMMARY=' + JSON.stringify({checked:checked, withIssues:out.length, stoppedEarlyAt5min:stoppedEarly,
    dateTimeMismatches:out.filter(function(r) { return r.issues.some(function(i) { return / vs event|NO start|NO due/.test(i); }); }).length}));
  return out;
}

/** Fixes from piTest_AuditPreinspects120 (preview unless write:true):
 *  1) Task start/due set to the event's times when they really differ (checked with the automation's
 *     canonical v1 schedule, so Striven's v2 AM/PM display bug is never "fixed").
 *  2) Plain-text "Task #NNNNN" made a clickable link, after checking in Striven that it is a
 *     Pre-Inspection Task for the customer # in the title. Written on the organizer copy. */
function piTest_auditFixSettings_() { return {daysBack:120, daysAhead:30, write:true}; }

function piTest_WRITE_FixAudit120() {
  const S = piTest_auditFixSettings_();
  const cfg = TMV3.VERTICALS.PreInspection;
  const shared = CalendarApp.getCalendarById(cfg.primaryCalendarId);
  const stephen = CalendarApp.getCalendarById((cfg.secondaryCalendarIds || [])[0]);
  const from = new Date(); from.setDate(from.getDate() - S.daysBack);
  const to = new Date(); to.setDate(to.getDate() + S.daysAhead);
  const fmt = function(d) { return d ? Utilities.formatDate(new Date(d), TMV3_TIMEZONE, 'MMM d h:mm a') : 'none'; };
  const started = Date.now(), out = [];
  shared.getEvents(from, to).forEach(function(ev) {
    if (Date.now() - started > 300000) return;
    const title = String(ev.getTitle() || ''), desc = String(ev.getDescription() || '');
    if (ev.isAllDayEvent() || /meeting|do not book|lunch|holiday/i.test(title)) return;
    const cust = (/^\s*(?:#|C#|Cust#)?\s*(\d{4,6})\b/.exec(title) || [])[1] || '';
    const ids = (desc.match(/TaskID=(\d+)/g) || []).map(function(x) { return x.replace('TaskID=', ''); });
    // 1) dates
    ids.slice(0, 1).forEach(function(id) {
      let t; try { t = tmv3_getTaskById_(id); } catch (e) { return; }
      if (Number(t['Task Type ID']) !== 105) return;
      const chk = tmv3_taskScheduleCheck_('PreInspection', ev.getStartTime(), ev.getEndTime(), id, t);
      if (chk.startCheck === 'MATCH' && chk.endCheck === 'MATCH') return;
      const row = {kind:'DATES', when:fmt(ev.getStartTime()), title:title.slice(0, 50), taskId:id, taskStatus:t['Status'],
        taskNow:fmt(chk.start) + ' – ' + fmt(chk.due), eventIs:fmt(ev.getStartTime()) + ' – ' + fmt(ev.getEndTime())};
      if (S.write === true) {
        try {
          tmv3_operationPatchTask_(id, {Id:Number(id), StartDateTime:tmv3_strivenTaskDateTime_(ev.getStartTime()),
            DueDateTime:tmv3_strivenTaskDateTime_(ev.getEndTime())}, 'PREINSPECTIONAUTO');
          const after = tmv3_taskScheduleCheck_('PreInspection', ev.getStartTime(), ev.getEndTime(), id, tmv3_getTaskById_(id));
          row.result = after.startCheck === 'MATCH' && after.endCheck === 'MATCH' ? 'FIXED_VERIFIED' : 'PATCHED_NOT_VERIFIED';
          tmv3_audit_('PreInspection', ev.getId(), id, 'AUDIT_FIX_TASK_DATES', row.result, JSON.stringify({from:row.taskNow, to:row.eventIs}));
        } catch (e) { row.result = 'ERROR: ' + String(e.message || e).slice(0, 120); }
      } else row.result = 'PREVIEW';
      out.push(row);
    });
    // 2) plain-text Task # -> clickable link
    const plain = !ids.length && /Task #(\d{4,6})/.exec(tmv3_calendarReadableDescription_(desc));
    if (plain) {
      const id = plain[1], row = {kind:'LINK', when:fmt(ev.getStartTime()), title:title.slice(0, 50), taskId:id};
      let t = null; try { t = tmv3_getTaskById_(id); } catch (e) {}
      if (!t) row.result = 'SKIPPED: Task #' + id + ' not found';
      else if (Number(t['Task Type ID']) !== 105) row.result = 'SKIPPED: #' + id + ' is ' + t['Task Type'];
      else if (!cust || String(t['Customer ID']) !== cust) row.result = 'SKIPPED: #' + id + ' customer ' + t['Customer ID'] + ' ≠ title ' + (cust || 'none');
      else {
        const name = (title.split(/\s+-\s+/)[1] || '').trim();
        const plan = {links:[
          {key:'ORDER', url:'https://classicfireplace.striven.com/next/crm#/sales-orders?accountId=' + cust, label:'View Sales Orders – ' + name + ' (#' + cust + ')'},
          {key:'TASK', url:'https://classicfireplace.striven.com/Tasks/TaskInfo.aspx?TaskID=' + id, label:'Task #' + id + ' – ' + t['Name']}]};
        const organizer = (stephen && stephen.getEventById(ev.getId())) || ev;
        const next = tmv3_preInspectionClickableManagedDescription_(String(organizer.getDescription() || ''), plan).description;
        row.taskName = t['Name'];
        if (S.write === true) {
          organizer.setDescription(next);
          Utilities.sleep(2000);
          row.result = /TaskID=/.test(String(shared.getEventById(ev.getId()).getDescription() || '')) ? 'LINKED_VERIFIED' : 'LINKED_ON_ORGANIZER_COPY';
          tmv3_audit_('PreInspection', ev.getId(), id, 'AUDIT_FIX_LINK', row.result, t['Name']);
        } else row.result = 'PREVIEW';
      }
      out.push(row);
    }
  });
  out.forEach(function(r) { Logger.log('PI_AUDIT_FIX ' + r.kind + ' | ' + r.when + ' | ' + r.title + ' | #' + r.taskId +
    (r.kind === 'DATES' ? ' (' + r.taskStatus + ') ' + r.taskNow + ' → ' + r.eventIs : ' ' + (r.taskName || '')) + ' | ' + r.result); });
  Logger.log('PI_AUDIT_FIX_SUMMARY=' + JSON.stringify({write:S.write === true, dates:out.filter(function(r) { return r.kind === 'DATES'; }).length,
    links:out.filter(function(r) { return r.kind === 'LINK'; }).length}));
  return out;
}

function tmp_oneTimeAllIncomplete() {
  // 1. Share every rep-booked pre-inspection still only on Stephen's calendar (proven or incomplete), no notifications.
  const share = tmv3_piAutoShareProvenOffShared_();
  Logger.log('AUTO-SHARE ' + JSON.stringify({candidates:share.candidates, shared:share.shared, events:share.events, unproven:share.unproven, errors:share.errors}));
  // 2. Every CF Preinspects event from today on with no task link, plus anything waiting for review.
  const pending = JSON.parse(PropertiesService.getScriptProperties().getProperty('TMV3_PI_PENDING_EVENTS') || '[]');
  const targets = tmv3_preInspectionIntakeRecords_().filter(function(r) {
    return !/TaskID=\d+/i.test(String(r.rawDescription || '')) || pending.indexOf(r.eventId) >= 0;
  });
  Logger.log('INCOMPLETE ' + targets.length + ': ' + targets.map(function(r) { return r.title; }).join(' | '));
  targets.forEach(function(rec) {
    const began = Date.now(); let r;
    do { r = tmv3_reconcilePreInspectionEvent(rec.eventId); if (r.status !== 'LOCK_BUSY') break; Utilities.sleep(20000); }
    while (Date.now() - began < 240000);
    Logger.log('EVENT ' + rec.title + ' → ' + JSON.stringify({status:r.status, writes:r.writes,
      results:(r.results || []).map(function(x) { return {taskId:x.taskId, status:x.status || x.plan, blocker:x.blocker, error:x.error}; })}));
  });
}



// Install Calendar Pre-Inspection link + exact Inspector Notes regression.
// Read-only: no Striven, Calendar or mail calls. Run tmv3_installPreInspectionLinkRegression.
function tmv3_installPreInspectionLinkRegression() {
  const results = [];
  function check(name, ok, detail) {
    results.push({ name:name, status:ok ? 'PASS' : 'FAIL', detail:ok ? '' : String(detail || '') });
  }
  function task(id, start, extra) {
    return Object.assign({
      'Task ID':String(id), 'Task Type ID':'105', 'Customer ID':'63382',
      'Location ID':'900', 'Status':'Open', 'Name':'Jackie Joachim - 30 Holmcrest Trail, Toronto - (416) 500-5708',
      'Start':start, 'Due':start
    }, extra || {});
  }
  const install = { customerId:'63382', locationId:'900', start:'2026-12-09T13:00:00-05:00' };
  const withNotes = { description:'<p>Measured opening 36&quot; x 24&quot;; custom trim required.</p>' };
  const noNotes = { description:'<p>&nbsp;</p>', infoCustomFields:[{ id:854, value:'No' }] };
  const done = { Status:'Done' };

  const latest = tmv3_installSelectPreInspectionTask_([
    task(20100, '2026-11-01T10:00:00-05:00', done),
    task(20239, '2026-12-02T17:00:00-05:00', done),
    task(20240, '2026-12-03T10:00:00-05:00'),
    task(20300, '2027-01-15T10:00:00-05:00', done),
    task(20301, '2026-12-05T10:00:00-05:00', { Status:'Cancelled' }),
    task(20302, '2026-12-06T10:00:00-05:00', { 'Task Type ID':'7', Status:'Done' }),
    task(20303, '2026-12-07T10:00:00-05:00', { 'Customer ID':'1', Status:'Done' })
  ], install, { '20100':withNotes, '20239':withNotes, '20240':withNotes, '20300':withNotes });
  check('PICKS_LATEST_COMPLETED_BEFORE_INSTALL_SKIPS_OPEN',
    latest.task && latest.task['Task ID'] === '20239' && latest.status === 'VERIFIED_COMPLETED_WITH_NOTES' &&
      latest.candidates === 2,
    JSON.stringify(latest));

  const skipNoNotes = tmv3_installSelectPreInspectionTask_([
    task(20100, '2026-11-01T10:00:00-05:00', done),
    task(20239, '2026-12-02T17:00:00-05:00', done)
  ], install, { '20100':{ infoCustomFields:[{ id:852, value:'Chimney liner needed, gas line 3/8' }] }, '20239':noNotes });
  check('SKIPS_COMPLETED_WITHOUT_NOTES',
    skipNoNotes.task && skipNoNotes.task['Task ID'] === '20100' && skipNoNotes.notes.join() === 'FIELD_852',
    JSON.stringify(skipNoNotes));

  const allNoNotes = tmv3_installSelectPreInspectionTask_([task(20239, '2026-12-02T17:00:00-05:00', done)],
    install, { '20239':noNotes });
  check('NO_LINK_WHEN_NO_NOTES', allNoNotes.task === null && allNoNotes.status === 'NO_NOTES_ON_COMPLETED_PREINSPECTION',
    JSON.stringify(allNoNotes));

  const openOnly = tmv3_installSelectPreInspectionTask_([task(20239, '2026-12-02T17:00:00-05:00')],
    install, { '20239':withNotes });
  check('NO_LINK_WHEN_NOT_COMPLETED', openOnly.task === null && openOnly.status === 'NO_COMPLETED_PREINSPECTION',
    JSON.stringify(openOnly));

  const location = tmv3_installSelectPreInspectionTask_([
    task(20239, '2026-12-02T17:00:00-05:00', { 'Location ID':'111', Status:'Done' }),
    task(20100, '2026-11-01T10:00:00-05:00', done)
  ], install, { '20239':withNotes, '20100':withNotes });
  check('PREFERS_INSTALL_LOCATION', location.task && location.task['Task ID'] === '20100', JSON.stringify(location));

  const noCustomer = tmv3_installSelectPreInspectionTask_([task(20239, '2026-12-02T17:00:00-05:00', done)], {}, {});
  check('NO_CUSTOMER_NO_LINK', noCustomer.task === null && noCustomer.status === 'NO_CUSTOMER', JSON.stringify(noCustomer));

  const eventRecord = {
    vertical:'Install', eventId:'evt-install', start:new Date('2026-12-09T13:00:00-05:00'),
    calendarId:TMV3.VERTICALS.Install.calendarIds[0], title:'SO#587236 - Jackie Joachim - (416) 500-5708'
  };
  const resolved = { taskId:'20237', task:'SO#587236 - Jackie Joachim - (416) 500-5708' };
  const plan = tmv3_buildCalendarLinkPlan_(
    Object.assign({}, eventRecord, { preInspectionTask:latest.task }), [resolved]);
  check('PLAN_HAS_INSTALL_THEN_PREINSPECTION',
    plan.links.map(function(l) { return l.key; }).join(',') === 'TASK_20237,PREINSPECTION_TASK',
    JSON.stringify(plan.links));

  const planWithout = tmv3_buildCalendarLinkPlan_(eventRecord, [resolved]);
  check('PLAN_UNCHANGED_WITHOUT_PREINSPECTION',
    planWithout.links.map(function(l) { return l.key; }).join(',') === 'TASK_20237',
    JSON.stringify(planWithout.links));

  const authored = 'SO #587236 - Valor RetroFire - Kyle Install';
  const legacy = authored + '<br><br>------- Install Striven Task Link -------<br><br>' +
    '<a href="' + TMV3.TASK_URL_BASE + '20237">Task #20237 - SO#587236 - Jackie Joachim - (416) 500-5708</a>' +
    '<br><br>------------------------------------';
  const desired = tmv3_managedCalendarDescription_(legacy, plan);
  const expected = authored + '<br><br>------- Install Striven Task Link -------<br><br>' +
    '<a href="' + TMV3.TASK_URL_BASE + '20237">Task #20237 - SO#587236 - Jackie Joachim - (416) 500-5708</a>' +
    '<br><br>------- Preinspection Striven Task Link -------<br><br>' +
    '<a href="' + TMV3.TASK_URL_BASE + '20239">Task #20239 - Jackie Joachim - 30 Holmcrest Trail, Toronto - (416) 500-5708</a>' +
    '<br><br>------------------------------------';
  check('BLOCK_ADDS_PREINSPECTION_SECTION', desired === expected, desired);
  check('BLOCK_IDEMPOTENT', tmv3_managedCalendarDescription_(desired, plan) === desired, 'rewrite changed an already-correct block');
  check('BLOCK_PRESERVED_WITHOUT_PREINSPECTION',
    tmv3_managedCalendarDescription_(legacy, planWithout) === legacy, 'Install-only block was rewritten');

  // Exact Inspector Notes (custom field found by name) + Task Details, verbatim.
  const inspected = {
    description:'<p>Hey Steve &amp; Colleen, quote for</p><ul><li>G3.5</li><li>Roxul $350</li></ul>',
    infoCustomFields:[
      { id:854, name:'Install Notes', value:'No' },
      { id:860, name:'Inspector Notes', value:'Arch is large<br>RetroFire suggested &amp; brick <b>cutting</b> for G3' }
    ]
  };
  const exact = tmv3_installSelectPreInspectionTask_([task(20072, '2026-11-20T10:00:00-05:00', done)],
    install, { '20072':inspected });
  check('INSPECTOR_NOTES_EXACT_TEXT',
    exact.notesText && exact.notesText.inspectorNotes === 'Arch is large\nRetroFire suggested & brick cutting for G3' &&
      exact.notesText.taskDetails === 'Hey Steve & Colleen, quote for\n\n- G3.5\n- Roxul $350' &&
      exact.notes.indexOf('INSPECTOR_NOTES') >= 0,
    JSON.stringify(exact));

  const onlyInspector = tmv3_installSelectPreInspectionTask_([task(20072, '2026-11-20T10:00:00-05:00', done)],
    install, { '20072':{ description:'', infoCustomFields:[{ Id:999, Name:'Inspector Notes', Value:'Needs power vent' }] } });
  check('INSPECTOR_NOTES_ALONE_QUALIFIES',
    onlyInspector.task && onlyInspector.notes.join() === 'INSPECTOR_NOTES', JSON.stringify(onlyInspector));

  const notedPlan = tmv3_buildCalendarLinkPlan_(
    Object.assign({}, eventRecord, { preInspectionTask:exact.task, preInspectionNotes:exact.notesText }), [resolved]);
  const noted = tmv3_managedCalendarDescription_(legacy, notedPlan);
  const notedExpected = authored + '<br><br>------- Install Striven Task Link -------<br><br>' +
    '<a href="' + TMV3.TASK_URL_BASE + '20237">Task #20237 - SO#587236 - Jackie Joachim - (416) 500-5708</a>' +
    '<br><br>------- Preinspection Striven Task Link -------<br><br>' +
    '<a href="' + TMV3.TASK_URL_BASE + '20072">Task #20072 - Jackie Joachim - 30 Holmcrest Trail, Toronto - (416) 500-5708</a>' +
    '<br><br>Inspector Notes:<br>Arch is large<br>RetroFire suggested &amp; brick cutting for G3' +
    '<br><br>Task Details:<br>Hey Steve &amp; Colleen, quote for<br><br>- G3.5<br>- Roxul $350' +
    '<br><br>------------------------------------';
  check('BLOCK_RENDERS_EXACT_NOTES', noted === notedExpected, noted);
  check('NOTES_BLOCK_IDEMPOTENT', tmv3_managedCalendarDescription_(noted, notedPlan) === noted, 'rewrite changed a correct notes block');
  check('LINK_WITHOUT_NOTES_IS_UPGRADED', tmv3_managedCalendarDescription_(desired.replace('20239', '20072'), notedPlan) === notedExpected,
    'existing link-only block was not upgraded with the notes');
  const edited = Object.assign({}, exact.notesText, { inspectorNotes:'Arch is large\nUPDATED by Stephen' });
  const editedPlan = tmv3_buildCalendarLinkPlan_(
    Object.assign({}, eventRecord, { preInspectionTask:exact.task, preInspectionNotes:edited }), [resolved]);
  check('CHANGED_NOTES_REWRITTEN', tmv3_managedCalendarDescription_(noted, editedPlan).indexOf('UPDATED by Stephen') >= 0,
    'stale notes were kept');

  const failed = results.filter(function(r) { return r.status !== 'PASS'; });
  return { status:failed.length ? 'FAIL' : 'PASS', total:results.length, failed:failed, results:results };
}


function tmv3_logInstallPreInspectionLinkRegression() {
  const r = tmv3_installPreInspectionLinkRegression();
  console.log(r.status + ' — ' + (r.total - r.failed.length) + '/' + r.total + ' checks passed');
  r.failed.forEach(function(f) { console.log('FAIL ' + f.name + ': ' + f.detail); });
  if (r.status !== 'PASS') throw new Error('Install Pre-Inspection regression failed: ' + r.failed.map(function(f){return f.name;}).join(', '));
}







// ---------------------------------------------------------------------------
// Install Pre-Inspection link probe. READ ONLY: Striven GETs/searches and a
// Calendar read; no Striven, Calendar, Sheet or audit writes.
// Shows, per Install event: TMV3's fresh plan, and which completed
// Pre-Inspection task (with notes) would be linked, plus the sweep cursor.
// ---------------------------------------------------------------------------
function tmv3_probeInstallPreInspectionLinks() {
  const eventIds = [
    '66b4957d1o7cb5o09ved9aqmlg', // Jacobs
    '4f26g2cbuvmp2a1ce8uslm4qkt', // Rogers
    '03jjlmms0g48d34i4bkefuicig', // Wilson
    '3eveae1u91bm27e132sen4ck0f', // Cope
    '65bc2ld8joonni9k2n9p36shid', // Doyle
    '3ghcu1rju7335vs8daqm27qitd', // McMillan
    '7ena3mh0v8b62pk6p5enq1bd7l', // David Wong
    '768u567u7ktfth6u73jpo3olmg', // Oliver
    '7iunuj9fjhohgq0csm70b4jt0d', // Chambers / Gillies
    '0nvtev2pjasdl8djs7d1rbi2pp', // Boudreau
    '4g30t7j86m9cs9iruhtcj9ogkm', // Norton
    '0s85v7gp0vq4igibf05qo6gvc4', // Kilian
    '14aofv8bticlpb7qs1r74n0g6s'  // Ballinger
  ];
  const props = PropertiesService.getScriptProperties();
  console.log('Install sweep state: ' + (props.getProperty('TMV3_VERTICAL_SWEEP_Install') || 'none'));
  eventIds.forEach(function(id) {
    const out = { eventId: id };
    try {
      const plans = tmv3_step7FreshPlansForEvent_('Install', id);
      const p = plans[0] || {};
      out.plans = plans.map(function(x) {
        return { taskId: x.taskId, plan: x.plan, blocker: x.blocker || '', actions: x.actions, disposition: x.disposition };
      });
      const install = { customerId: tmv3_clean_(p.expectedCustomerId), locationId: tmv3_clean_(p.expectedLocationId), start: p.calendarStart };
      out.customerId = install.customerId;
      if (/^[1-9]\d*$/.test(install.customerId)) {
        const tasks = tmv3_searchPreInspectionTasks_({ 'Customer ID': install.customerId });
        const rawById = {};
        tmv3_installRankPreInspectionTasks_(tasks, install).slice(0, 5).forEach(function(t) {
          rawById[tmv3_clean_(t['Task ID'])] = tmv3_rawTaskById_(t['Task ID']);
        });
        const sel = tmv3_installSelectPreInspectionTask_(tasks, install, rawById);
        out.preInspection = {
          status: sel.status,
          candidates: sel.candidates,
          allType105: tasks.map(function(t) { return t['Task ID'] + ':' + t['Status'] + ':' + String(t['Start'] || '').slice(0, 10); }),
          linkedTaskId: sel.task ? sel.task['Task ID'] : '',
          sources: sel.notes || [],
          inspectorNotesChars: sel.notesText ? sel.notesText.inspectorNotes.length : 0,
          taskDetailsChars: sel.notesText ? sel.notesText.taskDetails.length : 0
        };
        // Which custom fields exist on the linked task (names only), to confirm "Inspector Notes".
        if (sel.task) {
          out.preInspection.customFieldNames = tmv3_infoCustomFieldsRaw_(rawById[tmv3_clean_(sel.task['Task ID'])])
            .map(function(f) { return tmv3_fieldId_(f) + '=' + tmv3_clean_(tmv3_first_(f, ['name','Name','fieldName','FieldName','label','Label'])); });
        }
      }
    } catch (err) {
      out.error = String(err && err.message || err);
    }
    console.log(JSON.stringify(out));
  });
}


// READ-ONLY. Paste at the bottom of your existing 95_PI_Operator_Tests.gs (same file as the first probe).
// Shows why the Install sweep has not started a new pass since Dec 10 08:14.
// Writes nothing to Striven, Calendars, Sheets or Script Properties.
function tmv3_probeInstallSlotHealth() {
  const props = PropertiesService.getScriptProperties();
  const json = function(key) { try { return JSON.parse(props.getProperty(key) || 'null'); } catch (e) { return props.getProperty(key); } };
  Logger.log('Triggers: ' + JSON.stringify(ScriptApp.getProjectTriggers().map(function(t) { return t.getHandlerFunction(); })));
  Logger.log('API budget: ' + JSON.stringify(tmv3_strivenApiBudgetStatus_()));
  Logger.log('Slot chain: ' + JSON.stringify(json('TMV3_SLOT_CHAIN')));
  Logger.log('Install sweep: ' + JSON.stringify(json('TMV3_VERTICAL_SWEEP_Install')));
  const recent = json('TMV3_VERTICAL_RESULT_Install');
  if (recent && recent.results) recent.results = recent.results.map(function(r) { return {eventId:r.eventId, status:r.status, error:String(r.error || '').slice(0, 160)}; });
  Logger.log('Install last result: ' + JSON.stringify(recent));
  // Last 25 slot-level TM Audit rows (no per-event rows).
  const sh = tmv3_sheet_(TMV3.SHEETS.AUDIT), last = sh.getLastRow();
  const from = Math.max(2, last - 4000);
  const rows = sh.getRange(from, 1, last - from + 1, 7).getValues().filter(function(r) {
    return ['STANDARD_DAILY_SLOT', 'SLOT_CHAIN', 'SOURCE_REFRESH'].indexOf(String(r[4])) >= 0 ||
      (String(r[1]) === 'Install' && String(r[4]) === 'VERTICAL_AUTO');
  }).slice(-25);
  rows.forEach(function(r) {
    Logger.log([Utilities.formatDate(new Date(r[0]), TMV3_TIMEZONE, 'MMM d HH:mm'), r[1], r[4], r[5], String(r[6]).slice(0, 400)].join(' | '));
  });
}



// Read-only. Paste at the end of 95_PI_Operator_Tests.gs and run
// tmv3_probePreInspectionFulton. Explains why the Matt Fulton (Jan 6)
// Pre-Inspection event is not picked up by the automation. Writes nothing.
function tmv3_probePreInspectionFulton() {
  const eventId = '3vini196k3fnve7j8iub0o1ifn@google.com';
  const cfg = TMV3.VERTICALS.PreInspection;
  const source = tmv3_verticalCalendars_('PreInspection', cfg)[0];
  const props = PropertiesService.getScriptProperties();
  try {
    const event = CalendarApp.getCalendarById(source.calendarId).getEventById(eventId);
    console.log('event found on CF Preinspects: ' + !!event);
    const record = event && tmv3_calendarEvent_('PreInspection', cfg, source, event, {applyEligibility:false});
    console.log('record: ' + JSON.stringify(record ? {
      eventId:record.eventId, start:tmv3_iso_(record.start), title:record.title,
      customerNumber:record.customerNumber, phone:record.phone, location:record.location,
      calendarRole:record.calendarRole, fingerprint:record.fingerprint,
      nonCustomer:tmv3_step2PreInspectionNonCustomer_(record)
    } : null));
  } catch (e) {
    console.log('record error: ' + (e && e.stack || e));
  }
  try {
    const records = tmv3_preInspectionIntakeRecords_({});
    console.log('intake records ' + records.length + ': ' + records.map(function(r) {
      return r.eventId.slice(0, 10) + ' ' + tmv3_iso_(r.start).slice(0, 10);
    }).join(' | '));
    console.log('Fulton in intake: ' + records.some(function(r) { return r.eventId === eventId; }));
  } catch (e) {
    console.log('intake error: ' + (e && e.stack || e));
  }
  console.log('done marker: ' + props.getProperty('TMV3_PI_DONE_' + tmv3_hash_(eventId)));
  console.log('pending events: ' + props.getProperty('TMV3_PI_PENDING_EVENTS'));
  console.log('sweep state: ' + props.getProperty('TMV3_PI_SWEEP_STATE'));
}




function zz_fixGatesKassAndRichardson() {
  [
    '4c88kuh68lu8ha9phdeacvgob5@google.com', // Niina Gates-Kass -> Location 59254
    '2ucg5091oeucnjd2cfsin53v74@google.com'  // Emily Richardson -> Task #20125
  ].forEach(function(id) {
    const result = tmv3_reconcilePreInspectionEvent(id);
    Logger.log(id + '\n' + JSON.stringify(result, null, 1));
  });
}





function zz_traceGatesKass() {
  const orig = tmv3_fetchJson_;
  const calls = [];
  tmv3_fetchJson_ = function(url, opts) {
    const method = String((opts && opts.method) || 'get').toUpperCase();
    calls.push(method + ' ' + url);
    try {
      return orig(url, opts);
    } catch (e) {
      Logger.log('FAILED: ' + method + ' ' + url +
        '\nPAYLOAD: ' + String((opts && opts.payload) || '').slice(0, 2000) +
        '\nERROR: ' + String(e).slice(0, 800));
      throw e;
    }
  };
  try {
    const r = tmv3_reconcilePreInspectionEvent('4c88kuh68lu8ha9phdeacvgob5@google.com');
    Logger.log('RESULT: ' + JSON.stringify(r).slice(0, 1500));
  } finally {
    tmv3_fetchJson_ = orig;
    Logger.log('CALLS (' + calls.length + '):\n' + calls.join('\n'));
  }
}



function zz_checkPaste() {
  Logger.log('10_Shared_Core new: ' + (String(tmv3_locationFullAddress_).indexOf('lead') > 0));
  Logger.log('30_PreInspection new: ' + (String(tmv3_preInspectionOptionalOrderLocationEvidence_).indexOf('ORDER_LOOKUP_FAILED') > 0));
}



function zz_stireTravis() {
  const id = '1ncidu581avvdfbe45fh77ph92@google.com';
  const plans = tmv3_step7FreshPlansForEvent_('Service', id);
  Logger.log('PLAN: ' + JSON.stringify(plans.map(function(p) {
    return {plan:p.plan, blocker:p.blocker, taskId:p.taskId, evidence:p.evidence,
            customer:p.expectedCustomerId, location:p.expectedLocationId, order:p.expectedOrderId};
  }), null, 1));
  if (plans.length === 1 && !plans[0].blocker) {
    const r = tmv3_verticalProductionCycle_('Service', {eventIds:[id], force:true, reason:'TARGETED_RECONCILIATION'});
    Logger.log('RUN: ' + JSON.stringify(r).slice(0, 3000));
  }
}