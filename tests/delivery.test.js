// Node harness for apps-script/50_Delivery.gs. Run: node --test tests/
// Loads the real .gs source into a sandbox with Apps Script services mocked. No network, no Google.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const dir = path.join(__dirname, '..', 'apps-script');
const core = fs.readFileSync(path.join(dir, '10_Shared_Core.gs'), 'utf8');
const delivery = fs.readFileSync(path.join(dir, '50_Delivery.gs'), 'utf8');

function grab(name) {
  const i = core.indexOf('function ' + name + '(');
  if (i < 0) throw Error('missing ' + name);
  return core.slice(i, core.indexOf('\n}\n', i) + 3);
}

const DELIVERY_ASSIGNEES = [
  {employeeId:18, name:'John Hoang', patterns:['john', 'john hoang']},
  {employeeId:1, name:'Jay Scott', patterns:['jay', 'jay scott']},
  {employeeId:15, name:'Stephen Foley', patterns:['sf', 'stephen', 'steven', 'stephen foley', 'steven foley']},
  {employeeId:20, name:'Spencer', patterns:['spencer']},
  {employeeId:9, name:'Thang', patterns:['thang']},
  {employeeId:6, name:'Pramodh', patterns:['pramodh']},
  {employeeId:26, name:'Matthew Thompson', patterns:['matt', 'matthew', 'matthew thompson']},
  {employeeId:null, name:'Aiden', patterns:['aiden'], ignoreAssignment:true}
];

/** Fresh sandbox. `env` overrides any mock. */
function load(env) {
  const props = {};
  const mail = [];
  const audits = [];
  const ctx = Object.assign({
    console,
    Logger:{log() {}},
    TMV3_TIMEZONE:'America/Toronto',
    TMV3:{VERTICALS:{Delivery:{sheet:'Delivery', lookbackDays:0, lookaheadDays:365,
      calendarIds:['cal-1'], assignees:DELIVERY_ASSIGNEES}},
      OPERATIONS:{verticalFailureAlertEmail:'ops@example.invalid'}},
    TMV3_STEP1_HEADERS:['Calendar Start', 'Event ID', 'Name'],
    PropertiesService:{getScriptProperties:() => ({
      getProperty:k => (k in props ? props[k] : null),
      setProperty:(k, v) => { props[k] = String(v); },
      deleteProperty:k => { delete props[k]; }
    })},
    MailApp:{getRemainingDailyQuota:() => 100, sendEmail:m => mail.push(m)},
    Utilities:{formatDate:d => d.toISOString().slice(0, 10)},
    SpreadsheetApp:{flush() {}},
    tmv3_audit_:(...a) => audits.push(a),
    tmv3_brandSubject_:(v, s) => s,
    tmv3_verticalRunSummary_:(slot, r) => JSON.stringify({slot, status:r.status}),
    tmv3_verticalClearFollowOn_() {},
    TMV3_VERTICAL_FOLLOW_ON:{}
  }, env || {});
  vm.createContext(ctx);
  vm.runInContext([grab('tmv3_clean_'), grab('tmv3_stripPhonesForOrderParsing_'), delivery].join('\n'), ctx);
  ctx.__props = props; ctx.__mail = mail; ctx.__audits = audits;
  return ctx;
}

