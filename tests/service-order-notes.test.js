// Tests the shared-core write lane tmv3_operationPrependServiceOrderInternalNote_ (10_Shared_Core.gs) against a
// simulated Striven Sales Order, and file 61's Internal Notes sync on top of it.
// Run: node tests/service-order-notes.test.js
const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');
const dir = path.join(__dirname, '../apps-script/');
const plain = v => JSON.parse(JSON.stringify(v));

// What Striven does with a full update: saves what it is sent, keeps custom fields it was not sent,
// gives dates back in its long form, and stamps the update.
function save(w, b) {
  const keep = w.order.customFields;
  w.order = plain(b); w.order.lastUpdatedDate = '2026-12-10T15:00:00';
  w.order.customFields = keep.map(f => { const sent = (b.customFields || []).find(x => x.id === f.id); return sent && f.id !== 661 ? { ...f, value: sent.value } : f; });
}
function core(opts) {
  opts = opts || {};
  const ctx = { console, Logger: { log() {} }, Utilities: { formatDate: () => '' } };
  vm.createContext(ctx);
  let cfg = fs.readFileSync(dir + '00_Configuration.gs', 'utf8');
  if (opts.mode) cfg = cfg.replace(/const TMV3_MODE = '[A-Z_]+';/, `const TMV3_MODE = '${opts.mode}';`);
  if (opts.disabled) cfg = cfg.replace('serviceNotificationOrderNotesEnabled: true', 'serviceNotificationOrderNotesEnabled: false');
  vm.runInContext(cfg, ctx);
  vm.runInContext(fs.readFileSync(dir + '10_Shared_Core.gs', 'utf8'), ctx, { filename: '10_Shared_Core.gs' });
  // Shaped like Striven's GET /v1/sales-orders/{id} (camelCase)
  const world = { order: {
    id: 28656, orderNumber: '586921', status: { id: 25, name: 'In Progress' },
    customer: { id: 62860, number: 'C1', name: 'Ron Zylstra' },
    internalNotes: opts.notes === undefined ? null : opts.notes,
    customerNotes: { id: 4, notesHtml: '<p>Gate code 1234</p>', notesText: 'Gate code 1234' },
    lineItems: [{ id: 1, item: { id: 9, name: 'Fireplace Service Level 1' }, qty: 1, price: 189, taxable: true,
      customColumns: [{ id: 3, name: 'Tech', value: null, valueText: null, isRequired: false }] }],
    customFields: [
      { id: 96, name: 'Photo Of Fireplace/Part', fieldType: { id: 9, name: 'Attachment' }, value: '5512', valueText: 'fp.jpg' },
      { id: 661, name: 'Scheduled Date', fieldType: { id: 2, name: 'Date Field' }, value: '2026-12-18 00:00:00.0000000', valueText: null },
      { id: 662, name: 'Scheduled Time', fieldType: { id: 3, name: 'Time Field' }, value: '16:00:00', valueText: null },
      { id: 164, name: 'Scheduled?', fieldType: { id: 1, name: 'Yes/No Field' }, value: 'True', valueText: null }],
    orderTotal: 213.57, notesLogCount: 0, lastUpdatedDate: '2026-12-10T10:00:00', lastUpdatedBy: { id: 1, name: 'A' } } };
  const log = { gets: 0, posts: [], before: [], other: [] };
  ctx.tmv3_fetchJson_ = (url, o) => {
    const m = o.method || 'get';
    if (m === 'get' && /\/v1\/sales-orders\/28656$/.test(url)) { log.gets++; return plain(world.order); }
    if (m === 'post' && /\/v1\/sales-orders$/.test(url)) {
      const body = JSON.parse(o.payload); log.posts.push(body);
      // default: Striven saves what it is sent and stamps the update
      const bad = (body.customFields || []).filter(f => f.id === 96 || / 00:00:00/.test(String(f.value)));
      if (bad.length && !opts.lenient) throw new Error('Striven request failed HTTP 400: ' + bad.map(f => f.id).join(','));
      (opts.onPost || save)(world, body);
      return null;
    }
    log.other.push(m + ' ' + url); throw new Error('unexpected ' + m + ' ' + url);
  };
  return { ctx, world, log };
}
const LINE = 'Thu, Dec 10 2:58 PM - CUSTOMER CONFIRMED (appointment email): home and ready for Thu, Dec 10, 3:30 PM – 5:30 PM.';
const call = (t, line, o) => t.ctx.tmv3_operationPrependServiceOrderInternalNote_(28656, line || LINE,
  Object.assign({ allowedStatusIds: [25], onBeforeWrite: j => t.log.before.push({ json: j, postsSoFar: t.log.posts.length }) }, o || {}));

