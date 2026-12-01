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
// Real Drive output (2026-12-01): standard terms and qty/rate/amount run on after the note.
const terms = " Note to customer A 50% deposit via e-transfer to khhltd@gmail.com is required before ordering materials or starting work (excluding chimney sweeps). WETT inspections must be paid in full before the scheduled date. Deposit Payments acknowledge the following: All framing ... expense. 1 $1,200.00 $1,200.00 H";
const qv = head + "1. 2026-11-16 Construction Income 14 Queen Victoria St Install PE Neo 1.6 LE serial# 4140002015 wood stove on main floor of home with 5' of flue pipe and 20' of chimney. NOTE: Wall radiation shield was siliconed in by Classic Fp and is now non-compliant ** It is recommended that all non compliant issues be fixed before using the appliance **" + terms + "\nSubtotal $1,200.00\n";
assert.deepStrictEqual(Array.from(ctx.cwcInvoiceLines_(qv)), ["14 Queen Victoria St Install PE Neo 1.6 LE serial# 4140002015 wood stove on main floor of home with 5' of flue pipe and 20' of chimney. NOTE: Wall radiation shield was siliconed in by Classic Fp and is now non-compliant ** It is recommended that all non compliant issues be fixed before using the appliance **"]);
const mh = head + '1.\n2026-11-30\nConstruction Income\n' + desc.join('\n') + terms + '\n\nSubtotal\n$1,200.00\n';
assert.deepStrictEqual(Array.from(ctx.cwcInvoiceLines_(mh)), [want]);
// Steve's SJ Finishing invoice: work list, without the customer name / phone line.
const sj = "INVOICE #21 - 2026 \nSJ FINISHING - NOV. 16, 2026 \n289-404-5214\nsteve.jensen@me.com\nCustomer: Classic Fireplace\nService Date: Completed Nov. 16/26 @ 14 Warwick Ave., Ajax\nDescription\n\tCost\n\t- Customer - Brian & Ruth \n- +1 (416) 460-7619 \n- Frame & Board \n- Stone Work, \n- Custom Mantle \n- Custom Built-In and lighting in  partnership with Beetham Electric\n\tMaterial & Labour - $11,000 \nHST - $1430\n\tTOTAL: \n\t$12, 430\n";
assert.deepStrictEqual(Array.from(ctx.cwcInvoiceLines_(sj)), ['Completed Nov. 16/26 @ 14 Warwick Ave., Ajax: Frame & Board; Stone Work; Custom Mantle; Custom Built-In and lighting in partnership with Beetham Electric']);
// Kawartha receipt: nothing.
const rc = "Kawartha Home and Hearth Ltd.\nReceipt\nBILL TO\nClassic Fireplace\nInvoice Number Invoice Date Payment\n1 11092026 11/09/2026 1356.00\nMemo: BALANCE DUE $0.00\n";
assert.strictEqual(ctx.cwcInvoiceLines_(rc).length, 0);
// HTML layout
const html = ctx.cwcDescriptionHtml_(['Invoice 14201MarshHill from Kawartha Home and Hearth Ltd.', 'Invoice notes: ' + want, 'Invoice total: $1,356.00', 'Attached from the email: 1 PDF, 9 photos'],
  {contractor: 'Kawartha / Jamie', date: '2026-11-30 4:12 PM', subject: 'Invoice 14201MarshHill from Kawartha Home and Hearth Ltd.'});
assert.ok(/^<p><b>Invoice 14201MarshHill/.test(html));
assert.ok(/<b>Work completed<\/b><\/p><ul><li>14201 Marsh Hill Rd Toronto Install Hearthstone GM40[^<]*flue pipe\.<\/li><\/ul>/.test(html));
assert.ok(/<b>Notes<\/b><\/p><ul><li>The home owner gave approval/.test(html));
assert.ok(/<b>Invoice total:<\/b> \$1,356\.00<br><b>Attached:<\/b> 1 PDF, 9 photos/.test(html));
assert.ok(!/<(?!\/?(p|b|i|ul|li|br)>)/.test(html), 'only simple tags');
const sjHtml = ctx.cwcDescriptionHtml_(['Invoice notes: ' + ctx.cwcInvoiceLines_(sj)[0]], {subject: 'Completed: 14 Warwick'});
assert.ok(/<li>Completed Nov\. 16\/26 @ 14 Warwick Ave\., Ajax<\/li><li>Frame &amp; Board<\/li><li>Stone Work<\/li>/.test(sjHtml));
console.log('contractor_description: all passed');