// ----------------------------------------------------------------------------------------------
// Sales Order parser
// ----------------------------------------------------------------------------------------------
// Date-shaped cases are built from today's date so they stay valid in any year.
const NOW = new Date();
const p2 = n => String(n).padStart(2, '0');
const DD = p2(NOW.getDate() > 12 ? NOW.getDate() : 16), MM = p2(NOW.getMonth() + 1), YY = p2(NOW.getFullYear() % 100);
const ORDER_CASES = [
  // [title, expected, why]
  ['SO 585729 Smith', '585729', 'plain label'],
  ['SO#585729 Smith', '585729', 'hash'],
  ['SO: 585729 Smith', '585729', 'colon'],
  ['SO-585729 Smith', '585729', 'dash'],
  ['S/O 585729 Smith', '585729', 'S/O'],
  ['S.O. 585729 Smith', '585729', 'S.O.'],
  ['Sales Order No. 585729 Smith', '585729', 'Sales Order No.'],
  ['sales order number 585729 smith', '585729', 'Sales Order, any case'],
  ['so# 585729 smith', '585729', 'lowercase with marker'],
  ['so 585729 smith', '585729', 'lowercase bare, 6 digits'],
  ['so 2025 we deliver Smith', '', 'lowercase bare, 4 digits is not a label'],
  ['SO 2025 Smith', '2025', 'uppercase 4 digits still a label'],
  ['SO 585729 / SO 585730 Smith delivery', '', 'two labelled Sales Orders'],
  ['SO 585729 & 585730 Smith', '', 'list after a label'],
  ['SO 585729, 585730 and 585731 Smith', '', 'longer list'],
  ['SO 585729 Smith Order #585111', '', 'Sales Order and a different Order #'],
  ['Sales Order 585729 Smith', '585729', 'Sales Order also matches Order (same number)'],
  ['SO 585729 SO#585729 Smith', '585729', 'same number twice'],
  ['Order #585729 Smith', '585729', 'Order #'],
  ['Back Order #585729 Smith', '', 'back order'],
  ['Back-Order 585729 Smith', '', 'back-order'],
  ['B/O 585729 Smith', '', 'B/O'],
  ['Change Order 585729 Smith', '', 'change order'],
  ['Special Order #585729 Smith', '', 'special order'],
  ['Job #585729 Smith', '', 'job'],
  ['Ref #585729 Smith', '', 'ref'],
  ['Ticket 585729 Smith', '', 'ticket'],
  ['Model DVX36 SN 585729 Smith', '', 'model + serial'],
  ['Smith S/N: 585729', '', 'S/N'],
  ['Acct 585729 Smith', '', 'account'],
  ['Permit #585729 Smith', '', 'permit'],
  ['Work Order 585729 Smith', '', 'work order'],
  ['PO 585729 Smith', '', 'purchase order'],
  ['Invoice #585729 Smith', '', 'invoice'],
  ['Quote 585729 Smith', '', 'quote'],
  ['Task #585729 Smith', '', 'task'],
  ['Smith Cust #48812 SO#585729', '585729', 'customer number removed first'],
  ['Cust #485729 SO 585729 Smith', '585729', 'customer number is 6 digits too'],
  ['Smith #48812 #585729', '', 'two unlabelled #numbers'],
  ['Smith #585729', '585729', 'one unlabelled #number'],
  ['Smith 585729', '585729', 'one bare 6-digit number'],
  ['Smith 585729 585730', '', 'two bare 6-digit numbers'],
  ['Smith delivery ' + DD + MM + YY, '', 'bare DDMMYY date'],
  ['Smith delivery ' + YY + MM + DD, '', 'bare YYMMDD date'],
  ['Smith delivery ' + MM + DD + YY, '', 'bare MMDDYY date'],
  ['Smith 905-555-1234 585729', '585729', 'phone removed'],
  ['Smith (416) 555-1234 x22 585729', '585729', 'phone with extension removed'],
  ['Smith https://striven.example/so/585730 SO 585729', '585729', 'http link removed'],
  ['Smith www.striven.example/585730 SO 585729', '585729', 'www link removed'],
  ['SO 585729 Task 585730', '585729', 'task number ignored'],
  ['ALSO 585729 Smith', '585729', 'ALSO is not a label; bare fallback'],
  ['Smith', '', 'nothing'],
  ['', '', 'empty']
];

test('Sales Order parser', async t => {
  const ctx = load();
  for (const [title, want, why] of ORDER_CASES) {
    await t.test(why + ': ' + title, () => {
      assert.equal(ctx.tmv3_extractLegacyDeliveryOrderNumber_(title), want);
    });
  }
});

test('ambiguous result reports its candidates', () => {
  const r = load().tmv3_deliveryOrderNumberCandidates_('SO 585729 & 585730 Smith', NOW);
  assert.equal(r.ambiguous, true);
  assert.equal(r.source, 'LABELLED');
  assert.deepEqual(Array.from(r.candidates), ['585729', '585730']);
});

// ----------------------------------------------------------------------------------------------
// Customer name parser
// ----------------------------------------------------------------------------------------------
const NAME_CASES = [
  ['SO No. 585729 John Smith delivery', 'John Smith', 'customer called John keeps his name'],
  ['Sales Order Number 585729 Smith', 'Smith', 'long label removed'],
  ['Fire and Ice Fireplace Ltd SO 585729', 'Fire and Ice Fireplace Ltd', 'business name kept'],
  ['Jay Patel SO 585729', 'Jay Patel', 'staff first name inside a customer name kept'],
  ['Smith — SO 585729', 'Smith', 'em dash'],
  ['Smith Cust #48812 PO 99881 SO 585729', 'Smith', 'customer and PO numbers removed'],
  ['Customer - Jay & SF / Pramodh', 'Customer', 'staff assignee part removed'],
  ['Customer - John & Aiden 2-3', 'Customer', 'staff + time range'],
  ['Customer - Matthew Thompson', 'Customer', 'full staff name'],
  ['Customer delivery 2-3', 'Customer', 'job word + time'],
  ['(John) Smith SO 585729', 'Smith', 'staff in parentheses'],
  ['Smith 10am-12pm SO#585729 - Spencer', 'Smith', 'time range with am/pm'],
  ['Smith Unit 5-12 Main St', 'Smith Unit 5-12 Main St', 'unit range is an address, not a time'],
  ['Smith-Jones SO 585729', 'Smith-Jones', 'hyphenated name kept'],
  ['SO 585729 & 585730 Smith', 'Smith', 'Sales Order list removed'],
  ['Smith 905-555-1234 Fireplace delivery', 'Smith', 'phone + product word'],
  ['Smith https://striven.example/x', 'Smith', 'link removed'],
  ['', '', 'empty']
];

test('customer name parser', async t => {
  const ctx = load();
  for (const [title, want, why] of NAME_CASES) {
    await t.test(why + ': ' + title, () => {
      assert.equal(ctx.tmv3_deliveryLegacyCustomerName_(title), want);
    });
  }
});

test('staff list comes from config, not code', () => {
  const ctx = load();
  ctx.TMV3.VERTICALS.Delivery.assignees = [{name:'Zed', patterns:['zed']}];
  assert.equal(ctx.tmv3_deliveryLegacyCustomerName_('Smith - Zed'), 'Smith');
  assert.equal(ctx.tmv3_deliveryLegacyCustomerName_('Smith - Jay'), 'Smith Jay');
});

