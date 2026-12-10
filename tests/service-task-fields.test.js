// Tests the shared-core write lane tmv3_operationPatchServiceNotificationFields_ (10_Shared_Core.gs)
// against a simulated Striven Task, and file 61's Task-field sync on top of it.
// Run: node tests/service-task-fields.test.js
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');
const dir = path.join(__dirname, '../apps-script/');

function core(opts) {
  opts = opts || {};
  const ctx = { console, Logger: { log() {} }, Utilities: { formatDate: () => '' } };
  vm.createContext(ctx);
  let cfg = fs.readFileSync(dir + '00_Configuration.gs', 'utf8');
  if (opts.mode) cfg = cfg.replace(/const TMV3_MODE = '[A-Z_]+';/, `const TMV3_MODE = '${opts.mode}';`);
  if (opts.disabled) cfg = cfg.replace('serviceNotificationTaskFieldsEnabled: true', 'serviceNotificationTaskFieldsEnabled: false');
  vm.runInContext(cfg, ctx);
  vm.runInContext(fs.readFileSync(dir + '10_Shared_Core.gs', 'utf8'), ctx, { filename: '10_Shared_Core.gs' });
  const task = { id: 19869, name: 'SO#586921 FP#1', startDate: '2026-12-10T15:30:00', infoCustomFields: [
    { id: 701, name: 'Fireplace Type', fieldType: { id: 5, name: 'Select value from Custom List Items' }, value: '12', valueText: 'Gas Insert' },
    { id: 702, name: 'Tech Notes', fieldType: { id: 4, name: 'Alphanumeric Multiline Field' }, value: 'Bring 3/8 fitting', valueText: null },
    { id: 990, name: 'Customer Confirmation', fieldType: { id: 3, name: 'Alphanumeric Field' }, value: null, valueText: null },
    { id: 991, name: 'Customer Confirmation Note', fieldType: { id: 4, name: 'Alphanumeric Multiline Field' }, value: null, valueText: null }] };
  const log = { gets: 0, patches: [] };
  ctx.tmv3_fetchJson_ = (url, o) => {
    assert.ok(/\/v2\/tasks\/19869$/.test(url), url);
    if ((o.method || 'get') === 'get') { log.gets++; return JSON.parse(JSON.stringify(task)); }
    assert.strictEqual(o.method, 'patch');
    const body = JSON.parse(o.payload); log.patches.push(body);
    (opts.onPatch || ((t, b) => { t.infoCustomFields = b.InfoCustomFields.map(f => ({ ...f, valueText: f.valueText === undefined ? null : f.valueText })); }))(task, body);
    return {};
  };
  return { ctx, task, log };
}
const want = { 'Customer Confirmation': 'Confirmed - home and ready', 'Customer Confirmation Note': 'Customer confirmed Thu, Dec 10 12:58 PM' };

