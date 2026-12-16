// Run: node tests/service-multi-fireplace-links.test.js
// Service events for a Work Order with several fireplace Tasks (FP#1, FP#2, ...) must carry a
// Calendar link for every fireplace Task (hard rule: WORK_ORDER_THEN_ALL_VERIFIED_FP_TASKS).
const vm = require('vm'), fs = require('fs'), path = require('path');
const dir = path.join(__dirname, '..', 'apps-script');
const ctx = { console }; vm.createContext(ctx);
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.gs')).sort())
  vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx);
const fn = name => vm.runInContext(name, ctx);

let fail = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fail++; };

const task = (id, name, status, order) => ({
  'Task ID': String(id), 'Name': name, 'Task Type': 'Service', 'Task Type ID': '',
  'Status': status || 'Open', 'Order ID': order || '9001', 'Customer ID': '77', 'Location ID': '55'
});
const refsFor = tasks => {
  const refs = { taskById: {}, tasksByOrder: {}, tasksByCustomer: {} };
  tasks.forEach(t => {
    refs.taskById[t['Task ID']] = t;
    (refs.tasksByOrder[t['Order ID']] = refs.tasksByOrder[t['Order ID']] || []).push(t);
  });
  return refs;
};

const fp1 = task(501, 'Level 2 - SO#586157 - Fran Conway - FP#1');
const fp2 = task(502, 'Level 2 - SO#586157 - Fran Conway - FP#2');
const refs = refsFor([fp1, fp2]);
const taskUrl = id => fn('TMV3').TASK_URL_BASE + id;

// 1. A one-Task Step 7 execution writes a link block that lists every FP# Task.
const executing = { taskId: 502, task: 'Level 2 - SO#586157 - Fran Conway - FP#2',
  order: '586157', orderId: '9001', customerId: '77', locationId: '55', status: 'READY' };
const records = fn('tmv3_serviceFireplaceLinkRecords_')([executing], refs);
ok(records.length === 2, 'Link records expand to both fireplace Tasks');
ok(records[0].taskId === 501 && records[1] === executing, 'Ordered FP#1, FP#2; executing Task keeps its fresh record');

const eventRecord = { vertical: 'Service', eventId: 'evt1', calendarId: 'cal1', title: 'Fran Conway' };
const plan = fn('tmv3_buildCalendarLinkPlan_')(eventRecord, records);
const before = 'Customer notes<br><br>------- Striven Links -------<br>' +
  '<a href="https://classicfireplace.striven.com/next/crm#/sales-orders/9001">Work Order #586157</a><br>' +
  '<a href="' + taskUrl(502) + '">Task #502 - Level 2 - SO#586157 - SO#586157 - Fran Conway - FP#2</a><br>' +
  '------------------------------------';
const after = fn('tmv3_verticalClickableDescription_')(before, plan);
ok(after.indexOf(taskUrl(501)) >= 0, 'Rewritten block has the FP#1 Task link');
ok(after.indexOf(taskUrl(502)) >= 0, 'Rewritten block has the FP#2 Task link');
ok(after.indexOf(taskUrl(501)) < after.indexOf(taskUrl(502)), 'FP#1 is listed before FP#2');
ok(after.indexOf('Customer notes') === 0, 'Authored notes are kept');
ok(fn('tmv3_verticalClickableDescription_')(after, plan) === after, 'Stable: a second pass changes nothing');

// 2. Not a fireplace set -> unchanged (single Task, no FP#, duplicate FP#, closed sibling, other order).
const one = rr => fn('tmv3_serviceFireplaceLinkRecords_')([executing], rr).length;
ok(one(refsFor([task(502, 'Level 2 - FP#2')])) === 1, 'Only one open Task -> one link');
ok(one(refsFor([task(501, 'Level 2 - Fran Conway'), task(502, 'Level 2 - FP#2')])) === 1, 'Sibling without FP# -> no expansion');
ok(one(refsFor([task(501, 'L2 - FP#2'), task(502, 'L2 - FP#2')])) === 1, 'Duplicate FP# -> no expansion');
ok(one(refsFor([task(501, 'L2 - FP#1', 'Completed'), task(502, 'L2 - FP#2')])) === 1, 'Completed sibling -> no expansion');
ok(one(refsFor([task(503, 'L2 - FP#1'), task(504, 'L2 - FP#2')])) === 1, 'Executing Task not in the set -> no expansion');

// 3. Step 5: an event whose Calendar already links FP#1 resolves the whole FP# set.
const step5 = fn('tmv3_step5ResolveStandardTask_');
const rec = { vertical: 'Service', existingTaskId: '501', step3: { anchor: { orderId: '9001' } },
  step4: { customer: { 'Customer ID': '77' }, location: { 'Location ID': '55' } } };
const multi = step5(rec, refs);
ok(multi.disposition === 'MATCHED_MULTI' && multi.tasks.length === 2, 'Linked FP#1 event -> MATCHED_MULTI with FP#1 and FP#2');
const plain = refsFor([task(601, 'Level 1 - Bob'), task(602, 'Level 1 - Bob other', 'Open', '9002')]);
const s = step5(Object.assign({}, rec, { existingTaskId: '601' }), plain);
ok(s.disposition === 'MATCHED' && s.tasks.length === 1, 'Linked non-FP Task -> still a single MATCHED Task');

process.exit(fail ? 1 : 0);