// ----------------------------------------------------------------------------------------------
// Step 3 guard
// ----------------------------------------------------------------------------------------------
test('anchor guard: title Sales Order differs from linked order', () => {
  const r = load().tmv3_deliveryAnchorReview_(
    {existingOrderId:'9001', orderNumber:'585730', calendarCustomerName:'Smith'},
    {'Order ID':'9001', 'Order Number':'585729'}, {Name:'Smith, Ann'});
  assert.equal(r.code, 'DELIVERY_TITLE_SO_LINK_CONFLICT');
});

test('anchor guard: linked order that agrees passes, even with a different name', () => {
  const r = load().tmv3_deliveryAnchorReview_(
    {existingOrderId:'9001', orderNumber:'585729', calendarCustomerName:'Builder Co'},
    {'Order ID':'9001', 'Order Number':'585729'}, {Name:'Smith, Ann'});
  assert.equal(r, null);
});

test('anchor guard: parsed Sales Order on a different customer goes to REVIEW', () => {
  const r = load().tmv3_deliveryAnchorReview_(
    {existingOrderId:'', orderNumber:'585729', calendarCustomerName:'Smith'},
    {'Order ID':'9001', 'Order Number':'585729'}, {Name:'Jones, Bob'});
  assert.equal(r.code, 'DELIVERY_SO_CUSTOMER_NAME_MISMATCH');
});

test('anchor guard: name matching tolerates order, case, accents and plurals', () => {
  const ctx = load();
  const ok = (cal, cust) => ctx.tmv3_deliveryAnchorReview_(
    {orderNumber:'585729', calendarCustomerName:cal}, {'Order ID':'1', 'Order Number':'585729'}, {Name:cust});
  assert.equal(ok('John Smith', 'Smith, John'), null);
  assert.equal(ok('ann o\'neil', 'ONeil Ann'), null);
  assert.equal(ok('Lefèvre', 'LEFEVRE, Marc'), null);
  assert.equal(ok('Thompsons', 'Thompson Homes'), null);
  assert.equal(ok('', 'Jones'), null, 'no name in the title: nothing to compare');
});

test('anchor guard: name check can be switched off by property', () => {
  const ctx = load();
  ctx.__props.TMV3_DELIVERY_SO_NAME_CHECK = 'OFF';
  assert.equal(ctx.tmv3_deliveryAnchorReview_(
    {orderNumber:'585729', calendarCustomerName:'Smith'},
    {'Order ID':'1', 'Order Number':'585729'}, {Name:'Jones'}), null);
});

// ----------------------------------------------------------------------------------------------
// Delivery tab rebuild
// ----------------------------------------------------------------------------------------------
function fakeSheet(initial) {
  let data = initial.map(r => r.slice());
  return {
    get data() { return data; },
    getLastRow:() => data.length,
    getLastColumn:() => data.reduce((m, r) => Math.max(m, r.length), 0),
    getRange:(row, col, nRows, nCols) => ({
      getValues:() => data.slice(row - 1, row - 1 + nRows).map(r => {
        const out = []; for (let c = 0; c < nCols; c++) out.push(r[col - 1 + c] === undefined ? '' : r[col - 1 + c]); return out;
      }),
      setValues:v => { v.forEach((r, i) => { data[row - 1 + i] = r.slice(); }); }
    }),
    clearContents:() => { data = []; }
  };
}

function pipelineEnv(sheet, decisions, extra) {
  return Object.assign({
    CalendarApp:{getCalendarById:id => (id === 'cal-1' ? {getName:() => 'Delivery', getEvents:() => []} : null)},
    tmv3_verticalCalendars_:(v, cfg) => cfg.calendarIds.map(calendarId => ({calendarId})),
    tmv3_calendarEvent_:() => null,
    tmv3_mergeLogicalCalendarRecords_:r => r,
    tmv3_step2CalendarRecords_:r => r,
    tmv3_step3BusinessAnchorRecords_:r => r,
    tmv3_step3AnchorIndex_:() => ({}),
    tmv3_step4IdentityRecords_:r => r,
    tmv3_step4IdentityIndex_:() => ({}),
    tmv3_step5TaskRecords_:r => r,
    tmv3_step5TaskIndex_:() => ({}),
    tmv3_step6DecisionRecords_:() => decisions.slice(),
    tmv3_step6OperatorRow_:d => [d.start, d.eventId, d.name],
    tmv3_sheet_:() => sheet,
    tmv3_replaceRows_:(name, headers, rows) => { sheet.clearContents(); sheet.getRange(1, 1, 1, 3).setValues([headers]); if (rows.length) sheet.getRange(2, 1, rows.length, 3).setValues(rows); },
    tmv3_step1FormatOperatorView_() {}
  }, extra || {});
}

const OLD = [['Calendar Start', 'Event ID', 'Name'], ['2026-12-01', 'old-1', 'Old']];

test('rebuild writes rows sorted by start, invalid dates last', () => {
  const sheet = fakeSheet(OLD);
  const ctx = load(pipelineEnv(sheet, [
    {start:'bad', eventId:'e3', name:'C'}, {start:'2026-12-18', eventId:'e2', name:'B'}, {start:'2026-12-17', eventId:'e1', name:'A'}]));
  const r = ctx.tmv3_deliveryRefreshView_('TEST');
  assert.equal(r.status, 'DELIVERY_VIEW_REFRESHED');
  assert.deepEqual(sheet.data.slice(1).map(x => x[1]), ['e1', 'e2', 'e3']);
  assert.ok(ctx.__props.TMV3_DELIVERY_VIEW_LAST_SUCCESS);
});

