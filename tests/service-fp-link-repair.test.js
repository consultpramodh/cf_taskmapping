// Run: node tests/service-fp-link-repair.test.js
// The Service sweep's fireplace-link repair: finds events missing FP# Task links and fixes each
// through the canonical Step 7 cycle (one Event ID at a time), within its limits.
const vm = require('vm'), fs = require('fs'), path = require('path');
const dir = path.join(__dirname, '..', 'apps-script');
const ctx = { console, Logger: { log() {} } }; vm.createContext(ctx);
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.gs')).sort())
  vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx);

let fail = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fail++; };

const t = (id, name, order) => ({ 'Task ID': String(id), Name: name, 'Task Type': 'Service', Status: 'Open', 'Order ID': order });
ctx.__refs = {
  orderById: { '9001': { 'Order ID': '9001', 'Order Number': '586157' }, '9002': { 'Order ID': '9002', 'Order Number': '586158' } },
  ordersByNumber: { '586157': [{ 'Order ID': '9001', 'Order Number': '586157' }], '586158': [{ 'Order ID': '9002', 'Order Number': '586158' }] },
  tasksByOrder: { '9001': [t(501, 'L2 - FP#1', '9001'), t(502, 'L2 - FP#2', '9001')], '9002': [t(601, 'L1 - Bob', '9002')] }
};
const link = id => '<a href="https://classicfireplace.striven.com/Tasks/TaskInfo.aspx?TaskID=' + id + '">t</a>';
const order = id => '<a href="https://classicfireplace.striven.com/next/crm#/sales-orders/' + id + '">WO</a>';
const ev = (id, desc, title) => ({ getId: () => id, getTitle: () => title || 'Conway SO#586157', getDescription: () => desc,
  getStartTime: () => new Date('2026-12-20T14:00:00Z'), isAllDayEvent: () => false });
ctx.__events = [
  ev('missing@google.com', order(9001) + link(502)),          // FP#1 missing -> repair
  ev('complete@google.com', order(9001) + link(501) + link(502)), // both present -> skip
  ev('single@google.com', order(9002) + link(601), 'Bob SO#586158') // no FP set -> skip
];
ctx.__cycles = [];
ctx.__cycleStatus = 'VERIFIED_CONVERGENCE';
const cache = {};
vm.runInContext(`
  tmv3_referenceIndex_ = function() { return __refs; };
  CalendarApp = { getCalendarById: function() { return { getEvents: function() { return __events; } }; } };
  CacheService = { getScriptCache: function() { return __cache; } };
  PropertiesService = { getScriptProperties: function() { return __props; } };
  tmv3_audit_ = function() {};
  tmv3_hash_ = function(v) { return String(v).length + ':' + String(v).slice(-40); };
  tmv3_findFreshEventRecord_ = function(v, id) {
    return { rawDescription: __cycleStatus === 'VERIFIED_CONVERGENCE' || __cycleStatus === 'MULTI_TASK_CONTINUATION'
      ? 'TaskID=501 TaskID=502' : 'TaskID=502' };
  };
  tmv3_verticalProductionCycle_ = function(vertical, options) {
    __cycles.push({ vertical: vertical, ids: options.eventIds });
    return { status: __cycleStatus === 'LOCK_BUSY' ? 'LOCK_BUSY' : 'SWEEP_COMPLETE', writes: 0,
      results: __cycleStatus === 'LOCK_BUSY' ? [] : [{ eventId: options.eventIds[0], status: __cycleStatus }] };
  };`, ctx);
ctx.__cache = { get: k => cache[k] || null, put: (k, v) => { cache[k] = v; } };
const props = {}; ctx.__props = { getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: k => { delete props[k]; } };
const run = o => vm.runInContext('tmv3_serviceFpLinkRepairPass_', ctx)(o);

const found = vm.runInContext('tmv3_serviceEventsMissingFpLinks_()', ctx);
ok(found.length === 1 && found[0].eventId === 'missing@google.com', 'Finder: only the event missing an FP# link');
ok(found[0].missingLinks.join() === 'FP#1 Task 501', 'Finder: reports FP#1 as missing');

let r = run({});
ok(ctx.__cycles.length === 1 && ctx.__cycles[0].vertical === 'Service' && ctx.__cycles[0].ids.join() === 'missing@google.com',
  'Repair: runs the canonical Service cycle for that one Event ID');
ok(r.fixed === 1 && r.status === 'COMPLETE', 'Repair: verified convergence counts as fixed');
ok(JSON.parse(props.TMV3_SERVICE_FP_REPAIR_LAST).fixed === 1, 'Repair: last result saved for the status function');

Object.keys(cache).forEach(k => delete cache[k]); ctx.__cycles.length = 0; ctx.__cycleStatus = 'MULTI_TASK_CONTINUATION';
r = run({});
ok(r.fixed === 1 && r.results[0].status === 'LINKS_ADDED_MULTI_TASK_CONTINUATION' && r.results[0].added.join() === 'FP#1 Task 501',
  'Repair: links confirmed in the Calendar count as fixed even when sibling Tasks continue next run');

Object.keys(cache).forEach(k => delete cache[k]); ctx.__cycles.length = 0;
r = run({ fromSweep: true, startBy: Date.now() + 30000, deadline: Date.now() + 240000 });
ok(ctx.__cycles.length === 1, 'Sweep: repair runs (one event)');
r = run({ fromSweep: true, startBy: Date.now() + 30000, deadline: Date.now() + 240000 });
ok(r.status === 'RAN_RECENTLY' && ctx.__cycles.length === 1, 'Sweep: repair runs at most every 10 minutes');

Object.keys(cache).forEach(k => delete cache[k]); ctx.__cycles.length = 0; ctx.__cycleStatus = 'REVIEW';
r = run({});
ok(r.fixed === 0 && r.results[0].status === 'REVIEW', 'Repair: a REVIEW outcome is reported, not counted as fixed');
r = run({});
ok(ctx.__cycles.length === 1 && r.results[0].status === 'RETRY_LATER', 'Repair: a failed event is not retried in the next run');

Object.keys(cache).forEach(k => delete cache[k]); ctx.__cycles.length = 0; ctx.__cycleStatus = 'LOCK_BUSY';
r = run({});
ok(r.status === 'LOCK_BUSY', 'Repair: stops when the script lock is busy');

Object.keys(cache).forEach(k => delete cache[k]); ctx.__cycles.length = 0;
r = run({ deadline: Date.now() + 1000 });
ok(ctx.__cycles.length === 0 && r.results[0].status === 'NEXT_RUN', 'Repair: no time left -> deferred to the next run');

// Config switch: load the sources again with serviceFpLinkRepairEnabled: false.
const off = { console, Logger: { log() {} } }; vm.createContext(off);
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.gs')).sort())
  vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8').replace('serviceFpLinkRepairEnabled: true', 'serviceFpLinkRepairEnabled: false'), off);
ok(vm.runInContext('tmv3_serviceFpLinkRepairPass_({}).status', off) === 'DISABLED', 'Repair: config switch turns it off');

process.exit(fail ? 1 : 0);
