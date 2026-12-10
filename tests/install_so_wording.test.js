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

const ctx = {
  TMV3_INSTALL_SPECIAL_PROJECTS: [/^\s*Times\s*-\s*Chatsworth\b/i],
  TMV3_INSTALL_SO_NOT_APPROVED: {},
  TMV3_INSTALL_NOTICE_SKIP_TITLES: [/^\s*Hold\b/i],
  tmv3_clean_: function(v) { return v === null || v === undefined ? '' : String(v).trim(); },
  tmv3_preInspectionCreatorEmail_: function() { return 'creator@example.com'; },
  tmv3_installFreshOrderStatus_: function(r) { return {status:'FOUND',orderId:1,number:r.orderNumber,statusId:'1',statusName:'approved'}; }
};
vm.createContext(ctx);
['tmv3_installBareSoNumber_', 'tmv3_installInvalidSoNumber_', 'tmv3_installNoticeAssessment_']
  .forEach(function(n) { vm.runInContext(extract(n), ctx); });
const assess = function(rec) { return ctx.tmv3_installNoticeAssessment_(Object.assign({location:'40 Main St, Ajax, ON'}, rec)); };
const codes = function(a) { return a.missing.map(function(m) { return m.code; }).join(','); };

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

// 10. Hold constant in the source matches the one used here.
assert(/TMV3_INSTALL_NOTICE_SKIP_TITLES = Object\.freeze\(\[\/\^\\s\*Hold\\b\/i\]\)/.test(src));

console.log('install_so_wording: 10 cases passed');