{ // happy path: only the two fields change, verified by readback; payload carries nothing else
  const { ctx, task, log } = core();
  const r = ctx.tmv3_operationPatchServiceNotificationFields_(19869, want);
  assert.strictEqual(r.status, 'PATCHED_AND_VERIFIED');
  assert.strictEqual(log.patches.length, 1);
  assert.deepStrictEqual(Object.keys(log.patches[0]).sort(), ['Id', 'InfoCustomFields']);
  assert.strictEqual(log.patches[0].InfoCustomFields.length, 4, 'every field echoed');
  assert.strictEqual(task.infoCustomFields[0].valueText, 'Gas Insert');
  assert.strictEqual(task.infoCustomFields[1].value, 'Bring 3/8 fitting');
  assert.strictEqual(task.infoCustomFields[2].value, 'Confirmed - home and ready');
  assert.strictEqual(log.gets, 2, 'read before, read back after');
  // second time: nothing to do, no PATCH
  assert.strictEqual(ctx.tmv3_operationPatchServiceNotificationFields_(19869, want).status, 'NOT_NEEDED');
  assert.strictEqual(log.patches.length, 1);
}
{ // Striven replaces the whole list / clears another field: caught, with the before values attached
  const { ctx } = core({ onPatch: (t, b) => { t.infoCustomFields = b.InfoCustomFields.map(f => f.id === 702 ? { ...f, value: null } : f); } });
  let err;
  try { ctx.tmv3_operationPatchServiceNotificationFields_(19869, want); } catch (e) { err = e; }
  assert.ok(err && /READBACK_MISMATCH.*Tech Notes changed/.test(err.message), err && err.message);
  assert.strictEqual(err.beforeFields[1].value, 'Bring 3/8 fitting');
}
{ // our value does not save
  const { ctx } = core({ onPatch: () => {} });
  assert.throws(() => ctx.tmv3_operationPatchServiceNotificationFields_(19869, want), /Customer Confirmation did not save/);
}
{ // field not created yet: no write
  const { ctx, task, log } = core();
  task.infoCustomFields = task.infoCustomFields.slice(0, 2);
  const r = ctx.tmv3_operationPatchServiceNotificationFields_(19869, want);
  assert.strictEqual(r.status, 'FIELD_NOT_ON_TASK'); assert.strictEqual(log.patches.length, 0);
}
{ // guards
  const { ctx, task, log } = core();
  assert.throws(() => ctx.tmv3_operationPatchServiceNotificationFields_(19869, { 'Tech Notes': 'x' }), /FIELD_NOT_ALLOWED/);
  assert.throws(() => ctx.tmv3_operationPatchServiceNotificationFields_(19869, { 'Customer Confirmation': 'x'.repeat(1001) }), /TOO_LONG/);
  assert.throws(() => ctx.tmv3_operationPatchServiceNotificationFields_(0, want), /TASK_ID_REQUIRED/);
  task.infoCustomFields.push({ id: 854, name: 'Install Notes', value: 'inspector' });
  assert.throws(() => ctx.tmv3_operationPatchServiceNotificationFields_(19869, want), /PROTECTED_FIELDS/);
  assert.strictEqual(log.patches.length, 0);
  // the permission cannot be used for anything else, and other permissions cannot use this action
  assert.throws(() => ctx.tmv3_assertOperationWrite_('serviceNotificationFields', 'TASK_RELATIONSHIP_PATCH'), /SERVICE_NOTIFICATION_FIELDS_SCOPE/);
  assert.throws(() => ctx.tmv3_operationPatchTask_(19869, { Id: 19869, StartDateTime: 'x' }, 'serviceNotificationFields'), /SERVICE_NOTIFICATION_FIELDS_SCOPE/);
  assert.throws(() => ctx.tmv3_assertOperationWrite_('taskFirstProduction', 'SERVICE_NOTIFICATION_FIELD_PATCH'));
}
{ // probe: Striven ignores everything -> NOTHING_SAVED after 3 tries, other fields untouched
  const { ctx, task, log } = core({ onPatch: () => {} });
  const r = ctx.tmv3_operationProbeServiceNotificationFields_(19869, 'Awaiting customer answer');
  assert.strictEqual(r.status, 'NOTHING_SAVED'); assert.strictEqual(r.tries.length, 3);
  log.patches.forEach(b => assert.deepStrictEqual(Object.keys(b).sort(), ['Id', 'InfoCustomFields']));
  assert.strictEqual(log.patches[1].InfoCustomFields.length, 2, 'shape B sends only ours');
  assert.deepStrictEqual({ ...log.patches[2].InfoCustomFields[0] }, { Id: 990, Value: 'Awaiting customer answer' });
}
{ // probe: Striven keeps text in valueText only and only when sent alone -> SAVED_WITH_SHAPE_B; readback accepts valueText
  const { ctx, task, log } = core({ onPatch: (t, b) => { if (b.InfoCustomFields.length === 2) b.InfoCustomFields.forEach(f => {
    const x = t.infoCustomFields.find(y => y.id === f.id); x.value = null; x.valueText = f.valueText; }); } });
  const r = ctx.tmv3_operationProbeServiceNotificationFields_(19869, 'Awaiting customer answer');
  assert.strictEqual(r.status, 'SAVED_WITH_SHAPE_B'); assert.strictEqual(r.tries.length, 2);
  assert.strictEqual(task.infoCustomFields[1].value, 'Bring 3/8 fitting');
}
{ // probe: a shape that wipes another field stops at once
  const { ctx, task } = core({ onPatch: (t, b) => { t.infoCustomFields[1].value = null; } });
  const r = ctx.tmv3_operationProbeServiceNotificationFields_(19869, 'x');
  assert.strictEqual(r.status, 'STOPPED_OTHER_FIELDS_CHANGED'); assert.strictEqual(r.tries.length, 1);
  assert.deepStrictEqual([...r.tries[0].othersChanged], ['Tech Notes']);
}
{ // lane readback accepts a value Striven keeps in valueText
  const { ctx } = core({ onPatch: (t, b) => { b.InfoCustomFields.forEach(f => { const x = t.infoCustomFields.find(y => y.id === f.id);
    if (x.id >= 990) { x.valueText = f.value; x.value = null; } }); } });
  assert.strictEqual(ctx.tmv3_operationPatchServiceNotificationFields_(19869, want).status, 'PATCHED_AND_VERIFIED');
}
{ // gated by project mode and the policy flag
  assert.throws(() => core({ mode: 'SHADOW_READ_ONLY' }).ctx.tmv3_operationPatchServiceNotificationFields_(19869, want), /gated by configuration/);
  assert.throws(() => core({ disabled: true }).ctx.tmv3_operationPatchServiceNotificationFields_(19869, want), /gated by configuration/);
}

