// node tests/contractor_info_fields.test.js — Wood Fireplace Installation Done, shaped like task 20266 (probe 2026-12-01).
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync(__dirname + '/../apps-script/70_Contractor_Weekly.gs', 'utf8');
function run(task, files) {
  const calls = [], ctx = {Logger: {log() {}}, CacheService: {getScriptCache: () => ({get: () => null, put() {}})}};
  vm.createContext(ctx); vm.runInContext(src, ctx);
  ctx.cwcStrivenToken_ = () => 't';
  ctx.cwcStriven_ = (method, path, body) => {
    calls.push([method, path, JSON.parse(JSON.stringify(body || null))]);
    if (method === 'get' && path === 'v2/tasks/20266') return {code: 200, json: JSON.parse(JSON.stringify(task))};
    if (method === 'get' && path === 'v2/tasks/20266/attachments') return {code: 200, json: {data: files.map(n => ({originalFileName: n, fileName: n}))}};
    if (method === 'patch' && path === 'v2/tasks/20266') {
      if (body.SalesOrder) task.salesOrder = {id: body.SalesOrder.Id, number: '585219'};
      // Like live Striven: TaskPatch has no custom-field property, so it is ignored.
      return {code: 200, json: ''};
    }
    if (method === 'post' && path === 'v2/tasks/20266/custom-fields') {
      body.forEach(f => { const g = task.infoCustomFields.filter(y => y.id === f.Id)[0]; if (g) { g.value = f.Value; g.valueText = f.ValueText; } });
      return {code: 200};
    }
    if (path === 'v1/sales-orders/search') return {code: 200, json: {totalCount: 1, data: [{Id: 27500, Number: '585219', Customer: {Id: 7}}]}};
    if (path === 'v2/tasks/20266/mark-done') {
      const errs = [];
      if (!task.salesOrder) errs.push('Sales Order is required');
      const st = task.infoCustomFields.filter(f => f.id === 861)[0];
      if (!st || !st.value || st.value === '0') errs.push('Installation Status is required');
      if (errs.length) return {code: 400, json: {message: errs.join(', ')}};
      task.status = {id: 9, name: 'Done'}; return {code: 200};
    }
    throw new Error('unexpected ' + method + ' ' + path);
  };
  const c = {auth: {token: null}, search: {}, task: {}, v1: {}};
  return {ctx, calls, c};
}
const base = () => ({id: 20266, title: 'SO#585219 - Laurence Horne - 14201 Marsh Hill Rd, Port Perry', customer: {id: 7}, salesOrder: null,
  status: {id: 1, name: 'Open'}, markDoneCustomFields: null, infoCustomFields: [
    {id: 865, name: 'Invoice Attached?', value: null, valueText: null},
    {id: 866, name: 'Photos Attached?', value: null, valueText: null},
    {id: 861, name: 'Installation Status', value: '0', valueText: null}]});

// 1. 20266 as it is now: info fields filled, SO linked, Done.
{
  const task = base(), {ctx, calls, c} = run(task, ['Invoice_14201MarshHill.pdf', '14201 Marsh Hill Rd 1.jpeg']);
  ctx.cwcStrivenUpdateTask_(task, {status: {id: 9}}, c);
  assert.strictEqual(task.status.name, 'Done');
  const v = id => task.infoCustomFields.filter(f => f.id === id)[0].value;
  assert.strictEqual(v(861), '447'); assert.strictEqual(v(865), 'True'); assert.strictEqual(v(866), 'True');
  assert.strictEqual(task.salesOrder.id, 27500);
}
// 2. No PDF on the task: Invoice Attached? stays empty; Installation Status still set.
{
  const task = base(), {ctx, c} = run(task, ['a.jpeg']);
  ctx.cwcStrivenUpdateTask_(task, {status: {id: 9}}, c);
  assert.strictEqual(task.infoCustomFields.filter(f => f.id === 865)[0].value, null);
  assert.strictEqual(task.status.name, 'Done');
}
// 3. A status someone already picked is kept.
{
  const task = base(); task.infoCustomFields[2].value = '448'; task.infoCustomFields[2].valueText = 'Partially Completed/BackOrder';
  const {ctx, c} = run(task, []);
  ctx.cwcStrivenUpdateTask_(task, {status: {id: 9}}, c);
  assert.strictEqual(task.infoCustomFields.filter(f => f.id === 861)[0].value, '448');
}
// 4. Custom-fields call fails: Done is not attempted, task stays Open.
{
  const task = base(), {ctx, calls, c} = run(task, ['inv.pdf']);
  const inner = ctx.cwcStriven_;
  ctx.cwcStriven_ = (m, p, b, x) => /custom-fields$/.test(p) ? (calls.push([m, p, b]), {code: 400, json: {message: 'bad'}}) : inner(m, p, b, x);
  assert.throws(() => ctx.cwcStrivenUpdateTask_(task, {status: {id: 9}}, c), /custom-fields HTTP 400/);
  assert.strictEqual(task.status.name, 'Open');
  assert.ok(!calls.some(x => /mark-done$/.test(x[1])));
}
// 5. Custom-fields body is the whole list as [{Id, Value, ValueText}].
{
  const task = base(), {ctx, calls, c} = run(task, ['inv.pdf', 'p.jpeg']);
  ctx.cwcStrivenUpdateTask_(task, {status: {id: 9}}, c);
  const cf = calls.filter(x => /custom-fields$/.test(x[1]))[0][2];
  assert.strictEqual(JSON.stringify(cf), JSON.stringify([{Id: 865, Value: 'True', ValueText: null}, {Id: 866, Value: 'True', ValueText: null}, {Id: 861, Value: '447', ValueText: 'Completely Done'}]));
}
console.log('contractor_info_fields: all passed');
