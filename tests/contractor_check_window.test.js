// node tests/contractor_check_window.test.js — email window runs from the last completed check.
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const ctx = {Logger: {log() {}}};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(__dirname + '/../apps-script/70_Contractor_Weekly.gs', 'utf8') + '\nthis.CWC = CWC;', ctx);
const store = {};
const props = {getProperty: k => store[k] || null, setProperty: (k, v) => { store[k] = v; }};
const c = ctx.CWC.contractors[0], now = new Date('2026-12-01T16:00:00Z');
let f = ctx.cwcCheckFrom_(c, now, props);
assert.strictEqual(f.sinceLast, false);
assert.strictEqual(f.toISOString(), '2026-11-24T16:00:00.000Z');           // first run: lookbackDays
store[ctx.cwcLastCheckedKey_(c)] = '2026-12-01T14:39:33.610Z';              // last completed run
f = ctx.cwcCheckFrom_(c, now, props);
assert.strictEqual(f.sinceLast, true);
assert.strictEqual(f.toISOString(), '2026-12-01T13:39:33.610Z');           // minus 60 min overlap
store[ctx.cwcLastCheckedKey_(c)] = 'garbage';
assert.strictEqual(ctx.cwcCheckFrom_(c, now, props).sinceLast, false);       // unreadable marker → lookback
console.log('contractor_check_window: all passed');
