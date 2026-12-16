// Run: node tests/service-multi-task-execution.test.js
// tmv3_verticalProductionCycle_ on a multi-fireplace Service event: siblings with nothing to change and
// their link present are not re-executed, and a run short on time stops cleanly between Tasks.
const vm = require('vm'), fs = require('fs'), path = require('path');
const dir = path.join(__dirname, '..', 'apps-script');
const ctx = { console, Logger: { log() {} } }; vm.createContext(ctx);
for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.gs')).sort())
  vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx);

let fail = 0;
const ok = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fail++; };
const props = {};
ctx.__props = { getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: k => { delete props[k]; },
  getProperties: () => Object.assign({}, props) };
ctx.__state = { plans: [], executed: [], description: '', clock: 0 };
vm.runInContext(`
  PropertiesService = { getScriptProperties: function() { return __props; } };
  LockService = { getScriptLock: function() { return { tryLock: function() { return true; }, releaseLock: function() {} }; } };
  Utilities = { formatDate: function(d) { return d.toISOString().slice(0, 10); } };
  tmv3_strivenApiBudgetStatus_ = function() { return { exhausted: false, remaining: 1000 }; };
  tmv3_sourceRowsNextEvent_ = function() {};
  tmv3_statusNotePut_ = function() {};
  tmv3_audit_ = function() {};
  tmv3_hash_ = function(v) { return String(v); };
  __realNow = Date.now; Date.now = function() { return __realNow() + __state.clock; };
  tmv3_verticalAutomationFailureAlert_ = function() {};
  tmv3_rows_ = function() { return [{ 'Event ID': 'evt1', 'Calendar Start': new Date(Date.now() + 864e5).toISOString() }]; };
  tmv3_findFreshEventRecord_ = function() { return { eventId: 'evt1', fingerprint: 'fp', start: new Date(Date.now() + 864e5), rawDescription: __state.description }; };
  tmv3_verticalEnrichEvidence_ = function() { return { status: 'NO_CHANGE' }; };
  tmv3_step7FreshPlansForEvent_ = function() { return __state.plans.map(function(p) { return Object.assign({}, p); }); };
  tmv3_step7FreshExecutionContract_ = function(v, id, taskId) {
    __state.replans = (__state.replans || 0) + 1;
    return Object.assign({}, __state.plans.filter(function(p) { return p.taskId === taskId; })[0]);
  };
  tmv3_executeFreshStep7Selection_ = function(sel) {
    __state.executed.push(sel.contract.taskId);
    __state.description = 'TaskID=501 TaskID=502 TaskID=503';  // first execution writes every FP# link
    __state.clock += __state.slowMs;  // simulated execution time
    return { status: 'VERIFIED_CONVERGENCE', taskId: sel.contract.taskId };
  };`, ctx);
const plan = (taskId, planName, actions) => ({ taskId, plan: planName, actions, disposition: 'MATCH_EXISTING_MULTI', blocker: '' });
const cycle = () => vm.runInContext("tmv3_verticalProductionCycle_('Service', {eventIds: ['evt1']})", ctx);
const reset = () => { Object.keys(props).forEach(k => delete props[k]); Object.assign(ctx.__state, { executed: [], replans: 0, description: 'TaskID=501', slowMs: 0, clock: 0 }); };

// 1. FP#2 and FP#3 have nothing to change: only FP#1 executes (it writes all links).
reset();
ctx.__state.plans = [plan(501, 'NO_CHANGE', ['VERIFY_CALENDAR_LINKS']), plan(502, 'NO_CHANGE', ['VERIFY_CALENDAR_LINKS']), plan(503, 'NO_CHANGE', ['VERIFY_CALENDAR_LINKS'])];
let r = cycle(); let out = r.results[0];
ok(ctx.__state.executed.join() === '501', 'Only the first fireplace Task executes when the others need nothing');
ok(out.status === 'VERIFIED_CONVERGENCE' && out.executions.filter(e => e.status === 'NO_CHANGE_LINK_PRESENT').length === 2,
  'Siblings recorded as NO_CHANGE_LINK_PRESENT; event verified');
ok(!Object.keys(props).some(k => k.indexOf('TMV3_VERTICAL_EVENT_') === 0), 'No write hold left behind');

// 2. A sibling that needs a change still executes.
reset();
ctx.__state.plans = [plan(501, 'NO_CHANGE', ['VERIFY_CALENDAR_LINKS']), plan(502, 'PATCH_TASK_NAME', ['PATCH_TASK_NAME', 'VERIFY_CALENDAR_LINKS'])];
r = cycle(); out = r.results[0];
ok(ctx.__state.executed.join() === '501,502' && out.status === 'VERIFIED_CONVERGENCE', 'A sibling with a change is executed');

// 3. Out of time after the first Task: stop cleanly between Tasks, no hold.
reset();
ctx.__state.plans = [plan(501, 'PATCH_TASK_NAME', ['PATCH_TASK_NAME', 'VERIFY_CALENDAR_LINKS']), plan(502, 'PATCH_TASK_NAME', ['PATCH_TASK_NAME', 'VERIFY_CALENDAR_LINKS'])];
ctx.__state.slowMs = 200000; // the first execution "takes" 200 s
r = cycle(); out = r.results[0];
ok(ctx.__state.executed.join() === '501', 'Second Task not started without enough time');
ok(out.status === 'MULTI_TASK_CONTINUATION' && out.remainingTaskIds.join() === '502', 'Event reported as continuing with FP#2 remaining');
ok(!Object.keys(props).some(k => k.indexOf('TMV3_VERTICAL_EVENT_') === 0), 'No write hold left behind after stopping');

process.exit(fail ? 1 : 0);