{ // empty notes: the line becomes the notes; the whole order is sent back unchanged otherwise; verified
  const t = core(), before = plain(t.world.order);
  const r = call(t);
  assert.strictEqual(r.status, 'PREPENDED_AND_VERIFIED');
  assert.strictEqual(t.log.posts.length, 1); assert.strictEqual(t.log.gets, 2);
  const sent = plain(t.log.posts[0]);
  assert.deepStrictEqual(sent.internalNotes, { Id: 0, NotesText: LINE, NotesHtml: '<p>' + LINE.replace('–', '–') + '</p>' });
  assert.deepStrictEqual(sent.customFields.map(f => f.id), [661, 662, 164], 'attachment field left out');
  assert.strictEqual(sent.customFields[0].value, '2026-12-18', 'date sent in plain form');
  assert.strictEqual(sent.customFields[1].value, '16:00:00');
  delete sent.internalNotes; delete before.internalNotes; delete sent.customFields; delete before.customFields;
  assert.deepStrictEqual(sent, before, 'everything else sent exactly as read');
  assert.strictEqual(t.log.before.length, 1); assert.strictEqual(t.log.before[0].postsSoFar, 0, 'kept before the write');
  assert.strictEqual(JSON.parse(t.log.before[0].json).lineItems[0].price, 189);
  assert.deepStrictEqual(t.log.other, []);
  // same line again: already there, no write
  assert.strictEqual(call(t).status, 'NOT_NEEDED'); assert.strictEqual(t.log.posts.length, 1);
}
{ // existing notes stay below; the note keeps its Id; html escaped
  const t = core({ notes: { id: 77, notesHtml: '<p>Old note</p>', notesText: 'Old note' } });
  const line = 'Note: <b>back door</b> & dog';
  assert.strictEqual(call(t, line).status, 'PREPENDED_AND_VERIFIED');
  assert.deepStrictEqual(plain(t.log.posts[0].internalNotes), { id: 77, notesHtml: '<p>Note: &lt;b&gt;back door&lt;/b&gt; &amp; dog</p><p>Old note</p>', notesText: line + '\nOld note' });
}
{ // Striven rebuilds the plain text from the html with different spacing: accepted
  const t = core({ notes: { id: 77, notesHtml: '<p>Old note</p>', notesText: 'Old note' }, onPost: (w, b) => {
    save(w, b); w.order.internalNotes.notesText = LINE + '\n\n Old note\n'; } });
  assert.strictEqual(call(t).status, 'PREPENDED_AND_VERIFIED');
}
{ // Striven drops or changes a line item: caught, with the order as it was and the differences
  const t = core({ onPost: (w, b) => { save(w, b); w.order.lineItems = []; } });
  let err; try { call(t); } catch (e) { err = e; }
  assert.ok(err && /ORDER_NOTE_READBACK_MISMATCH Work Order 28656/.test(err.message), err && err.message);
  assert.ok(err.differences.some(d => /lineitems/.test(d)), err.differences.join('\n'));
  assert.strictEqual(JSON.parse(err.beforeOrder).lineItems.length, 1);
  const u = core({ onPost: (w, b) => { save(w, b); w.order.orderTotal = 189; } });
  assert.throws(() => call(u), /orderTotal|ordertotal/);
  const v = core({ onPost: (w, b) => { save(w, b); w.order.customerNotes = null; } });
  assert.throws(() => call(v), /customernotes/);
}
{ // Striven clears the photo field or changes the date: caught
  const t = core({ onPost: (w, b) => { const keep = w.order.customFields; w.order = plain(b); w.order.customFields = keep.filter(f => f.id !== 96); } });
  assert.throws(() => call(t), /READBACK_MISMATCH.*customfields/);
  const u = core({ onPost: (w, b) => { const keep = plain(w.order.customFields); w.order = plain(b); keep[1].value = '2026-12-19 00:00:00.0000000'; w.order.customFields = keep; } });
  assert.throws(() => call(u), /2026-12-19/);
}
{ // the note does not save
  const t = core({ onPost: () => {} });
  assert.throws(() => call(t), /Internal Notes are not the new line/);
}
{ // only the last-updated stamps may change besides the notes
  const t = core({ onPost: (w, b) => { save(w, b); w.order.lastUpdatedBy = { id: 2, name: 'API' }; w.order.lastUpdatedDate = 'z'; } });
  assert.strictEqual(call(t).status, 'PREPENDED_AND_VERIFIED');
}
{ // order not In Progress: no write
  const t = core(); t.world.order.status = { id: 27, name: 'Completed' };
  const r = call(t);
  assert.strictEqual(r.status, 'ORDER_STATUS_NOT_ALLOWED'); assert.strictEqual(r.orderStatusId, 27);
  assert.strictEqual(t.log.posts.length, 0); assert.strictEqual(t.log.before.length, 0);
}
{ // guards
  const t = core();
  assert.throws(() => call(t, '   '), /NOTE_EMPTY/);
  assert.throws(() => call(t, 'x'.repeat(1001)), /TOO_LONG/);
  assert.throws(() => t.ctx.tmv3_operationPrependServiceOrderInternalNote_(0, LINE), /ORDER_ID_REQUIRED/);
  t.world.order.id = 1; assert.throws(() => call(t), /ORDER_READ_MISMATCH/); t.world.order.id = 28656;
  delete t.world.order.internalNotes; assert.throws(() => call(t), /NOTES_PROPERTY_MISSING/);
  assert.strictEqual(t.log.posts.length, 0);
  // the permission cannot be used for anything else, and other permissions cannot use this action
  assert.throws(() => t.ctx.tmv3_assertOperationWrite_('serviceNotificationOrderNotes', 'TASK_RELATIONSHIP_PATCH'), /ORDER_NOTES_SCOPE/);
  assert.throws(() => t.ctx.tmv3_operationPatchTask_(19869, { Id: 19869, StartDateTime: 'x' }, 'serviceNotificationOrderNotes'), /ORDER_NOTES_SCOPE/);
  assert.throws(() => t.ctx.tmv3_assertOperationWrite_('taskFirstProduction', 'SERVICE_NOTIFICATION_ORDER_NOTE_PREPEND'));
}
{ // gated by project mode and the policy flag
  assert.throws(() => call(core({ mode: 'SHADOW_READ_ONLY' })), /gated by configuration/);
  assert.throws(() => call(core({ disabled: true })), /gated by configuration/);
}