test('rebuild refuses to write a row without an Event ID', () => {
  const sheet = fakeSheet(OLD);
  const ctx = load(pipelineEnv(sheet, [{start:'2026-12-17', eventId:'', name:'A'}]));
  assert.throws(() => ctx.tmv3_deliveryRefreshView_('TEST'), /ROW_WITHOUT_EVENT_ID_NO_WRITE/);
  assert.deepEqual(sheet.data, OLD, 'tab untouched');
});

test('rebuild puts the old rows back when the write fails partway', () => {
  const sheet = fakeSheet(OLD);
  const ctx = load(pipelineEnv(sheet, [{start:'2026-12-17', eventId:'e1', name:'A'}], {
    tmv3_replaceRows_:() => { sheet.clearContents(); throw Error('Service Spreadsheets timed out'); }
  }));
  assert.throws(() => ctx.tmv3_deliveryRefreshView_('TEST'), /WRITE_FAILED_RESTORED:Service Spreadsheets timed out/);
  assert.deepEqual(sheet.data, OLD);
});

test('rebuild puts the old rows back when the read-back disagrees', () => {
  const sheet = fakeSheet(OLD);
  const ctx = load(pipelineEnv(sheet, [{start:'2026-12-17', eventId:'e1', name:'A'}], {
    tmv3_replaceRows_:(n, h, rows) => { sheet.clearContents(); sheet.getRange(1, 1, 1, 3).setValues([h]); sheet.getRange(2, 1, 1, 3).setValues([['x', 'WRONG', 'y']]); }
  }));
  assert.throws(() => ctx.tmv3_deliveryRefreshView_('TEST'), /RESTORED:DELIVERY_VIEW_ROW_READBACK_FAILED:row 2/);
  assert.deepEqual(sheet.data, OLD);
});

test('formatting failure keeps the new rows', () => {
  const sheet = fakeSheet(OLD);
  const ctx = load(pipelineEnv(sheet, [{start:'2026-12-17', eventId:'e1', name:'A'}], {
    tmv3_step1FormatOperatorView_() { throw Error('format boom'); }
  }));
  const r = ctx.tmv3_deliveryRefreshView_('TEST');
  assert.match(r.formatting, /FAILED: format boom/);
  assert.equal(sheet.data[1][1], 'e1');
});

test('unavailable calendar names the calendar ID', () => {
  const ctx = load(pipelineEnv(fakeSheet(OLD), []));
  ctx.TMV3.VERTICALS.Delivery.calendarIds = ['cal-missing'];
  assert.throws(() => ctx.tmv3_deliveryRefreshView_('TEST'), /DELIVERY_CALENDAR_UNAVAILABLE:cal-missing/);
});

test('bad lookback config fails clearly before reading anything', () => {
  const ctx = load(pipelineEnv(fakeSheet(OLD), []));
  ctx.TMV3.VERTICALS.Delivery.lookbackDays = 'two';
  assert.throws(() => ctx.tmv3_deliveryRefreshView_('TEST'), /DELIVERY_CONFIG_INVALID:lookbackDays=two/);
});

test('second failure in a row emails once; success resets the count', () => {
  const ctx = load(pipelineEnv(fakeSheet(OLD), []));
  ctx.TMV3.VERTICALS.Delivery.calendarIds = ['cal-missing'];
  assert.throws(() => ctx.tmv3_deliveryRefreshView_('S1'));
  assert.equal(ctx.__mail.length, 0);
  assert.throws(() => ctx.tmv3_deliveryRefreshView_('S2'));
  assert.equal(ctx.__mail.length, 1);
  assert.match(ctx.__mail[0].body, /cal-missing/);
  assert.throws(() => ctx.tmv3_deliveryRefreshView_('S3'));
  assert.equal(ctx.__mail.length, 1, 'once a day');
  ctx.TMV3.VERTICALS.Delivery.calendarIds = ['cal-1'];
  ctx.tmv3_deliveryRefreshView_('S4');
  assert.equal(ctx.__props.TMV3_DELIVERY_VIEW_FAILURES, undefined);
});

test('a failing alert never hides the original error', () => {
  const ctx = load(Object.assign(pipelineEnv(fakeSheet(OLD), []), {
    MailApp:{getRemainingDailyQuota:() => 100, sendEmail() { throw Error('mail down'); }}
  }));
  ctx.TMV3.VERTICALS.Delivery.calendarIds = ['cal-missing'];
  ctx.__props.TMV3_DELIVERY_VIEW_FAILURES = '5';
  assert.throws(() => ctx.tmv3_deliveryRefreshView_('S'), /DELIVERY_CALENDAR_UNAVAILABLE/);
});

// ----------------------------------------------------------------------------------------------
// Follow-on handler
// ----------------------------------------------------------------------------------------------
test('follow-on is retired while TMV3_VERTICAL_FOLLOW_ON is empty', () => {
  const ctx = load({tmv3_runFullVerticalSweep_() { throw Error('must not run'); }});
  assert.equal(ctx.tmv3_deliverySweepContinue().status, 'RETIRED_OUTSIDE_STANDARD_SLOTS');
});

