// node tests/contractor_mark_done.test.js — mark-done custom fields and Sales Order linking (mocked Striven).
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const src = fs.readFileSync(__dirname + '/../apps-script/70_Contractor_Weekly.gs', 'utf8');
function load(tasks, orders) {
  const calls = [];
  const ctx = {Logger: {log() {}}, console};
  vm.createContext(ctx);
  vm.runInContext(src + '\nthis.CWC = CWC;', ctx);
  ctx.cwcStrivenToken_ = () => 'tok';
  ctx.cwcStriven_ = (method, path, body) => {
    calls.push([method, path, body]);
    let m;
    if (method === 'get' && (m = path.match(/^v2\/tasks\/(\d+)$/))) return {code: 200, json: JSON.parse(JSON.stringify(tasks[m[1]]))};
    if (method === 'patch' && (m = path.match(/^v2\/tasks\/(\d+)$/))) { if (body.SalesOrder) tasks[m[1]].salesOrder = {id: body.SalesOrder.Id, number: orders[body.SalesOrder.Id]}; return {code: 204}; }
    if (path === 'v1/sales-orders/search') return {code: 200, json: {totalCount: 1, data: Object.keys(orders).filter(id => orders[id] === body.Number).map(id => ({Id: Number(id), Number: orders[id], Customer: {Id: 7}}))}};
    if ((m = path.match(/^v2\/tasks\/(\d+)\/mark-done$/))) {
      const t = tasks[m[1]], errs = [];
      if (!t.salesOrder) errs.push('Sales Order is required');
      if (!body.some(f => f.Id === 51 && f.Value === 3)) errs.push('Installation Status is required');
      if (errs.length) return {code: 400, json: {message: errs.join(', ')}};
      t.status = {id: 9, name: 'Done'}; return {code: 200};
    }
    throw new Error('unexpected ' + method + ' ' + path);
  };
  return {ctx, calls, c: () => ({auth: {token: null}, search: {}, task: {}, v1: {}})};
}
const field = {id: 51, name: 'Installation Status', isRequired: true, fieldType: 'List',
  options: [{id: 1, name: 'In Progress'}, {id: 2, name: 'Incomplete'}, {id: 3, name: 'Completed'}]};

// 1. Task with no Sales Order: SO from the title is linked, then Done with the status option.
{
  const tasks = {20266: {id: 20266, title: 'SO#585219 - Laurence Horne - 14201 Marsh Hill Rd', customer: {id: 7}, salesOrder: null,
    status: {id: 1, name: 'Open'}, markDoneCustomFields: [field]}};
  const {ctx, calls, c} = load(tasks, {900: '585219'});
  ctx.cwcStrivenUpdateTask_(tasks[20266], {status: {id: 9}}, c());
  assert.strictEqual(tasks[20266].status.name, 'Done');
  assert.strictEqual(tasks[20266].salesOrder.id, 900);
  const md = calls.filter(x => /mark-done/.test(x[1]));
  assert.strictEqual(md.length, 2); // 400 "Sales Order is required" → SO linked → retried
  assert.strictEqual(JSON.stringify(md[1][2]), JSON.stringify([{Id: 51, Value: 3, ValueText: 'Completed'}]));
}
// 2. Fields hidden on GET: 400 names them; SO gets linked, the retry still fails clearly and the task stays open.
{
  const tasks = {1: {id: 1, title: 'SO 123456 - X', customer: {id: 7}, salesOrder: null, status: {id: 1, name: 'Open'}, markDoneCustomFields: null}};
  const {ctx, c} = load(tasks, {5: '123456'});
  assert.throws(() => ctx.cwcStrivenUpdateTask_(tasks[1], {status: {id: 9}}, c()), /Installation Status is required.*none listed by Striven.*Sales Order 123456 was linked/);
  assert.strictEqual(tasks[1].status.name, 'Open');
}
// 3. Required field with no rule: no mark-done call at all.
{
  const tasks = {2: {id: 2, title: 'x', customer: {id: 7}, salesOrder: {id: 5, number: '1'}, status: {id: 1, name: 'Open'},
    markDoneCustomFields: [{id: 60, name: 'Chimney Height', isRequired: true}]}};
  const {ctx, calls, c} = load(tasks, {});
  assert.throws(() => ctx.cwcStrivenUpdateTask_(tasks[2], {status: {id: 9}}, c()), /"Chimney Height".*no rule/);
  assert.ok(!calls.some(x => /mark-done/.test(x[1])));
}
// 4. Custom Work style: no fields, has SO → empty body, as before.
{
  const tasks = {3: {id: 3, title: 'Custom', customer: {id: 7}, salesOrder: {id: 5, number: '1'}, status: {id: 1, name: 'Open'}, markDoneCustomFields: null}};
  const {ctx, calls, c} = load(tasks, {});
  // this mock always wants field 51; emulate Custom Work by accepting empty body
  ctx.CWC = ctx.CWC;
  const orig = ctx.cwcStriven_;
  ctx.cwcStriven_ = (m, p, b, x) => /mark-done/.test(p) ? (calls.push([m, p, b]), {code: 200}) : orig(m, p, b, x);
  ctx.cwcStrivenUpdateTask_(tasks[3], {status: {id: 9}}, c());
  assert.strictEqual(JSON.stringify(calls.filter(x => /mark-done/.test(x[1]))[0][2]), JSON.stringify([]));
}
console.log('contractor_mark_done: all passed');
