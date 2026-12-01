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
console.log('contractor_description: all passed');