test('follow-on, if re-enabled, logs a failed sweep instead of throwing', () => {
  const ctx = load({TMV3_VERTICAL_FOLLOW_ON:{Delivery:'tmv3_deliverySweepContinue'},
    tmv3_runFullVerticalSweep_() { throw Error('sweep boom'); }});
  const r = ctx.tmv3_deliverySweepContinue();
  assert.equal(r.status, 'ATTENTION');
  assert.equal(ctx.__audits[0][3], 'FOLLOW_ON_RUN');
});

// ----------------------------------------------------------------------------------------------
// Removed dead code stays removed; the shared core calls the guard.
// ----------------------------------------------------------------------------------------------
test('dead intake functions are gone', () => {
  assert.ok(!/function tmv3_deliverySweepIntake_|function tmv3_deliveryIntakeAttention_/.test(delivery));
});

test('Step 3 calls the Delivery guard before VERIFIED', () => {
  const body = grab('tmv3_step3ResolveOrderAnchor_');
  const hook = body.indexOf('tmv3_deliveryAnchorReview_(record, order, customer)');
  assert.ok(hook > 0 && hook < body.lastIndexOf("'ANCHOR_ORDER_VERIFIED'"));
});

// ----------------------------------------------------------------------------------------------
// Delivery Task names
// ----------------------------------------------------------------------------------------------
// The shared core as it was before the Delivery Task-name hooks: the same file with those two Delivery-only
// lines/blocks taken out, so the comparison needs no second copy of the 22,000-line core.
function coreWithoutDeliveryNameHooks() {
  const out = core
    .replace(/\n\s*\/\/ Delivery audit 2026-12-16 \(50_Delivery\.gs\): drop extra SO[\s\S]*?source=prepared\.source;\n    \}/, '')
    .replace(/\n\s*if\(record\.vertical==='Delivery' && typeof tmv3_deliveryTidyTaskName_==='function'\)standard=tmv3_deliveryTidyTaskName_\(standard\);/, '')
    .replace('let source=tmv3_clean_(options.sourceTaskTitle);', 'const source=tmv3_clean_(options.sourceTaskTitle);');
  if (/tmv3_deliveryPrepareTaskNameSource_|tmv3_deliveryTidyTaskName_/.test(out)) throw Error('hook strip failed');
  return out;
}

/** tmv3_desiredTaskName_ from a given core source, with Delivery helpers loaded and context stubbed. */
function namer(coreSource, approved, customerName, phone) {
  const g = n => { const i = coreSource.indexOf('function ' + n + '('); return coreSource.slice(i, coreSource.indexOf('\n}\n', i) + 3); };
  const ctx = load({tmv3_verifiedTitleContext_:r => ({verified:true, customerName:customerName || 'Scott Rutledge', address:'1 Main St',
    phone:phone || '416-555-0100', orderNumber:r.orderNumber}),
    TMV3_HARD_RULES:{PreInspection:{presentation:{taskTitleParts:[]}}, GLOBAL:{titleDelimiter:' - '}},
    tmv3_installTaskNameCustomer_:s => s});
  ctx.tmv3_deliveryApprovedSalesOrderNumbers_ = () => approved || {};
  vm.runInContext(g('tmv3_desiredTaskName_'), ctx);
  return (vertical, orderNumber, title) => ctx.tmv3_desiredTaskName_({vertical, orderNumber}, {sourceTaskTitle:title});
}

const NAPKITCHEN = 'SO#587350 - SO #583953: NAPKITCHEN - Scott Rutledge - -';

test('Delivery Task name: extra SO that is not Approved is removed (name matches the Customer)', () => {
  const r = namer(core)('Delivery', '587350', NAPKITCHEN);
  assert.equal(r.status, 'READY');
  assert.equal(r.value, 'SO#587350 - NAPKITCHEN - Scott Rutledge');
});

test('Delivery Task name: another job\'s name is not kept on this Customer\'s Task (Task 20531)', () => {
  const name = namer(core, {}, 'Michelle Scarlett', '905.251.0758');
  const r = name('Delivery', '587267', 'SO#587267 - SO #583953: NAPKITCHEN - Scott Rutledge - -');
  assert.equal(r.status, 'READY');
  assert.equal(r.value, 'SO#587267 - Michelle Scarlett - 905.251.0758');
  assert.equal(name('Delivery', '587267', r.value).value, r.value, 'stable on the next run');
});

test('Delivery Task name: renaming again changes nothing (no rename loop)', () => {
  const name = namer(core);
  const once = name('Delivery', '587350', NAPKITCHEN).value;
  assert.equal(name('Delivery', '587350', once).value, once);
});

test('Delivery Task name: extra SO in front, and several extras', () => {
  const name = namer(core, {}, 'John Smith');
  assert.equal(name('Delivery', '587350', 'SO #583953 - SO#587350 - Smith').value, 'SO#587350 - Smith');
  assert.equal(name('Delivery', '587350', 'SO#583953, SO#580001 - SO#587350 - Smith').value, 'SO#587350 - Smith');
});

