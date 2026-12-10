// Regression: an Install event whose title labels a non-6-digit number as the SO
// (e.g. "SO#57174 - Kanika & Scot Wortley") must say the SO # is invalid, not "missing".
// Run: node tests/install_so_wording.test.js   (no dependencies; Striven is stubbed)
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const src = fs.readFileSync(path.join(__dirname, '..', 'apps-script', '40_Installation.gs'), 'utf8');
function extract(name) {
  const start = src.indexOf('function ' + name + '(');
  assert(start >= 0, 'missing ' + name);
  let depth = 0, i = src.indexOf('{', start);
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) break;
  }
  return src.slice(start, i + 1);
}

function extractConst(name) {
  const start = src.indexOf('const ' + name + ' =');
  assert(start >= 0, 'missing ' + name);
  return src.slice(start, src.indexOf(');', start) + 2).replace(/^const /, 'var ');
}

// Fake Striven: SO number -> [statusId, statusName]. Anything else is "not found".
let striven = {};
const lookups = [];
const ctx = {
  tmv3_clean_: function(v) { return v === null || v === undefined ? '' : String(v).trim(); },
  tmv3_preInspectionCreatorEmail_: function() { return 'creator@example.com'; },
  tmv3_installFreshOrderStatus_: function(r) {
    const n = String(r.orderNumber);
    lookups.push(n);
    if (!striven[n]) return {status:'SO_NOT_FOUND_OR_NOT_UNIQUE',number:n};
    return {status:'FOUND',orderId:1,number:n,statusId:striven[n][0],statusName:striven[n][1]};
  }
};
vm.createContext(ctx);
['TMV3_INSTALL_SO_STATUS_BY_ID', 'TMV3_INSTALL_SO_ACCEPTED_STATUSES', 'TMV3_INSTALL_SPECIAL_PROJECTS', 'TMV3_INSTALL_NOTICE_SKIP_TITLES']
  .forEach(function(n) { vm.runInContext(extractConst(n), ctx); });
['tmv3_installBareSoNumber_', 'tmv3_installInvalidSoNumber_', 'tmv3_installNoticeAssessment_']
  .forEach(function(n) { vm.runInContext(extract(n), ctx); });
const assess = function(rec) { return ctx.tmv3_installNoticeAssessment_(Object.assign({location:'40 Main St, Ajax, ON'}, rec)); };
const codes = function(a) { return a.missing.map(function(m) { return m.code; }).join(','); };

striven = {'585380':['22','approved']};

// 1. The reported case: 5-digit number labelled SO#.
let a = assess({title:'SO#57174 - Kanika & Scot Wortley - (416) 992-4467'});
assert.strictEqual(codes(a), 'SO_INVALID');
assert.strictEqual(a.missing[0].now, 'SO #57174 — not a valid Sales Order # (Sales Orders have 6 digits; this looks like a customer #)');
assert.strictEqual(a.missing[0].should, 'Sales Order # of the Approved order');

// 2. Invalid number typed in the order-number field.
a = assess({title:'Smith install', orderNumber:'57174'});
assert.strictEqual(codes(a), 'SO_INVALID');

// 3. 7-digit SO: invalid, without the customer-# hint.
a = assess({title:'SO 1234567 - Jones'});
assert.strictEqual(codes(a), 'SO_INVALID');
assert(!/customer/.test(a.missing[0].now));

// 4. No SO at all: still "missing".
a = assess({title:'59298 - Jane Doe - (905) 555-1234'});
assert.strictEqual(codes(a), 'SALES_ORDER');

// 5. Ordinary words never count as an SO label.
a = assess({title:'Doe install', descriptionClean:'so 3 people needed, also 12345 ok'});
assert.strictEqual(codes(a), 'SALES_ORDER');

// 6. Valid 6-digit SO: no Sales Order issue.
a = assess({title:'SO#585380 - Jane Doe'});
assert.strictEqual(codes(a), '');

// 7. Special project with no SO: nothing to ask for.
a = assess({title:'Times - Chatsworth phase 2'});
assert.strictEqual(codes(a), '');

// 8. Hold placeholder: no notice at all, even with no SO and no address.
a = assess({title:'Hold by Jay', location:''});
assert.strictEqual(codes(a), '');
assert.strictEqual(a.shouldNotify, false);

// 9. A name that merely starts with "Hold..." is not a hold.
a = assess({title:'Holden Smith install'});
assert.strictEqual(codes(a), 'SALES_ORDER');

// 10. A 5-digit SO# is looked up in Striven before it is called invalid.
lookups.length = 0;
assess({title:'SO#57174 - Kanika & Scot Wortley'});
assert(lookups.indexOf('57174') >= 0, '57174 was not looked up in Striven');

// 11. ...and if Striven has it as Approved, there is no Sales Order issue.
striven['57174'] = ['22','approved'];
assert.strictEqual(codes(assess({title:'SO#57174 - Kanika & Scot Wortley'})), '');

// 12. ...and if Striven has it as Quoted, it is "not Approved", not "invalid".
striven['57174'] = ['19','quoted'];
a = assess({title:'SO#57174 - Kanika & Scot Wortley'});
assert.strictEqual(codes(a), 'SO_NOT_APPROVED');
assert.strictEqual(a.missing[0].now, 'SO #57174 — Quoted');
delete striven['57174'];

// 13-18. Only Approved / In Progress / Completed pass; every other known status is flagged.
[['22','approved',''], ['25','in progress',''], ['27','completed',''],
 ['23','canceled','SO_NOT_APPROVED'], ['23','cancelled','SO_NOT_APPROVED'], ['21','declined','SO_NOT_APPROVED'],
 ['24','lost','SO_NOT_APPROVED'], ['20','pending approval','SO_NOT_APPROVED'], ['18','incomplete','SO_NOT_APPROVED']]
  .forEach(function(c) {
    striven['600001'] = [c[0], c[1]];
    assert.strictEqual(codes(assess({title:'SO#600001 - Test'})), c[2], c[1]);
  });
striven['600001'] = ['23','canceled'];
assert.strictEqual(assess({title:'SO#600001 - Test'}).missing[0].now, 'SO #600001 — Canceled');

// 19. Unknown or mismatched status: no email on a guess.
striven['600001'] = ['99','archived'];
assert.strictEqual(codes(assess({title:'SO#600001 - Test'})), '');
striven['600001'] = ['22','quoted'];
assert.strictEqual(codes(assess({title:'SO#600001 - Test'})), '');

// 20. A 6-digit SO that Striven doesn't have: "not found".
assert.strictEqual(codes(assess({title:'SO#699999 - Test'})), 'SO_NOT_FOUND');

console.log('install_so_wording: 20 cases passed');