// ---------- file 61 sync, using the harness from service-notifications.test.js ----------
const harness = fs.readFileSync(path.join(__dirname, 'service-notifications.test.js'), 'utf8');
const head = harness.slice(0, harness.indexOf('// ---------- helpers for the clock-driven tests'));
eval(head.replace("const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');", '')
  .replace("const dir = path.join(__dirname, '../apps-script/');", ''));

function withTasks(t) {
  const writes = [];
  t.writes = writes;
  t.fields = { 901: { 'Customer Confirmation': '', 'Customer Confirmation Note': '' }, 902: { 'Customer Confirmation': '', 'Customer Confirmation Note': '' } };
  t.ctx.tmv3_operationPatchServiceNotificationFields_ = (id, desired) => {
    if (t.failWith) throw Object.assign(new Error(t.failWith), { beforeFields: [{ id: 702, name: 'Tech Notes', value: 'x' }] });
    if (!t.fields[id]) return { status: 'FIELD_NOT_ON_TASK', taskId: id, missing: ['customer confirmation'] };
    const changed = Object.keys(desired).filter(k => t.fields[id][k] !== desired[k]);
    if (!changed.length) return { status: 'NOT_NEEDED' };
    Object.assign(t.fields[id], desired); writes.push([id, { ...desired }]);
    return { status: 'PATCHED_AND_VERIFIED' };
  };
  return t;
}
const props = t => t.ctx.PropertiesService.getScriptProperties();
const sync = t => t.ctx.tmv3_sn_syncTaskFields_(props(t), t.ctx.tmv3_sn_nowWall_());