test('Delivery Task name: another Approved SO in the name still goes to REVIEW', () => {
  const r = namer(core, {'583953':true})('Delivery', '587350', NAPKITCHEN);
  assert.equal(r.status, 'BLOCKED');
  assert.match(r.reason, /SO#583953, which is still an Approved Sales Order/);
});

test('Delivery Task name: verified SO missing from a multi-SO name still goes to REVIEW', () => {
  const r = namer(core)('Delivery', '590000', NAPKITCHEN);
  assert.equal(r.status, 'BLOCKED');
  assert.match(r.reason, /not the verified Sales Order SO#590000/);
});

test('Delivery Task name: clean names are left exactly as they are', () => {
  const name = namer(core);
  for (const t of ['SO#587350 - NAPKITCHEN - Scott Rutledge', 'SO#587350 – Smith-Jones – 416-555-0100'])
    assert.equal(name('Delivery', '587350', t).value, t);
});

test('Delivery Task name: single-SO name with empty parts is tidied', () => {
  assert.equal(namer(core)('Delivery', '587350', 'SO#587350: Smith - - ').value, 'SO#587350 - Smith');
});

test('Install and Service Task names are unchanged from the live code', () => {
  const live = coreWithoutDeliveryNameHooks();
  const titles = [NAPKITCHEN, 'SO#587350 - Smith', 'SO#587350 - SO#587350 - Smith', 'Smith - -', '', 'Level 2 - Smith'];
  for (const v of ['Install', 'Service'])
    for (const t of titles)
      assert.deepEqual(JSON.stringify(namer(core)(v, '587350', t)), JSON.stringify(namer(live)(v, '587350', t)), v + ': ' + t);
});

// ----------------------------------------------------------------------------------------------
// Held-CREATE release
// ----------------------------------------------------------------------------------------------
const HELD = {state:'UNCERTAIN', at:1797300000000, plan:'CREATE_TASK',
  error:'CREATE read-back did not converge to Step 7 NO_CHANGE; fresh plan is REVIEW_TASK_NAME_EVIDENCE.'};
const GOOD_PLAN = {taskId:20531, disposition:'MATCH_EXISTING', plan:'PATCH_TASK_NAME', actions:['PATCH_TASK_NAME', 'VERIFY_CALENDAR_LINKS'],
  blocker:'', customerCheck:'MATCH', orderCheck:'MATCH', actualTaskName:'SO#587267 - SO#583000 - Michelle Scarlett', desiredTaskName:'SO#587267 - Michelle Scarlett'};

function releaseEnv(held, plans) {
  const ctx = load({LockService:{getScriptLock:() => ({tryLock:() => true, releaseLock() {}})},
    tmv3_hash_:s => 'h:' + s, tmv3_statusNoteGet_:() => null, tmv3_step7FreshPlansForEvent_:() => plans});
  if (held) ctx.__props['TMV3_VERTICAL_EVENT_h:Delivery|ev1'] = JSON.stringify(held);
  return ctx;
}

test('held CREATE is released when the created Task is matched', () => {
  const ctx = releaseEnv(HELD, [GOOD_PLAN]);
  const r = ctx.tmv3_deliveryReleaseHeldCreate('ev1')[0];
  assert.equal(r.status, 'RELEASED');
  assert.equal(ctx.__props['TMV3_VERTICAL_EVENT_h:Delivery|ev1'], undefined);
  assert.equal(ctx.__audits[0][3], 'HELD_CREATE_RELEASED');
  assert.equal(ctx.__audits[0][4], 'PASS');
});

test('held CREATE stays held when a create would happen again, or anything does not match', () => {
  for (const bad of [
    [Object.assign({}, GOOD_PLAN, {actions:['CREATE_TASK']})],
    [Object.assign({}, GOOD_PLAN, {taskId:''})],
    [Object.assign({}, GOOD_PLAN, {customerCheck:'MISMATCH'})],
    [Object.assign({}, GOOD_PLAN, {blocker:'x'})],
    [GOOD_PLAN, Object.assign({}, GOOD_PLAN, {taskId:20999})],
    []
  ]) {
    const ctx = releaseEnv(HELD, bad);
    assert.equal(ctx.tmv3_deliveryReleaseHeldCreate('ev1')[0].status, 'NOT_RELEASED_CHECKS_FAILED');
    assert.ok(ctx.__props['TMV3_VERTICAL_EVENT_h:Delivery|ev1']);
  }
});

test('other kinds of hold are never released', () => {
  const ctx = releaseEnv(Object.assign({}, HELD, {error:'Fresh Location ownership mismatch'}), [GOOD_PLAN]);
  assert.equal(ctx.tmv3_deliveryReleaseHeldCreate('ev1')[0].status, 'NOT_RELEASED_DIFFERENT_HOLD');
  assert.equal(releaseEnv(null, [GOOD_PLAN]).tmv3_deliveryReleaseHeldCreate('ev1')[0].status, 'NOT_HELD');
});

// ----------------------------------------------------------------------------------------------
// Cases from the 2026-12-16 runs
// ----------------------------------------------------------------------------------------------
const SKY = 'SO#586438 - SO#586438: Sky contracting CROWN VERITY  - Sky Contracting Inc - - (905) 820-5500';

test('Task 20087: repeated SO + another name -> standard name when the Customer is Carmela Di Vecchia', () => {
  const name = namer(core, {}, 'Carmela Di Vecchia', '(905) 626-0592');
  const r = name('Delivery', '586438', SKY);
  assert.equal(r.value, 'SO#586438 - Carmela Di Vecchia - (905) 626-0592');
  assert.equal(name('Delivery', '586438', r.value).value, r.value);
});

test('Task 20087: kept (tidied) when the Striven Customer really is Sky Contracting Inc', () => {
  const name = namer(core, {}, 'Sky Contracting Inc', '(905) 820-5500');
  const r = name('Delivery', '586438', SKY);
  assert.equal(r.value, 'SO#586438 - Sky contracting CROWN VERITY - Sky Contracting Inc - (905) 820-5500');
  assert.equal(name('Delivery', '586438', r.value).value, r.value);
});

test('Tasks 20531 / 20542: exact names from the run logs', () => {
  assert.equal(namer(core, {}, 'Michelle Scarlett', '(905) 251-0758')('Delivery', '587267',
    'SO#587267 - SO #583953: NAPKITCHEN - Scott Rutledge - -').value, 'SO#587267 - Michelle Scarlett - (905) 251-0758');
  assert.equal(namer(core, {}, 'Jeannie WILSON', '(416) 567-0112')('Delivery', '587350',
    'SO#587350 - SO #583953: NAPKITCHEN - Scott Rutledge - -').value, 'SO#587350 - Jeannie WILSON - (416) 567-0112');
});

test('tidy removes dash runs, keeps hyphenated words and phone numbers', () => {
  const ctx = load();
  assert.equal(ctx.tmv3_deliveryTidyTaskName_('SO#1234 - A  - B Inc - - (905) 820-5500'), 'SO#1234 - A - B Inc - (905) 820-5500');
  assert.equal(ctx.tmv3_deliveryTidyTaskName_('- - Smith-Jones - -'), 'Smith-Jones');
  assert.equal(ctx.tmv3_deliveryTidyTaskName_('SO#1234 – Smith-Jones – 416-555-0100'), 'SO#1234 – Smith-Jones – 416-555-0100');
});

test('"attn: <staff>" is left out of the customer name', () => {
  const ctx = load();
  assert.equal(ctx.tmv3_deliveryLegacyCustomerName_('SO#587350 - Jeannie WILSON - (416) 567-0112 attn: John'), 'Jeannie WILSON');
  assert.equal(ctx.tmv3_deliveryLegacyCustomerName_('The Fireplace Company attn: John'), 'The Fireplace Company');
  assert.equal(ctx.tmv3_deliveryLegacyCustomerName_('Smith attn: Mary Jones'), 'Smith Mary Jones', 'non-staff kept');
});

test('a rename that never reported back is released for the same Task, name-only', () => {
  const held = {state:'INTENT', at:1797380000028, taskId:'20087', plan:'PATCH_TASK_NAME'};
  const plan = Object.assign({}, GOOD_PLAN, {taskId:'20087'});
  const ctx = releaseEnv(held, [plan]);
  const r = ctx.tmv3_deliveryReleaseHeldCreate('ev1')[0];
  assert.equal(r.status, 'RELEASED');
  assert.equal(ctx.__audits[0][3], 'HELD_RENAME_RELEASED');
  for (const bad of [Object.assign({}, plan, {taskId:'20999'}), Object.assign({}, plan, {actions:['PATCH_TASK_NAME', 'PATCH_DATES']})]) {
    const c = releaseEnv(held, [bad]);
    assert.equal(c.tmv3_deliveryReleaseHeldCreate('ev1')[0].status, 'NOT_RELEASED_CHECKS_FAILED');
  }
  const other = releaseEnv(Object.assign({}, held, {plan:'PATCH_LOCATION'}), [plan]);
  assert.equal(other.tmv3_deliveryReleaseHeldCreate('ev1')[0].status, 'NOT_RELEASED_DIFFERENT_HOLD');
});

// ----------------------------------------------------------------------------------------------
// Delivery never changes the Calendar title (operator 2026-12-16)
// ----------------------------------------------------------------------------------------------
function titleState(calendarRule) {
  const ctx = load({
    tmv3_desiredCalendarTitle_:() => calendarRule,
    tmv3_desiredTaskName_:() => ({status:'READY', value:'SO#587350 - Jeannie WILSON - (416) 567-0112'}),
    tmv3_taskNameNormalizationStatusAllowed_:() => true
  });
  vm.runInContext(grab('tmv3_step7TitleState_'), ctx);
  return (vertical, title) => ctx.tmv3_step7TitleState_({vertical, title}, 'old name', 'Open', false);
}

test('Delivery: the Calendar title is never planned for change, even if a title rule allowed it', () => {
  const state = titleState({status:'READY', value:'A DIFFERENT TITLE'})('Delivery', 'SO#587350 - Jeannie WILSON attn: John');
  assert.equal(state.calendarActionRequired, false);
  assert.equal(state.taskActionRequired, true, 'the Task Name is still renamed');
});

test('Install: Calendar title behaviour unchanged by the Delivery guard', () => {
  const state = titleState({status:'READY', value:'A DIFFERENT TITLE'})('Install', 'old title');
  assert.equal(state.calendarActionRequired, true);
});

test('Step 7 create plan: Delivery guard present, other verticals unchanged', () => {
  const body = grab('tmv3_step7CreatePlan_');
  assert.match(body, /calendarActionRequired:\s*\n\s*!\(record && record\.vertical === 'Delivery'\) &&/);
});

// ----------------------------------------------------------------------------------------------
// Calendar "Striven Links" block: Delivery uses the shared Service layout (operator 2026-12-16)
// ----------------------------------------------------------------------------------------------
const HEADINGS = {
  Delivery:{presentation:{linkHeading:'------- Delivery Striven Links -------', orderSection:'Sales Order', taskSection:'Delivery Task'}},
  Service:{presentation:{linkHeading:'------- Striven Links -------'}},
  Install:{presentation:{linkHeading:'------- Install Striven Task Link -------',
    preInspectionLinkHeading:'------- Preinspection Striven Task Link -------'}}
};
function linker(coreSource) {
  const g = n => { const i = coreSource.indexOf('function ' + n + '('); if (i < 0) throw Error('missing ' + n);
    return coreSource.slice(i, coreSource.indexOf('\n}\n', i) + 3); };
  const ctx = load({TMV3_HARD_RULES:HEADINGS, TMV3_LINK_BLOCK_START:'<!--TMV3_START-->', TMV3_LINK_BLOCK_END:'<!--TMV3_END-->',
    tmv3_installPreInspectionNotesHtml_:() => ''});
  vm.runInContext(['tmv3_verticalClickableDescription_', 'tmv3_stripManagedLinkBlocks_', 'tmv3_stripV3ManagedBlock_',
    'tmv3_regexEscape_', 'tmv3_managedCalendarBlockStart_', 'tmv3_decodeCalendarHtmlEntities_', 'tmv3_calendarHtmlEscape_']
    .map(g).join('\n'), ctx);
  return ctx.tmv3_verticalClickableDescription_;
}
const coreBeforeLinkChange = core
  .replace("  // Delivery does the same, so replacing its old sectioned block leaves no extra blank lines.\n  if(plan.vertical==='Install'||plan.vertical==='Delivery')", "  if(plan.vertical==='Install')")
  .replace(/\n  \/\/ Delivery now uses the shared Service-style block[\s\S]*?return raw;\n/, '\n  if(correct)return raw;\n')
  .replace("  else block=heading+'<br>'", "  else if(plan.vertical==='Delivery')block=heading+'<br><br>'+rules.presentation.orderSection+'<br>'+(order?anchor(order,order.label.replace(/^Sales Order\\s*[–-]\\s*/,'SO #')):'')+'<br><br>'+rules.presentation.taskSection+'<br>'+taskLines.join('<br>')+'<br><br>------------------------------------';\n  else block=heading+'<br>'");
const ORDER_URL = 'https://example.invalid/order/9001';
const TASK_URL = 'https://example.invalid/task/20542';
const deliveryPlan = {vertical:'Delivery', links:[
  {key:'ORDER', label:'Sales Order – 587350', url:ORDER_URL},
  {key:'TASK', label:'Delivery Task #20542 – SO#587350 - Jeannie WILSON - (416) 567-0112', url:TASK_URL}]};

test('Delivery links block now matches the Service layout', () => {
  const out = linker(core)('Bring the mantel.', deliveryPlan);
  assert.equal(out, 'Bring the mantel.<br><br>------- Delivery Striven Links -------<br>' +
    '<a href="' + ORDER_URL + '">Sales Order #587350</a><br>' +
    '<a href="' + TASK_URL + '">Delivery Task #20542 - SO#587350 - Jeannie WILSON - (416) 567-0112</a><br>' +
    '------------------------------------');
});

test('Delivery: an old sectioned block is replaced once, with no duplicate block', () => {
  const old = linker(coreBeforeLinkChange)('Bring the mantel.', deliveryPlan);
  assert.match(old, /<br><br>Sales Order<br>/, 'fixture is the old layout');
  const fn = linker(core);
  const once = fn(old, deliveryPlan);
  assert.notEqual(once, old);
  assert.equal(once, fn('Bring the mantel.', deliveryPlan));
  assert.equal(once.split('Delivery Striven Links').length, 2, 'exactly one block');
  assert.equal(fn(once, deliveryPlan), once, 'second run changes nothing');
});

test('Delivery: old block written by Calendar as plain text lines is also detected', () => {
  const ctx = load();
  const h = '------- Delivery Striven Links -------';
  assert.equal(ctx.tmv3_deliveryLegacyLinkLayout_('x\n' + h + '\n\nSales Order\nSO #587350\n\nDelivery Task\nT\n\n------', h), true);
  assert.equal(ctx.tmv3_deliveryLegacyLinkLayout_('x\n' + h + '\nSales Order #587350\nT\n------', h), false);
  assert.equal(ctx.tmv3_deliveryLegacyLinkLayout_('Sales Order\nno heading', h), false);
  assert.equal(ctx.tmv3_deliveryLegacyLinkLayout_(h + '\nA\n------------\nSales Order', h), false, 'text after the block is ignored');
});

test('Service and Install links blocks are unchanged by the Delivery change', () => {
  const before = linker(coreBeforeLinkChange), after = linker(core);
  const plans = [
    {vertical:'Service', links:[{key:'ORDER', label:'Work Order – 1234', url:ORDER_URL},
      {key:'TASK', label:'FP1 Task #300 – SO#1234 - A Person', url:TASK_URL}]},
    {vertical:'Install', links:[{key:'TASK', label:'Install Task #301 – SO#5 - B Person', url:TASK_URL}]},
    {vertical:'Install', links:[{key:'TASK', label:'Install Task #301 – SO#5 - B Person', url:TASK_URL},
      {key:'PREINSPECTION_TASK', label:'Task #302 – B Person', url:ORDER_URL}]}
  ];
  ['', 'Notes here.', 'Notes<br><br>------- Striven Links -------<br>old<br>------'].forEach(desc => plans.forEach(plan => {
    const a = after(desc, plan);
    assert.equal(a, before(desc, plan), plan.vertical + ' / ' + JSON.stringify(desc));
    assert.equal(after(a, plan), before(a, plan));
  }));
});
