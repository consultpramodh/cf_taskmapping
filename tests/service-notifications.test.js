// Standalone Node test for apps-script/61_Service_Notifications.gs.
// Loads 00_Configuration.gs + file 61 and stubs the shared-core helpers it calls.
// Run: node tests/service-notifications.test.js
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');
const dir = path.join(__dirname, '../apps-script/');

function fmt(d, tz, f) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(d).reduce((a, x) => (a[x.type] = x.value, a), {});
  const mm = String(new Date(d.toLocaleString('en-US', { timeZone: tz })).getMonth() + 1).padStart(2, '0');
  if (f === 'yyyy-MM-dd') return `${p.year}-${mm}-${String(p.day).padStart(2, '0')}`;
  if (f === 'H') return String(+p.hour);
  if (f === 'm') return String(+p.minute);
  if (f === 'EEEE, MMMM d, yyyy') return `${p.weekday}, ${p.month} ${+p.day}, ${p.year}`;
  if (f === 'EEE h:mm a') return `${p.weekday.slice(0, 3)} ${(+p.hour % 12) || 12}:${String(p.minute).padStart(2, '0')} ${+p.hour < 12 ? 'AM' : 'PM'}`;
  throw new Error('fmt ' + f);
}

function load(over) {
  const props = {}, sent = [], audits = [], calls = { order: 0, task: 0, contact: 0 }, sheets = {};
  const crypto = require('crypto');
  const world = { orders: {}, contacts: {}, tasks: {}, woRows: [], taskRows: [] };
  const ctx = {
    console, Logger: { log() {} },
    Utilities: { formatDate: fmt, sleep() {}, getUuid: () => crypto.randomUUID(),
      computeHmacSha256Signature: (v, k) => [...crypto.createHmac('sha256', k).update(v).digest()].map(b => (b > 127 ? b - 256 : b)),
      base64EncodeWebSafe: bytes => Buffer.from(bytes.map(b => b & 255)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_') },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = String(v); },
      deleteProperty: k => { delete props[k]; }, getProperties: () => ({ ...props }) }) },
    HtmlService: { createHtmlOutput: html => ({ html, setTitle() { return this; }, addMetaTag() { return this; } }) },
    ContentService: { MimeType: { JAVASCRIPT: 'JS', JSON: 'JSON' },
      createTextOutput: text => ({ text, mime: '', setMimeType(m) { this.mime = m; return this; } }) },
    ScriptApp: { getService: () => ({ getUrl: () => '' }), getProjectTriggers: () => [] },
    MailApp: { getRemainingDailyQuota: () => 100, sendEmail: m => sent.push(m) },
    LockService: { getUserLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(dir + '00_Configuration.gs', 'utf8'), ctx);
  let src = fs.readFileSync(dir + '61_Service_Notifications.gs', 'utf8');
  over = Object.assign({ APPOINTMENT_SOURCE: "'TASK_AND_WORK_ORDER'", WEB_APP_URL: "''", PUBLIC_PAGE_URL: "''" }, over || {});
  if (over && over.__raw) { src = over.__raw(src); over = Object.assign({}, over); delete over.__raw; }
  for (const [k, v] of Object.entries(over || {})) src = src.replace(new RegExp(`(\\n  ${k}: )[^,\\n]+`), `$1${v}`);
  vm.runInContext(src, ctx, { filename: '61_Service_Notifications.gs' });
  Object.assign(ctx, {
    tmv3_hash_: v => require('crypto').createHash('sha256').update(String(v)).digest('hex').slice(0, 16),
    tmv3_reportRows_: aliases => aliases === vm.runInContext('TMV3', ctx).PROPERTIES.SERVICE_TASKS ? world.taskRows : world.woRows,
    tmv3_fetchJson_: url => { calls.order++; return JSON.parse(JSON.stringify(world.orders[url.split('/').pop()])); },
    tmv3_getCanonicalV1TaskSchedule_: id => { calls.task++; const t = world.tasks[id]; return { taskId: +id, startDateTime: t.start, dueDateTime: t.end }; },
    tmv3_getContactById_: (id, cust) => { calls.contact++; const c = world.contacts[id];
      return { Name: c.Name, Email: (c.Email || '').toLowerCase(), __ownershipVerified: String(c.CustomerId) === String(cust) }; },
    tmv3_audit_: (...a) => audits.push(a),
    tmv3_preInspectionCustomerLocationsFresh_: id => { calls.location = (calls.location || 0) + 1; return world.locations[id] || []; },
    tmv3_ss_: () => ({
      getSheetByName: n => sheets[n] || null,
      insertSheet: n => (sheets[n] = { rows: [], appendRow(r) { this.rows.push(r); }, setFrozenRows() {}, getLastRow() { return this.rows.length; },
        getRange() { const self = this; return { setValues(v) { self.rows[0] = v[0]; } }; } }),
    }),
  });
  const clock = when => { ctx.tmv3_sn_nowWall_ = () => when; };
  return { ctx, props, sent, audits, world, calls, sheets, clock };
}

function scenario(over, daysAhead) {
  const t = load(over);
  const ymd = typeof daysAhead === 'string' ? daysAhead : fmt(new Date(Date.now() + (daysAhead || 5) * 86400000), 'America/Toronto', 'yyyy-MM-dd');
  const [y, m, d] = ymd.split('-');
  t.world.woRows = [{ WorkOrderId: 30123, Status: 'In Progress', OrderNumber: '54321' }];
  t.world.taskRows = [{ TaskId: 901, SalesOrderId: 30123, TaskType: 'Service', TaskStatus: 'Open', TaskName: 'SO#54321 FP#1' },
    { TaskId: 902, SalesOrderId: 30123, TaskType: 'Service', TaskStatus: 'Open', TaskName: 'SO#54321 FP#2' },
    { TaskId: 903, SalesOrderId: 30123, TaskType: 'Service', TaskStatus: 'Completed' },
    { TaskId: 904, SalesOrderId: 30123, TaskType: 'Delivery', TaskStatus: 'Open' }];
  t.world.tasks = { 901: { start: `${ymd}T09:00:00`, end: `${ymd}T11:00:00` }, 902: { start: `${ymd}T09:00:00`, end: `${ymd}T11:00:00` } };
  t.world.orders[30123] = { id: 30123, orderNumber: '54321', status: { id: 25, name: 'In Progress' },
    type: { id: 44938, name: 'Service Work Order' },
    customer: { id: 777, name: 'Doe, Jane' }, contact: { id: 888, name: 'Jane Doe' },
    customFields: [
      { id: 815, name: 'Needs PO?', fieldType: { id: 1, name: 'Yes/No Field' }, value: null, valueText: null },
      { id: 164, name: 'Scheduled?', fieldType: { id: 1, name: 'Yes/No Field' }, value: 'True', valueText: null },
      { id: 661, name: 'Scheduled Date', fieldType: { id: 2, name: 'Date Field' }, value: `${y}-${m}-${d} 00:00:00.0000000`, valueText: null },
      { id: 662, name: 'Scheduled Time', fieldType: { id: 3, name: 'Time Field' }, value: '09:00:00', valueText: null },
      { id: 653, name: 'Preferred Time Slots', fieldType: { id: 4, name: 'Alphanumeric Multiline Field' }, value: 'mornings', valueText: null },
      { id: 794, name: 'Service Tech', fieldType: { id: 5, name: 'Select value from Custom List Items' }, value: '579', valueText: 'Ryan' }],
    shipToLocation: { id: 5, name: 'Doe, Jane - 29 Hilling Dr, Ajax, ON L1S 4Z7' } };
  t.field = name => t.world.orders[30123].customFields.find(f => f.name === name);
  t.world.locations = { 777: [{ 'Location ID': '5', 'Customer ID': '777', 'Address 1': '29 Hilling Dr', 'Address 2': '', City: 'Ajax', Province: 'ON', 'Postal Code': 'L1S 4Z7' },
    { 'Location ID': '6', 'Customer ID': '777', 'Address 1': '1 Other Rd', City: 'Whitby', Province: 'ON', 'Postal Code': 'L1N 1A1' }] };
  t.world.contacts[888] = { Name: 'Jane Doe', Email: 'Jane@Example.com', CustomerId: 777 };
  t.ymd = ymd;
  t.move = (start, end, time) => {
    for (const id of [901, 902]) Object.assign(t.world.tasks[id], { start: `${t.ymd}T${start}:00`, end: `${t.ymd}T${end}:00` });
    t.field('Scheduled Time').value = time;
    t.world.taskRows[0].Touched = Date.now(); // report rows change when Striven changes
  };
  return t;
}

