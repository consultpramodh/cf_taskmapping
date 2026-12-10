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
  throw new Error('fmt ' + f);
}

function load(over) {
  const props = {}, sent = [], audits = [], calls = { order: 0, task: 0, contact: 0 };
  const world = { orders: {}, contacts: {}, tasks: {}, woRows: [], taskRows: [] };
  const ctx = {
    console, Logger: { log() {} }, Utilities: { formatDate: fmt },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: k => { delete props[k]; } }) },
    MailApp: { getRemainingDailyQuota: () => 100, sendEmail: m => sent.push(m) },
    LockService: { getUserLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(dir + '00_Configuration.gs', 'utf8'), ctx);
  let src = fs.readFileSync(dir + '61_Service_Notifications.gs', 'utf8');
  over = Object.assign({ APPOINTMENT_SOURCE: "'TASK_AND_WORK_ORDER'" }, over || {});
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
  });
  return { ctx, props, sent, audits, world, calls };
}

function scenario(over) {
  const t = load(over);
  const ymd = fmt(new Date(Date.now() + 5 * 86400000), 'America/Toronto', 'yyyy-MM-dd');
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

// parsers
{
  const { ctx } = load();
  const w = s => { const r = ctx.tmv3_sn_parseWindow_(s); return r && [r.start, r.end]; };
  assert.deepStrictEqual(w('9:00 AM - 11:00 AM'), [540, 660]);
  assert.deepStrictEqual(w('9-11 am'), [540, 660]);
  assert.deepStrictEqual(w('11-1 PM'), [660, 780]);
  assert.deepStrictEqual(w('10-12 AM'), [600, 720]);
  assert.deepStrictEqual(w('1pm to 3pm'), [780, 900]);
  assert.deepStrictEqual(w('13:00–15:00'), [780, 900]);
  assert.strictEqual(w('9-11'), null);
  assert.strictEqual(ctx.tmv3_sn_parseDate_('12/03/2026', 'MDY'), '2026-12-03');
  assert.strictEqual(ctx.tmv3_sn_parseDate_('12/03/2026', 'DMY'), '2026-03-12');
  assert.strictEqual(ctx.tmv3_sn_parseDate_('December 13, 2026'), '2026-12-13');
  assert.strictEqual(ctx.tmv3_sn_parseDate_('2/30/2026'), '');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.tmv3_sn_parseDateTime_('2026-12-13T14:00:00Z'))), { date: '2026-12-13', minutes: 540 });
}
{ // preview: fresh reads, no email, no state
  const t = scenario();
  const r = t.ctx.tmv3_previewServiceNotifications();
  assert.strictEqual(r.items[0].status, 'WOULD_SEND', JSON.stringify(r.items[0]));
  assert.deepStrictEqual([...r.items[0].taskIds], ['901', '902']);
  assert.strictEqual(t.sent.length, 0); assert.strictEqual(Object.keys(t.props).length, 0);
}
{ // send switch off by default
  const t = scenario();
  assert.ok(['SEND_DISABLED', 'OUTSIDE_HOURS'].includes(t.ctx.tmv3_runServiceNotifications().status));
  assert.strictEqual(t.sent.length, 0);
}
{ // send once; unchanged orders cost no Striven calls; reschedule alerts office
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', OFFICE_ALERT_EMAIL: "'office@example.com'" });
  let r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.sent, 1, JSON.stringify(r));
  const mail = t.sent[0];
  assert.strictEqual(mail.to, 'jane@example.com');
  assert.strictEqual(mail.subject, 'Appointment Confirmation - Classic Fireplace & BBQ Store');
  assert.ok(mail.body.startsWith('Hi Jane Doe,'));
  assert.ok(mail.body.includes('Arrival Window: 9:00 AM – 11:00 AM'));
  assert.ok(mail.body.includes('Service Address: 29 Hilling Dr, Ajax, ON L1S 4Z7'));
  assert.ok(t.audits.some(a => a[0] === 'Service' && a[3] === 'APPOINTMENT_CONFIRMATION_EMAIL' && a[4] === 'SENT'));
  const before = { ...t.calls };
  r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.items[0].status, 'CONFIRMED_NO_CHANGE');
  assert.deepStrictEqual(t.calls, before, 'no Striven reads when the report rows are unchanged');
  t.move('13:00', '15:00', '13:00:00');
  r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.items[0].status, 'RESCHEDULED_OFFICE_ALERT');
  assert.strictEqual(t.sent.length, 2); assert.strictEqual(t.sent[1].to, 'office@example.com');
  t.ctx.tmv3_sn_run_(true, { forceAll: true });
  assert.strictEqual(t.sent.length, 2, 'reschedule alert does not repeat');
}
{ // SEND_UPDATED policy
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', RESCHEDULE_POLICY: "'SEND_UPDATED'" });
  t.ctx.tmv3_sn_run_(true);
  t.move('13:00', '15:00', '1:00 PM');
  const r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.items[0].status, 'SENT_UPDATE');
  assert.strictEqual(t.sent[1].subject, 'Updated Appointment Confirmation - Classic Fireplace & BBQ Store');
  assert.ok(t.sent[1].body.includes('has been updated'));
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
  ];
  for (const [mutate, expected] of cases) {
    const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', OFFICE_ALERT_EMAIL: "'office@example.com'" });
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
{ // interrupted send is never retried
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  t.ctx.MailApp.sendEmail = () => { throw new Error('timeout'); };
  assert.strictEqual(t.ctx.tmv3_sn_run_(true).items[0].status, 'ERROR');
  t.ctx.MailApp.sendEmail = m => t.sent.push(m);
  assert.strictEqual(t.ctx.tmv3_sn_run_(true).items[0].status, 'UNCERTAIN_PREVIOUS_SEND_NO_RETRY');
  assert.strictEqual(t.sent.length, 0);
}
{ // TEST MODE (default): everything goes to the test recipient, labelled, separate state
  const t = scenario({ SEND_ENABLED: 'true', OFFICE_ALERT_EMAIL: "'office@example.com'" });
  const testTo = vm.runInContext('TMV3.OPERATIONS.verticalFailureAlertEmail', t.ctx);
  let r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.mode, 'SEND_TEST'); assert.strictEqual(r.sent, 1);
  const m = t.sent[0];
  assert.strictEqual(m.to, testTo); assert.ok(!m.bcc);
  assert.strictEqual(m.subject, '[TEST] Appointment Confirmation - Classic Fireplace & BBQ Store');
  assert.ok(m.body.startsWith('TEST EMAIL - not sent to the customer. Live mode would send this to: jane@example.com'));
  assert.ok(m.htmlBody.includes('Live mode would send this to: jane@example.com'));
  assert.ok(Object.keys(t.props).every(k => k.startsWith('TMV3_SN_TEST_')), 'test state is separate');
  t.ctx.tmv3_sn_run_(true, { forceAll: true }); assert.strictEqual(t.sent.length, 1, 'once per order in test mode too');
  // office alerts are redirected as well
  t.move('13:00', '15:00', '10:00:00');
  t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(t.sent[1].to, testTo); assert.ok(t.sent[1].subject.startsWith('[TEST] Service appointment mismatch'));
  assert.ok(t.sent[1].body.includes('office@example.com'));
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
{ // sample email: no Striven calls
  const t = scenario();
  const r = t.ctx.tmv3_sendServiceNotificationSample();
  assert.strictEqual(r.status, 'SAMPLE_SENT');
  assert.ok(t.sent[0].subject.startsWith('[TEST SAMPLE]')); assert.ok(t.sent[0].body.includes('Hi Sample Customer,'));
  assert.ok(!t.calls.order && !t.calls.task && !t.calls.contact && !t.calls.location);
}
{ // single Work Order test: ready, held, no state saved, even with live mode on
  const t = scenario({ TEST_MODE: 'false' });
  let r = t.ctx.tmv3_sendServiceNotificationTest(30123);
  assert.strictEqual(r.status, 'READY'); assert.strictEqual(r.intended, 'jane@example.com');
  assert.notStrictEqual(t.sent[0].to, 'jane@example.com');
  assert.ok(t.sent[0].body.includes('Arrival Window: 9:00 AM – 11:00 AM'));
  t.field('Scheduled Time').value = '10:00:00';
  r = t.ctx.tmv3_sendServiceNotificationTest('30123');
  assert.strictEqual(r.status, 'MISMATCH'); assert.ok(t.sent[1].subject.startsWith('[TEST] Held - Work Order #54321 (Striven ID 30123) - MISMATCH'));
  assert.strictEqual(Object.keys(t.props).length, 0);
  assert.throws(() => t.ctx.tmv3_sendServiceNotificationTest('SO#54321'));
  // Run button: no argument (or an event object) uses TEST_WORK_ORDER_ID
  const rb = scenario({ TEST_MODE: 'false', TEST_WORK_ORDER_ID: "'30123'" });
  assert.strictEqual(rb.ctx.tmv3_sendServiceNotificationTest().status, 'READY');
  assert.strictEqual(rb.ctx.tmv3_sendServiceNotificationTest({ authMode: 'FULL' }).status, 'READY');
  assert.strictEqual(rb.ctx.tmv3_inspectServiceWorkOrder().workOrderId, '30123');
  const none = scenario({ TEST_WORK_ORDER_ID: "''" });
  assert.throws(() => none.ctx.tmv3_sendServiceNotificationTest(), /TEST_WORK_ORDER_ID/);
}
{ // Work Order link: only https links on allowed Striven hosts, only when present
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  const f = t.ctx.tmv3_sn_orderDocumentLink_;
  assert.strictEqual(f({ PublicPrintLink: 'https://classicfireplace.striven.com/p/abc' }), 'https://classicfireplace.striven.com/p/abc');
  assert.strictEqual(f({ Links: { PrintUrl: 'https://classicfireplace.striven.com/print/1' } }), 'https://classicfireplace.striven.com/print/1');
  assert.strictEqual(f({ PublicPrintLink: 'https://evil.example.com/x' }), '');
  assert.strictEqual(f({ PublicPrintLink: 'http://classicfireplace.striven.com/x' }), '');
  assert.strictEqual(f({ Notes: 'https://classicfireplace.striven.com/x' }), '');
  t.ctx.tmv3_sn_run_(true);
  assert.ok(!t.sent[0].htmlBody.includes('View Work Order'), 'no button without a link');
  const t0 = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  t0.world.orders[30123].PublicPrintLink = 'https://classicfireplace.striven.com/p/abc';
  t0.ctx.tmv3_sn_run_(true);
  assert.ok(!t0.sent[0].htmlBody.includes('View Work Order'), 'button off by default');
  const t2 = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', SHOW_WORK_ORDER_LINK: 'true' });
  t2.world.orders[30123].PublicPrintLink = 'https://classicfireplace.striven.com/p/abc';
  t2.ctx.tmv3_sn_run_(true);
  assert.ok(t2.sent[0].htmlBody.includes('href="https://classicfireplace.striven.com/p/abc"'));
  assert.ok(t2.sent[0].body.includes('View your Work Order: https://classicfireplace.striven.com/p/abc'));
  // approved wording in HTML; extras off by default
  const h = t2.sent[0].htmlBody;
  for (const phrase of ['has been confirmed.&nbsp; Please find the appointment details below:',
    'Please ensure the area around the fireplace is accessible and clear of furniture or personal belongings.',
    'The fireplace should be turned off at least 6 hours before the appointment to allow it to cool.',
    'Our technicians carry mobile payment terminals and accept:', '>American Express</span>', '>Cash</span>',
    'E-transfer payments can also be arranged through our office.',
    'If you have any questions or need to make changes to your appointment, please contact our service department at',
    'Thank you for choosing Classic Fireplace &amp; BBQ Store!']) assert.ok(h.includes(phrase), phrase);
  for (const extra of ['View on map', 'Add to calendar', 'Reference: Work Order', 'will arrive within']) assert.ok(!h.includes(extra), extra);
}
{ // inspector is read-only and reports fields and links
  const t = scenario();
  t.world.orders[30123].PublicPrintLink = 'https://classicfireplace.striven.com/p/abc';
  const r = t.ctx.tmv3_inspectServiceWorkOrder(30123);
  assert.ok(r.topLevelFields.includes('customFields'));
  assert.ok(r.customFields.some(f => f.name === 'Scheduled Time'));
  assert.ok(r.reports.serviceWorkOrders.columns.includes('WorkOrderId'));
  assert.strictEqual(r.reports.serviceTasks.rowsForThisOrder.length, 4);
  assert.ok(r.linkValues.some(l => l.startsWith('PublicPrintLink = ')));
  assert.strictEqual(r.workOrderLinkUsed, 'https://classicfireplace.striven.com/p/abc');
  assert.strictEqual(t.sent.length, 0); assert.strictEqual(Object.keys(t.props).length, 0);
}
{ // Striven Time Field formats, and arrival window options
  const { ctx } = load();
  for (const [v, m] of [['09:30:00', 570], ['9:30 AM', 570], ['1900-01-01 13:15:00.0000000', 795], ['2026-12-10T08:00:00', 480], ['9:30', 570]])
    assert.strictEqual(ctx.tmv3_sn_parseTime_(v), m, v);
  assert.strictEqual(ctx.tmv3_sn_parseTime_('morning'), null);
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', ARRIVAL_WINDOW_MINUTES: '120' });
  t.world.tasks[901].end = t.world.tasks[902].end = `${t.ymd}T10:00:00`;
  assert.strictEqual(t.ctx.tmv3_sn_run_(true).sent, 1);
  assert.ok(t.sent[0].body.includes('Arrival Window: 9:00 AM – 11:00 AM'), 'Scheduled Time + 120 min');
}
{ // reports joined by order number (no order ID on task rows)
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  t.world.woRows = [{ WorkOrderId: 30123, Status: 'In Progress', OrderNumber: '54321' }];
  t.world.taskRows = t.world.taskRows.map(r => { const c = { ...r, SalesOrderNumber: '54321' }; delete c.SalesOrderId; return c; });
  const r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.sent, 1, JSON.stringify(r.items[0]));
}
{ // order missing from the Work Orders report: single test still finds its tasks
  const t = scenario({ TEST_MODE: 'false' });
  t.world.woRows = [];
  const r = t.ctx.tmv3_sendServiceNotificationTest(30123);
  assert.strictEqual(r.status, 'READY', JSON.stringify(r));
}
{ // address from the ShipToLocation name when the location lookup has nothing
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  t.world.locations = {};
  t.ctx.tmv3_sn_run_(true);
  assert.ok(t.sent[0].body.includes('Service Address: 29 Hilling Dr, Ajax, ON L1S 4Z7'));
}
{ // live report shapes (Work Order 29095 / SO 587359, 2026-12-10)
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true' });
  t.world.woRows = [{ CreatedOn: '11/27/2026 01:31 PM', SONumber: '54321', SOName: 'Clean and Service', CustomerNumber: '31854',
    CustomerName: 'Jane Doe', ShipToAddressId: 57847, ShipToFullAddress: '29 Hilling Dr, Ajax, ON L1S 4Z7', SOId: 30123,
    SOStatus: 'In Progress', ServiceWorkOrderScheduledDate: '12/10/2026', ServiceWorkOrderServiceTech: 'Ryan' }];
  t.world.taskRows = [
    { Type: 'Service', TaskId: 901, TaskName: 'SO#54321 FP#1', Status: 'Open', SONumber: '54321', Customer: 'Jane Doe', TaskStartDate: '12/15/2026', AssignedTo: 'Ryan' },
    { Type: 'Service', TaskId: 902, TaskName: 'SO#54321 FP#2', Status: 'Open', SONumber: '54321', Customer: 'Jane Doe' },
    { Type: 'Service', TaskId: 903, TaskName: 'old', Status: 'Completed', SONumber: '54321' },
    { Type: 'Service', TaskId: 950, TaskName: 'other', Status: 'Open', SONumber: '99999' }];
  const r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.candidates, 1);
  assert.deepStrictEqual([...r.items[0].taskIds], ['901', '902']);
  assert.strictEqual(r.sent, 1, JSON.stringify(r.items[0]));
  t.world.taskRows = [];   // like SO 587359 today: no Service Task in the report
  const held = t.ctx.tmv3_sendServiceNotificationTest(30123);
  assert.strictEqual(held.status, 'NO_OPEN_SERVICE_TASK');
  const mail = t.sent[t.sent.length - 1];
  assert.ok(mail.subject.includes('Work Order #54321 (Striven ID 30123)'), mail.subject);
  assert.ok(mail.body.includes('Why: No open Service Task is linked'));
  assert.ok(mail.body.includes('- Scheduled Time: 09:00:00') && mail.body.includes('- Open Service Tasks found: none'));
}
{ // APPOINTMENT_SOURCE = 'TASK' (testing): date/time from the Service Task only
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', APPOINTMENT_SOURCE: "'TASK'" });
  t.field('Scheduled?').value = 'False'; t.field('Scheduled Time').value = null;   // like WO 28656
  t.world.tasks[901].start = t.world.tasks[902].start = `${t.ymd}T13:30:00`;
  t.world.tasks[901].end = t.world.tasks[902].end = `${t.ymd}T15:00:00`;
  const r = t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(r.sent, 1, JSON.stringify(r.items[0]));
  assert.ok(t.sent[0].body.includes('Arrival Window: 1:30 PM – 3:00 PM'));
  const s = load({ TEST_MODE: 'false', APPOINTMENT_SOURCE: "'TASK'" });
  Object.assign(s.world, t.world);
  const one = s.ctx.tmv3_sendServiceNotificationTest(30123);
  assert.strictEqual(one.status, 'READY');
  assert.ok(s.sent[0].body.includes('Date/time from: Service Task'));
  assert.ok(s.sent[0].body.includes('Scheduled? is not Yes') && s.sent[0].body.includes('Scheduled Time is empty'));
}
{ // single test shows today's already-passed appointment; scheduled run does not send it
  const t = scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', APPOINTMENT_SOURCE: "'TASK'" });
  const today = fmt(new Date(), 'America/Toronto', 'yyyy-MM-dd'); t.ymd = today;
  t.world.tasks[901] = t.world.tasks[902] = { start: `${today}T00:00:00`, end: `${today}T00:30:00` };
  assert.strictEqual(t.ctx.tmv3_sn_run_(true).items[0].status, 'APPOINTMENT_IN_PAST');
  const one = t.ctx.tmv3_sendServiceNotificationTest(30123);
  assert.strictEqual(one.status, 'READY');
  assert.ok(t.sent[0].body.includes('appointment time has passed'));
}
console.log('ALL PASS');