// ---------- file 61 sync, using the harness from service-notifications.test.js ----------
const harness = fs.readFileSync(path.join(__dirname, 'service-notifications.test.js'), 'utf8');
const head = harness.slice(0, harness.indexOf('// ---------- helpers for the clock-driven tests'));
eval(head.replace("const fs = require('fs'), vm = require('vm'), path = require('path'), assert = require('assert');", '')
  .replace("const dir = path.join(__dirname, '../apps-script/');", ''));

function withNotes(t) {
  t.notes = {}; t.writes = []; t.status = 25;
  t.ctx.tmv3_operationPrependServiceOrderInternalNote_ = (id, line, opts) => {
    if (t.failWith) throw Object.assign(new Error(t.failWith), { beforeOrder: '{"id":' + id + ',"lineItems":[1]}', differences: ['order.lineitems[0]: 1 -> null'] });
    if (opts.allowedStatusIds.indexOf(t.status) < 0) return { status: 'ORDER_STATUS_NOT_ALLOWED', orderStatusId: t.status };
    const cur = t.notes[id] || '';
    if (cur.includes(line)) return { status: 'NOT_NEEDED' };
    opts.onBeforeWrite('{"id":' + id + '}');
    t.notes[id] = line + (cur ? '\n' + cur : ''); t.writes.push([String(id), line]);
    return { status: 'PREPENDED_AND_VERIFIED' };
  };
  return t;
}
const props = t => t.ctx.PropertiesService.getScriptProperties();
const sync = t => t.ctx.tmv3_sn_syncOrderNotes_(props(t), t.ctx.tmv3_sn_nowWall_());
const ON = { SEND_ENABLED: 'true', ORDER_NOTES_MODE: "'TEST_WORK_ORDER_ONLY'", TEST_WORK_ORDER_ID: "'30123'", WEB_APP_URL: "'https://script.google.com/macros/s/AKfyTEST/exec'" };
const token = t => decodeURIComponent(t.sent[0].htmlBody.match(/sn=([^"&]+)&amp;a=c/)[1]);

{ // OFF by default: nothing written
  const t = withNotes(scenario(Object.assign({}, ON, { ORDER_NOTES_MODE: "'OFF'" })));
  t.ctx.tmv3_sn_run_(true);
  assert.ok(t.ctx.tmv3_serviceResponseSubmit(token(t), { type: 'CONFIRMED', home: true, clear: true, off: true }).ok);
  assert.strictEqual(sync(t).mode, 'OFF'); assert.strictEqual(t.writes.length, 0);
  const src = fs.readFileSync(dir + '61_Service_Notifications.gs', 'utf8');
  assert.ok(/\n  ORDER_NOTES_MODE: 'OFF',/.test(src), 'ships OFF');
}
{ // no answer: nothing to write; confirm -> one line on top, once; then a reschedule request goes above it
  const t = withNotes(scenario(ON));
  t.ctx.tmv3_sn_run_(true);
  assert.strictEqual(sync(t).items.length, 0, 'no answer yet');
  assert.ok(t.ctx.tmv3_serviceResponseSubmit(token(t), { type: 'CONFIRMED', home: true, clear: true, off: true }).ok);
  let r = sync(t);
  assert.strictEqual(r.written, 1, JSON.stringify(r));
  assert.ok(/ - CUSTOMER CONFIRMED \(appointment email\): home and ready for .*9:00 AM – 11:00 AM\. Someone 18\+ home, area clear, fireplace off 6 hours\.$/.test(t.notes['30123']), t.notes['30123']);
  assert.strictEqual(sync(t).items.length, 0, 'not written again');
  assert.strictEqual(t.writes.length, 1);
  assert.ok(t.sheets['Service Notification Log'].rows.some(row => row[5] === 'ORDER_NOTE' && row[9] === 'WRITTEN'));
  assert.ok(t.audits.some(a => a[3] === 'SERVICE_ORDER_NOTE' && a[4] === 'BEFORE_WRITE'));
  assert.ok(t.audits.some(a => a[3] === 'SERVICE_ORDER_NOTE' && a[4] === 'WRITTEN'));
  t.ctx.tmv3_serviceResponseSubmit(token(t), { type: 'RESCHEDULE', preferred: 'Weekday mornings', phone: '905-555-0100', note: 'Away that week' });
  r = sync(t);
  assert.strictEqual(r.written, 1);
  const lines = t.notes['30123'].split('\n');
  assert.ok(/CUSTOMER WANTS A DIFFERENT TIME .* Prefers: Weekday mornings\. Phone: 905-555-0100\. Note: Away that week$/.test(lines[0]), lines[0]);
  assert.ok(/CUSTOMER CONFIRMED/.test(lines[1]), 'older answer kept below');
}
{ // only the test Work Order in TEST_WORK_ORDER_ONLY; 'ON' is capped to it while TEST_MODE is on; live ON writes
  for (const mode of ["'TEST_WORK_ORDER_ONLY'", "'ON'"]) {
    const t = withNotes(scenario(Object.assign({}, ON, { ORDER_NOTES_MODE: mode, TEST_WORK_ORDER_ID: "'99999'" })));
    t.ctx.tmv3_sn_run_(true);
    t.ctx.tmv3_serviceResponseSubmit(token(t), { type: 'CONFIRMED', home: true, clear: true, off: true });
    const r = sync(t);
    assert.strictEqual(r.mode, 'TEST_WORK_ORDER_ONLY'); assert.strictEqual(t.writes.length, 0);
  }
  const live = withNotes(scenario(Object.assign({}, ON, { TEST_MODE: 'false', ORDER_NOTES_MODE: "'ON'" })));
  live.ctx.tmv3_sn_run_(true);
  live.ctx.tmv3_serviceResponseSubmit(token(live), { type: 'CONFIRMED', home: true, clear: true, off: true });
  assert.strictEqual(sync(live).written, 1, 'ON in live mode writes every notified appointment');
}
{ // Work Order no longer In Progress: skipped, not retried for a day
  const t = withNotes(scenario(ON)); t.status = 27;
  t.ctx.tmv3_sn_run_(true);
  t.ctx.tmv3_serviceResponseSubmit(token(t), { type: 'CONFIRMED', home: true, clear: true, off: true });
  assert.strictEqual(sync(t).items[0].status, 'ORDER_STATUS_NOT_ALLOWED');
  assert.strictEqual(sync(t).items.length, 0, 'not retried every run');
}
{ // readback failure: everything stops, office alerted with the before copy in the audit, resume by hand
  const t = withNotes(scenario(ON));
  t.ctx.tmv3_sn_run_(true);
  t.ctx.tmv3_serviceResponseSubmit(token(t), { type: 'CONFIRMED', home: true, clear: true, off: true });
  t.failWith = 'SERVICE_NOTIFICATION_ORDER_NOTE_READBACK_MISMATCH Work Order 30123: order.lineitems[0]: 1 -> null';
  const r = sync(t);
  assert.strictEqual(r.errors, 1);
  assert.ok(t.props.TMV3_SN_NOTES_WRITE_HALT.includes('lineitems'));
  const alert = t.sent[t.sent.length - 1];
  assert.ok(alert.subject.includes('Service Work Order update stopped') && alert.body.includes('tmv3_resumeServiceWorkOrderNoteWrites'));
  assert.ok(t.audits.some(a => a[3] === 'SERVICE_ORDER_NOTE' && a[4] === 'ATTENTION' && /lineItems/.test(a[5])));
  t.failWith = null;
  assert.ok(sync(t).halted, 'stopped until a person resumes');
  assert.strictEqual(t.writes.length, 0);
  assert.strictEqual(t.ctx.tmv3_resumeServiceWorkOrderNoteWrites().status, 'RESUMED');
  assert.strictEqual(sync(t).written, 1);
  // other errors (e.g. Striven down) do not stop the lane
  const u = withNotes(scenario(ON));
  u.ctx.tmv3_sn_run_(true); u.ctx.tmv3_serviceResponseSubmit(token(u), { type: 'CONFIRMED', home: true, clear: true, off: true });
  u.failWith = 'HTTP 503';
  assert.strictEqual(sync(u).errors, 1); assert.ok(!u.props.TMV3_SN_NOTES_WRITE_HALT);
  u.failWith = null; assert.strictEqual(sync(u).written, 1, 'retried next run');
}
{ // the trigger runs it; manual run needs the mode; preview is read-only
  const h = withNotes(scenario(ON));
  h.ctx.tmv3_sn_run_(true);
  h.ctx.tmv3_serviceResponseSubmit(token(h), { type: 'CONFIRMED', home: true, clear: true, off: true });
  h.ctx.tmv3_sn_nowWall_ = () => ({ date: fmt(new Date(), 'America/Toronto', 'yyyy-MM-dd'), minutes: 10 * 60, ms: Date.now() });
  const run = h.ctx.tmv3_runServiceNotifications();
  assert.strictEqual(run.orderNotes.written, 1, JSON.stringify(run.orderNotes));
  const off = withNotes(scenario({}));
  assert.throws(() => off.ctx.tmv3_syncServiceWorkOrderNotesNow(), /ORDER_NOTES_MODE is 'OFF'/);
  const p = withNotes(scenario(ON));
  p.ctx.tmv3_sn_run_(true);
  p.ctx.tmv3_serviceResponseSubmit(token(p), { type: 'CONFIRMED', home: true, clear: true, off: true });
  const sentBefore = p.sent.length;
  p.ctx.tmv3_fetchJson_ = (u, o) => { assert.strictEqual(o.method, 'get'); return { id: 30123, status: { name: 'In Progress' }, internalNotes: { notesText: 'Old' }, lineItems: [1, 2] }; };
  const pv = p.ctx.tmv3_previewServiceWorkOrderNote();
  assert.ok(/CUSTOMER CONFIRMED/.test(pv.lineToAdd)); assert.strictEqual(pv.currentInternalNotes, 'Old'); assert.strictEqual(pv.lineItems, 2);
  assert.strictEqual(p.writes.length, 0); assert.strictEqual(p.sent.length, sentBefore);
}
console.log('ALL PASS');
