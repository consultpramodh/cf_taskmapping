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
  Utilities = { formatDate: function(d) { return d.toISOString().slice(0, 10); } };
  __triggers = [];
  ScriptApp = {
    getProjectTriggers: function() { return __triggers.slice(); },
    deleteTrigger: function(t) { __triggers.splice(__triggers.indexOf(t), 1); },
    newTrigger: function(handler) { return { timeBased: function() { return { after: function(ms) { return { create: function() {
      var t = { handler: handler, ms: ms, getHandlerFunction: function() { return handler; } }; __triggers.push(t); return t; } }; } }; } }; }
  };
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
vm.runInContext('__triggers.length = 0', ctx);
r = run({ fromSweep: true, startBy: Date.now() + 30000, deadline: Date.now() + 240000 });
ok(ctx.__cycles.length === 0 && r.pending === 1, 'Sweep: detects the missing links without spending sweep time on them');
ok(vm.runInContext('__triggers.length === 1 && __triggers[0].handler === "tmv3_serviceFpLinkRepairFollowOn" && __triggers[0].ms === 60000', ctx),
  'Sweep: starts the repair chain (next run in 1 minute)');
r = run({ fromSweep: true, startBy: Date.now() + 30000, deadline: Date.now() + 240000 });
ok(r.status === 'RAN_RECENTLY' && ctx.__cycles.length === 0, 'Sweep: looks at most every 10 minutes');

Object.keys(cache).forEach(k => delete cache[k]); ctx.__cycles.length = 0; ctx.__cycleStatus = 'REVIEW';
r = run({});
ok(r.fixed === 0 && r.results[0].status === 'REVIEW', 'Repair: a REVIEW outcome is reported, not counted as fixed');
r = run({});
ok(ctx.__cycles.length === 1 && r.results[0].status === 'RETRY_LATER', 'Repair: a failed event is not retried in the next run');

Object.keys(cache).forEach(k => delete cache[k]); ctx.__cycles.length = 0; ctx.__cycleStatus = 'LOCK_BUSY';
r = run({});
ok(r.status === 'LOCK_BUSY', 'Repair: stops when the script lock is busy');

Object.keys(cache).forEach(k => delete cache[k]); ctx.__cycles.length = 0;
vm.runInContext('__triggers.length = 0', ctx);
r = run({ deadline: Date.now() + 1000 });
ok(ctx.__cycles.length === 0 && r.results[0].status === 'NEXT_RUN', 'Repair: no time left -> deferred to the next run');
ok(r.followOn === 'NEXT_RUN_IN_1_MIN' && vm.runInContext('__triggers.length', ctx) === 1, 'Chain: schedules exactly one next run');
run({ deadline: Date.now() + 1000 });
ok(vm.runInContext('__triggers.length', ctx) === 1, 'Chain: never more than one pending run');

// Chain run handler: clears its own trigger, attempts everything, stops scheduling when nothing is left.
Object.keys(cache).forEach(k => delete cache[k]); ctx.__cycles.length = 0; ctx.__cycleStatus = 'VERIFIED_CONVERGENCE';
ctx.__events.splice(0, 1, ev('missing@google.com', order(9001) + link(502)), ev('missing2@google.com', order(9001), 'Two SO#586157'));
r = vm.runInContext('tmv3_serviceFpLinkRepairFollowOn()', ctx);
ok(ctx.__cycles.length === 2 && r.fixed === 2 && r.pending === 0, 'Chain run: attempts every eligible event that fits the run');
ok(r.followOn === 'NOT_NEEDED' && vm.runInContext('__triggers.length', ctx) === 0, 'Chain: ends when nothing is left');

// The lock was busy: the event not reached stays pending and the chain retries.
Object.keys(cache).forEach(k => delete cache[k]); ctx.__cycles.length = 0; ctx.__cycleStatus = 'LOCK_BUSY';
r = vm.runInContext('tmv3_serviceFpLinkRepairFollowOn()', ctx);
ok(r.status === 'LOCK_BUSY' && r.pending === 1 && vm.runInContext('__triggers.length', ctx) === 1, 'Chain: lock busy -> remaining events retried next run');
ctx.__events.splice(1, 1); vm.runInContext('__triggers.length = 0', ctx);

// Config switch: load the sources again with serviceFpLinkRepairEnabled: false.
const off = { console, Logger: { log() {} } }; vm.createContext(off);
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.gs')).sort())
  vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8').replace('serviceFpLinkRepairEnabled: true', 'serviceFpLinkRepairEnabled: false'), off);
ok(vm.runInContext('tmv3_serviceFpLinkRepairPass_({}).status', off) === 'DISABLED', 'Repair: config switch turns it off');

process.exit(fail ? 1 : 0);