{ // OFF by default: nothing written
  const t = withTasks(scenario({ SEND_ENABLED: 'true' }));
  t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(sync(t).mode, 'OFF'); assert.strictEqual(t.writes.length, 0);
  const src = fs.readFileSync(dir + '61_Service_Notifications.gs', 'utf8');
  assert.ok(/\n  TASK_FIELDS_MODE: 'OFF',/.test(src), 'ships OFF');
}
{ // TEST_WORK_ORDER_ONLY: awaiting -> confirmed, both FP Tasks, once each
  const t = withTasks(scenario({ SEND_ENABLED: 'true', TASK_FIELDS_MODE: "'TEST_WORK_ORDER_ONLY'", TEST_WORK_ORDER_ID: "'30123'", WEB_APP_URL: "'https://script.google.com/macros/s/AKfyTEST/exec'" }));
  t.ctx.tmv3_sn_run_(true);
  let r = sync(t);
  assert.strictEqual(r.written, 1, JSON.stringify(r));
  assert.deepStrictEqual(t.writes.map(w => w[0]), ['901', '902']);
  assert.strictEqual(t.fields[901]['Customer Confirmation'], 'Awaiting customer answer');
  assert.ok(/^Confirmation emailed .* for .*9:00 AM – 11:00 AM\. No answer yet\.$/.test(t.fields[901]['Customer Confirmation Note']), t.fields[901]['Customer Confirmation Note']);
  assert.strictEqual(sync(t).written, 0, 'unchanged: no Striven calls');
  assert.strictEqual(t.writes.length, 2);
  const tok = decodeURIComponent(t.sent[0].htmlBody.match(/sn=([^"&]+)&amp;a=c/)[1]);
  assert.ok(t.ctx.tmv3_serviceResponseSubmit(tok, { type: 'CONFIRMED', home: true, clear: true, off: true }).ok);
  r = sync(t);
  assert.strictEqual(r.written, 1);
  assert.strictEqual(t.fields[902]['Customer Confirmation'], 'Confirmed - home and ready');
  assert.ok(t.fields[902]['Customer Confirmation Note'].includes('someone 18+ home'));
  assert.ok(t.sheets['Service Notification Log'].rows.some(row => row[5] === 'TASK_FIELDS' && row[9] === 'WRITTEN'));
  assert.ok(t.audits.some(a => a[3] === 'SERVICE_TASK_FIELDS' && a[4] === 'WRITTEN'));
  t.ctx.tmv3_serviceResponseSubmit(tok, { type: 'RESCHEDULE', preferred: 'Weekday mornings', phone: '905-555-0100' });
  sync(t);
  assert.strictEqual(t.fields[901]['Customer Confirmation'], 'Wants a different time');
  assert.ok(/Prefers: Weekday mornings\. Phone: 905-555-0100\./.test(t.fields[901]['Customer Confirmation Note']));
  // appointment moves: back to awaiting
  t.move('13:00', '15:00', '13:00:00');
  t.ctx.tmv3_sn_run_(true);
  sync(t);
  assert.strictEqual(t.fields[901]['Customer Confirmation'], 'Awaiting customer answer');
  assert.ok(t.fields[901]['Customer Confirmation Note'].includes('1:00 PM – 3:00 PM'));
}
{ // only the test Work Order in TEST_WORK_ORDER_ONLY; 'ON' is capped to it while TEST_MODE is on
  for (const mode of ["'TEST_WORK_ORDER_ONLY'", "'ON'"]) {
    const t = withTasks(scenario({ SEND_ENABLED: 'true', TASK_FIELDS_MODE: mode, TEST_WORK_ORDER_ID: "'99999'" }));
    t.ctx.tmv3_sn_run_(true);
    const r = sync(t);
    assert.strictEqual(r.mode, 'TEST_WORK_ORDER_ONLY'); assert.strictEqual(t.writes.length, 0);
  }
  const live = withTasks(scenario({ TEST_MODE: 'false', SEND_ENABLED: 'true', TASK_FIELDS_MODE: "'ON'" }));
  live.ctx.tmv3_sn_run_(true);
  assert.strictEqual(sync(live).written, 1, 'ON in live mode writes every notified appointment');
}
{ // field not on the Task yet: no retry for a day
  const t = withTasks(scenario({ SEND_ENABLED: 'true', TASK_FIELDS_MODE: "'TEST_WORK_ORDER_ONLY'", TEST_WORK_ORDER_ID: "'30123'" }));
  delete t.fields[901]; delete t.fields[902];
  t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(sync(t).items[0].status, 'FIELD_NOT_ON_TASK');
  assert.strictEqual(sync(t).items.length, 0, 'not retried every run');
}
{ // readback failure: everything stops, office alerted, resume by hand
  const t = withTasks(scenario({ SEND_ENABLED: 'true', TASK_FIELDS_MODE: "'TEST_WORK_ORDER_ONLY'", TEST_WORK_ORDER_ID: "'30123'" }));
  t.ctx.tmv3_sn_run_(true);
  t.failWith = 'SERVICE_NOTIFICATION_FIELD_READBACK_MISMATCH Task 901: Tech Notes changed';
  const r = sync(t);
  assert.strictEqual(r.errors, 1);
  assert.ok(t.props.TMV3_SN_TASK_WRITE_HALT.includes('Tech Notes changed'));
  const alert = t.sent[t.sent.length - 1];
  assert.ok(alert.subject.includes('Service Task update stopped') && alert.body.includes('tmv3_resumeServiceTaskFieldWrites'));
  assert.ok(t.audits.some(a => a[3] === 'SERVICE_TASK_FIELDS' && /Tech Notes/.test(a[5])));
  t.failWith = null;
  assert.ok(sync(t).halted, 'stopped until a person resumes');
  assert.strictEqual(t.writes.length, 0);
  assert.strictEqual(t.ctx.tmv3_resumeServiceTaskFieldWrites().status, 'RESUMED');
  assert.strictEqual(sync(t).written, 1);
  // other errors (e.g. Striven down) do not stop the lane
  const u = withTasks(scenario({ SEND_ENABLED: 'true', TASK_FIELDS_MODE: "'TEST_WORK_ORDER_ONLY'", TEST_WORK_ORDER_ID: "'30123'" }));
  u.ctx.tmv3_sn_run_(true); u.failWith = 'HTTP 503';
  assert.strictEqual(sync(u).errors, 1); assert.ok(!u.props.TMV3_SN_TASK_WRITE_HALT);
  u.failWith = null; assert.strictEqual(sync(u).written, 1, 'retried next run');
}
{ // per-run cap, the trigger runs it, manual run needs the mode, inspector is read-only
  const t = withTasks(scenario({ SEND_ENABLED: 'true', TASK_FIELDS_MODE: "'TEST_WORK_ORDER_ONLY'", TEST_WORK_ORDER_ID: "'30123'", MAX_TASK_WRITES_PER_RUN: '1' }));
  t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(sync(t).deferred, 1, 'two Tasks do not fit a cap of one');
  const h = withTasks(scenario({ SEND_ENABLED: 'true', TASK_FIELDS_MODE: "'TEST_WORK_ORDER_ONLY'", TEST_WORK_ORDER_ID: "'30123'" }));
  h.clock({ date: h.ymd, minutes: 9 * 60, ms: Date.now() });
  h.ctx.tmv3_sn_nowWall_ = () => ({ date: fmt(new Date(), 'America/Toronto', 'yyyy-MM-dd'), minutes: 10 * 60, ms: Date.now() });
  const run = h.ctx.tmv3_runServiceNotifications();
  assert.strictEqual(run.taskFields.written, 1, JSON.stringify(run.taskFields));
  const off = withTasks(scenario({}));
  assert.throws(() => off.ctx.tmv3_syncServiceTaskFieldsNow(), /TASK_FIELDS_MODE is 'OFF'/);
  const i = scenario({ TEST_WORK_ORDER_ID: "'30123'" });
  i.ctx.tmv3_rawTaskById_ = id => ({ id: +id, name: 'SO#54321 FP#' + id, infoCustomFields: [{ id: 990, name: 'Customer Confirmation', value: null }] });
  i.ctx.tmv3_infoCustomFieldsRaw_ = raw => raw.infoCustomFields;
  const ins = i.ctx.tmv3_inspectServiceTaskFields();
  assert.strictEqual(ins.tasks.length, 2);
  assert.strictEqual(ins.tasks[0].customerConfirmationField, 'FOUND'); assert.strictEqual(ins.tasks[0].noteField, 'MISSING');
  assert.strictEqual(i.sent.length, 0);
}
console.log('ALL PASS');