// ---------- helpers for the clock-driven tests ----------
function addDays(ymd, n) { const d = new Date(ymd + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function weekday(ymd) { return new Date(ymd + 'T12:00:00Z').getUTCDay(); }
function futureWeekday(wd, minDays) {
  for (let i = minDays; ; i++) { const ymd = fmt(new Date(Date.now() + i * 86400000), 'America/Toronto', 'yyyy-MM-dd'); if (weekday(ymd) === wd) return ymd; }
}
const at = (ymd, hm) => ({ date: ymd, minutes: +hm.slice(0, 2) * 60 + +hm.slice(3), ms: Date.parse(`${ymd}T${hm}:00-05:00`) });
const WEB = "'https://script.google.com/macros/s/AKfyTEST/exec'";
const linkOf = (html, a) => { const m = html.match(new RegExp('href="(https://script\\.google\\.com/macros/s/AKfyTEST/exec\\?sn=[^"&]+&amp;a=' + a + ')"')); return m && m[1].replace(/&amp;/g, '&'); };
const tokenOf = url => decodeURIComponent(url.match(/sn=([^&]+)/)[1]);

// parsers
{
  const { ctx } = load();
  const w = s => { const r = ctx.tmv3_sn_parseWindow_(s); return r && [r.start, r.end]; };
  assert.deepStrictEqual(w('9:00 AM - 11:00 AM'), [540, 660]);
  assert.deepStrictEqual(w('11-1 PM'), [660, 780]);
  assert.deepStrictEqual(w('10-12 AM'), [600, 720]);
  assert.strictEqual(w('9-11'), null);
  assert.strictEqual(ctx.tmv3_sn_parseDate_('12/03/2026', 'MDY'), '2026-12-03');
  assert.strictEqual(ctx.tmv3_sn_parseDate_('December 13, 2026'), '2026-12-13');
  assert.strictEqual(ctx.tmv3_sn_parseDate_('2/30/2026'), '');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.tmv3_sn_parseDateTime_('2026-12-13T14:00:00Z'))), { date: '2026-12-13', minutes: 540 });
  for (const [v, m] of [['09:30:00', 570], ['9:30 AM', 570], ['1900-01-01 13:15:00.0000000', 795], ['2026-12-10T08:00:00', 480]])
    assert.strictEqual(ctx.tmv3_sn_parseTime_(v), m, v);
}
{ // office-day calendar
  const { ctx } = load();
  assert.strictEqual(ctx.tmv3_sn_officeDayBefore_('2026-12-14', 1), '2026-12-11', 'Monday -> Friday');
  assert.strictEqual(ctx.tmv3_sn_officeDayBefore_('2026-12-12', 1), '2026-12-11', 'Saturday -> Friday');
  assert.strictEqual(ctx.tmv3_sn_officeDayBefore_('2026-12-16', 2), '2026-12-14', 'Wednesday -> Monday');
  assert.strictEqual(ctx.tmv3_sn_nextOfficeDay_('2026-12-11'), '2026-12-14');
  assert.strictEqual(ctx.tmv3_sn_dayWord_('2026-12-14', '2026-12-11'), 'on Monday');
  assert.strictEqual(ctx.tmv3_sn_dayWord_('2026-12-15', '2026-12-14'), 'tomorrow');
  const h = load({ __raw: s => s.replace("HOLIDAYS: Object.freeze([])", "HOLIDAYS: Object.freeze(['2026-12-11'])") });
  assert.strictEqual(h.ctx.tmv3_sn_officeDayBefore_('2026-12-14', 1), '2026-12-10', 'holiday skipped');
  assert.strictEqual(ctx.tmv3_sn_fireplaceOffText_({ windowStart: 540 }, '2026-12-14'), 'the night before your appointment');
  assert.strictEqual(ctx.tmv3_sn_fireplaceOffText_({ windowStart: 780, date: '2026-12-15' }, '2026-12-14'), 'by 7:00 AM tomorrow');
}
{ // preview: fresh reads, no email, no state
  const t = scenario();
  const r = t.ctx.tmv3_previewServiceNotifications();
  assert.strictEqual(r.sweep.items[0].status, 'WOULD_SEND', JSON.stringify(r.sweep.items[0]));
  assert.deepStrictEqual([...r.sweep.items[0].taskIds], ['901', '902']);
  assert.ok(r.jobs.DIGEST && r.jobs.CALL_LIST);
  assert.strictEqual(t.sent.length, 0); assert.strictEqual(Object.keys(t.props).length, 0);
}
{ // send switch off by default
  const t = scenario();
  assert.ok(['SEND_DISABLED', 'OUTSIDE_HOURS'].includes(t.ctx.tmv3_runServiceNotifications().status));
  assert.strictEqual(t.sent.length, 0);
}
{ // confirmation once; unchanged orders cost no Striven calls; change -> Updated email (default policy)
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  let r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.sent, 1, JSON.stringify(r));
  const mail = t.sent[0];
  assert.strictEqual(mail.to, 'jane@example.com');
  assert.strictEqual(mail.subject, 'Appointment Confirmation - Classic Fireplace & BBQ Store');
  assert.ok(mail.body.startsWith('Hi Jane Doe,'));
  assert.ok(mail.body.includes('Your fireplace service appointment has been confirmed.  Please find the appointment details below:'));
  assert.ok(mail.body.includes('Arrival Window: 9:00 AM – 11:00 AM'));
  assert.ok(mail.body.includes('Service Address: 29 Hilling Dr, Ajax, ON L1S 4Z7'));
  assert.ok(mail.htmlBody.includes('Classic_Fireplace_-_NEW_Horizontal-01.png'), 'logo in header');
  assert.ok(!mail.htmlBody.includes('Will you be home and ready?'), 'no buttons without a page or reply mailbox');
  assert.ok(t.audits.some(a => a[0] === 'Service' && a[3] === 'SERVICE_NOTICE_CONFIRMATION' && a[4] === 'SENT'));
  assert.strictEqual(t.sheets['Service Notification Log'].rows.length, 2, 'header + one row');
  assert.deepStrictEqual([...t.sheets['Service Notification Log'].rows[1].slice(1, 6)], ['LIVE', '54321', '30123', 'Jane Doe', 'CONFIRMATION']);
  const before = { ...t.calls };
  r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.items[0].status, 'NOTIFIED_NO_CHANGE');
  assert.deepStrictEqual(t.calls, before, 'no Striven reads when the report rows are unchanged');
  t.move('13:00', '15:00', '13:00:00');
  r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.items[0].status, 'SENT_UPDATE');
  assert.strictEqual(t.sent[1].subject, 'Updated Appointment Confirmation - Classic Fireplace & BBQ Store');
  assert.ok(t.sent[1].body.includes('has been updated') && t.sent[1].body.includes('Previously: '));
  assert.ok(t.sent[1].htmlBody.includes('APPOINTMENT UPDATED') && t.sent[1].htmlBody.includes('Previously:'));
  t.ctx.tmv3_sn_run_(true, { forceAll: true });
  assert.strictEqual(t.sent.length, 2, 'update not repeated');
}
{ // UPDATE_POLICY ALERT_OFFICE: office told once, customer not emailed again
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', UPDATE_POLICY: "'ALERT_OFFICE'", OFFICE_EMAIL: "'office@example.com'" });
  t.ctx.tmv3_sn_run_(true);
  t.move('13:00', '15:00', '13:00:00');
  const r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.items[0].status, 'CHANGED_OFFICE_ALERT');
  assert.strictEqual(t.sent.length, 2); assert.strictEqual(t.sent[1].to, 'office@example.com');
  t.ctx.tmv3_sn_run_(true, { forceAll: true });
  assert.strictEqual(t.sent.length, 2, 'alert does not repeat');
}
{ // holds
  const cases = [
    [t => { t.field('Scheduled Time').value = '10:00:00'; }, 'MISMATCH'],
    [t => { t.field('Scheduled Date').value = '2030-01-01 00:00:00.0000000'; }, 'MISMATCH'],
    [t => { t.field('Scheduled Time').value = null; }, 'SCHEDULED_TIME_EMPTY'],
    [t => { t.field('Scheduled Date').value = null; }, 'SCHEDULED_DATE_EMPTY'],
    [t => { t.field('Scheduled Time').value = 'mornings'; }, 'SCHEDULED_TIME_UNREADABLE'],
    [t => { t.field('Scheduled?').value = 'False'; }, 'NOT_MARKED_SCHEDULED'],
    [t => { t.world.orders[30123].type = { id: 1, name: 'Sales Order' }; }, 'ORDER_TYPE_NOT_SERVICE'],
    [t => { t.world.tasks[902].start = `${t.ymd}T10:00:00`; }, 'TASKS_SCHEDULED_DIFFERENTLY'],
    [t => { t.world.taskRows = []; }, 'NO_OPEN_SERVICE_TASK'],
    [t => { t.world.orders[30123].status = { id: 22, name: 'Approved' }; }, 'NOT_IN_PROGRESS'],
    [t => { t.world.contacts[888].CustomerId = 1; }, 'CONTACT_NOT_OWNED_BY_CUSTOMER'],
    [t => { delete t.world.contacts[888].Email; }, 'CONTACT_EMAIL_MISSING'],
    [t => { delete t.world.orders[30123].shipToLocation; }, 'SHIP_TO_LOCATION_MISSING'],
    [t => { t.world.orders[30123].shipToLocation = { id: 99, name: 'Gone' }; }, 'SHIP_TO_LOCATION_NOT_FOUND'],
    [t => { t.world.orders[30123].customFields.push({ id: 999, name: 'Send Customer Notifications?', value: 'False', valueText: null }); }, 'OPTED_OUT'],
  ];
  for (const [mutate, expected] of cases) {
    const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', OFFICE_EMAIL: "'office@example.com'" });
    mutate(t);
    const r = t.ctx.tmv3_sn_run_(true);
    assert.strictEqual(r.items[0].status, expected, JSON.stringify(r.items[0]));
    assert.strictEqual(t.sent.filter(m => m.to !== 'office@example.com').length, 0, expected);
    if (expected === 'MISMATCH') {
      assert.strictEqual(t.sent.length, 1);
      t.ctx.tmv3_sn_run_(true, { forceAll: true });
      assert.strictEqual(t.sent.length, 1, 'mismatch alert does not repeat');
    }
    const c = { ...t.calls }; t.ctx.tmv3_sn_run_(true);
    assert.deepStrictEqual(t.calls, c, 'held order with unchanged report rows is not re-read before HELD_RECHECK_MINUTES');
  }
  const optIn = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  optIn.world.orders[30123].customFields.push({ id: 999, name: 'Send Customer Notifications?', value: null, valueText: null });
  assert.strictEqual(optIn.ctx.tmv3_sn_run_(true).sent, 1, 'blank opt-out field still sends');
}
{ // go-live cut-off
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', GO_LIVE_DATE: "'2099-01-01'" });
  assert.strictEqual(t.ctx.tmv3_sn_run_(true).items[0].status, 'BEFORE_GO_LIVE');
  assert.strictEqual(t.sent.length, 0);
  const ok = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', GO_LIVE_DATE: "'2000-01-01'" });
  assert.strictEqual(ok.ctx.tmv3_sn_run_(true).sent, 1);
}
{ // held order becomes sendable once Striven is fixed (report rows change)
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  t.field('Scheduled Time').value = '10:00:00';
  t.ctx.tmv3_sn_run_(true);
  t.move('09:00', '11:00', '09:00:00');
  assert.strictEqual(t.ctx.tmv3_sn_run_(true).sent, 1);
}
{ // per-run cap on fresh reads
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', MAX_FRESH_ORDERS_PER_RUN: '1' });
  t.world.woRows.push({ WorkOrderId: 30124, Status: 'In Progress' });
  t.world.orders[30124] = { id: 30124, status: { id: 22 } };
  const r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.evaluated, 1); assert.strictEqual(r.deferred, 1);
}
{ // interrupted send is never retried, and the digest flags it
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', OFFICE_EMAIL: "'office@example.com'" });
  t.ctx.MailApp.sendEmail = () => { throw new Error('timeout'); };
  assert.strictEqual(t.ctx.tmv3_sn_run_(true).items[0].status, 'ERROR');
  t.ctx.MailApp.sendEmail = m => t.sent.push(m);
  assert.strictEqual(t.ctx.tmv3_sn_run_(true).items[0].status, 'UNCERTAIN_PREVIOUS_SEND_NO_RETRY');
  assert.strictEqual(t.sent.length, 0);
  const d = t.ctx.tmv3_sendServiceDigestNow();
  assert.strictEqual(d.attention, 1);
  assert.ok(t.sent[0].body.includes('Email may not have been sent'));
  t.ctx.tmv3_resetServiceNotificationState(30123);
  assert.strictEqual(t.ctx.tmv3_sn_run_(true).sent, 1, 'sends again after a person resets it');
}
{ // TEST MODE (default): everything goes to the test recipient, labelled, separate state
  const t = scenario({ SEND_ENABLED: 'true', OFFICE_EMAIL: "'office@example.com'" });
  const testTo = vm.runInContext('TMV3.OPERATIONS.verticalFailureAlertEmail', t.ctx);
  let r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.mode, 'SEND_TEST'); assert.strictEqual(r.sent, 1);
  const m = t.sent[0];
  assert.strictEqual(m.to, testTo); assert.ok(!m.bcc);
  assert.strictEqual(m.subject, '[TEST] Appointment Confirmation - Classic Fireplace & BBQ Store');
  assert.ok(m.body.startsWith('TEST EMAIL - not sent to the customer or office. Live mode would send this to: jane@example.com'));
  assert.ok(m.htmlBody.includes('Live mode would send this to: jane@example.com'));
  assert.ok(Object.keys(t.props).every(k => k.startsWith('TMV3_SN_S_TEST_')), 'test state is separate: ' + Object.keys(t.props));
  assert.strictEqual(t.sheets['Service Notification Log'].rows[1][1], 'TEST');
  t.ctx.tmv3_sn_run_(true, { forceAll: true }); assert.strictEqual(t.sent.length, 1, 'once per order in test mode too');
  // office alerts are redirected as well
  t.move('13:00', '15:00', '10:00:00');
  t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(t.sent[1].to, testTo); assert.ok(t.sent[1].subject.startsWith('[TEST] Service appointment mismatch'));
  assert.ok(t.sent[1].body.includes('office@example.com'));
  // without OFFICE_EMAIL, office emails still reach the tester while testing
  const t2 = scenario({ SEND_ENABLED: 'true' });
  t2.ctx.tmv3_sn_run_(true);
  assert.ok(t2.ctx.tmv3_sendServiceDigestNow().sent);
  assert.strictEqual(t2.sent[1].to, testTo);
}
{ // explicit TEST_RECIPIENT
  const t = scenario({ SEND_ENABLED: 'true', TEST_RECIPIENT: "'tester@example.com'" });
  t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(t.sent[0].to, 'tester@example.com');
}
{ // going live after testing still confirms the customer
  const t = scenario({ SEND_ENABLED: 'true' });
  t.ctx.tmv3_sn_run_(true);
  const live = load({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  Object.assign(live.world, t.world);
  for (const k of Object.keys(t.props)) live.props[k] = t.props[k];
  const r = live.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.sent, 1); assert.strictEqual(live.sent[0].to, 'jane@example.com');
}
{ // samples: every customer email, no Striven calls
  const t = scenario({ WEB_APP_URL: WEB });
  const r = t.ctx.tmv3_sendServiceNotificationSamples();
  assert.strictEqual(r.status, 'SAMPLES_SENT'); assert.strictEqual(t.sent.length, 5);
  assert.deepStrictEqual(t.sent.map(m => m.subject.replace('[TEST SAMPLE] ', '')), ['Appointment Confirmation - Classic Fireplace & BBQ Store',
    'Updated Appointment Confirmation - Classic Fireplace & BBQ Store', 'Please Confirm Your Appointment - Classic Fireplace & BBQ Store',
    'Appointment Reminder - Classic Fireplace & BBQ Store', 'Appointment Cancelled - Classic Fireplace & BBQ Store']);
  assert.ok(t.sent[0].htmlBody.includes('?sn=SAMPLE&amp;a=c'));
  assert.ok(!t.sent[4].htmlBody.includes('Will you be home'), 'no buttons on the cancellation');
  assert.ok(t.sent[3].htmlBody.includes('SEE YOU TOMORROW') && t.sent[3].htmlBody.includes('Please turn off your fireplace the night before your appointment'));
  assert.ok(!t.calls.order && !t.calls.task && !t.calls.contact && !t.calls.location);
  assert.strictEqual(t.ctx.tmv3_sendServiceNotificationSample().status, 'SAMPLES_SENT', 'old name still works');
  // sample page renders and accepts an answer without saving
  const page = t.ctx.doGet({ parameter: { sn: 'SAMPLE', a: 'r' } }).html;
  assert.ok(page.includes('Sample Customer') && page.includes('sample page, nothing is saved') && page.includes('tab("r")'));
  const before = Object.keys(t.props).length;
  assert.ok(t.ctx.tmv3_serviceResponseSubmit('SAMPLE', { type: 'CONFIRMED', home: true, clear: true, off: true }).ok);
  assert.strictEqual(Object.keys(t.props).length, before);
}
{ // response links: signed, tied to the appointment, page shows details, answers are recorded
  const t = scenario({ SEND_ENABLED: 'true', WEB_APP_URL: WEB, OFFICE_EMAIL: "'office@example.com'" });
  t.ctx.tmv3_sn_run_(true);
  const html = t.sent[0].htmlBody;
  assert.ok(html.includes('Will you be home and ready?') && html.includes('Yes, I&#39;ll be home and ready'));
  const yes = linkOf(html, 'c'), no = linkOf(html, 'r');
  assert.ok(yes && no, 'both buttons link to the page');
  assert.ok(t.sent[0].body.includes("- Yes, I'll be home and ready: " + yes));
  const token = tokenOf(yes);
  assert.ok(/^T\.30123\.[0-9a-f]{12}\./.test(token), token);
  // tampering
  assert.strictEqual(t.ctx.tmv3_sn_readToken_(token.replace('30123', '30124')), null);
  assert.strictEqual(t.ctx.tmv3_sn_readToken_(token.slice(0, -2) + 'AA'), null);
  assert.ok(t.ctx.doGet({ parameter: { sn: token.replace('30123', '30124') } }).html.includes('We could not find this appointment'));
  // page
  const page = t.ctx.doGet({ parameter: { sn: token, a: 'c' } }).html;
  assert.ok(page.includes('Hi Jane Doe,') && page.includes('9:00 AM – 11:00 AM') && page.includes('29 Hilling Dr'));
  assert.ok(page.includes('Someone 18 or older will be home') && page.includes('Classic-Fireplace-_-BBQ-Logo-Sticker-FINAL.svg'));
  assert.ok(!page.includes('<script>alert'), 'no raw injection');
  // opening the page records nothing (mail scanners open links)
  assert.ok(!Object.keys(t.props).some(k => k.startsWith('TMV3_SN_R_')));
  // checklist required
  let res = t.ctx.tmv3_serviceResponseSubmit(token, { type: 'CONFIRMED', home: true, clear: true, off: false });
  assert.strictEqual(res.ok, false); assert.strictEqual(res.error, 'CHECKLIST');
  res = t.ctx.tmv3_serviceResponseSubmit(token, { type: 'CONFIRMED', home: true, clear: true, off: true });
  assert.ok(res.ok, JSON.stringify(res)); assert.ok(res.message.includes('You are confirmed'));
  const sheet = t.sheets['Service Customer Responses'].rows;
  assert.strictEqual(sheet.length, 2); assert.strictEqual(sheet[1][7], 'Confirmed - home and ready');
  assert.deepStrictEqual([...sheet[1].slice(8, 11)], ['Yes', 'Yes', 'Yes']);
  assert.ok(t.ctx.doGet({ parameter: { sn: token } }).html.includes('You confirmed this appointment'));
  // then asks for a different time: office alerted at once; injection-safe sheet cells
  assert.strictEqual(t.ctx.tmv3_serviceResponseSubmit(token, { type: 'RESCHEDULE' }).error, 'PREFERRED');
  res = t.ctx.tmv3_serviceResponseSubmit(token, { type: 'RESCHEDULE', preferred: '=HYPERLINK("x")', phone: '905-555-0100', note: 'Away that week' });
  assert.ok(res.ok);
  const alert = t.sent[t.sent.length - 1];
  assert.ok(alert.subject.startsWith('[TEST] Reschedule request - Work Order #54321'));
  assert.ok(alert.body.includes('905-555-0100') && alert.body.includes('office@example.com'));
  assert.strictEqual(sheet[2][11], "'=HYPERLINK(\"x\")", 'formula neutralised');
  // rate limit
  for (let i = 0; i < 8; i++) t.ctx.tmv3_serviceResponseSubmit(token, { type: 'RESCHEDULE', note: 'x' });
  assert.strictEqual(t.ctx.tmv3_serviceResponseSubmit(token, { type: 'RESCHEDULE', note: 'x' }).error, 'LIMIT');
  // appointment changes: old link is stale, new email asks again
  t.move('13:00', '15:00', '13:00:00');
  t.ctx.tmv3_sn_run_(true);
  const upd = t.sent[t.sent.length - 1];
  assert.ok(upd.subject.includes('Updated Appointment'));
  assert.strictEqual(t.ctx.tmv3_serviceResponseSubmit(token, { type: 'CONFIRMED', home: true, clear: true, off: true }).error, 'CHANGED');
  assert.ok(t.ctx.doGet({ parameter: { sn: token } }).html.includes('have changed since this email was sent'));
  const token2 = tokenOf(linkOf(upd.htmlBody, 'c'));
  assert.notStrictEqual(token2, token);
  assert.ok(!t.ctx.doGet({ parameter: { sn: token2 } }).html.includes('You confirmed'), 'previous answer does not carry to the new time');
  const up = t.ctx.tmv3_sn_upcoming_(t.ctx.PropertiesService.getScriptProperties(), t.ctx.tmv3_sn_nowWall_());
  assert.strictEqual(up[0].response, null, 'reminders and digest treat the new time as unanswered');
  assert.ok(t.ctx.doGet({ parameter: { ping: '1' } }).html.includes('is running'));
  const broken = t.ctx.tmv3_sn_pageHtml_; t.ctx.tmv3_sn_pageHtml_ = () => { throw new Error('boom'); };
  assert.ok(t.ctx.doGet({ parameter: { sn: token } }).html.includes('could not be loaded') , 'errors show a page, not a blank screen');
  t.ctx.tmv3_sn_pageHtml_ = broken;
  // doGet without a Service link
  assert.ok(t.ctx.doGet({ parameter: {} }).html.includes('Classic Fireplace'));
}
{ // buttons fall back to a pre-filled email when there is no response page
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', REPLY_TO: "'service@example.com'" });
  t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(t.sent[0].replyTo, 'service@example.com');
  assert.ok(t.sent[0].htmlBody.includes('href="mailto:service@example.com?subject=Confirmed'));
  assert.ok(t.sent[0].htmlBody.includes('href="mailto:service@example.com?subject=Reschedule%20request%20-%20Work%20Order%20%2354321'));
}
{ // cancellation after the customer was told
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', WEB_APP_URL: WEB });
  t.ctx.tmv3_sn_run_(true);
  const token = tokenOf(linkOf(t.sent[0].htmlBody, 'c'));
  t.world.woRows[0].Status = 'Canceled';
  t.world.orders[30123].status = { id: 23, name: 'Canceled' };
  let r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.cancelled, 1, JSON.stringify(r));
  const m = t.sent[1];
  assert.strictEqual(m.subject, 'Appointment Cancelled - Classic Fireplace & BBQ Store');
  assert.ok(m.body.includes('has been cancelled') && !m.htmlBody.includes('Will you be home'));
  assert.ok(t.ctx.doGet({ parameter: { sn: token } }).html.includes('This appointment has been cancelled'));
  r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(t.sent.length, 2, 'cancellation sent once');
  // Canceled in the report but Striven still says In Progress: nothing sent
  const u = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  u.ctx.tmv3_sn_run_(true);
  u.world.woRows[0].Status = 'Canceled';
  u.ctx.tmv3_sn_run_(true);
  assert.strictEqual(u.sent.length, 1);
  // CANCEL_POLICY ALERT_OFFICE
  const o = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', CANCEL_POLICY: "'ALERT_OFFICE'", OFFICE_EMAIL: "'office@example.com'" });
  o.ctx.tmv3_sn_run_(true);
  o.world.woRows[0].Status = 'Canceled'; o.world.orders[30123].status = { id: 23, name: 'Canceled' };
  o.ctx.tmv3_sn_run_(true);
  assert.strictEqual(o.sent[1].to, 'office@example.com');
  // Completed: state closed, nothing sent
  const c = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  c.ctx.tmv3_sn_run_(true);
  c.world.woRows[0].Status = 'Completed';
  assert.strictEqual(c.ctx.tmv3_sn_run_(true).completed, 1);
  assert.strictEqual(c.sent.length, 1);
}
{ // reminders: "please confirm" 2 office days before (only if unanswered), day-before on the last office day
  const D = futureWeekday(3, 8);                     // a Wednesday at least 8 days away
  const t = scenario({ SEND_ENABLED: 'true', WEB_APP_URL: WEB, OFFICE_EMAIL: "'office@example.com'" }, D);
  t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(t.sent.length, 1);
  const mon = addDays(D, -2), tue = addDays(D, -1);
  t.clock(at(addDays(D, -3), '10:30'));               // Sunday: no office jobs
  assert.strictEqual(t.ctx.tmv3_sn_runJobs_(at(addDays(D, -3), '10:30')).skipped, 'NOT_AN_OFFICE_DAY');
  t.clock(at(mon, '09:59'));
  assert.deepStrictEqual([...Object.keys(t.ctx.tmv3_sn_runJobs_(at(mon, '09:59')))], ['DIGEST'], 'only the digest is due before 10:00');
  t.clock(at(mon, '10:05'));
  let jobs = t.ctx.tmv3_sn_runJobs_(at(mon, '10:05'));
  assert.strictEqual(jobs.CONFIRM_REMINDER.sent, 1, JSON.stringify(jobs));
  const ask = t.sent[t.sent.length - 1];
  assert.strictEqual(ask.subject, '[TEST] Please Confirm Your Appointment - Classic Fireplace & BBQ Store');
  assert.ok(ask.htmlBody.includes('PLEASE CONFIRM') && linkOf(ask.htmlBody, 'c'));
  assert.deepStrictEqual({ ...t.ctx.tmv3_sn_runJobs_(at(mon, '10:35')) }, {}, 'each job once a day');
  assert.strictEqual(t.ctx.tmv3_sn_reminders_('CONFIRM_REMINDER', t.props && t.ctx.PropertiesService.getScriptProperties(), at(mon, '11:00'), true).sent, 0, 'not repeated');
  // call list on Tuesday at noon: unconfirmed
  t.clock(at(tue, '12:01'));
  jobs = t.ctx.tmv3_sn_runJobs_(at(tue, '12:01'));
  assert.strictEqual(jobs.CALL_LIST.count, 1);
  const call = t.sent[t.sent.length - 1];
  assert.ok(call.subject.startsWith('[TEST] Service call list - 1 not confirmed') && call.body.includes('Jane Doe') && call.body.includes('No response yet'));
  // customer confirms; day-before reminder thanks them instead of asking
  const token = tokenOf(linkOf(ask.htmlBody, 'c'));
  assert.ok(t.ctx.tmv3_serviceResponseSubmit(token, { type: 'CONFIRMED', home: true, clear: true, off: true }).ok);
  t.clock(at(tue, '14:01'));
  jobs = t.ctx.tmv3_sn_runJobs_(at(tue, '14:01'));
  assert.strictEqual(jobs.DAY_BEFORE.sent, 1, JSON.stringify(jobs));
  const rem = t.sent[t.sent.length - 1];
  assert.strictEqual(rem.subject, '[TEST] Appointment Reminder - Classic Fireplace & BBQ Store');
  assert.ok(rem.body.includes('our technician will see you tomorrow.') && rem.body.includes('Please turn off your fireplace the night before your appointment'));
  assert.ok(rem.htmlBody.includes('Thank you for confirming') && !rem.htmlBody.includes('Yes, I&#39;ll be home and ready'));
  // next day's digest lists it as confirmed
  const d = t.ctx.tmv3_sn_digest_(t.ctx.PropertiesService.getScriptProperties(), at(D, '07:31'), true);
  assert.strictEqual(d.today, 1);
  const dig = t.sent[t.sent.length - 1];
  assert.ok(dig.subject.startsWith('[TEST] Service appointments digest') && dig.body.includes('Confirmed - home and ready'), dig.body);
}
{ // confirmed customers get no "please confirm"; reschedule requests skip the day-before reminder
  const D = futureWeekday(3, 8), mon = addDays(D, -2), tue = addDays(D, -1);
  const t = scenario({ SEND_ENABLED: 'true', WEB_APP_URL: WEB }, D);
  t.ctx.tmv3_sn_run_(true);
  const token = tokenOf(linkOf(t.sent[0].htmlBody, 'c'));
  t.ctx.tmv3_serviceResponseSubmit(token, { type: 'RESCHEDULE', preferred: 'Friday' });
  const props = t.ctx.PropertiesService.getScriptProperties();
  t.clock(at(mon, '10:05'));
  assert.strictEqual(t.ctx.tmv3_sn_reminders_('CONFIRM_REMINDER', props, at(mon, '10:05'), true).sent, 0);
  t.clock(at(tue, '14:05'));
  const r = t.ctx.tmv3_sn_reminders_('DAY_BEFORE', props, at(tue, '14:05'), true);
  assert.strictEqual(r.sent, 0); assert.strictEqual(r.items[0].status, 'SKIPPED_RESCHEDULE_REQUESTED');
  t.clock(at(tue, '07:35'));
  const d = t.ctx.tmv3_sn_digest_(props, at(tue, '07:35'), true);
  assert.strictEqual(d.rescheduleRequests, 1);
  assert.ok(t.sent[t.sent.length - 1].body.includes('Friday'));
}
{ // Friday covers Monday; booked the same day = no day-before reminder
  const M = futureWeekday(1, 8), fri = addDays(M, -3);
  const t = scenario({ SEND_ENABLED: 'true' }, M);
  t.ctx.tmv3_sn_run_(true);
  t.clock(at(fri, '14:05'));
  const r = t.ctx.tmv3_sn_reminders_('DAY_BEFORE', t.ctx.PropertiesService.getScriptProperties(), at(fri, '14:05'), true);
  assert.strictEqual(r.sent, 1);
  assert.ok(t.sent[1].body.includes('see you on Monday.'));
  const today = fmt(new Date(), 'America/Toronto', 'yyyy-MM-dd');
  const late = scenario({ SEND_ENABLED: 'true' }, addDays(today, 1));
  late.ctx.tmv3_sn_run_(true);
  const lr = late.ctx.tmv3_sn_reminders_('DAY_BEFORE', late.ctx.PropertiesService.getScriptProperties(), late.ctx.tmv3_sn_nowWall_(), true);
  if (weekday(today) >= 1 && weekday(today) <= 5) assert.strictEqual(lr.items[0].status, 'SKIPPED_TOLD_TODAY');
  assert.strictEqual(lr.sent, 0);
}
{ // the trigger handler: sweep then jobs, gated, own lock
  const t = scenario({ SEND_ENABLED: 'true' });
  const tue = futureWeekday(2, 1);
  t.clock(at(tue, '07:40'));
  vm.runInContext("TMV3.MODE", t.ctx) === 'PRODUCTION_WRITE' || (t.ctx.tmv3_sn_force = true);
  const mode = vm.runInContext('TMV3.MODE', t.ctx);
  const r = t.ctx.tmv3_runServiceNotifications();
  if (mode === 'PRODUCTION_WRITE') { assert.strictEqual(r.sweep.sent, 1); assert.ok(r.jobs.DIGEST); }
  else assert.strictEqual(r.status, 'SEND_DISABLED');
  t.clock(at(tue, '21:00'));
  assert.strictEqual(t.ctx.tmv3_runServiceNotifications().status, 'OUTSIDE_HOURS');
}
{ // a past appointment followed by a new visit on the same Work Order is a new confirmation
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  t.ctx.tmv3_sn_run_(true);
  const later = at(addDays(t.ymd, 1), '08:00');
  t.clock(later);
  t.ymd = addDays(t.ymd, 7);
  t.field('Scheduled Date').value = t.ymd + ' 00:00:00.0000000';
  t.move('09:00', '11:00', '09:00:00');
  const r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.items[0].status, 'SENT', JSON.stringify(r.items[0]));
  assert.strictEqual(t.sent[1].subject, 'Appointment Confirmation - Classic Fireplace & BBQ Store');
}
{ // told customer whose Service Task disappears: flagged in the digest, no reminders
  const D = futureWeekday(3, 8), mon = addDays(D, -2);
  const t = scenario({ SEND_ENABLED: 'true' }, D);
  t.ctx.tmv3_sn_run_(true);
  t.world.taskRows = [];
  t.ctx.tmv3_sn_run_(true);
  const props = t.ctx.PropertiesService.getScriptProperties();
  t.clock(at(mon, '10:05'));
  const r = t.ctx.tmv3_sn_reminders_('CONFIRM_REMINDER', props, at(mon, '10:05'), true);
  assert.strictEqual(r.items[0].status, 'SKIPPED_NEEDS_ATTENTION');
  const d = t.ctx.tmv3_sn_digest_(props, at(mon, '07:35'), true);
  assert.strictEqual(d.attention, 1);
  assert.ok(t.sent[t.sent.length - 1].body.includes('Customer was told'));
}
{ // cleanup forgets long-past appointments
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  t.ctx.tmv3_sn_run_(true);
  const props = t.ctx.PropertiesService.getScriptProperties();
  assert.strictEqual(t.ctx.tmv3_sn_cleanup_(props, at(addDays(t.ymd, 10), '08:00')), 0);
  assert.strictEqual(t.ctx.tmv3_sn_cleanup_(props, at(addDays(t.ymd, 60), '08:00')), 1);
  assert.ok(!Object.keys(t.props).some(k => k.startsWith('TMV3_SN_S_')));
}
{ // single Work Order test: live mode saves nothing; test mode saves a test confirmation so the buttons work
  const t = scenario({ TEST_MODE: 'false', WEB_APP_URL: WEB });
  let r = t.ctx.tmv3_sendServiceNotificationTest(30123);
  assert.strictEqual(r.status, 'READY'); assert.strictEqual(r.intended, 'jane@example.com'); assert.strictEqual(r.savedTestState, false);
  assert.notStrictEqual(t.sent[0].to, 'jane@example.com');
  assert.ok(t.sent[0].body.includes('Arrival Window: 9:00 AM – 11:00 AM'));
  assert.ok(t.sent[0].htmlBody.includes('?sn=SAMPLE'), 'live-mode test uses the sample page');
  t.field('Scheduled Time').value = '10:00:00';
  r = t.ctx.tmv3_sendServiceNotificationTest('30123');
  assert.strictEqual(r.status, 'MISMATCH'); assert.ok(t.sent[1].subject.startsWith('[TEST] Held - Work Order #54321 (Striven ID 30123) - MISMATCH'));
  assert.ok(!Object.keys(t.props).some(k => k.startsWith('TMV3_SN_S_')));
  assert.throws(() => t.ctx.tmv3_sendServiceNotificationTest('SO#54321'));
  const rb = scenario({ TEST_MODE: 'false', TEST_WORK_ORDER_ID: "'30123'" });
  assert.strictEqual(rb.ctx.tmv3_sendServiceNotificationTest().status, 'READY');
  assert.strictEqual(rb.ctx.tmv3_sendServiceNotificationTest({ authMode: 'FULL' }).status, 'READY');
  assert.strictEqual(rb.ctx.tmv3_inspectServiceWorkOrder().workOrderId, '30123');
  const none = scenario({ TEST_WORK_ORDER_ID: "''" });
  assert.throws(() => none.ctx.tmv3_sendServiceNotificationTest(), /TEST_WORK_ORDER_ID/);
  // test mode: end-to-end
  const e = scenario({ WEB_APP_URL: WEB, GO_LIVE_DATE: "'2099-01-01'" });
  const er = e.ctx.tmv3_sendServiceNotificationTest(30123);
  assert.strictEqual(er.savedTestState, true);
  assert.ok(e.sent[0].body.includes('Buttons open the response page and record your answer'));
  const nb = scenario({});
  nb.ctx.tmv3_sendServiceNotificationTest(30123);
  assert.ok(nb.sent[0].body.includes('NO BUTTONS: response page URL not found'), 'missing buttons are called out');
  assert.ok(e.sent[0].body.includes('before GO_LIVE_DATE'));
  const tok = tokenOf(linkOf(e.sent[0].htmlBody, 'c'));
  assert.ok(e.ctx.tmv3_serviceResponseSubmit(tok, { type: 'CONFIRMED', home: true, clear: true, off: true }).ok);
  assert.strictEqual(e.ctx.tmv3_showServiceNotificationState().response, null, 'TEST_WORK_ORDER_ID differs');
  assert.strictEqual(e.ctx.tmv3_showServiceNotificationState(30123).response.type, 'CONFIRMED');
  assert.ok(e.ctx.tmv3_clearServiceNotificationTestState().removed >= 2);
  assert.ok(!Object.keys(e.props).some(k => /^TMV3_SN_[SRJ]_TEST_/.test(k)));
}
{ // Work Order link: only https links on allowed Striven hosts, only when switched on; approved wording kept
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  const f = t.ctx.tmv3_sn_orderDocumentLink_;
  assert.strictEqual(f({ PublicPrintLink: 'https://classicfireplace.striven.com/p/abc' }), 'https://classicfireplace.striven.com/p/abc');
  assert.strictEqual(f({ PublicPrintLink: 'https://evil.example.com/x' }), '');
  assert.strictEqual(f({ PublicPrintLink: 'http://classicfireplace.striven.com/x' }), '');
  const t2 = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', SHOW_WORK_ORDER_LINK: 'true' });
  t2.world.orders[30123].PublicPrintLink = 'https://classicfireplace.striven.com/p/abc';
  t2.ctx.tmv3_sn_run_(true);
  assert.ok(t2.sent[0].htmlBody.includes('href="https://classicfireplace.striven.com/p/abc"'));
  assert.ok(t2.sent[0].body.includes('View your Work Order: https://classicfireplace.striven.com/p/abc'));
  const h = t2.sent[0].htmlBody;
  for (const phrase of ['has been confirmed.&nbsp; Please find the appointment details below:',
    'Please ensure the area around the fireplace is accessible and clear of furniture or personal belongings.',
    'The fireplace should be turned off at least 6 hours before the appointment to allow it to cool.',
    'Our technicians carry mobile payment terminals and accept:', '>American Express</span>', '>Cash</span>',
    'E-transfer payments can also be arranged through our office.',
    'If you have any questions or need to make changes to your appointment, please contact our service department at',
    'Thank you for choosing Classic Fireplace &amp; BBQ Store!']) assert.ok(h.includes(phrase), phrase);
  for (const extra of ['View on map', 'Add to calendar', 'Reference: Work Order']) assert.ok(!h.includes(extra), extra);
  const b = t2.sent[0].body;
  for (const phrase of ['Before Our Visit:', 'Payment Options:\nOur technicians carry mobile payment terminals and can accept all major credit cards (Visa, Mastercard and American Express), debit and cash.',
    'please contact our service department at 289-624-2929 Ext 1.', 'Thank you for choosing Classic Fireplace & BBQ Store!']) assert.ok(b.includes(phrase), phrase);
}
{ // inspector is read-only
  const t = scenario();
  const r = t.ctx.tmv3_inspectServiceWorkOrder(30123);
  assert.ok(r.customFields.some(f => f.name === 'Scheduled Time'));
  assert.strictEqual(t.sent.length, 0); assert.strictEqual(Object.keys(t.props).length, 0);
}
{ // arrival window option, order-number join, address fallback, live report shapes
  const a = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', ARRIVAL_WINDOW_MINUTES: '120' });
  a.world.tasks[901].end = a.world.tasks[902].end = `${a.ymd}T10:00:00`;
  a.ctx.tmv3_sn_run_(true);
  assert.ok(a.sent[0].body.includes('Arrival Window: 9:00 AM – 11:00 AM'));
  const j = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  j.world.taskRows = j.world.taskRows.map(r => { const c = { ...r, SalesOrderNumber: '54321' }; delete c.SalesOrderId; return c; });
  assert.strictEqual(j.ctx.tmv3_sn_run_(true).sent, 1);
  const n = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  n.world.locations = {};
  n.ctx.tmv3_sn_run_(true);
  assert.ok(n.sent[0].body.includes('Service Address: 29 Hilling Dr, Ajax, ON L1S 4Z7'));
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  t.world.woRows = [{ SONumber: '54321', SOId: 30123, SOStatus: 'In Progress', ShipToFullAddress: '29 Hilling Dr, Ajax, ON L1S 4Z7' }];
  t.world.taskRows = [
    { Type: 'Service', TaskId: 901, Status: 'Open', SONumber: '54321' }, { Type: 'Service', TaskId: 902, Status: 'Open', SONumber: '54321' },
    { Type: 'Service', TaskId: 903, Status: 'Completed', SONumber: '54321' }, { Type: 'Service', TaskId: 950, Status: 'Open', SONumber: '99999' }];
  const r = t.ctx.tmv3_sn_run_(true);
  assert.deepStrictEqual([...r.items[0].taskIds], ['901', '902']); assert.strictEqual(r.sent, 1);
  t.world.taskRows = [];
  assert.strictEqual(t.ctx.tmv3_sendServiceNotificationTest(30123).status, 'NO_OPEN_SERVICE_TASK');
  assert.ok(t.sent[t.sent.length - 1].body.includes('Why: No open Service Task is linked'));
}
{ // APPOINTMENT_SOURCE = 'TASK' (the default): Work Order fields are notes, shown in the digest
  const t = scenario({ SEND_ENABLED: 'true', APPOINTMENT_SOURCE: "'TASK'" });
  t.field('Scheduled?').value = 'False'; t.field('Scheduled Time').value = null;   // like WO 28656
  t.world.tasks[901].start = t.world.tasks[902].start = `${t.ymd}T13:30:00`;
  t.world.tasks[901].end = t.world.tasks[902].end = `${t.ymd}T15:00:00`;
  assert.strictEqual(t.ctx.tmv3_sn_run_(true).sent, 1);
  assert.ok(t.sent[0].body.includes('Arrival Window: 1:30 PM – 3:00 PM'));
  const d = t.ctx.tmv3_sendServiceDigestNow();
  assert.strictEqual(d.attention, 1);
  assert.ok(t.sent[1].body.includes('Scheduled? is not Yes'));
  const src = fs.readFileSync(dir + '61_Service_Notifications.gs', 'utf8');
  assert.ok(/\n  APPOINTMENT_SOURCE: 'TASK',/.test(src), 'Task is the default source');
  assert.ok(/\n  TEST_MODE: true,/.test(src) && /\n  SEND_ENABLED: false,/.test(src), 'ships in test mode, switched off');
}
{ // passed appointment: single test still shows it; scheduled run does not send it
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', APPOINTMENT_SOURCE: "'TASK'" });
  const today = fmt(new Date(), 'America/Toronto', 'yyyy-MM-dd'); t.ymd = today;
  t.world.tasks[901] = t.world.tasks[902] = { start: `${today}T00:00:00`, end: `${today}T00:30:00` };
  assert.strictEqual(t.ctx.tmv3_sn_run_(true).items[0].status, 'APPOINTMENT_IN_PAST');
  assert.strictEqual(t.ctx.tmv3_sendServiceNotificationTest(30123).status, 'READY');
  assert.ok(t.sent[0].body.includes('appointment time has passed'));
}
{ // setup creates both tabs and reports what is missing
  const t = load();
  const r = t.ctx.tmv3_setupServiceNotifications();
  assert.deepStrictEqual([...Object.keys(t.sheets)].sort(), ['Service Customer Responses', 'Service Notification Log']);
  assert.ok(/NOT SET/.test(r.responsePage) && /NOT SET/.test(r.officeEmail));
  assert.ok(t.props.TMV3_SN_LINK_SECRET.length >= 64);
  // the page URL survives pasting a new copy of the file (WEB_APP_URL blank again)
  const w = load({ WEB_APP_URL: WEB });
  assert.ok(/WEB_APP_URL setting/.test(w.ctx.tmv3_setupServiceNotifications().responsePageFrom));
  const pasted = load();
  Object.assign(pasted.props, w.props);
  const pr = pasted.ctx.tmv3_setupServiceNotifications();
  assert.ok(/saved by setup/.test(pr.responsePageFrom) && /AKfyTEST\/exec$/.test(pr.responsePage), JSON.stringify(pr));
  const dev = load({ __raw: s => s.replace("getService: () => ({ getUrl: () => '' })", "x") });
  dev.ctx.ScriptApp = { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/AKfyTEST/dev' }), getProjectTriggers: () => [] };
  assert.strictEqual(dev.ctx.tmv3_sn_webAppUrl_(), '', 'a /dev URL is never used in customer emails');
}
{ // Sheets timeouts: retried; a tab created without its header gets one; setup reports instead of failing
  const t = load();
  let fails = 1;
  const real = t.ctx.tmv3_ss_;
  t.ctx.tmv3_ss_ = () => { if (fails-- > 0) throw new Error('Service Spreadsheets timed out while accessing document with id X.'); return real(); };
  real().insertSheet('Service Notification Log');   // left behind by the interrupted run: no header
  let r = t.ctx.tmv3_setupServiceNotifications();
  assert.strictEqual(r.sheets['Service Notification Log'], 'OK');
  assert.strictEqual(t.sheets['Service Notification Log'].rows[0][0], 'Logged At');
  t.ctx.tmv3_ss_ = () => { throw new Error('Service Spreadsheets timed out while accessing document with id X.'); };
  r = t.ctx.tmv3_setupServiceNotifications();
  assert.ok(/^FAILED: .*LOG_SPREADSHEET_ID/.test(r.sheets['Service Notification Log']));
  t.ctx.tmv3_ss_ = () => { throw new Error('Permission denied'); };
  assert.ok(/Permission denied/.test(t.ctx.tmv3_setupServiceNotifications().sheets['Service Customer Responses']), 'other errors not retried, still reported');
  // a send is never blocked by the log
  const s2 = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  s2.ctx.tmv3_ss_ = () => { throw new Error('Service Spreadsheets timed out'); };
  assert.strictEqual(s2.ctx.tmv3_sn_run_(true).sent, 1);
}
{ // contact without email: the single-order test still runs in TEST_MODE (to the tester); live mode and the sweep hold it
  const t = scenario({ WEB_APP_URL: WEB });
  t.world.contacts[888].Email = '';
  const r = t.ctx.tmv3_sendServiceNotificationTest(30123);
  assert.strictEqual(r.status, 'READY'); assert.strictEqual(r.savedTestState, true); assert.strictEqual(r.intended, '');
  assert.ok(t.sent[0].body.includes('the Work Order contact has no email, so live mode would hold this order'));
  assert.ok(t.sent[0].htmlBody.includes('?sn='), 'buttons present');
  const live = scenario({ TEST_MODE: 'false', WEB_APP_URL: WEB });
  live.world.contacts[888].Email = '';
  assert.strictEqual(live.ctx.tmv3_sendServiceNotificationTest(30123).status, 'CONTACT_EMAIL_MISSING');
  const sweep = scenario({ SEND_ENABLED: 'true' });
  sweep.world.contacts[888].Email = '';
  const sr = sweep.ctx.tmv3_sn_run_(true);
  assert.strictEqual(sr.sent, 0); assert.strictEqual(sr.items[0].status, 'CONTACT_EMAIL_MISSING');
}
{ // website page: email buttons go to classicfireplace.ca, which talks to the script through the JSONP API
  const PUB = "'https://classicfireplace.ca/pages/appointment'";
  const t = scenario({ SEND_ENABLED: 'true', WEB_APP_URL: WEB, PUBLIC_PAGE_URL: PUB });
  t.ctx.tmv3_sn_run_(true);
  const html = t.sent[0].htmlBody;
  assert.ok(html.includes('https://classicfireplace.ca/pages/appointment?sn='), 'buttons open our website');
  assert.ok(!/script\.google\.com/.test(html), 'no script.google.com link in the email');
  const tok = decodeURIComponent(html.match(/appointment\?sn=([^"&]+)&amp;a=c/)[1]);
  const call = p => { const out = t.ctx.doGet({ parameter: Object.assign({ callback: 'saCb1' }, p) });
    assert.strictEqual(out.mime, 'JS'); const m = out.text.match(/^\/\*\*\/saCb1\((.*)\);$/s); assert.ok(m, out.text); return JSON.parse(m[1]); };
  let r = call({ api: 'ctx', sn: tok });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.answered, ''); assert.strictEqual(r.windowText, '9:00 AM – 11:00 AM');
  assert.strictEqual(r.address, '29 Hilling Dr, Ajax, ON L1S 4Z7'); assert.strictEqual(r.test, true);
  assert.strictEqual(t.props['TMV3_SN_R_TEST_30123'], undefined, 'reading the page records nothing');
  r = call({ api: 'submit', sn: tok, type: 'CONFIRMED', home: '1', clear: '1', off: '' });
  assert.strictEqual(r.ok, false); assert.strictEqual(r.error, 'CHECKLIST');
  r = call({ api: 'submit', sn: tok, type: 'CONFIRMED', home: '1', clear: '1', off: '1' });
  assert.strictEqual(r.ok, true); assert.ok(/You are confirmed for/.test(r.message));
  assert.strictEqual(JSON.parse(t.props['TMV3_SN_R_TEST_30123']).type, 'CONFIRMED');
  assert.strictEqual(call({ api: 'ctx', sn: tok }).answered, 'CONFIRMED');
  r = call({ api: 'submit', sn: tok, type: 'RESCHEDULE', preferred: '<b>mornings</b>', phone: '905', note: 'x' });
  assert.strictEqual(r.ok, true); assert.ok(t.sent.some(m => /Reschedule request/.test(m.subject)), 'office alerted');
  assert.strictEqual(call({ api: 'ctx', sn: tok + 'x' }).error, 'INVALID');
  assert.strictEqual(call({ api: 'nope' }).error, 'INVALID');
  // the callback name is checked; "<" can't break out of the script; no callback -> plain JSON
  const bad = t.ctx.doGet({ parameter: { api: 'ctx', sn: tok, callback: 'alert(1)//' } });
  assert.strictEqual(bad.mime, 'JSON'); assert.ok(!/alert/.test(bad.text));
  t.ctx.tmv3_sn_responseContext_ = () => ({ ok: true, appt: { customerName: '</script><script>x', dateText: 'd', windowText: 'w', address: 'a' } });
  assert.ok(!t.ctx.doGet({ parameter: { api: 'ctx', sn: tok, callback: 'c' } }).text.includes('<'), 'no raw "<" in the reply');
  assert.strictEqual(call({ api: 'ctx', sn: tok }).customerName, '</script><script>x', 'text still arrives intact');
  t.ctx.tmv3_sn_responseContext_ = () => ({ ok: true, appt: { customerName: 'Zoë', dateText: 'd', windowText: '4:00 PM – 6:00 PM', address: 'a' } });
  const ascii = t.ctx.doGet({ parameter: { api: 'ctx', sn: tok, callback: 'c' } }).text;
  assert.ok(/^[\x20-\x7e]*$/.test(ascii), 'reply is plain ASCII'); assert.strictEqual(call({ api: 'ctx', sn: tok }).windowText, '4:00 PM – 6:00 PM');
  t.ctx.tmv3_sn_responseContext_ = () => { throw new Error('boom'); };
  assert.strictEqual(call({ api: 'ctx', sn: tok }).error, 'BUSY');
  // the website page is used only when the script's own URL is known; otherwise the reply-email fallback
  const noExec = scenario({ SEND_ENABLED: 'true', PUBLIC_PAGE_URL: PUB, REPLY_TO: "'service@example.com'" });
  noExec.ctx.tmv3_sn_run_(true);
  assert.ok(noExec.sent[0].htmlBody.includes('mailto:service@example.com') && !noExec.sent[0].htmlBody.includes('classicfireplace.ca/pages'));
  // the script's own page still works when PUBLIC_PAGE_URL is ''
  const own = scenario({ SEND_ENABLED: 'true', WEB_APP_URL: WEB });
  own.ctx.tmv3_sn_run_(true);
  assert.ok(own.sent[0].htmlBody.includes('script.google.com/macros/s/AKfyTEST/exec?sn='));
  const src = fs.readFileSync(dir + '61_Service_Notifications.gs', 'utf8');
  assert.ok(/\n  PUBLIC_PAGE_URL: 'https:\/\/classicfireplace\.ca\/pages\/appointment',/.test(src), 'ships with the website page');
}
console.log('ALL PASS');
