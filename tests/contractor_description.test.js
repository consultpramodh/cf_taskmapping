// node tests/contractor_description.test.js — task description without email clutter.
const fs = require('fs'), vm = require('vm'), assert = require('assert');
const ctx = {Logger: {log() {}}}; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(__dirname + '/../apps-script/70_Contractor_Weekly.gs', 'utf8'), ctx);
const qb = `QuickBooks

Your invoice is ready! Total $1,356.00 BALANCE DUE$1,356.00 To: Classic Fireplace

Please find your invoice details here. Feel free to contact us if you have any questions.

We appreciate your business. Kawartha Home and Hearth Ltd. If non-compliant issues are found it is recommended ... View details <https://links.notification.intuit.com/ss/c/u001.abc>

Kawartha Home and Hearth Ltd. BN 731694113RT0001 Kawartha Lakes, ON K0M 1A0 khhltd@gmail.com
<https://links.notification.intuit.com/ss/c/x> If you receive an email that seems fraudulent, please check ...
------------------------------
[image: QB Logo] Powered by QuickBooks © 2026 Intuit, Inc. All rights reserved. Privacy <https://links.notification.intuit.com/p> | Security`;
const files = ['14201 Marsh Hill Rd 8.jpeg', 'Invoice_14201MarshHill_from_Kawartha_Home_and_Hearth_Ltd.pdf'].concat([1,2,3,4,5,6,7,9].map(n => '14201 Marsh Hill Rd ' + n + '.jpeg'));
const p = ctx.cwcDescriptionPoints_(qb, 'Invoice 14201MarshHill from Kawartha Home and Hearth Ltd.', files);
assert.strictEqual(JSON.stringify(p), JSON.stringify(['Invoice 14201MarshHill from Kawartha Home and Hearth Ltd.', 'Invoice total: $1,356.00', 'Attached from the email: 1 PDF, 9 photos']));
assert.ok(!/https?:|intuit/i.test(ctx.cwcDescriptionHtml_(p)));

const steve = `Hi,
Finished the mantel at 14 Warwick today, see https://photos.app.goo.gl/xyz

- Installed surround
- Painted trim <https://example.com/a>

Thanks
Steve Jensen
Sent from my iPhone`;
const s = ctx.cwcDescriptionPoints_(steve, 'Completed: 14 Warwick', ['a.jpg']);
assert.strictEqual(JSON.stringify(s), JSON.stringify(['Hi, Finished the mantel at 14 Warwick today, see', 'Installed surround', 'Painted trim']));
// Invoice PDF text (Drive's export of a QuickBooks invoice): cells on their own lines …
const desc = ['14201 Marsh Hill Rd Toronto', 'Install Hearthstone GM40', 'serial# 7101 in basement of', 'home with 12\' of chimney and', '5\' of flue pipe.',
  'NOTE: The home owner gave', 'approval to cut floor joise to', 'allow clearance for support box', 'see copy of text from home', 'owner.  This was discussed',
  'with Stephen from Classic Fp', 'as well prior who also gave', 'approval.'];
const want = "14201 Marsh Hill Rd Toronto Install Hearthstone GM40 serial# 7101 in basement of home with 12' of chimney and 5' of flue pipe. NOTE: The home owner gave approval to cut floor joise to allow clearance for support box see copy of text from home owner. This was discussed with Stephen from Classic Fp as well prior who also gave approval.";
const head = 'Invoice details\nInvoice no.: 14201MarshHill\nTerms: Due on receipt\nInvoice date: 2026-11-30\nDue date: 2026-12-01\n\n#\nDate\nProduct or service\nDescription\nQty\nRate\nAmount\nTax\n';
const a = head + '1.\n2026-11-30\nConstruction Income\n' + desc.join('\n') + '\n1\n$1,200.00\n$1,200.00\nH\n\nSubtotal\n$1,200.00\n';
assert.deepStrictEqual(Array.from(ctx.cwcInvoiceLines_(a)), [want]);
// … tab-separated rows …
const b = head.replace(/\n(?=Date|Product|Description|Qty|Rate|Amount|Tax)/g, '\t') + '1.\t2026-11-30\tConstruction Income\t' + desc.join('\n') + '\t1\t$1,200.00\t$1,200.00\tH\nSubtotal\t$1,200.00\n';
assert.deepStrictEqual(Array.from(ctx.cwcInvoiceLines_(b)), [want]);
// … one line per row.
const c = head + '1. 2026-11-30 Construction Income ' + desc.join(' ') + ' 1 $1,200.00 $1,200.00 H\nSubtotal $1,200.00\n';
assert.deepStrictEqual(Array.from(ctx.cwcInvoiceLines_(c)), [want.replace('Construction Income ', '')].map(x => x));
// Description with the notes
const pts = ctx.cwcDescriptionPoints_(qb, 'Invoice 14201MarshHill from Kawartha Home and Hearth Ltd.', files, ctx.cwcInvoiceLines_(a));
assert.strictEqual(pts[1], 'Invoice notes: ' + want);
assert.strictEqual(ctx.cwcInvoiceLines_('no table here').length, 0);
console.log('contractor_description: all passed');
