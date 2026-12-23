/**
 * Contractor Weekly Check — Google Apps Script V8
 * Reads Gmail, Calendar and Striven; writes to one tracker tab ("Contractor Tracker").
 * Searches Kawartha first, then Steve. Steps 1-2 are read-only; only step 3
 * ("Create missing contractor tasks") writes to Striven, after you confirm.
 * Step 5 ("Add Striven task links to calendar events") adds the task link to the end of the
 * job's calendar event description and changes nothing else on the event.
 * Each tracker row is an EMAIL, not a confirmed job. Mixed-job emails and PDFs need manual review.
 * Results go to ONE tab, "Contractor Tracker": each run adds only emails not
 * already listed. Paste into a spreadsheet-bound Apps Script project, reload the spreadsheet,
 * and use the "Contractor check" menu (or run contractorWeeklyCheck).
 */
const CWC = Object.freeze({
  timezone: 'America/Toronto',
  sheetName: 'Contractor Tracker', // single tab reused on every run
  // Link for Striven task IDs/titles in the tracker. Open any task in Striven, copy
  // the address bar URL and replace the task number with {id}. Leave '' for no links.
  strivenTaskUrl: 'https://classicfireplace.striven.com/Tasks/TaskInfo.aspx?TaskID={id}',
  createStatus: 'Done',   // contractor emailed that the work is complete, so create the task as Done
  // Optional fixed IDs; when null they are looked up from existing Striven tasks.
  // e.g. {'Custom Work': {typeId: 123, vendorId: 45}}
  strivenIds: {},
  // Task type 111 from Tasks.aspx?TaskTypeIDs=111, preferred when several types match.
  // Each contractor's exampleTaskId (19671 Custom Work, 19677 Wood Installation) is the
  // authoritative source for that contractor's task type and subcontractor vendor.
  strivenHints: {taskIds: [], typeIds: [111]},
  // Updating an existing task: PATCH v2/tasks/{id} (confirmed from Striven's docs).
  // It has no Status field. Marking Done: POST v2/tasks/{id}/mark-done (Striven docs), whose
  // body is the task type's "mark done" custom fields [{Id, Value, ValueText}]; Custom Work
  // has none (task 19671: markDoneCustomFields null), so an empty list is sent.
  strivenStatusUpdate: {method: 'post', path: 'v2/tasks/{id}/mark-done', body: []},
  // Some task types will not go to Done until their "mark done" custom fields are filled:
  // Wood Fireplace Installation answers HTTP 400 "Sales Order is required, Installation
  // Status is required" (task 20266, 2026-12-01). Values by field name (case-insensitive):
  //   'salesOrder' = the task's own Sales Order (linked from the SO# in the title if missing);
  //   a RegExp     = the one list option it matches (several or none matching stops the task).
  // A required field with no rule here is never guessed: the task stays open and the run
  // reports the field so it can be added.
  // Task info custom fields filled before Done (POST v2/tasks/{id}/custom-fields),
  // only when the task has the field and it is still empty ("0" = no list item picked).
  // Wood Fireplace Installation (from tasks 19676/19677, probe 2026-12-01):
  //   #861 Installation Status, custom list 88: 447 "Completely Done", 448 "Partially Completed/BackOrder"
  //   #865 Invoice Attached? / #866 Photos Attached? (Yes/No): "True" only if Striven shows such a file on the task.
  // A value someone already picked (e.g. Partially Completed/BackOrder) is never overwritten.
  infoFieldsOnDone: {
    'installation status': {value: '447', valueText: 'Completely Done'},
    'invoice attached?': {when: 'pdf', value: 'True'},
    'photos attached?': {when: 'photo', value: 'True'}
  },
  // QuickBooks "Product or service" names stripped from the front of invoice line notes.
  invoiceProductNames: ['Construction Income'],
  // Standard terms printed on every Kawartha invoice line: the note is cut where they start.
  invoiceNoteStops: [/\bnote to customer\b/i, /\ba 50% deposit\b/i, /\bdeposit payments acknowledge\b/i, /\bwett inspections must be paid\b/i],
  markDoneValues: {
    'sales order': 'salesOrder',
    'installation status': /^(?!.*\b(not|in|un|partial|pending)\b)(?!.*incomplete).*\b(complete|completed|done|finished)\b/i
  },
  // Emails are checked from the end of the last COMPLETED check for that contractor up to
  // now (stored in Script Properties as cwcLastChecked:<contractor>). The first run, or a
  // run after cwcResetLastChecked, looks back lookbackDays instead. A search that stops
  // early (error, runtime or thread limit) does not move the marker, so the next run
  // re-checks the same period. overlapMinutes re-reads a little before the marker so a
  // late-arriving email is not missed; emails already on the tracker are never added twice.
  lookbackDays: 30,
  overlapMinutes: 60,
  calendarWindowDays: 30,
  pageSize: 100,
  maxThreadsPerContractor: 1000,
  maxRuntimeMs: 300000,       // Apps Script hard limit is 360 s; leave room to write
  headers: ['Contractor','Email date (Toronto)','Subject','From','Email link','Photos found','PDFs found','Other files','Attachment names','SO numbers found','Address hints','Calendar candidates','Calendar dates (Toronto)','Review status','Notes'],
  contractors: [
    {name:'Kawartha / Jamie',
     calendarId:'classicfireplace.ca_2pbtbkjl1g2sos1fspgfq029h0@group.calendar.google.com',
     query:'{"Kawartha Home and Hearth" khhltd@gmail.com} -in:trash -in:spam',
     identity:/kawartha home and hearth|khhltd@gmail\.com/i,
     taskType:'Wood Fireplace Installation', taskTypeMatch:/^wood\s*(fireplace\s*)?install(ation)?$/i, exampleTaskId:19676, alsoExampleIds:[19677],
     // Structure copied from reference task 19676: same type, assigned to the same pool
     // ("To Be Assigned"). Title includes street and city, like Steve's.
     assignTo: null, titleAddressParts: 2, calLabel: 'Wood Installation Task'},   // Striven task this contractor's work belongs on
    {name:'Steve Jensen',
     calendarId:'steve.jensen83@gmail.com',
     query:'{from:steve.jensen83@gmail.com "Steve Jensen"} -in:trash -in:spam',
     identity:/steve\s+jensen|steve\.jensen83@gmail\.com/i,
     taskType:'Custom Work', taskTypeMatch:/^custom\s*work$/i, exampleTaskId:19671, calLabel: 'Custom Work Task'}
  ]
});

/**
 * Contractor calendar IDs and email addresses are kept out of the code, in Script Properties
 * (Apps Script editor > Project Settings > Script Properties):
 *   CWC_KAWARTHA_CALENDAR_ID   Kawartha / Jamie job calendar ID
 *   CWC_KAWARTHA_EMAILS        Kawartha email address(es), comma-separated
 *   CWC_STEVE_CALENDAR_ID      Steve Jensen's calendar ID
 *   CWC_STEVE_EMAILS           Steve Jensen's email address(es), comma-separated
 * A missing value stops only the step that needs it, with the property name in the error.
 * Values are read once per execution.
 */
const cwcPrivateCache_ = {};
function cwcPrivate_(key) {
  if (!(key in cwcPrivateCache_)) cwcPrivateCache_[key] = String(PropertiesService.getScriptProperties().getProperty(key) || '').trim();
  if (!cwcPrivateCache_[key]) throw new Error('Script Property ' + key + ' is not set (Project Settings > Script Properties).');
  return cwcPrivateCache_[key];
}
function cwcPrivateList_(key) { return cwcPrivate_(key).split(/[,;\s]+/).map(x => x.trim()).filter(Boolean); }
/** Sender check: the contractor's name pattern, or any of their email addresses (exact text). */
function cwcIdentity_(namePattern, key) {
  const emails = cwcPrivateList_(key).map(e => e.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp([namePattern].concat(emails).join('|'), 'i');
}

/**
 * Contractor check menu. There is no onOpen here, because the project already has
 * one. Call this from your existing onOpen, either as its own menu:
 *     cwcAddContractorMenu_();
 * or as a submenu inside a menu you already build:
 *     ui.createMenu('Tools').addItem(...).addSubMenu(cwcContractorMenu_(ui)).addToUi();
 */
function cwcContractorMenu_(ui) {
  return (ui || SpreadsheetApp.getUi()).createMenu('Contractor check')
    .addItem('1. Run weekly check', 'contractorWeeklyCheck')
    .addItem('2. Verify Striven tasks', 'contractorAuditStrivenCandidates')
    .addItem('3. Create missing contractor tasks', 'contractorCreateMissingTasks')
    .addItem('4. Complete contractor tasks (Done, dates, requested by, files)', 'contractorCompleteTasks')
    .addItem('5a. Calendar links: DRY RUN for selected tracker rows (no changes)', 'contractorCalendarLinksDryRun')
    .addItem('5b. Calendar links: add for selected tracker rows', 'contractorCalendarLinksSelected')
    .addItem('5c. Calendar links, ONE-TIME for all existing tasks: DRY RUN (no changes)', 'contractorCalendarBackfillDryRun')
    .addItem('5d. Calendar links, ONE-TIME for all existing tasks: add', 'contractorCalendarBackfillLive')
    .addSeparator()
    .addItem('Run automation now (Steve + Jamie)', 'contractorAutoRun')
    .addItem('Check Striven setup only (no changes)', 'contractorPreflightReport')
    .addItem('Show mark-done fields of unfinished tasks (no changes)', 'contractorShowMarkDoneFields')
    .addItem('Show email check window (no changes)', 'contractorShowLastChecked')
    .addItem('Show invoice notes read from PDFs (no changes)', 'contractorShowInvoiceNotes')
    .addItem('Clean / refresh task descriptions (adds invoice notes)', 'contractorCleanTaskDescriptions')
    .addItem('Reset email check window to ' + CWC.lookbackDays + ' days', 'contractorResetLastChecked')
    .addItem('Jamie: analyse Wood Fireplace Installation tasks (no changes)', 'contractorJamieReport')
    .addItem('Jamie: fix Requested By and mark all existing tasks Done', 'contractorJamieCloseExisting')
    .addItem('Start daily schedule (Steve + Jamie)', 'contractorInstallSchedule')
    .addItem('Show schedule (no changes)', 'contractorShowSchedule')
    .addItem('Stop schedule', 'contractorRemoveSchedule');
}
function cwcAddContractorMenu_() { cwcContractorMenu_().addToUi(); }

/**
 * Run guard for THIS script only. LockService.getScriptLock() is shared by every
 * file in the Apps Script project, so another script holding it made this fail
 * with "already running". The marker lives in CacheService (not Script
 * Properties, which are kept for real settings) and expires after 7 minutes.
 */
const CWC_LEASE_KEY = 'CWC_RUNNING_UNTIL';
let cwcDepth_ = 0;     // lets the scheduled run call each step while holding the guard once
let cwcOnly_ = null;  // when set (scheduled run), steps only handle these contractor names
function cwcAcquire_() {
  if (cwcDepth_++ > 0) return;
  const cache = CacheService.getScriptCache();
  const until = Number(cache.get(CWC_LEASE_KEY) || 0);
  if (until > Date.now()) {
    cwcDepth_ = 0;
    throw new Error('A contractor check is already running (or stopped mid-run). It clears itself at ' +
      Utilities.formatDate(new Date(until), CWC.timezone, 'h:mm:ss a') + ', or run cwcResetRunGuard to clear it now.');
  }
  cache.put(CWC_LEASE_KEY, String(Date.now() + 7 * 60000), 7 * 60);
}
function cwcRelease_() {
  if (--cwcDepth_ > 0) return;
  cwcDepth_ = 0;
  CacheService.getScriptCache().remove(CWC_LEASE_KEY);
  PropertiesService.getScriptProperties().deleteProperty(CWC_LEASE_KEY);  // remove the old-version marker
}
/** Run manually only if you are sure no contractor check is in progress. */
function cwcResetRunGuard() { cwcRelease_(); Logger.log('Contractor check run guard cleared.'); }

/** Main entry point; safe to run repeatedly. */
function contractorWeeklyCheck() {
  cwcAcquire_();
  try {
    const started = new Date();
    const props = PropertiesService.getScriptProperties();
    const windows = [];
    const book = SpreadsheetApp.getActiveSpreadsheet();
    if (!book) throw new Error('Run from a spreadsheet-bound Apps Script project.');
    // One permanent tracker tab. New emails are appended; emails already on the
    // tab are left alone so their Striven verification results are kept.
    let sheet = book.getSheetByName(CWC.sheetName);
    if (!sheet) {
      sheet = book.insertSheet(CWC.sheetName);
      // Plain text for date and SO columns so Sheets does not turn "01234" into 1234.
      sheet.getRange('B:B').setNumberFormat('@');
      sheet.getRange('J:J').setNumberFormat('@');
      sheet.getRange(1, 1, 1, CWC.headers.length).setValues([CWC.headers]).setFontWeight('bold');
      sheet.setFrozenRows(1);
    } else if (sheet.getRange(1, 1, 1, CWC.headers.length).getDisplayValues()[0].join('|') !== CWC.headers.join('|')) {
      throw new Error('Tab "' + CWC.sheetName + '" exists but its headers are not the tracker headers.');
    }
    const known = new Set();
    if (sheet.getLastRow() > 1) {
      sheet.getRange(2, 5, sheet.getLastRow() - 1, 1).getDisplayValues()
        .forEach(r => { const id = String(r[0]).split('/').pop(); if (id) known.add(id); });
    }
    let added = 0;

    const totals = [];
    const list = CWC.contractors.filter(c => !cwcOnly_ || cwcOnly_.indexOf(c.name) >= 0);
    for (let i = 0; i < list.length; i++) {
      const contractor = list[i];
      // Split the remaining time fairly so the first contractor cannot starve the next.
      const remaining = CWC.maxRuntimeMs - (Date.now() - started.getTime());
      const deadline = Date.now() + Math.max(0, remaining / (list.length - i));
      let rows;
      const from = cwcCheckFrom_(contractor, started, props);
      windows.push(contractor.name + ' ' + cwcFormat_(from) + (from.sinceLast ? ' (last ' + CWC.lookbackDays + ' days or since last check, whichever is longer)' : ' (first check: ' + CWC.lookbackDays + ' days)'));
      let complete = false;
      try {
        const result = cwcCheckContractor_(contractor, from, started, deadline);
        complete = result.status === 'SEARCH COMPLETE';
        rows = result.rows;
        // Summary rows (no matches / incomplete) go to the log and the header note,
        // not into the tracker, so the tab only ever holds real emails.
        const fresh = rows.filter(r => r[4] && !known.has(String(r[4]).split('/').pop()));
        const notes = rows.filter(r => !r[4]).map(r => r[13] + ': ' + r[14]);
        totals.push({contractor: contractor.name, from: from.toISOString(), sinceLastCheck: from.sinceLast, emailsFound: result.count, newRows: fresh.length, status: result.status, notes: notes});
        rows = fresh;
      } catch (err) {
        const msg = String(err && err.message || err);
        rows = [];
        totals.push({contractor: contractor.name, from: from.toISOString(), status: 'ERROR / INCOMPLETE', error: msg});
      }
      cwcWriteRows_(sheet, rows);   // write per contractor so partial results survive
      added += rows.length;
      // Move the marker only after a complete search whose rows are written.
      if (complete) props.setProperty(cwcLastCheckedKey_(contractor), started.toISOString());
    }
    if (added) sheet.autoResizeColumns(1, CWC.headers.length);
    cwcSortTracker_(sheet);
    sheet.getRange(1, 1).setNote('Last run ' + cwcFormat_(started) + ' (emails since: ' + windows.join('; ') + '):\n' +
      totals.map(t => t.contractor + ': ' + t.status + (t.error ? ' - ' + t.error : ', ' + t.newRows + ' new of ' + t.emailsFound)).join('\n'));
    Logger.log(JSON.stringify({tracker: sheet.getName(), url: book.getUrl() + '#gid=' + sheet.getSheetId(),
      to: started.toISOString(), newRows: added, totals: totals}));
    if (totals.some(t => t.error)) throw new Error('Some contractors failed: ' + totals.filter(t => t.error).map(t => t.contractor + ' - ' + t.error).join('; '));
  } finally { cwcRelease_(); }
}

function cwcLastCheckedKey_(contractor) { return 'cwcLastChecked:' + contractor.name; }

/** Start of this run's email window: last completed check minus the overlap, else lookbackDays. */
function cwcCheckFrom_(contractor, now, props) {
  const last = new Date(String((props || PropertiesService.getScriptProperties()).getProperty(cwcLastCheckedKey_(contractor)) || ''));
  let from;
  // Every run re-reads at least the last lookbackDays of email (not only what arrived since the
  // last run), so an email missed or added late is still picked up; emails already on the
  // tracker are not added twice.
  const recent = now.getTime() - CWC.lookbackDays * 86400000;
  if (!isNaN(last.getTime()) && last < now) { from = new Date(Math.min(last.getTime() - CWC.overlapMinutes * 60000, recent)); from.sinceLast = true; }
  else { from = new Date(recent); from.sinceLast = false; }
  return from;
}

/** Run manually: forget the last-checked markers so the next run looks back lookbackDays again. */
function cwcResetLastChecked() {
  const props = PropertiesService.getScriptProperties();
  CWC.contractors.forEach(c => props.deleteProperty(cwcLastCheckedKey_(c)));
  const text = 'Last-checked markers cleared; the next run checks the last ' + CWC.lookbackDays + ' days.';
  Logger.log(text);
  cwcTryAlert_(text);
}
function contractorResetLastChecked() { cwcResetLastChecked(); }   // menu / editor name

/** Run manually (read-only): shows each contractor's last completed check and the next window. */
function cwcShowLastChecked() {
  const props = PropertiesService.getScriptProperties(), now = new Date();
  const text = CWC.contractors.map(c => {
    const v = props.getProperty(cwcLastCheckedKey_(c)), from = cwcCheckFrom_(c, now, props);
    return c.name + ': last completed check ' + (v ? cwcFormat_(new Date(v)) : 'never') + '; next run checks emails from ' + cwcFormat_(from);
  }).join('\n');
  Logger.log(text);
  cwcTryAlert_(text);
}
function contractorShowLastChecked() { cwcShowLastChecked(); }   // menu / editor name

function cwcCheckContractor_(contractor, from, to, deadline) {
  const rows = [];
  // A missing/unshared calendar should not throw away the email results.
  const span = CWC.calendarWindowDays * 86400000;
  const cal = cwcLoadEvents_(contractor.calendarId, new Date(from.getTime() - span), new Date(to.getTime() + span));
  const events = cal.events, calendarNote = cal.note;
  // Epoch seconds are exact and timezone-independent (yyyy/MM/dd is read in Pacific time).
  const query = contractor.query + ' after:' + Math.floor(from.getTime() / 1000) + ' before:' + Math.ceil(to.getTime() / 1000 + 60);
  const seen = Object.create(null);
  let count = 0, offset = 0, incomplete = false, hitLimit = false;

  while (true) {
    if (offset >= CWC.maxThreadsPerContractor) { hitLimit = true; break; }
    if (Date.now() > deadline) { incomplete = true; break; }
    const threads = GmailApp.search(query, offset, CWC.pageSize);
    if (!threads.length) break;
    const messagesByThread = GmailApp.getMessagesForThreads(threads);   // one call instead of N
    for (const messages of messagesByThread) {
      for (const message of messages) {
        if (Date.now() > deadline) { incomplete = true; break; }
        const date = message.getDate(), id = message.getId();
        if (seen[id] || date < from || date > to) continue;
        seen[id] = true;
        // Only keep emails SENT by the contractor (From / Reply-To; group mail shows
        // as "'Steve Jensen' via Everyone"). Internal reports that merely mention
        // the contractor in the body are skipped.
        const sender = [message.getFrom(), message.getReplyTo()].join(' ');
        if (!contractor.identity.test(sender)) continue;
        const body = message.getPlainBody() || '';
        const subject = message.getSubject() || '';

        // iPhone/Apple Mail marks every attachment "inline", so inline parts must be
        // included; tiny inline images (logos, signature icons) are dropped.
        const attachments = message.getAttachments({includeInlineImages: true, includeAttachments: true})
          .filter(a => !(/^image\//i.test(a.getContentType()) && a.getSize() < 15000));
        const names = attachments.map(a => a.getName() || '(unnamed)');
        const isPdf = a => /\.pdf$/i.test(a.getName() || '') || a.getContentType() === 'application/pdf';
        const pdfs = attachments.filter(isPdf).length;
        const photos = attachments.filter(a => !isPdf(a) && (/^image\//i.test(a.getContentType()) || /\.(jpe?g|png|heic|webp)$/i.test(a.getName() || ''))).length;
        const other = attachments.length - photos - pdfs;
        const orderNumbers = cwcOrders_([subject, body, names.join(' ')].join('\n'));
        const addresses = cwcAddresses_(subject + '\n' + names.join('\n'));
        const matched = events.filter(e => cwcMatches_(e, orderNumbers, addresses));
        const candidates = matched.slice(0, 10).map(e => e.title + ' | ' + e.loc);
        const dates = matched.slice(0, 10).map(e => e.when);
        const receipt = /payment receipt|statement from/i.test(subject);
        const notes = [];
        if (receipt) notes.push('Receipt/statement; normally exclude from job entry.');
        if (pdfs) notes.push('PDF contents were not extracted; inspect invoice and exact work wording.');
        if (addresses.length > 1) notes.push('Multiple address hints: may contain multiple jobs.');
        if (matched.length > 10) notes.push('More than 10 calendar candidates; inspect calendar.');
        if (calendarNote) notes.push(calendarNote);
        notes.push('Run "Verify Striven tasks" to check the task.');
        rows.push([contractor.name, cwcFormat_(date), subject, message.getFrom(),
          'https://mail.google.com/mail/u/0/#all/' + id, photos, pdfs, other, names.join('\n'),
          orderNumbers.join(', '), addresses.join('\n'), candidates.join('\n'), dates.join('\n'),
          receipt ? 'EXCLUDE / REVIEW' : 'REVIEW REQUIRED', notes.join(' ')]);
        count++;
      }
      if (incomplete) break;
    }
    offset += threads.length;
    if (incomplete || threads.length < CWC.pageSize) break;
  }
  if (hitLimit) rows.push(cwcMarker_(contractor.name, 'INCOMPLETE', 'Stopped at ' + CWC.maxThreadsPerContractor + ' threads; some emails may be missing.'));
  if (incomplete) rows.push(cwcMarker_(contractor.name, 'INCOMPLETE', 'Stopped at the runtime limit; some emails may be missing. The next run re-checks this period.'));
  if (!count && !incomplete && !hitLimit) rows.push(cwcMarker_(contractor.name, 'NO MATCHING EMAILS', 'Search completed for this configured query; other aliases may not be covered. ' + calendarNote));
  return {rows: rows, count: count, status: (incomplete || hitLimit) ? 'INCOMPLETE' : 'SEARCH COMPLETE'};
}

/** SO numbers: "SO 12345", "SO#12345", "SO-12345", "Sales Order #12345".
 *  "SO" must be upper case so ordinary text like "so 1500 dollars" is not matched. */
function cwcOrders_(text) {
  const re = /\b(?:SO|S\.O\.|[Ss]ales\s*[Oo]rder)\s*(?:#|no\.?|:|-)?\s*(\d{4,8})\b/g;
  return cwcUnique_([...String(text).matchAll(re)].map(m => m[1]));
}
function cwcMatches_(e, orders, addresses) {
  if (orders.length) {
    const evOrders = cwcOrders_([e.title, e.desc, e.loc].join(' '));
    if (orders.some(n => evOrders.indexOf(n) >= 0)) return true;
  }
  // Match on whole words in the location or title ("14 main" must not match "114 main").
  const hay = ' ' + cwcNormalize_(e.loc + ' ' + e.title) + ' ';
  if (addresses.some(a => { const n = cwcNormalize_(a); return !!n && hay.indexOf(' ' + n + ' ') >= 0; })) return true;
  // Event titles often leave out the street type ("3 Pogson - Tyler DeNobrega" for 3 Pogson Dr):
  // number + street name, whole words, street name of 4+ letters.
  return addresses.some(a => {
    const n = cwcNormalize_(cwcStreetNoType_(a));
    return /^\d+ [a-z]{4,}/.test(n) && hay.indexOf(' ' + n + ' ') >= 0;
  });
}
/** "3 Pogson Dr" -> "3 Pogson" (street type removed). */
function cwcStreetNoType_(a) {
  return String(a).replace(/\s+(road|rd|street|st|drive|dr|lane|ln|avenue|ave|grove|court|ct|crescent|cres|boulevard|blvd|line|trail|trl|way|place|pl|circle|cir|parkway|pkwy|terrace|terr|gate|heights|hts)\.?$/i, '');
}
/** Jamie's invoice and photo names can run together: "875SorrentoAve" -> "875 Sorrento Ave". */
function cwcSplitGlued_(text) {
  return String(text || '').replace(/(^|[^A-Za-z0-9])(\d{1,5})((?:[A-Z][a-z]+)+)(?![A-Za-z0-9])/g, (m, before, num, words) =>
    before + num + ' ' + words.replace(/([a-z])(?=[A-Z])/g, '$1 ').replace(/\bMc /g, 'Mc'));
}
/** True when two strings are equal or differ by one letter (changed, added or missing). */
function cwcOneLetterApart_(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return a.length === b.length ? a.slice(i + 1) === b.slice(i + 1)
    : a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}
/**
 * One spelling per address: "875 Sorretto Ave" (subject, once) and "875 Sorrento Ave" (10 photos)
 * are the same house, so the spelling used most is kept. Only for the same house number and a
 * street name of 5+ letters that is one letter off; when both are used equally often, both stay.
 */
function cwcMergeSpellings_(list) {
  const count = {};
  list.forEach(a => count[a] = (count[a] || 0) + 1);
  const split = a => { const m = cwcNormalize_(a).match(/^(\d+) (.+)$/); return m ? {num: m[1], street: m[2]} : null; };
  const all = cwcUnique_(list);
  return all.filter(a => !all.some(b => {
    if (b === a || count[b] <= count[a]) return false;
    const x = split(a), y = split(b);
    return x && y && x.num === y.num && cwcNormalize_(cwcStreetNoType_(a)).length >= x.num.length + 6 && cwcOneLetterApart_(x.street, y.street);
  }));
}
function cwcAddresses_(text) {
  text = cwcSplitGlued_(text);
  const re = /\b\d{1,5}\s+[A-Za-z0-9][A-Za-z0-9 .'-]{1,60}?\s+(?:road|rd|street|st|drive|dr|lane|ln|avenue|ave|grove|court|ct|crescent|cres|boulevard|blvd|line|trail|trl|way|place|pl|circle|cir|parkway|pkwy|terrace|terr|gate|heights|hts)\b/gi;
  // Short form without a street type, e.g. "14 Main, Ajax".
  const shortRe = /\b\d{1,5}\s+[A-Z][A-Za-z'-]+(?:\s+[A-Z][A-Za-z'-]+){0,2}(?=\s*,)/g;
  const full = (text.match(re) || []).map(s => s.replace(/\s+/g, ' ').trim());
  const short = (text.match(shortRe) || []).map(s => s.replace(/\s+/g, ' ').trim())
    .filter(sh => !full.some(f => cwcNormalize_(f).indexOf(cwcNormalize_(sh)) === 0));
  return cwcMergeSpellings_(full.concat(short));
}
function cwcNormalize_(s) {
  return String(s).toLowerCase().replace(/\broad\b/g,'rd').replace(/\bstreet\b/g,'st').replace(/\bdrive\b/g,'dr').replace(/\blane\b/g,'ln').replace(/\bavenue\b/g,'ave').replace(/\bcourt\b/g,'ct').replace(/\bcrescent\b/g,'cres').replace(/\bboulevard\b/g,'blvd').replace(/\btrail\b/g,'trl').replace(/[^a-z0-9]+/g,' ').trim();
}
/**
 * Loads events as {title, desc, loc, when}. Tries CalendarApp first (calendars in
 * the user's list), then reads the calendar directly through the Calendar API,
 * which works for PUBLIC calendars such as Steve's without subscribing to them.
 */
function cwcLoadEvents_(calendarId, start, end) {
  const calendar = CalendarApp.getCalendarById(calendarId);
  if (calendar) {
    return {note: '', events: calendar.getEvents(start, end).map(ev => ({
      title: ev.getTitle() || '', desc: ev.getDescription() || '', loc: ev.getLocation() || '', when: cwcEventTime_(ev),
      creator: String((ev.getCreators() || [])[0] || '').toLowerCase()}))};
  }
  try {
    const items = [];
    let pageToken = '';
    do {
      const url = 'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(calendarId) + '/events' +
        '?singleEvents=true&orderBy=startTime&maxResults=2500' +
        '&timeMin=' + encodeURIComponent(start.toISOString()) + '&timeMax=' + encodeURIComponent(end.toISOString()) +
        (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
      const res = UrlFetchApp.fetch(url, {headers: {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()}, muteHttpExceptions: true});
      if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
      const body = JSON.parse(res.getContentText());
      (body.items || []).forEach(it => items.push(it));
      pageToken = body.nextPageToken || '';
    } while (pageToken);
    return {note: '', events: items.filter(it => it.status !== 'cancelled').map(it => ({
      title: it.summary || '', desc: it.description || '', loc: it.location || '', when: cwcApiEventTime_(it),
      creator: String((it.creator && it.creator.email) || (it.organizer && it.organizer.email) || '').toLowerCase()}))};
  } catch (err) {
    Logger.log('Calendar ' + calendarId + ' not readable: ' + (err && err.message || err));
    return {events: [], note: 'Calendar not readable (see execution log); calendar matching skipped.'};
  }
}
function cwcApiEventTime_(it) {
  const s = it.start || {}, e = it.end || {};
  if (s.date) return 'All-day: ' + s.date + ' to ' + (e.date || '') + ' (end exclusive)';
  return (s.dateTime ? cwcFormat_(new Date(s.dateTime)) : '') + ' to ' + (e.dateTime ? cwcFormat_(new Date(e.dateTime)) : '');
}
function cwcEventTime_(event) {
  if (event.isAllDayEvent()) return 'All-day: ' + Utilities.formatDate(event.getAllDayStartDate(), CWC.timezone, 'yyyy-MM-dd') + ' to ' + Utilities.formatDate(event.getAllDayEndDate(), CWC.timezone, 'yyyy-MM-dd') + ' (end exclusive)';
  return cwcFormat_(event.getStartTime()) + ' to ' + cwcFormat_(event.getEndTime());
}
function cwcFormat_(date) { return Utilities.formatDate(date, CWC.timezone, 'yyyy-MM-dd h:mm a'); }
function cwcUnique_(items) { return [...new Set(items.filter(Boolean))]; }
function cwcSafe_(v) { return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v; }
function cwcMarker_(name, status, note) { return [name,'','','','','','','','','','','','',status,note]; }
/**
 * Sorts the tracker newest email first. Column B is text ("2026-12-04 9:56 PM"), which does
 * not sort by time, so a temporary column holds the real time, the rows are sorted on it
 * (values, formatting and Striven links move with their row) and the column is removed.
 */
function cwcSortTracker_(sheet) {
  const n = sheet.getLastRow() - 1;
  if (n < 2) return;
  const width = sheet.getLastColumn(), key = width + 1;
  const keys = sheet.getRange(2, 2, n, 1).getDisplayValues().map(r => {
    try { return [r[0] ? Utilities.parseDate(r[0], CWC.timezone, 'yyyy-MM-dd h:mm a').getTime() : 0]; } catch (e) { return [0]; }
  });
  const sorted = keys.every((k, i) => i === 0 || keys[i - 1][0] >= k[0]);
  if (sorted) return;
  const added = sheet.getMaxColumns() < key;
  if (added) sheet.insertColumnAfter(width);
  sheet.getRange(2, key, n, 1).setValues(keys);
  try { sheet.getRange(2, 1, n, key).sort({column: key, ascending: false}); }
  finally { if (added) sheet.deleteColumn(key); else sheet.getRange(1, key, sheet.getMaxRows(), 1).clear(); }
}

/** One setValues call per batch instead of one appendRow per email. */
function cwcWriteRows_(sheet, rows) {
  if (!rows.length) return;
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, CWC.headers.length)
    .setValues(rows.map(r => r.map(cwcSafe_)));
}

/**
 * STRIVEN TASK VERIFICATION — READ ONLY
 * Run contractorWeeklyCheck first, then contractorAuditStrivenCandidates
 * (menu "Contractor check > 2"). For every job email it answers:
 *   1. Was a Striven task already created for this job?  (by SO number from the
 *      email or the matched calendar event, by the number at the start of the
 *      calendar title, and by street address)
 *   2. Was that task updated after the contractor's email?  (status, last-updated
 *      and completed dates compared with the email date)
 * Credentials: Script properties CLIENT_ID + CLIENT_SECRET. Token is cached in
 * CacheService. Nothing is created or changed in Striven. Safe to re-run.
 * If the verdict column says field names were not recognised, run
 * cwcStrivenProbe once and send the execution log (it logs field NAMES only).
 */
const CWC_AUDIT_HEADERS = ['Striven task IDs','Striven task titles','Striven status / type','Striven dates','Task created?','Task updated after email?','Striven verdict','Striven attachments'];
const CWC_VERDICT = 6;   // index of 'Striven verdict' within CWC_AUDIT_HEADERS

function contractorAuditStrivenCandidates() {
  cwcAcquire_();
  try {
    const sh = cwcFindTracker_(SpreadsheetApp.getActiveSpreadsheet());
    const n = sh.getLastRow() - 1;
    if (n <= 0) return;
    const H = CWC_AUDIT_HEADERS, width = sh.getLastColumn();
    const existing = sh.getRange(1, 1, 1, width).getValues()[0];
    let start = existing.indexOf(H[0]) + 1;
    if (!start) { start = width + 1; sh.getRange(1, start, 1, H.length).setValues([H]).setFontWeight('bold'); }
    else {
      const cur = existing.slice(start - 1, start - 1 + H.length);
      if (cur.some((v, j) => v && v !== H[j])) throw new Error('Striven columns differ from expected layout.');
      sh.getRange(1, start, 1, H.length).setValues([H]).setFontWeight('bold');   // adds new columns to older tabs
    }

    const rows = sh.getRange(2, 1, n, 15).getDisplayValues();
    const prev = sh.getRange(2, start, n, H.length).getDisplayValues();
    const out = prev.map(r => r.slice());
    const ctx = {auth: {token: null}, search: Object.create(null), task: Object.create(null)};
    const deadline = Date.now() + 240000;
    let stoppedAt = -1;
    for (let i = 0; i < rows.length; i++) {
      const done = String(prev[i][CWC_VERDICT] || '');
      if (/^(OK|SKIPPED)/.test(done)) continue;   // final; ACTION/NOT FOUND/REVIEW rows are re-checked each run
      if (cwcOnly_ && cwcOnly_.indexOf(rows[i][0]) < 0) continue;
      if (Date.now() > deadline) { stoppedAt = i; break; }
      const r = rows[i];
      if (!r[4]) { out[i] = cwcAuditRow_([], '', '', 'SKIPPED: summary row'); continue; }
      if (/^EXCLUDE/.test(r[13])) { out[i] = cwcAuditRow_([], '', '', 'SKIPPED: receipt/statement'); continue; }
      // Rows with no address yet: read it again (the address rule may have improved since the
      // email was added). A found address is written to the row.
      if (!r[10]) {
        const again = cwcAddresses_(r[2] + '\n' + r[8]);
        if (again.length) { r[10] = again.join('\n'); sh.getRange(i + 2, 11).setValue(cwcSafe_(r[10])); }
      }
      // Rows with no calendar match yet: look again (the event may have been added, or the
      // match rule improved since the email was read). Found matches are written to the row.
      if (!r[11]) try { cwcRefreshCalendarMatch_(sh, i, r, ctx); } catch (e) { Logger.log('Calendar re-match row ' + (i + 2) + ': ' + (e && e.message || e)); }
      try { out[i] = cwcVerifyRow_(r, ctx); }
      catch (e) { out[i] = cwcAuditRow_([], '', '', 'ERROR: ' + String(e && e.message || e)); }
    }
    if (stoppedAt >= 0) out[stoppedAt][CWC_VERDICT] = 'INCOMPLETE: run again to continue';
    sh.getRange(2, start, n, H.length).setValues(out.map(r => r.map(cwcSafe_)));
    cwcLinkTasks_(sh.getRange(2, start, n, 2));   // task ID + title columns
    sh.autoResizeColumns(start, H.length);
    cwcSortTracker_(sh);
    Logger.log('Striven verification ' + (stoppedAt >= 0 ? 'paused; run again to continue.' : 'finished.') + ' No Striven changes were made.');
  } finally { cwcRelease_(); }
}

/** Verifies one tracker row; returns the 7 audit cells. */
function cwcVerifyRow_(r, ctx) {
  const calText = r[11] || '';                                  // "Calendar candidates"
  const sos = cwcUnique_(String(r[9] || '').split(/[,\s]+/).filter(x => /^\d{4,8}$/.test(x))
    .concat(cwcOrders_(calText)));
  const addresses = cwcUnique_(String(r[10] || '').split('\n').map(s => s.trim()).filter(Boolean));
  // Number at the start of a calendar title ("12345 Street - SO123456 - ...") may be a task/job number.
  const leadIds = cwcUnique_(calText.split('\n').map(l => (l.match(/^\s*(\d{4,7})\b/) || [])[1]));
  const emailDate = r[1] ? Utilities.parseDate(r[1], CWC.timezone, 'yyyy-MM-dd h:mm a') : null;
  if (!sos.length && !addresses.length && !leadIds.length) return cwcAuditRow_([], '', '', 'REVIEW: no SO number, address or calendar match to search with');

  // Collect candidate task IDs from title searches and direct ID lookups.
  const found = Object.create(null);
  const shortAddr = addresses.map(a => a.replace(/\s+(road|rd|street|st|drive|dr|lane|ln|avenue|ave|grove|court|ct|crescent|cres|boulevard|blvd|line|trail|trl|way|place|pl|circle|cir|parkway|pkwy|terrace|terr|gate|heights|hts)\.?$/i, ''));
  // Customer name from the calendar title ("3 Pogson - Tyler DeNobrega"): searched too; the
  // tasks it finds are kept below only if they carry this job's SO number or address.
  const calNames = cwcUnique_(calText.split('\n').map(l => l.split(' | ')[0]).join(' - ').split(/\s+-\s+/)
    .map(x => x.trim()).filter(x => x.length >= 5 && !/\d/.test(x) && /^[A-Za-z]/.test(x)));
  for (const term of cwcUnique_(sos.concat(shortAddr, calNames.slice(0, 3)))) {
    for (const t of cwcStrivenSearch_(term, ctx)) found[t.id] = t;
  }
  for (const id of leadIds) {
    if (found[id]) continue;
    const t = cwcStrivenTask_(id, ctx);
    if (t) found[id] = {id: id, title: cwcTitle_(t)};
  }
  // Keep only tasks that really belong to this job (SO number or address in the task).
  const keys = sos.map(s => s).concat(addresses.map(cwcNormalize_), shortAddr.map(cwcNormalize_));
  const tasks = [];
  for (const id of Object.keys(found).slice(0, 8)) {
    const detail = cwcStrivenTask_(id, ctx) || {};
    const blob = cwcNormalize_(found[id].title + ' ' + JSON.stringify(detail));
    const rel = keys.some(k => k && (' ' + blob + ' ').indexOf(' ' + cwcNormalize_(k) + ' ') >= 0 || (/^\d+$/.test(k) && blob.indexOf(k) >= 0));
    if (rel) { const t = cwcTaskSummary_(id, found[id].title, detail); t.detail = detail; tasks.push(t); }
  }
  // Nothing by SO number / address in task titles: the job's tasks may carry the Sales
  // Order only in their Sales Order field, under a title like "Sharon Gun Club". Look up
  // the Sales Order's customer, search tasks by that name (and by the customer name at the
  // start of the calendar title) and keep only tasks whose Sales Order IS this SO number.
  let soInfo = null;
  if (!tasks.length && sos.length) {
    soInfo = cwcJobTasksBySalesOrder_(sos, calText, ctx);
    soInfo.tasks.forEach(t => tasks.push(t));
  }
  // Each contractor's work belongs on a specific task type (Steve: Custom Work,
  // Jamie: Wood Installation). Other tasks for the job (e.g. the install) are shown
  // for reference but do not count.
  const contractor = CWC.contractors.filter(c => c.name === r[0])[0] || {};
  const exType = contractor.exampleTaskId ? String(cwcPick_(cwcStrivenTask_(String(contractor.exampleTaskId), ctx) || {}, ['Type']) || '') : '';
  const typeOk = t => !contractor.taskTypeMatch || (exType && t.type === exType) || contractor.taskTypeMatch.test(t.type);
  if (contractor.taskTypeMatch && tasks.length && !tasks.some(typeOk)) {
    // The required task may not carry the SO/address in its title: also search by the
    // customer's name and keep same-customer tasks of the required type.
    const custIds = cwcUnique_(tasks.map(t => String(cwcPick_(t.detail, ['Customer.Id']) || '')));
    const custNames = cwcUnique_(tasks.map(t => String(cwcPick_(t.detail, ['Customer.Name']) || '')));
    for (const name of custNames) {
      for (const hit of cwcStrivenSearch_(name, ctx)) {
        if (tasks.some(t => t.id === hit.id)) continue;
        const d = cwcStrivenTask_(hit.id, ctx) || {};
        const t = cwcTaskSummary_(hit.id, hit.title, d); t.detail = d;
        if (custIds.indexOf(String(cwcPick_(d, ['Customer.Id']) || '')) >= 0 && typeOk(t)) tasks.push(t);
      }
    }
  }
  // A canceled task of the right type does not count when the job has a live one
  // (e.g. 19976 Canceled next to 19975 Done); it is listed with the other tasks instead.
  const live = tasks.filter(t => typeOk(t) && !/cancel/i.test(t.status));
  const typeOkLive = t => typeOk(t) && (!live.length || !/cancel/i.test(t.status));
  const others = tasks.filter(t => !typeOkLive(t));
  const req = tasks.filter(typeOkLive);
  const otherNote = others.length ? ' (Other tasks for this job: ' + others.map(t => t.id + ' ' + t.type + ' / ' + t.status).join('; ') + ')' : '';
  const label = contractor.taskType || 'job';
  if (!req.length) {
    return cwcAuditRow_(others, 'NO ' + label + ' task', 'n/a',
      (tasks.length ? 'ACTION: create a ' + label + ' task' : 'NOT FOUND: no Striven task matches') +
      ' for SO ' + (sos.join(', ') || '-') + ' / ' + (addresses.join(', ') || '-') + '.' + otherNote + (soInfo && !tasks.length ? ' ' + soInfo.note : ''));
  }
  tasks.length = 0; req.forEach(t => tasks.push(t));
  // Attachments on the task, compared with the files in the contractor's email.
  const after = d => d && emailDate && d.getTime() >= emailDate.getTime() - 60000;
  const emailFiles = String(r[8] || '').split('\n').map(x => x.trim()).filter(Boolean);
  for (const t of tasks.slice(0, 3)) t.att = cwcCompareAttachments_(cwcStrivenAttachments_(t.id, t.detail, ctx), emailFiles, after);

  // Was each task updated after the email? (new attachments count as an update)
  const verdicts = tasks.map(t => {
    if (!t.recognised) return 'UNKNOWN (field names not recognised; run cwcStrivenProbe)';
    if (t.att && t.att.newer) t.updated = t.updated && after(t.updated) ? t.updated : t.att.newestDate;
    if (t.isDone && (after(t.completed) || after(t.updated))) return 'YES: completed after email';
    if (t.isDone) return 'NO: already "' + t.status + '" since ' + (t.updated ? cwcFormat_(t.updated) : '?') + ', not touched after the email';
    if (after(t.updated)) return 'YES: edited after email, but status is "' + t.status + '"';
    return 'NO: status "' + t.status + '", not updated since email';
  });
  let verdict;
  if (tasks.length > 1) verdict = 'REVIEW: ' + tasks.length + ' ' + label + ' tasks match this job; confirm the right one.';
  else if (tasks[0].att && tasks[0].att.known && tasks[0].isDone && tasks[0].att.allPresent)
    verdict = 'OK: task is "' + tasks[0].status + '" and all ' + emailFiles.length + ' email files are on it.';
  else if (tasks[0].att && tasks[0].att.known && tasks[0].isDone)
    verdict = 'ACTION: task is "' + tasks[0].status + '" but ' + tasks[0].att.missing.length + ' of ' + emailFiles.length + ' email files are not on it: ' + tasks[0].att.missing.join(', ');
  else if (tasks[0].att && tasks[0].att.known && tasks[0].att.allPresent)
    verdict = 'ACTION: files are attached but task is still "' + tasks[0].status + '". Mark it complete.';
  else if (/^YES: completed/.test(verdicts[0])) verdict = 'CHECK: task completed after the email; attachments could not be read (run cwcStrivenProbe).';
  else if (tasks[0].att && !tasks[0].att.known && tasks[0].isDone) verdict = 'CHECK: task is "' + tasks[0].status + '" and not edited since the email; attachment names could not be read, so check the photos/invoice in Striven.';
  else if (/^UNKNOWN/.test(verdicts[0])) verdict = 'TASK EXISTS; update status unknown. Run cwcStrivenProbe and send the log.';
  else if (tasks[0].isDone) verdict = 'ACTION: task is already marked "' + tasks[0].status + '" but was not updated after the contractor\'s email. Add the email\'s photos/invoice to the task (or confirm they were added earlier).';
  else verdict = 'ACTION: task exists but is still "' + tasks[0].status + '". Mark it complete and add the photos/invoice.';
  return cwcAuditRow_(tasks, 'YES: ' + label + (tasks.length > 1 ? ' (' + tasks.length + ')' : ''), verdicts.join('\n'), verdict + otherNote);
}

/** Re-matches a tracker row to the contractor's calendar; fills "Calendar candidates" and dates. */
function cwcRefreshCalendarMatch_(sh, i, r, ctx) {
  const c = CWC.contractors.filter(x => x.name === r[0])[0];
  if (!c || !r[1]) return;
  const orders = String(r[9] || '').split(/[,\s]+/).filter(x => /^\d{4,8}$/.test(x));
  const addresses = String(r[10] || '').split('\n').map(x => x.trim()).filter(Boolean);
  if (!orders.length && !addresses.length) return;
  const d = Utilities.parseDate(r[1], CWC.timezone, 'yyyy-MM-dd h:mm a'), span = CWC.calendarWindowDays * 86400000;
  ctx.cal = ctx.cal || {};
  const key = c.name + '|' + Utilities.formatDate(d, CWC.timezone, 'yyyy-MM');
  const events = ctx.cal[key] || (ctx.cal[key] = cwcLoadEvents_(c.calendarId, new Date(d.getTime() - span), new Date(d.getTime() + span)).events);
  let matched = events.filter(e => cwcMatches_(e, orders, addresses)).slice(0, 10);
  // No SO or address on the event (e.g. "Robyn Goldman & Jonathan Simpson Mantel"): use the
  // event whose title has the full name of a Striven customer at the email's address, when
  // exactly one event in the window does.
  if (!matched.length && addresses.length === 1) {
    const words = t => cwcNormalize_(t).split(' ').filter(Boolean);
    const names = cwcCustomerNamesAt_(addresses[0]).map(words).filter(w => w.length > 1);
    const byName = names.length ? events.filter(e => { const t = ' ' + words(e.title).join(' ') + ' ';
      return names.some(w => w.every(x => t.indexOf(' ' + x + ' ') >= 0)); }) : [];
    if (byName.length === 1) matched = byName;
  }
  if (!matched.length) return;
  r[11] = matched.map(e => e.title + ' | ' + e.loc).join('\n');
  r[12] = matched.map(e => e.when).join('\n');
  sh.getRange(i + 2, 12, 1, 2).setValues([[cwcSafe_(r[11]), cwcSafe_(r[12])]]);
}

/**
 * For a job with NO Striven task at all: finds its Striven customer, location and Sales Order
 * from the Task Mapping source tabs in this spreadsheet (Source Orders / Source Locations /
 * Source Customers, refreshed by Task Mapping V3). Read-only. Never guesses:
 *   1. the SO number (email, calendar) -> exactly one Sales Order with that number;
 *   2. else the street address -> exactly one customer location with that street number and
 *      name (city must appear in the email or calendar text when several match), and that
 *      customer's Sales Order at that location when there is exactly one.
 * Returns {ok, customerId, customerName, locationId, address, orderId, orderNumber, how, soNote}
 * or {ok: false, reason}.
 */
let cwcSourceTabs_ = null;
function cwcLoadSourceTabs_() {
  if (!cwcSourceTabs_) {
    const book = SpreadsheetApp.getActiveSpreadsheet();
    const read = name => {
      const sh = book.getSheetByName(name);
      if (!sh || sh.getLastRow() < 2) return [];
      const v = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getDisplayValues();
      const h = v[0].map(x => String(x).trim());
      return v.slice(1).map(row => { const o = {}; h.forEach((k, j) => o[k] = String(row[j] || '').trim()); return o; });
    };
    cwcSourceTabs_ = {orders: read('Source Orders'), locations: read('Source Locations'), customers: read('Source Customers')};
  }
  return cwcSourceTabs_;
}

/** Names of the Striven customers with a location at this street address (Source tabs). */
function cwcCustomerNamesAt_(address) {
  const T = cwcLoadSourceTabs_();
  const key = cwcNormalize_(cwcStreetNoType_(String(address || '').split(',')[0].trim()));
  if (!/^\d+ [a-z]/.test(key)) return [];
  const ids = cwcUnique_(T.locations.filter(l => cwcNormalize_(cwcStreetNoType_(String(l['Address 1'] || '').split(',')[0].trim())) === key).map(l => l['Customer ID']));
  return ids.map(id => (T.customers.filter(c => c['Customer ID'] === id)[0] || {})['Name'] || '').filter(Boolean);
}

function cwcResolveJob_(r) {
  const T = cwcLoadSourceTabs_();
  if (!T.locations.length || !T.customers.length) return {ok: false, reason: 'the Source Locations / Source Customers tabs are empty (refresh Task Mapping sources)'};
  const customerName = id => ((T.customers.filter(c => c['Customer ID'] === id)[0] || {})['Name'] || '');
  const locById = id => T.locations.filter(l => l['Location ID'] === id)[0];
  const shortAddr = l => String(l['Address 1'] || '').split(',').slice(0, 2).map(x => x.trim()).filter(Boolean).join(', ');
  const salesOrders = T.orders.filter(o => !o['Order Type'] || /sales/i.test(o['Order Type']));
  // 1. By SO number.
  const sos = cwcUnique_(String(r[9] || '').split(/[,\s]+/).filter(x => /^\d{4,8}$/.test(x)).concat(cwcOrders_(String(r[11] || ''))));
  const addr = String(r[10] || '').split('\n').map(x => x.trim()).filter(Boolean);
  const streetKey = a => cwcNormalize_(cwcStreetNoType_(String(a || '').split(',')[0].trim()));
  for (const so of sos) {
    const hits = salesOrders.filter(o => o['Order Number'] === so);
    if (hits.length !== 1 || !hits[0]['Customer ID']) continue;
    const o = hits[0], cust = o['Customer ID'];
    // The order's own location must be one of the customer's locations (Striven refuses a task
    // whose location belongs to someone else, e.g. a ship-to). Otherwise use the customer's
    // location at the email's address, or the customer's only location.
    let loc = locById(o['Location ID']);
    let how = 'Sales Order ' + so;
    if (!loc || loc['Customer ID'] !== cust) {
      const mine = T.locations.filter(l => l['Customer ID'] === cust);
      const atAddr = addr.length ? mine.filter(l => streetKey(l['Address 1']) === streetKey(addr[0])) : [];
      loc = atAddr.length === 1 ? atAddr[0] : (mine.length === 1 ? mine[0] : null);
      if (!loc) return {ok: false, reason: 'Sales Order ' + so + ' (' + customerName(cust) + ') has location #' + o['Location ID'] + ', which is not one of the customer\'s ' + mine.length + ' locations, and none of them is at ' + (addr[0] || 'the email address')};
      how += ', customer location at ' + shortAddr(loc);
    }
    return {ok: true, customerId: cust, customerName: customerName(cust), locationId: loc['Location ID'],
      address: shortAddr(loc), orderId: o['Order ID'], orderNumber: so, how: how};
  }
  // 2. By street address.
  if (addr.length !== 1) return {ok: false, reason: addr.length ? 'the email names ' + addr.length + ' addresses' : 'the email has no SO number or address'};
  const key = cwcNormalize_(cwcStreetNoType_(addr[0]));
  if (!/^\d+ [a-z]/.test(key)) return {ok: false, reason: 'address "' + addr[0] + '" is not a street address'};
  let cands = T.locations.filter(l => cwcNormalize_(cwcStreetNoType_(String(l['Address 1'] || '').split(',')[0].trim())) === key);
  if (cands.length > 1) {
    const text = ' ' + cwcNormalize_([r[2], r[8], r[11]].join(' ')) + ' ';
    const inCity = cands.filter(l => { const city = cwcNormalize_(l['City'] || String(l['Address 1'] || '').split(',')[1] || ''); return city && text.indexOf(' ' + city + ' ') >= 0; });
    if (inCity.length) cands = inCity;
  }
  // Several customers at one address (e.g. two spouses with separate accounts): keep the one
  // whose Sales Order is at that location, when exactly one has one.
  if (cands.length > 1) {
    const withOrder = cands.filter(l => salesOrders.some(o => o['Customer ID'] === l['Customer ID'] && (!o['Location ID'] || o['Location ID'] === l['Location ID'])));
    if (withOrder.length === 1) cands = withOrder;
  }
  // Still several: keep the customer whose full name (every word) is in the calendar event title
  // (e.g. "Robyn Goldman & Jonathan Simpson Mantel" -> Jonathan Simpson, not Karen Goldman).
  if (cwcUnique_(cands.map(l => l['Customer ID'])).length > 1) {
    const words = t => cwcNormalize_(t).split(' ').filter(Boolean);
    const evTitle = ' ' + words(String(r[11] || '').split('\n').map(l => l.split(' | ')[0]).join(' ')).join(' ') + ' ';
    const named = cands.filter(l => { const w = words(customerName(l['Customer ID'])); return w.length > 1 && w.every(x => evTitle.indexOf(' ' + x + ' ') >= 0); });
    if (cwcUnique_(named.map(l => l['Customer ID'])).length === 1) cands = named;
  }
  const custs = cwcUnique_(cands.map(l => l['Customer ID']));
  if (!cands.length) return {ok: false, reason: 'no Striven customer location is at ' + addr[0]};
  if (custs.length > 1 || cands.length > 1) return {ok: false, reason: cands.length + ' Striven locations match ' + addr[0] + ' (customers ' + custs.map(customerName).join(', ') + ')'};
  const loc = cands[0];
  const orders = salesOrders.filter(o => o['Customer ID'] === loc['Customer ID'] && (!o['Location ID'] || o['Location ID'] === loc['Location ID']));
  const one = orders.length === 1 ? orders[0] : null;
  return {ok: true, customerId: loc['Customer ID'], customerName: customerName(loc['Customer ID']), locationId: loc['Location ID'],
    address: shortAddr(loc), orderId: one ? one['Order ID'] : '', orderNumber: one ? one['Order Number'] : '',
    how: 'address ' + addr[0], soNote: orders.length ? orders.length + ' Sales Orders for this customer' : 'customer has no Sales Order'};
}

/**
 * Tasks linked to the job's Sales Order (by the task's Sales Order field, not its title).
 * Searches task titles by the Sales Order's customer name and by the customer name at the
 * start of the calendar title, and keeps only tasks whose Sales Order number is one of sos.
 * Read-only. Returns {tasks, note}; note says what was found in Striven for the SO.
 */
function cwcJobTasksBySalesOrder_(sos, calText, ctx) {
  const names = [], seen = [];
  for (const so of sos.slice(0, 3)) {
    const res = cwcStriven_('post', 'v1/sales-orders/search', {Number: so, PageIndex: 0, PageSize: 20}, ctx);
    if (res.code !== 200) { seen.push('SO ' + so + ': Sales Order search HTTP ' + res.code); continue; }
    const hits = (cwcList_(res.json) || []).filter(o => String(o.Number !== undefined ? o.Number : o.number).replace(/^\D*/, '') === so);
    if (!hits.length) { seen.push('SO ' + so + ' is not in Striven'); continue; }
    hits.forEach(o => { const c = o.Customer || o.customer || {}; const nm = c.Name || c.name; if (nm) names.push(String(nm)); });
    seen.push('SO ' + so + ' is in Striven (customer ' + (cwcUnique_(hits.map(o => (o.Customer || o.customer || {}).Name || (o.Customer || o.customer || {}).name)).join(', ') || '?') + ')');
  }
  String(calText || '').split('\n').forEach(l => {
    const first = l.split(' | ')[0].split(/\s+-\s+/)[0].trim();
    if (first.length >= 4 && !/\d{4,}/.test(first)) names.push(first);
  });
  const out = [];
  for (const name of cwcUnique_(names).slice(0, 3)) {
    for (const hit of cwcStrivenSearch_(name, ctx).slice(0, 30)) {
      if (out.some(t => t.id === hit.id)) continue;
      const d = cwcStrivenTask_(hit.id, ctx) || {};
      if (sos.indexOf(cwcSoOf_(d).number) < 0) continue;     // must be THIS job's Sales Order
      const t = cwcTaskSummary_(hit.id, hit.title, d); t.detail = d; out.push(t);
    }
  }
  return {tasks: out, note: seen.join('; ') + (seen.length ? '; ' : '') + 'no task has this Sales Order' +
    (names.length ? ' (searched task titles for ' + cwcUnique_(names).slice(0, 3).join(', ') + ')' : '') +
    '. Nothing to copy from: create the first task for this job in Striven, then run Verify.'};
}

function cwcAuditRow_(tasks, created, updated, verdict) {
  return [tasks.map(t => t.id).join('\n'), tasks.map(t => t.title).join('\n'),
    tasks.map(t => [t.status, t.type].filter(Boolean).join(' / ')).join('\n'),
    tasks.map(t => ['updated ' + (t.updated ? cwcFormat_(t.updated) : '?'), t.completed ? 'completed ' + cwcFormat_(t.completed) : ''].filter(Boolean).join(', ')).join('\n'),
    created, updated, verdict,
    tasks.map(t => t.att ? t.att.summary : '').filter(Boolean).join('\n')];
}

/**
 * Lists a task's attachments as [{name, date}]. Uses an attachment list inside
 * the task details if there is one, otherwise GETs the task's attachments
 * endpoint. The working endpoint is discovered once and remembered for 6 hours.
 * Returns null if Striven exposes no readable attachment list.
 */
const CWC_ATTACH_PATHS = ['v2/tasks/{id}/attachments', 'v1/tasks/{id}/attachments'];  // confirmed by cwcStrivenProbe
function cwcStrivenAttachments_(id, detail, ctx) {
  // Striven: GET v2/tasks/{id}/attachments -> data[{id, fileName, originalFileName, filePath, uploadedBy, dateCreated}]
  const toList = arr => arr.map(a => ({
    name: String(cwcPick_(a, ['OriginalFileName', 'FileName', 'Name', 'DocumentName', 'Title']) || ''),
    alt: String(cwcPick_(a, ['FileName']) || ''),
    by: String(cwcPick_(a, ['UploadedBy']) || ''),
    date: cwcDate_(cwcPick_(a, ['DateCreated', 'CreatedDate', 'DateUploaded', 'UploadedDate', 'DateAdded', 'CreatedOn', 'DateModified']))
  }));
  if (detail && typeof detail === 'object') {
    const key = Object.keys(detail).filter(k => /attach|document|file/i.test(k) && Array.isArray(detail[k]))[0];
    if (key && detail[key].length) return toList(detail[key]);
  }
  const cache = CacheService.getScriptCache();
  if (ctx.attPath === undefined) ctx.attPath = cache.get('cwcAttachPath');
  if (ctx.attPath === 'NONE') return null;
  const paths = ctx.attPath ? [ctx.attPath] : CWC_ATTACH_PATHS;
  for (const p of paths) {
    const res = cwcStriven_('get', p.replace('{id}', encodeURIComponent(id)), null, ctx);
    if (res.code === 200) {
      const list = cwcList_(res.json);
      if (Array.isArray(list)) {
        if (!ctx.attPath) { ctx.attPath = p; cache.put('cwcAttachPath', p, 21600); }
        return toList(list);
      }
    } else if (res.code !== 404 && res.code !== 405 && res.code !== 400) {
      throw new Error('Striven attachments for task ' + id + ' HTTP ' + res.code);
    }
  }
  if (!ctx.attPath) { ctx.attPath = 'NONE'; cache.put('cwcAttachPath', 'NONE', 3600); }
  return null;
}
/** Compares Striven attachments with the email's files (by file name, or uploaded after the email). */
function cwcCompareAttachments_(list, emailFiles, after) {
  if (!list) return {known: false, summary: 'Attachments not readable via API (run cwcStrivenProbe)'};
  // Don't report files as missing when we simply couldn't read the attachment names.
  if (list.length && !list.some(a => a.name || a.alt))
    return {known: false, summary: list.length + ' attachments on task, but file names not recognised (run cwcStrivenProbe)'};
  const norm = n => String(n).toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/[^a-z0-9]+/g, '');
  const names = list.map(a => norm(a.name)).concat(list.map(a => norm(a.alt)));
  const newerList = list.filter(a => after(a.date));
  const missing = emailFiles.filter(f => names.indexOf(norm(f)) < 0);
  // Striven may rename uploads; if enough files were added after the email, accept that.
  const allPresent = !missing.length || newerList.length >= emailFiles.length;
  const ext = a => ((a.name + ' ' + a.alt).match(/\.([a-z0-9]{2,5})\b/ig) || []).join(' ').toLowerCase();
  const photos = list.filter(a => /\.(jpe?g|png|heic|webp|gif)\b/.test(ext(a))).length;
  const pdfs = list.filter(a => /\.pdf\b/.test(ext(a))).length;
  const newestDate = newerList.map(a => a.date).sort((x, y) => y - x)[0] || null;
  return {known: true, allPresent: allPresent, missing: allPresent ? [] : missing, newer: newerList.length, newestDate: newestDate,
    summary: list.length + ' on task (' + photos + ' photos, ' + pdfs + ' PDFs), ' + newerList.length + ' added after email; ' +
      (allPresent ? 'all email files present' : 'missing: ' + missing.join(', ')) +
      '\nOn task: ' + list.map(a => (a.name || a.alt) + (a.date ? ' (' + Utilities.formatDate(a.date, CWC.timezone, 'yyyy-MM-dd') + (a.by ? ', ' + a.by : '') + ')' : '')).join('; ')};
}

/** Reads a value by trying several possible Striven field names ("A.B" = nested). */
function cwcPick_(o, paths) {
  for (const p of paths) {
    let v = o;
    for (const k of p.split('.')) {
      if (v == null) break;
      v = v[k] !== undefined ? v[k] : v[k.charAt(0).toLowerCase() + k.slice(1)];
    }
    if (v && typeof v === 'object' && !(v instanceof Date)) v = v.Name || v.name || v.Value || v.value || '';
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return '';
}
function cwcDate_(v) { if (!v) return null; const d = new Date(v); return isNaN(d.getTime()) ? null : d; }
function cwcTitle_(t) { return String(cwcPick_(t, ['Title', 'TaskTitle', 'Name', 'Subject']) || ''); }
function cwcTaskSummary_(id, title, t) {
  const status = String(cwcPick_(t, ['Status', 'TaskStatus', 'StatusName', 'Stage']) || '');
  const type = String(cwcPick_(t, ['TaskType', 'Type', 'TaskTypeName']) || '');
  const updated = cwcDate_(cwcPick_(t, ['LastUpdatedDate', 'DateLastUpdated', 'LastModifiedDate', 'DateModified', 'ModifiedDate', 'UpdatedDate', 'DateUpdated', 'LastUpdated']));
  const completed = cwcDate_(cwcPick_(t, ['DateCompleted', 'CompletedDate', 'CompletionDate', 'DateClosed', 'ClosedDate']));
  return {id: id, title: title || cwcTitle_(t), status: status || '?', type: type,
    updated: updated, completed: completed, recognised: !!(status || updated || completed),
    isDone: /complete|closed|done|finished|resolved/i.test(status) || !!completed};
}

/** Low-level Striven call with token renewal on 401 and one retry on 429. */
function cwcStriven_(method, path, payload, ctx) {
  if (!ctx.auth.token) ctx.auth.token = cwcStrivenToken_(false);
  const call = () => UrlFetchApp.fetch('https://api.striven.com/' + path, {
    method: method, contentType: 'application/json', muteHttpExceptions: true,
    headers: {Authorization: 'Bearer ' + ctx.auth.token},
    payload: payload ? JSON.stringify(payload) : undefined
  });
  let res = call(), code = res.getResponseCode();
  if (code === 401) { ctx.auth.token = cwcStrivenToken_(true); res = call(); code = res.getResponseCode(); }
  for (let wait = 2000; code === 429 && wait <= 16000; wait *= 2) {
    const after = Number((res.getHeaders() || {})['Retry-After'] || (res.getHeaders() || {})['retry-after'] || 0);
    Utilities.sleep(Math.min(20000, after > 0 ? after * 1000 : wait));
    res = call(); code = res.getResponseCode();
  }
  let json = null; try { json = JSON.parse(res.getContentText()); } catch (e) {}
  return {code: code, json: json};
}
/** Title search; returns [{id,title}]. */
function cwcStrivenSearch_(term, ctx) {
  if (ctx.search[term]) return ctx.search[term];
  const all = [];
  for (let page = 0; page < 5; page++) {
    const res = cwcStriven_('post', 'v2/tasks/search', {Title: term, PageIndex: page, PageSize: 100}, ctx);
    if (res.code !== 200) throw new Error('Striven task search HTTP ' + res.code + (res.code === 401 ? ' (check CLIENT_ID/CLIENT_SECRET)' : ''));
    const data = cwcList_(res.json);
    if (!Array.isArray(data)) throw new Error('Unexpected Striven search response (keys: ' + Object.keys(res.json || {}).join(', ') + '); run cwcStrivenProbe.');
    for (const t of data) {
      const id = t.Id !== undefined ? t.Id : t.id;
      if (id != null) all.push({id: String(id), title: cwcTitle_(t)});
    }
    const total = res.json.TotalCount !== undefined ? res.json.TotalCount : res.json.totalCount;
    if (data.length < 100 || (total != null && (page + 1) * 100 >= Number(total))) break;
  }
  return (ctx.search[term] = all);
}
/** Finds the result list whatever Striven calls it (Data, Records, Items, Results...). */
function cwcList_(json) {
  if (Array.isArray(json)) return json;
  if (!json || typeof json !== 'object') return null;
  // Striven sends {"totalCount":0,"data":null} when nothing matches.
  for (const k of ['Data', 'data']) if (k in json && json[k] == null) return [];
  for (const k of ['Data', 'data', 'Records', 'records', 'Items', 'items', 'Results', 'results', 'Tasks', 'tasks']) {
    if (Array.isArray(json[k])) return json[k];
    if (json[k] && typeof json[k] === 'object') { const inner = cwcList_(json[k]); if (inner) return inner; }
  }
  const firstArray = Object.keys(json).map(k => json[k]).filter(Array.isArray)[0];
  return firstArray || null;
}
/** Task detail by ID (v2, falling back to v1); null if not found. */
function cwcStrivenTask_(id, ctx) {
  if (id in ctx.task) return ctx.task[id];
  let t = null;
  for (const path of ['v2/tasks/' + id, 'v1/tasks/' + id]) {
    const res = cwcStriven_('get', path, null, ctx);
    if (res.code === 200 && res.json && typeof res.json === 'object') { t = res.json.Data || res.json.data || res.json; break; }
    if (res.code !== 404 && res.code !== 400 && res.code !== 405) throw new Error('Striven task ' + id + ' HTTP ' + res.code);
  }
  return (ctx.task[id] = t);
}

/**
 * Diagnostic: logs the STRUCTURE (field names and types, no values) of a Striven
 * task search result and one task's details, so field mapping can be confirmed.
 * Status/type names and dates are logged because they are not customer data.
 */
function cwcStrivenProbe() {
  // 1. Endpoints Striven documents for attachments/documents/files (from its public help page).
  try {
    const html = UrlFetchApp.fetch('https://api.striven.com/Help', {muteHttpExceptions: true}).getContentText();
    const eps = cwcUnique_((html.match(/(GET|POST|PUT|DELETE)\s+v\d\/[^<\s"]+/g) || []).filter(e => /attach|document|file/i.test(e)));
    Logger.log('Documented attachment endpoints: ' + (eps.join(' | ') || '(none found on help page)'));
  } catch (e) { Logger.log('Help page not readable: ' + e); }
  CacheService.getScriptCache().remove('cwcAttachPath');
  const ctx = {auth: {token: null}, search: Object.create(null), task: Object.create(null)};
  const shape = (o, depth) => {
    if (Array.isArray(o)) return o.length ? [shape(o[0], depth)] : [];
    if (o && typeof o === 'object') {
      if (depth <= 0) return '{…}';
      const r = {}; Object.keys(o).forEach(k => r[k] = shape(o[k], depth - 1)); return r;
    }
    return o === null ? 'null' : typeof o;
  };
  const term = '585675';
  const s = cwcStriven_('post', 'v2/tasks/search', {Title: term, PageIndex: 0, PageSize: 5}, ctx);
  Logger.log('SEARCH "' + term + '" HTTP ' + s.code + ' shape: ' + JSON.stringify(shape(s.json, 4)));
  const data = cwcList_(s.json) || [];
  const ids = data.map(t => String(t.Id !== undefined ? t.Id : t.id)).concat(['62746']);
  for (const id of ids.slice(0, 2)) {
    for (const path of ['v2/tasks/' + id, 'v1/tasks/' + id]) {
      const d = cwcStriven_('get', path, null, ctx);
      Logger.log('GET ' + path + ' HTTP ' + d.code + ' shape: ' + JSON.stringify(shape(d.json, 3)));
      if (d.code === 200 && d.json) {
        const t = d.json.Data || d.json.data || d.json, sum = cwcTaskSummary_(id, '', t);
        Logger.log('Parsed: status=' + sum.status + ' type=' + sum.type + ' updated=' + sum.updated + ' completed=' + sum.completed + ' recognised=' + sum.recognised);
        for (const ap of CWC_ATTACH_PATHS) {
          const a = cwcStriven_('get', ap.replace('{id}', id), null, ctx);
          Logger.log('GET ' + ap.replace('{id}', id) + ' HTTP ' + a.code + ' shape: ' + JSON.stringify(shape(a.json, 3)));
        }
      }
    }
  }
}

/** Turns each task ID and title (one per line) into a link to that task in Striven. */
function cwcLinkTasks_(range) {
  if (!CWC.strivenTaskUrl) return;
  const rich = range.getDisplayValues().map(row => {
    const ids = row[0].split('\n').map(x => x.trim());
    return [cwcLinkLines_(row[0], ids), cwcLinkLines_(row[1], ids)];
  });
  range.setRichTextValues(rich);
}
function cwcLinkLines_(text, ids) {
  const b = SpreadsheetApp.newRichTextValue().setText(text);
  let pos = 0;
  text.split('\n').forEach((line, i) => {
    if (line && /^\d+$/.test(ids[i] || '')) b.setLinkUrl(pos, pos + line.length, CWC.strivenTaskUrl.replace('{id}', ids[i]));
    pos += line.length + 1;
  });
  return b.build();
}

function cwcFindTracker_(book) {
  const isTracker = s => s.getLastColumn() >= 15 && s.getRange(1, 1).getValue() === 'Contractor' && s.getRange(1, 10).getValue() === 'SO numbers found';
  const main = book.getSheetByName(CWC.sheetName);
  if (main && isTracker(main)) return main;
  const active = book.getActiveSheet();
  if (active && isTracker(active)) return active;
  // Older versions made timestamped tabs; fall back to the newest one.
  const trackers = book.getSheets().filter(s => /^Contractors \d{4}-\d{2}-\d{2} \d{6}/.test(s.getName()) && isTracker(s))
    .sort((a, b) => a.getName() < b.getName() ? 1 : -1);
  if (!trackers.length) throw new Error('No tracker tab found. Run contractorWeeklyCheck first.');
  return trackers[0];
}

/** Returns a Striven bearer token, renewing it from client credentials when configured. */
function cwcStrivenToken_(forceRefresh) {
  const props = PropertiesService.getScriptProperties();
  const first = names => names.map(n => props.getProperty(n)).filter(Boolean)[0] || '';
  const id = first(['CWC_STRIVEN_CLIENT_ID', 'STRIVEN_CLIENT_ID', 'CLIENT_ID']);
  const secret = first(['CWC_STRIVEN_CLIENT_SECRET', 'STRIVEN_CLIENT_SECRET', 'CLIENT_SECRET']);
  if (!id || !secret) {
    const manual = first(['CWC_STRIVEN_TOKEN']);
    if (!manual) throw new Error('Set script properties CLIENT_ID and CLIENT_SECRET (Striven API credentials).');
    return manual;
  }
  const cache = CacheService.getScriptCache();
  if (!forceRefresh) { const cached = cache.get('cwcStrivenToken'); if (cached) return cached; }
  const res = UrlFetchApp.fetch('https://api.striven.com/accesstoken', {
    method: 'post', muteHttpExceptions: true,
    headers: {Authorization: 'Basic ' + Utilities.base64Encode(id + ':' + secret)},
    payload: {grant_type: 'client_credentials', ClientId: id}
  });
  if (res.getResponseCode() !== 200) throw new Error('Striven token request HTTP ' + res.getResponseCode() + '; check client ID/secret.');
  let body; try { body = JSON.parse(res.getContentText()); } catch (e) { throw new Error('Invalid Striven token response.'); }
  const token = body.access_token || body.AccessToken;
  if (!token) throw new Error('Striven token response had no access_token.');
  const ttl = Math.min(21600, Math.max(60, Number(body.expires_in || 3600) - 300));
  cache.put('cwcStrivenToken', token, ttl);
  return token;
}

/**
 * CREATE MISSING CONTRACTOR TASKS — the only part of this script that writes to Striven.
 * Run from the menu after "Verify Striven tasks". For each tracker row whose verdict is
 * "ACTION: create a <type> task", it re-checks Striven, then shows every task it would
 * create and writes nothing unless you click YES. Each new task copies customer,
 * location, Sales Order, division and priority from the job's existing task (e.g. the
 * Install task), uses the same title, is assigned to the contractor as subcontractor,
 * and is read back afterwards to confirm what Striven stored. Questionnaire fields are
 * left blank. Photos/invoice are not uploaded; the verify step lists them as missing.
 */
function contractorCreateMissingTasks() {
  cwcAcquire_();
  try {
    const sh = cwcFindTracker_(SpreadsheetApp.getActiveSpreadsheet());
    const n = sh.getLastRow() - 1;
    if (n <= 0) return;
    const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const start = head.indexOf(CWC_AUDIT_HEADERS[0]) + 1;
    if (!start) throw new Error('Run "Verify Striven tasks" first.');
    const rows = sh.getRange(2, 1, n, 15).getDisplayValues();
    const audit = sh.getRange(2, start, n, CWC_AUDIT_HEADERS.length).getDisplayValues();
    const ctx = {auth: {token: null}, search: Object.create(null), task: Object.create(null), v1: Object.create(null)};

    // 1. Build a plan, re-checking Striven so nothing is created twice.
    const plan = [], skipped = [], planned = {};   // planned: job -> email that already gets its task in this run
    const skip = (i, text) => { skipped.push(rows[i][2] + ': ' + text); cwcRunNotes_[rows[i][4]] = text; };
    for (let i = 0; i < n; i++) {
      // Rows needing a task, plus rows where an earlier create attempt failed (re-checked below).
      // NOT FOUND rows too: the job has no Striven task at all, so the task is built from the
      // Striven customer / location / Sales Order found by SO number or address (cwcResolveJob_).
      if (!/^(ACTION: create a |ERROR creating task|NOT FOUND)/.test(audit[i][CWC_VERDICT])) continue;
      if (cwcOnly_ && cwcOnly_.indexOf(rows[i][0]) < 0) continue;
      if (!cwcIsCompletionEmail_(rows[i])) { skip(i, 'not a job-completion email (no "completed" / invoice); left for review'); continue; }
      const r = rows[i];
      const contractor = CWC.contractors.filter(c => c.name === r[0])[0];
      if (!contractor || !contractor.taskType) { skip(i, 'no task type configured'); continue; }
      const fresh = cwcVerifyRow_(r, ctx);
      const scratch = /^NOT FOUND/.test(fresh[CWC_VERDICT]);
      if (!scratch && !/^ACTION: create a /.test(fresh[CWC_VERDICT])) { skip(i, fresh[CWC_VERDICT]); continue; }
      let templateId = '', job = null;
      if (scratch) {
        job = cwcResolveJob_(r);
        if (!job.ok) { skip(i, 'no Striven task for this job, and ' + job.reason + '; create the task in Striven'); continue; }
      } else {
        templateId = String(audit[i][0] || fresh[0]).split('\n')[0].trim();
        if (!/^\d+$/.test(templateId)) { skip(i, 'no existing task for this job to copy from'); continue; }
      }
      try {
        const ids = cwcCreateIds_(contractor, ctx);
        const tpl = scratch ? null : cwcStrivenV1Task_(templateId, ctx);
        if (!scratch && !tpl) throw new Error('could not read task ' + templateId);
        // Start/end: 9 AM on the calendar event's first day to 5 PM on its last day
        // (the email's day when the job has no calendar event).
        const span = cwcJobDays_(r);
        const startDate = span.start, endDate = span.end;
        const email = cwcEmailDetails_(r);
        // Requested By: the calendar event's creator; with no event, the requester of the
        // contractor's example task (noted in the plan).
        const requested = cwcRequestedBy_(contractor, r, ctx, ids);
        let body, api;
        if (scratch) {   // no task to copy: customer, location and Sales Order from cwcResolveJob_
          const title = [job.orderNumber ? 'SO#' + job.orderNumber : '', job.customerName, job.address].filter(Boolean).join(' - ');
          if (ids.vendorId) {
            api = 'v1';
            body = {taskName: title, taskTypeId: ids.typeId, accountId: Number(job.customerId), locationId: Number(job.locationId),
              orderId: job.orderId ? Number(job.orderId) : null, priorityId: ids.priorityId || null,
              useSubcontractor: true, assignedVendorId: ids.vendorId,
              desiredStartDate: startDate + 'T09:00:00', desiredEndDate: endDate + 'T17:00:00', taskDescription: email.description};
          } else {
            api = 'v2';
            body = {title: title, type: {id: ids.typeId}, customer: {id: Number(job.customerId)}, location: {id: Number(job.locationId)},
              requestedBy: {id: requested.id, type: 'employee'}, salesOrder: job.orderId ? {id: Number(job.orderId)} : null,
              priority: ids.priorityId ? {id: ids.priorityId} : null, useSubContractor: false,
              assignments: ids.assignments.map(a => ({id: a.id, type: a.type})),
              startDateTime: startDate + 'T09:00:00', dueDateTime: endDate + 'T17:00:00', description: email.description};
          }
        } else if (ids.vendorId) {   // subcontractor vendor: v1 field names (as returned by GET v1/tasks/{id})
          api = 'v1';
          body = {
            taskName: tpl.taskName, taskTypeId: ids.typeId, accountId: tpl.accountId, locationId: tpl.locationId,
            orderId: tpl.orderId || null, divisionId: tpl.divisionId || null, priorityId: tpl.priorityId || null,
            useSubcontractor: true, assignedVendorId: ids.vendorId,
            desiredStartDate: startDate + 'T09:00:00', desiredEndDate: endDate + 'T17:00:00', taskDescription: email.description
          };
        } else {              // regular assignee: v2 field names (as returned by GET v2/tasks/{id})
          api = 'v2';
          const t2 = cwcStrivenTask_(templateId, ctx) || {};
          const ref = o => (o && o.id) ? {id: o.id} : null;
          body = {
            title: cwcContractorTitle_(t2, tpl, r), type: {id: ids.typeId}, customer: ref(t2.customer), location: ref(t2.location),
            requestedBy: {id: requested.id, type: 'employee'},
            salesOrder: ref(t2.salesOrder), priority: ids.priorityId ? {id: ids.priorityId} : ref(t2.priority), useSubContractor: false,
            assignments: ids.assignments.map(a => ({id: a.id, type: a.type})),
            startDateTime: startDate + 'T09:00:00', dueDateTime: endDate + 'T17:00:00', description: email.description
          };
        }   // status is set to Done only at the end, after details and files
        // The template task may have no Sales Order (Done then fails with "Sales Order is
        // required"): link the SO number from the title / email / calendar instead.
        let soNote = '';
        const hasSo = api === 'v1' ? body.orderId : body.salesOrder;
        if (scratch) soNote = 'customer, location' + (job.orderId ? ' and Sales Order ' + job.orderNumber : ' (no single Sales Order found: ' + job.soNote + ')') + ' found by ' + job.how;
        else if (!hasSo) {
          const num = cwcOrders_(String(body.taskName || body.title || ''))[0] || String(r[9] || '').split(/[,\s]+/).filter(x => /^\d{4,8}$/.test(x))[0] || cwcOrders_(String(r[11] || ''))[0];
          const custId = api === 'v1' ? body.accountId : (body.customer && body.customer.id);
          try {
            const soId = cwcFindSalesOrder_(num, custId, ctx);
            if (api === 'v1') body.orderId = soId; else body.salesOrder = {id: soId};
            soNote = 'Sales Order ' + num + ' (#' + soId + ') found by number, as task ' + templateId + ' has none';
          } catch (e) { soNote = 'NO Sales Order: task ' + templateId + ' has none and ' + e.message + ' (Done may be refused)'; }
        } else soNote = 'Sales Order copied from task ' + templateId;
        // Two emails about one job (e.g. an invoice and its revision) get ONE task. The tracker is
        // newest first, so the newest email's files are used.
        const refId = o => (o && o.id) || '';
        const jobKey = [contractor.name, body.accountId || refId(body.customer),
          body.orderId || refId(body.salesOrder) || 'location ' + (body.locationId || refId(body.location))].join('|');
        if (planned[jobKey]) { skip(i, 'same job as the email "' + planned[jobKey] + '", which gets the task in this run'); continue; }
        planned[jobKey] = r[2];
        plan.push({row: i, contractor: contractor, templateId: templateId, source: scratch ? 'NEW JOB TASK (no existing task to copy)' : 'customer and location copied from task ' + templateId, ids: ids, body: body, api: api, email: r[2], files: email.files, text: email.text, requested: requested, soNote: soNote,
          title: body.taskName || body.title, start: startDate + ' 9:00 AM to ' + endDate + ' 5:00 PM',
          who: ids.vendorId ? 'subcontractor ' + ids.vendorName + ' (#' + ids.vendorId + ')' : 'assigned to ' + ids.assignments.map(a => a.name + ' (' + (a.type || '') + ' #' + a.id + ')').join(', ')});
      } catch (e) { skip(i, (e && e.message || e)); }
    }
    if (!plan.length) {
      Logger.log('Nothing to create. ' + (skipped.length ? 'Skipped:\n• ' + skipped.join('\n• ') : 'No rows need a new task. Run "Verify Striven tasks" first.'));
      return {total: 0, failed: 0, skipped: skipped.length};
    }

    // 2. Ask before writing anything.
    const text = plan.map(p => '• ' + p.contractor.taskType + ' task "' + p.title + '"\n   type ' + p.ids.typeName + ' (#' + p.ids.typeId + '), ' + p.who + ', status ' + (p.ids.statusName || 'Striven default') +
      ', start ' + p.start + '\n   ' + p.source + '; ' + p.soNote +
      ', requested by ' + p.requested.name + ' (calendar event created by ' + p.requested.email + ')' +
      '\n   description: ' + (p.text ? '"' + p.text.slice(0, 200) + '"' : '(empty)') + '\n   attach ' + p.files.length + ' file(s): ' + p.files.map(f => f.getName()).join(', ') + '\n   for email: ' + p.email).join('\n\n') +
      (skipped.length ? '\n\nSkipped:\n• ' + skipped.join('\n• ') : '');
    Logger.log('Creating ' + plan.length + ' Striven task(s):\n' + text);

    // 3. Create, read back, and record the result on the tracker.
    const results = [];
    for (const p of plan) {
      let msg;
      try {
        const res = cwcStriven_('post', p.api + '/tasks', p.body, ctx);
        const newId = res.json && (typeof res.json === 'number' ? res.json : (res.json.id || res.json.Id || res.json.taskId || (res.json.data && res.json.data.id)));
        if (res.code !== 200 && res.code !== 201) throw new Error('HTTP ' + res.code + ' ' + JSON.stringify(res.json || '').slice(0, 200));
        if (!newId) throw new Error('Striven did not return the new task ID; check Striven before retrying.');
        const problems = [];
        if (p.api === 'v1') {
          const back = cwcStrivenV1Task_(String(newId), ctx, true) || {};
          if (back.taskTypeId !== p.body.taskTypeId) problems.push('type');
          if (back.accountId !== p.body.accountId) problems.push('customer');
          if (p.body.orderId && back.orderId !== p.body.orderId) problems.push('sales order');
          if (back.assignedVendorId !== p.body.assignedVendorId) problems.push('vendor');
        } else {
          delete ctx.task[String(newId)];
          const back = cwcStrivenTask_(String(newId), ctx) || {};
          const idOf = o => o && o.id;
          if (idOf(back.type) !== p.body.type.id) problems.push('type');
          if (p.body.customer && idOf(back.customer) !== p.body.customer.id) problems.push('customer');
          if (p.body.location && idOf(back.location) !== p.body.location.id) problems.push('location');
          if (p.body.salesOrder && idOf(back.salesOrder) !== p.body.salesOrder.id) problems.push('sales order');
          if (p.body.requestedBy && idOf(back.requestedBy) !== p.body.requestedBy.id) problems.push('requested by');
          const got = (back.assignments || []).map(a => a.id);
          if (p.body.assignments.some(a => got.indexOf(a.id) < 0)) problems.push('assignee');
        }
        // Description: confirm Striven stored it; otherwise write a simpler form.
        if (p.api === 'v2' && p.body.description) {
          try {
            const nowT = cwcStrivenTask_(String(newId), ctx) || {};
            const vis = h => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
            if (vis(nowT.description) !== vis(p.body.description)) {
              const w = cwcWriteDescription_(nowT, p.body.description, ctx);
              if (!w.ok) problems.push('description not stored');
            }
          } catch (e) { problems.push('description: ' + (e && e.message || e)); }
          delete ctx.task[String(newId)];
        }
        // Attach the email's photos/invoice, then confirm the status.
        const up = p.files.map(f => { try { cwcStrivenUpload_(String(newId), f, ctx); return null; } catch (e) { return f.getName() + ' (' + (e && e.message || e) + ')'; } }).filter(Boolean);
        // Mark Done last, only if the details read back correctly and every file attached.
        delete ctx.task[String(newId)];
        if (!up.length && !problems.length && p.ids.statusId) {
          const now = cwcStrivenTask_(String(newId), ctx) || {};
          if (!now.status || now.status.id !== p.ids.statusId) {
            try { cwcStrivenUpdateTask_(now, {status: {id: p.ids.statusId}}, ctx); } catch (e) { problems.push(String(e && e.message || e)); }
            delete ctx.task[String(newId)];
          }
        }
        const st = String(cwcPick_(cwcStrivenTask_(String(newId), ctx) || {}, ['Status']) || '');
        if (p.ids.statusName && st.toLowerCase() !== p.ids.statusName.toLowerCase()) problems.push('status is "' + st + '"');
        try { const left = cwcInfoFieldChanges_(cwcStrivenTask_(String(newId), ctx) || {}, ctx); if (left.length) problems.push('still empty in Striven: ' + left.map(c => c.name).join(', ')); } catch (e) {}
        msg = 'CREATED: ' + p.contractor.taskType + ' task ' + newId + ' (' + (st || '?') + '), ' + (p.files.length - up.length) + '/' + p.files.length + ' files attached' +
          (up.length ? '; NOT attached: ' + up.join(', ') : '') + (problems.length ? '; check in Striven: ' + problems.join(', ') : '; read back OK') + '. Run Verify to confirm.';
        sh.getRange(p.row + 2, start).setValue(String(newId));
      } catch (e) {
        msg = 'ERROR creating task: ' + (e && e.message || e);
      }
      sh.getRange(p.row + 2, start + CWC_VERDICT).setValue(cwcSafe_(msg));
      cwcRunNotes_[rows[p.row][4]] = msg;
      results.push(p.email + ' → ' + msg);
    }
    cwcLinkTasks_(sh.getRange(2, start, n, 2));
    Logger.log(results.join('\n'));
    return {total: results.length, failed: results.filter(x => /→ (ERROR|CREATED: .*check in Striven)/.test(x)).length, skipped: skipped.length};
  } finally { cwcRelease_(); }
}

/** v1 task details (flat ids: taskTypeId, accountId, locationId, orderId, assignedVendorId...). */
function cwcStrivenV1Task_(id, ctx, fresh) {
  if (!fresh && ctx.v1[id]) return ctx.v1[id];
  const res = cwcStriven_('get', 'v1/tasks/' + id, null, ctx);
  return (ctx.v1[id] = res.code === 200 ? res.json : null);
}

/**
 * Finds the task type ID, the contractor's vendor ID and the create-status ID by
 * reading existing Striven tasks (type, status and assigned vendor are on every task).
 * Results are cached for 6 hours. Fixed IDs in CWC.strivenIds take precedence.
 */
function cwcCreateIds_(contractor, ctx) {
  const fixed = CWC.strivenIds[contractor.taskType] || {};
  const cache = CacheService.getScriptCache(), key = 'cwcIds8_' + contractor.taskType.replace(/\W/g, '');
  const cached = cache.get(key);
  if (cached && !fixed.typeId) return JSON.parse(cached);
  const ids = {typeId: fixed.typeId || null, typeName: contractor.taskType, vendorId: fixed.vendorId || null, vendorName: '', statusId: null, statusName: ''};
  const statusRe = new RegExp('^' + CWC.createStatus + '$', 'i');
  const typeTasks = [];
  // The contractor's example task defines the type and vendor exactly.
  if (contractor.exampleTaskId && !ids.typeId) {
    const ex = String(contractor.exampleTaskId);
    const d = cwcStrivenTask_(ex, ctx) || {}, v = cwcStrivenV1Task_(ex, ctx) || {};
    if (d.type && d.type.id) { ids.typeId = d.type.id; ids.typeName = d.type.name; typeTasks.push(ex); }
    if (d.status && statusRe.test(d.status.name || '')) { ids.statusId = d.status.id; ids.statusName = d.status.name; }
    if (d.priority && d.priority.id) ids.priorityId = d.priority.id;
    if (d.requestedBy && d.requestedBy.id) ids.requestedBy = {id: d.requestedBy.id, name: d.requestedBy.name, type: d.requestedBy.type};
    if (!ids.vendorId && v.assignedVendorId) { ids.vendorId = v.assignedVendorId; ids.vendorName = v.assignedVendorName || ''; }
    // Contractor assigned as a regular assignee (not a subcontractor vendor): copy those assignments.
    const asg = (d.assignments || []).filter(a => a && a.id);
    if (!ids.vendorId && asg.length) ids.assignments = asg.map(a => ({id: a.id, name: a.name, type: a.type}));
    if (contractor.assignTo) { ids.vendorId = null; ids.assignments = [{id: contractor.assignTo.id, name: contractor.assignTo.name || '', type: contractor.assignTo.type}]; }
  }
  // Other known example tasks: used only if their type matches this contractor.
  for (const hid of (CWC.strivenHints && CWC.strivenHints.taskIds) || []) {
    const d = cwcStrivenTask_(String(hid), ctx) || {};
    const type = d.type || {};
    if (!contractor.taskTypeMatch.test(type.name || '')) continue;
    if (!ids.typeId) ids.typeId = type.id;
    if (type.id === ids.typeId) { ids.typeName = type.name; typeTasks.push(hid); }
  }
  for (let page = 0; page < 10 && (!ids.typeId || !ids.statusId || typeTasks.length < 15); page++) {
    const res = cwcStriven_('post', 'v2/tasks/search', {PageIndex: page, PageSize: 100}, ctx);
    const data = res.code === 200 ? (cwcList_(res.json) || []) : [];
    for (const t of data) {
      const type = t.type || {}, status = t.status || {};
      if (!ids.statusId && statusRe.test(status.name || '')) { ids.statusId = status.id; ids.statusName = status.name; }
      const hinted = ((CWC.strivenHints && CWC.strivenHints.typeIds) || []).indexOf(type.id) >= 0;
      if (contractor.taskTypeMatch.test(type.name || '')) {
        if (!ids.typeId || (hinted && typeTasks.length === 0)) { ids.typeId = type.id; }
        if (type.id === ids.typeId) { ids.typeName = type.name; typeTasks.push(t.id); }
      }
    }
    if (data.length < 100) break;
  }
  if (!ids.typeId) throw new Error('no existing "' + contractor.taskType + '" task found to learn its type ID; set CWC.strivenIds');
  // Vendor: the subcontractor on existing tasks of this type whose name matches the contractor.
  if (!ids.vendorId && !ids.assignments) {
    for (const id of typeTasks.slice(0, 15)) {
      const v = cwcStrivenV1Task_(String(id), ctx) || {};
      if (v.assignedVendorId && contractor.identity.test(String(v.assignedVendorName || ''))) { ids.vendorId = v.assignedVendorId; ids.vendorName = v.assignedVendorName; break; }
    }
  }
  if (!ids.vendorId && !(ids.assignments && ids.assignments.length)) throw new Error('example task ' + (contractor.exampleTaskId || '') + ' has no subcontractor vendor or assignee for ' + contractor.name + '; set CWC.strivenIds');
  if (ids.vendorId && !ids.vendorName) ids.vendorName = contractor.name;
  cache.put(key, JSON.stringify(ids), 21600);
  return ids;
}

/** Text and files from the contractor email on a tracker row (message ID is in the Email link). */
function cwcEmailDetails_(r) {
  const id = String(r[4] || '').split('/').pop();
  const msg = id ? GmailApp.getMessageById(id) : null;
  if (!msg) throw new Error('email not found in Gmail');
  let body = String(msg.getPlainBody() || '').replace(/\r/g, '');
  // Drop quoted replies/forward history so only the contractor's own text is kept.
  body = body.split(/\n(?:On .{5,200}wrote:|-{2,}\s*Original Message|From: .+\nSent: )/)[0].replace(/\n{3,}/g, '\n\n').trim();
  if (body.length > 3500) body = body.slice(0, 3500) + '…';
  const files = msg.getAttachments({includeInlineImages: true, includeAttachments: true})
    .filter(a => !(/^image\//i.test(a.getContentType()) && a.getSize() < 15000));
  // Invoice PDFs (QuickBooks) carry the job notes in their line-item descriptions.
  let invoiceLines = [];
  if (/intuit\.com|powered by quickbooks|^\s*quickbooks\s*$/im.test(body) || /invoice/i.test(msg.getSubject() || '')) {
    for (const f of files.filter(f => /\.pdf$/i.test(f.getName() || '') || f.getContentType() === 'application/pdf')) {
      const text = cwcPdfText_(f, id + ':' + f.getName());
      invoiceLines = invoiceLines.concat(cwcInvoiceLines_(text));
    }
  }
  const points = cwcDescriptionPoints_(body, msg.getSubject() || '', files.map(f => f.getName()), invoiceLines);
  const meta = {contractor: r[0], date: r[1], subject: msg.getSubject() || ''};
  return {description: cwcDescriptionHtml_(points, meta), files: files, text: points.join(' | ')};
}

/**
 * Text of a PDF: uploads it to the script owner's Drive as a temporary Google Doc
 * (Drive converts the PDF), exports plain text, then deletes the copy. Needs the
 * https://www.googleapis.com/auth/drive.file scope (only files this script creates).
 * Cached 6 h per email file. Returns '' (and logs why) on any failure, so a task is
 * never blocked by an unreadable invoice.
 */
let cwcPdfOff_ = '';   // set when Drive cannot be used, so one run does not retry every PDF
function cwcPdfText_(blob, cacheKey) {
  if (cwcPdfOff_) return '';
  const cache = CacheService.getScriptCache(), key = 'cwcPdf_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, String(cacheKey))).slice(0, 22);
  const hit = cache.get(key);
  if (hit !== null) return hit;
  let fileId = '';
  try {
    const token = ScriptApp.getOAuthToken(), boundary = 'cwc' + Date.now();
    const meta = JSON.stringify({name: 'cwc-temp-' + (blob.getName() || 'invoice'), mimeType: 'application/vnd.google-apps.document'});
    const payload = Utilities.newBlob('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + meta +
      '\r\n--' + boundary + '\r\nContent-Type: application/pdf\r\n\r\n').getBytes()
      .concat(blob.getBytes(), Utilities.newBlob('\r\n--' + boundary + '--').getBytes());
    const up = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
      method: 'post', contentType: 'multipart/related; boundary=' + boundary, payload: payload,
      headers: {Authorization: 'Bearer ' + token}, muteHttpExceptions: true});
    if (up.getResponseCode() !== 200) throw new Error('Drive upload HTTP ' + up.getResponseCode() + ' ' + up.getContentText().slice(0, 150));
    fileId = JSON.parse(up.getContentText()).id;
    const ex = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + fileId + '/export?mimeType=text%2Fplain',
      {headers: {Authorization: 'Bearer ' + token}, muteHttpExceptions: true});
    if (ex.getResponseCode() !== 200) throw new Error('Drive export HTTP ' + ex.getResponseCode());
    const text = ex.getContentText().replace(/^﻿/, '');
    cache.put(key, text.slice(0, 90000), 21600);
    return text;
  } catch (e) {
    const msg = String(e && e.message || e);
    const project = (msg.match(/project (\d+)/) || [])[1];
    let hint = '';
    if (/has not been used in project|is disabled|SERVICE_DISABLED|accessNotConfigured/i.test(msg))
      hint = 'Enable the Google Drive API for this script\'s Cloud project: https://console.cloud.google.com/apis/library/drive.googleapis.com' + (project ? '?project=' + project : '') + ' (then wait a few minutes)';
    else if (/insufficient|scope|PERMISSION_DENIED/i.test(msg))
      hint = 'Add "https://www.googleapis.com/auth/drive.file" to oauthScopes in appsscript.json, then run any function from the editor and click Allow';
    if (hint) cwcPdfOff_ = hint;
    Logger.log('Invoice PDF "' + blob.getName() + '" not read: ' + (hint || msg.slice(0, 300)) + (hint ? ' — invoice notes skipped for this run' : ''));
    return '';
  } finally {
    if (fileId) try { UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + fileId, {method: 'delete', headers: {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()}, muteHttpExceptions: true}); } catch (e) {}
  }
}

/**
 * Invoices without a QuickBooks table (Steve's SJ Finishing invoice): the "- item" lines
 * under "Description", up to the cost / tax / total lines, as one note. Lines naming the
 * customer or holding a phone number are left out.
 */
function cwcInvoiceWorkList_(t) {
  const m = t.match(/^\s*Description\b[^\n]*\n([\s\S]*?)(?=^\s*(?:Material|Labour|HST|GST|TOTAL|Subtotal|Payments?)\b)/im);
  if (!m) return [];
  const items = m[1].split('\n').map(x => x.replace(/\t/g, ' ').trim())
    .filter(x => /^[-•*]\s*\S/.test(x)).map(x => x.replace(/^[-•*]\s*/, '').replace(/[,;]\s*$/, '').replace(/\s{2,}/g, ' ').trim())
    .filter(x => x && !/^customer\b/i.test(x) && !/\+?\d[\d\s().-]{8,}\d/.test(x));
  const date = (t.match(/Service Date:\s*([^\n]+)/i) || [])[1];
  return items.length ? [(date ? date.trim().replace(/\s{2,}/g, ' ') + ': ' : '') + items.join('; ')] : [];
}

/**
 * Line-item descriptions from QuickBooks invoice text (between the "Description" column
 * header and "Subtotal"), without row numbers, dates, product name, qty, rate, amount
 * and tax code. One string per line item.
 */
function cwcInvoiceLines_(text) {
  const t = String(text || '').replace(/\r/g, '');
  const startM = t.match(/Product or service[\s\S]*?\bTax\b[^\n]*\n/i) || t.match(/\bDescription\b[^\n]*\n[\s\S]{0,40}?\bAmount\b[^\n]*\n/i);
  if (!startM) return cwcInvoiceWorkList_(t);
  const from = startM.index + startM[0].length;
  const endI = t.slice(from).search(/\n\s*(Subtotal|Total)\b/i);
  const block = endI >= 0 ? t.slice(from, from + endI) : t.slice(from, from + 4000);
  // Split into items at "1." / "2." row numbers (own line or line start).
  const items = block.split(/\n\s*(?=\d{1,2}\.\s)|^\s*(?=\d{1,2}\.\s)/m).map(x => x.trim()).filter(Boolean);
  const money = /^\$?-?[\d,]+\.\d{2}$/, date = /^\d{4}-\d{2}-\d{2}$/;
  return items.map(item => {
    let lines = item.split(/\n|\t/).map(x => x.trim()).filter(Boolean);
    if (lines.length && /^\d{1,2}\.\s*/.test(lines[0])) lines[0] = lines[0].replace(/^\d{1,2}\.\s*/, '');
    // Row number, date and product name may share the first line: "2026-11-30 Construction Income".
    if (lines.length && date.test(lines[0].split(/\s+/)[0])) {
      const rest = lines[0].split(/\s+/).slice(1).join(' ');
      lines[0] = rest;
    }
    lines = lines.filter(x => x && !money.test(x) && !date.test(x) && !/^\d+(\.\d+)?$/.test(x) && !/^[A-Z]{1,3}$/.test(x));
    // Trailing "1 $1,200.00 $1,200.00 H" on the last line.
    if (lines.length) lines[lines.length - 1] = lines[lines.length - 1].replace(/\s+\d+(\.\d+)?\s+\$?[\d,]+\.\d{2}\s+\$?[\d,]+\.\d{2}(\s+[A-Z]{1,3})?\s*$/, '');
    // Product name: a short first line with no digits (e.g. "Construction Income").
    if (lines.length > 1 && lines[0].split(/\s+/).length <= 4 && !/\d/.test(lines[0])) lines.shift();
    let out = lines.join(' ').replace(/\s{2,}/g, ' ').trim();
    for (const name of CWC.invoiceProductNames || []) if (out.toLowerCase().indexOf(name.toLowerCase() + ' ') === 0) out = out.slice(name.length).trim();
    // Cut the standard terms, then any qty / rate / amount / tax left at the end.
    for (const re of CWC.invoiceNoteStops || []) { const m = out.search(re); if (m > 0) out = out.slice(0, m).trim(); }
    out = out.replace(/(\s+\d+(\.\d+)?)?(\s+\$\s?[\d,]+\.\d{2}){1,2}(\s+[A-Z]{1,3})?\s*$/, '').trim();
    return out;
  }).filter(x => x.length > 3);
}

/**
 * Task description as simple HTML Striven displays (p, b, ul, li, br only):
 *   heading (email subject) / Work completed / Notes & warnings / Contractor's message /
 *   Invoice & files / source line.
 * points come from cwcDescriptionPoints_: 'Invoice notes: …', 'Invoice total: …',
 * 'Attached from the email: …', the subject (QuickBooks emails) and the contractor's text.
 */
function cwcDescriptionHtml_(points, meta) {
  meta = meta || {};
  const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const subject = String(meta.subject || '').trim();
  const work = [], notes = [], warnings = [], message = [], details = [];
  for (const raw of points || []) {
    const pt = String(raw).trim();
    if (!pt || pt === subject) continue;
    let m;
    if ((m = pt.match(/^Invoice notes:\s*([\s\S]+)$/))) {
      let text = m[1];
      // "** … **" = the contractor's compliance warning.
      text = text.replace(/\*{2,}\s*([^*]+?)\s*\*{2,}/g, (x, w) => { warnings.push(w.trim()); return ' '; });
      // "NOTE: …" parts are job notes; the text before the first one is the work done.
      const parts = text.split(/\bNOTE:\s*/i).map(x => x.replace(/\s{2,}/g, ' ').trim());
      if (parts[0]) work.push(parts[0]);
      parts.slice(1).filter(Boolean).forEach(x => notes.push(x));
    } else if ((m = pt.match(/^Invoice total:\s*(.+)$/))) details.push(['Invoice total', m[1]]);
    else if ((m = pt.match(/^Attached from the email:\s*(.+)$/))) details.push(['Attached', m[1]]);
    else message.push(pt);
  }
  // A work list "a; b; c" (Steve's invoice) becomes one bullet per item; "Service date: list" puts the date first.
  const bullets = t => {
    const m = t.match(/^([^:;]{4,80}):\s+(.+;.+)$/);
    const items = (m ? m[2] : t).split(/\s*;\s*/).map(x => x.trim()).filter(Boolean);
    return (m ? [m[1].trim()] : []).concat(items.length > 1 ? items : [m ? m[2] : t]);
  };
  const list = items => '<ul>' + items.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>';
  const html = [];
  if (subject) html.push('<p><b>' + esc(subject) + '</b></p>');
  if (work.length) html.push('<p><b>Work completed</b></p>' + list([].concat.apply([], work.map(bullets))));
  if (warnings.length) html.push('<p><b>⚠ Warning from contractor</b></p>' + list(warnings));
  if (notes.length) html.push('<p><b>Notes</b></p>' + list(notes));
  if (message.length) html.push('<p><b>' + (work.length ? 'Email message' : 'Contractor\'s notes') + '</b></p>' + list(message));
  if (details.length) html.push('<p>' + details.map(d => '<b>' + esc(d[0]) + ':</b> ' + esc(d[1])).join('<br>') + '</p>');
  if (meta.contractor || meta.date) html.push('<p><i>From ' + esc(meta.contractor ? meta.contractor + "'s" : "the contractor's") + ' email' + (meta.date ? ' of ' + esc(meta.date) : '') + " (added by Pramodh's Contractor automation)</i></p>");
  return (work.length || notes.length || message.length || warnings.length) ? html.join('\n') : (html.length > 1 ? html.join('\n') : '');
}

/**
 * The contractor's own words for the task description, without email clutter.
 * QuickBooks / Intuit invoice emails (Kawartha) are all template text, so they become a
 * short summary: subject, invoice total, attached files. Other emails (Steve) keep their
 * text, minus links, image placeholders, sign-offs and email/legal footers.
 */
function cwcDescriptionPoints_(body, subject, fileNames, invoiceLines) {
  body = String(body || '');
  const names = fileNames || [];
  const pdfs = names.filter(n => /\.pdf$/i.test(n)).length, photos = names.length - pdfs;
  const attached = names.length ? 'Attached from the email: ' + [pdfs ? pdfs + ' PDF' + (pdfs > 1 ? 's' : '') : '', photos ? photos + ' photo' + (photos > 1 ? 's' : '') : ''].filter(Boolean).join(', ') : '';
  if (/intuit\.com|powered by quickbooks|^\s*quickbooks\s*$/im.test(body)) {
    const total = (body.match(/\btotal\s*:?\s*(\$\s?[\d,]+(?:\.\d{2})?)/i) || [])[1];
    const due = (body.match(/balance\s*due\s*:?\s*(\$\s?[\d,]+(?:\.\d{2})?)/i) || [])[1];
    return [String(subject).trim()].concat((invoiceLines || []).map(x => 'Invoice notes: ' + x),
      [total ? 'Invoice total: ' + total.replace(/\s/g, '') + (due && due !== total ? ', balance due ' + due.replace(/\s/g, '') : '') : '', attached]).filter(Boolean);
  }
  const footer = /^(thanks|thank you|regards|best|cheers|sent from my|get outlook)|unsubscribe|privacy|terms of service|all rights reserved|©|copyright|if you receive an email that seems fraudulent|confidential/i;
  const points = body
    .replace(/<\s*(?:https?:\/\/|mailto:)[^>]*>/gi, ' ')           // <https://...> link targets
    .replace(/\bhttps?:\/\/\S+/gi, ' ')                              // bare links
    .replace(/\[image:[^\]]*\]/gi, ' ')                               // [image: logo]
    .replace(/^[ \t]*[-_=*]{4,}[ \t]*$/gm, ' ')                          // ----- separators
    .split(/\n\s*\n|\n(?=\s*[-•*]\s)/)
    .map(x => x.replace(/^\s*[-•*]\s*/, '').replace(/\s*\n\s*/g, ' ').replace(/\s{2,}/g, ' ').replace(/\s+([.,;:])/g, '$1').trim())
    .filter(x => x && x.length > 1 && !footer.test(x) && !/^steve\s*(jensen)?$/i.test(x) && /[a-z]{2}/i.test(x));
  return points.concat((invoiceLines || []).map(x => 'Invoice notes: ' + x), attached && !points.length ? [attached] : []);
}

/**
 * Writes a task Description with PATCH v2/tasks/{id} and reads it back. Striven may
 * rewrite HTML, so the check compares the visible text. If the full layout is not stored,
 * simpler forms are tried: <div> instead of <p>/<br>/<i>, then the <ul> list Striven
 * already accepted on 2026-12-01, then plain text. Returns {ok, variant, stored, note}.
 */
function cwcWriteDescription_(t, html, ctx) {
  const id = String(t.id);
  const text = h => String(h || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
  const asDiv = html.replace(/<\/?i>/g, '').replace(/<p>/g, '<div>').replace(/<\/p>/g, '</div>').replace(/<br>/g, '</div><div>');
  const asList = '<ul>\n' + html.replace(/<\/?(ul|i)>/g, '').replace(/<br>/g, '</p><p>').split(/<\/?p>|<\/?li>/).map(x => x.trim()).filter(x => x && text(x))
    .map(x => '<li>' + x + '</li>').join('\n') + '\n</ul>';
  const plain = html.replace(/<\/(p|li)>|<br>/g, '\n').replace(/<li>/g, '• ').replace(/<[^>]+>/g, '').replace(/\n{2,}/g, '\n').trim();
  const tries = [['formatted', html], ['div layout', asDiv], ['bullet list', asList], ['plain text', plain]];
  const notes = [];
  let stored = '';
  for (const [variant, body] of tries) {
    const res = cwcStriven_('patch', 'v2/tasks/' + id, {Description: body}, ctx);
    delete ctx.task[id];
    stored = String((cwcStrivenTask_(id, ctx) || {}).description || '');
    if ((res.code === 200 || res.code === 204) && text(stored) === text(body)) return {ok: true, variant: variant, stored: stored, note: ''};
    notes.push(variant + ': HTTP ' + res.code + (res.code === 200 || res.code === 204 ? ' but not stored' : ' ' + JSON.stringify(res.json || '').slice(0, 150)));
  }
  Logger.log('Task ' + id + ' description: ' + notes.join('; '));
  return {ok: false, variant: '', stored: stored, note: notes.join('; ')};
}

/**
 * One-off clean-up (run from the editor or menu): rewrites the description of contractor
 * tasks on the tracker that still carry email clutter (QuickBooks/Intuit links), using the
 * same cleaning as new tasks. Only the Description is changed (PATCH v2/tasks/{id}), and
 * only when the current text has links or QuickBooks template text. Logs each change.
 */
function contractorCleanTaskDescriptions() {
  cwcAcquire_();
  try {
    const sh = cwcFindTracker_(SpreadsheetApp.getActiveSpreadsheet());
    const n = sh.getLastRow() - 1;
    if (n <= 0) return;
    const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const start = head.indexOf(CWC_AUDIT_HEADERS[0]) + 1;
    if (!start) throw new Error('Run "Verify Striven tasks" first.');
    const rows = sh.getRange(2, 1, n, 15).getDisplayValues();
    const audit = sh.getRange(2, start, n, CWC_AUDIT_HEADERS.length).getDisplayValues();
    const ctx = {auth: {token: null}, search: Object.create(null), task: Object.create(null), v1: Object.create(null)};
    const out = [], done = {};
    for (let i = 0; i < n; i++) {
      const id = String(audit[i][0] || '').split('\n')[0].trim();
      if (!/^\d+$/.test(id) || done[id] || !rows[i][4]) continue;
      done[id] = true;
      try {
        const t = cwcStrivenTask_(id, ctx);
        const cur = String((t && t.description) || '');
        // Email clutter, or this script's own earlier summary (refreshed to add invoice notes).
        if (!/https?:\/\/|intuit\.com|quickbooks|Attached from the email:|added by Contractor automation/i.test(cur)) continue;
        const desc = cwcEmailDetails_(rows[i]).description;
        if (!desc || desc === cur) continue;
        const r = cwcWriteDescription_(t, desc, ctx);
        out.push('Task ' + id + ': ' + (r.ok ? 'description updated (' + r.variant + ', read back OK)' : 'description NOT stored by Striven — ' + r.note) +
          '\n  Striven now has: ' + r.stored.slice(0, 400));
      } catch (e) { out.push('Task ' + id + ': ERROR ' + (e && e.message || e)); }
    }
    const text = out.length ? out.join('\n') : 'No contractor task descriptions needed cleaning.';
    Logger.log(text);
    cwcTryAlert_(text);
  } finally { cwcRelease_(); }
}

/** Uploads one file to a task (multipart form). The working endpoint is remembered. */
function cwcStrivenUpload_(taskId, blob, ctx) {
  const paths = ctx.upPath ? [ctx.upPath] : ['v2/tasks/{id}/attachments', 'v1/tasks/{id}/attachments'];
  let last = '';
  for (const p of paths) {
    if (!ctx.auth.token) ctx.auth.token = cwcStrivenToken_(false);
    const res = UrlFetchApp.fetch('https://api.striven.com/' + p.replace('{id}', taskId), {
      method: 'post', muteHttpExceptions: true, headers: {Authorization: 'Bearer ' + ctx.auth.token},
      payload: {file: blob.copyBlob().setName(blob.getName())}
    });
    const code = res.getResponseCode();
    if (code === 200 || code === 201) { ctx.upPath = p; return; }
    last = 'HTTP ' + code + ' ' + res.getContentText().slice(0, 150);
    if (code !== 404 && code !== 405) break;
  }
  throw new Error(last);
}

/**
 * Logs everything the Striven API returns for one task (v1 + v2 details, custom
 * fields, assignments, attachments, notes) so an example task can be copied exactly.
 * Read-only. Asks for the task ID when run from the menu; defaults to 19671.
 */
function cwcAuditStrivenTask(taskId) {
  let id = taskId ? String(taskId) : '';
  if (!id) id = '19671';   // run from the editor with another ID: cwcAuditStrivenTask(19677)
  if (!/^\d+$/.test(id)) throw new Error('Task ID must be a number.');
  const ctx = {auth: {token: null}, search: Object.create(null), task: Object.create(null), v1: Object.create(null)};
  const paths = ['v2/tasks/' + id, 'v1/tasks/' + id, 'v2/tasks/' + id + '/attachments',
    'v2/tasks/' + id + '/notes', 'v1/tasks/' + id + '/notes', 'v2/tasks/' + id + '/comments', 'v1/tasks/' + id + '/notelogs'];
  const out = [];
  for (const p of paths) {
    const res = cwcStriven_('get', p, null, ctx);
    if (res.code === 404) { out.push('GET ' + p + ' → 404'); continue; }
    out.push('GET ' + p + ' → HTTP ' + res.code + '\n' + JSON.stringify(res.json, null, 1));
  }
  // Logger truncates long entries, so log in chunks.
  const text = out.join('\n\n');
  for (let i = 0; i < text.length; i += 7000) Logger.log(text.slice(i, i + 7000));
}

/** Title in the Custom Work format of task 19671: "SO#12345 - Customer Name - 1 Main St, City". */
function cwcContractorTitle_(t2, v1, r) {
  const so = (t2.salesOrder && t2.salesOrder.number) || (cwcOrders_(String(r[11] || '')) || [])[0] || '';
  const name = (t2.customer && t2.customer.name) || v1.accountName || '';
  // v1 locationName: "Primary Location - 1 Main St, City, Region, ON A1A 1A1, CANADA"
  const loc = String(v1.locationName || '').replace(/^[^-]*-\s*/, '').split(',').map(x => x.trim()).filter(Boolean);
  const contractor = CWC.contractors.filter(c => c.name === r[0])[0] || {};
  const addr = loc.length ? loc.slice(0, contractor.titleAddressParts || 2).join(', ') : String(r[10] || '').split('\n')[0];
  return [so ? 'SO#' + so : '', name, addr].filter(Boolean).join(' - ');
}

/**
 * Requested By = the employee who created the job's calendar event (same rule as the
 * Pre-Inspection workflow: creator email must exactly match a Striven employee email).
 */
function cwcRequestedByFromCalendar_(contractor, r, ctx) {
  const title = String(r[11] || '').split('\n')[0].split(' | ')[0].trim();
  if (!title) throw new Error('no calendar event matched this email, so Requested By cannot be set');
  const d = Utilities.parseDate(r[1], CWC.timezone, 'yyyy-MM-dd h:mm a');
  const span = CWC.calendarWindowDays * 86400000;
  const ev = cwcLoadEvents_(contractor.calendarId, new Date(d.getTime() - span), new Date(d.getTime() + span))
    .events.filter(e => e.title.trim() === title)[0];
  if (!ev) throw new Error('calendar event "' + title + '" not found again');
  if (!ev.creator) throw new Error('calendar event "' + title + '" has no creator email');
  if (!ctx.employees) {
    const res = cwcStriven_('get', 'v1/employees', null, ctx);
    if (res.code !== 200) throw new Error('Striven employee list HTTP ' + res.code);
    ctx.employees = (cwcList_(res.json) || []).map(e => ({
      id: Number(e.Id || e.id || e.EmployeeId || e.employeeId || 0),
      name: String(e.Name || e.name || e.EmployeeName || e.employeeName || ''),
      email: String(e.Email || e.email || e.EmailAddress || e.emailAddress || '').trim().toLowerCase()
    })).filter(e => e.id > 0 && e.email);
  }
  const emp = ctx.employees.filter(e => e.email === ev.creator)[0];
  if (!emp) throw new Error('calendar event creator ' + ev.creator + ' is not a Striven employee email; Requested By unresolved');
  return {id: emp.id, name: emp.name, email: ev.creator};
}

/** Job days: the calendar event's first/last day, or the email's day when there is no event. */
function cwcJobDays_(r) {
  if (String(r[12] || '').trim()) return cwcEventDays_(r[12]);
  const day = Utilities.formatDate(Utilities.parseDate(r[1], CWC.timezone, 'yyyy-MM-dd h:mm a'), CWC.timezone, 'yyyy-MM-dd');
  return {start: day, end: day};
}
/**
 * Requested By: the employee who created the job's calendar event. Only when the job has NO
 * calendar event: the requester of the contractor's example task. An event whose creator is
 * not a Striven employee still stops the task (as before).
 */
function cwcRequestedBy_(contractor, r, ctx, ids) {
  if (String(r[11] || '').trim() || !(ids && ids.requestedBy)) return cwcRequestedByFromCalendar_(contractor, r, ctx);
  return {id: ids.requestedBy.id, name: ids.requestedBy.name, email: 'no calendar event; as on example task ' + contractor.exampleTaskId};
}

/**
 * First and last day of the matched calendar event, from the tracker's
 * "Calendar dates" cell (first line), e.g.
 *   "All-day: 2026-11-04 to 2026-11-14 (end exclusive)" -> 2026-11-04 .. 2026-11-13
 *   "2026-11-04 9:00 AM to 2026-11-05 3:00 PM"          -> 2026-11-04 .. 2026-11-05
 */
function cwcEventDays_(cell) {
  const line = String(cell || '').split('\n')[0];
  const days = line.match(/\d{4}-\d{2}-\d{2}/g) || [];
  if (!days.length) throw new Error('no calendar event dates on this row, so start/end cannot be set');
  let end = days[1] || days[0];
  if (/^All-day/.test(line) && days[1]) {   // all-day end date is exclusive
    const d = Utilities.parseDate(days[1], CWC.timezone, 'yyyy-MM-dd');
    end = Utilities.formatDate(new Date(d.getTime() - 12 * 3600000), CWC.timezone, 'yyyy-MM-dd');
    if (end < days[0]) end = days[0];
  }
  return {start: days[0], end: end};
}

/**
 * COMPLETE CONTRACTOR TASKS — writes to Striven, after confirmation.
 * For each tracker row whose contractor task (Custom Work / Wood Installation) exists
 * but is not yet verified OK, brings the task in line with the rules:
 *   status Done; Requested By = calendar event creator; start 9 AM on the event's first
 *   day, end 5 PM on its last day; any email files not yet on the task are attached.
 * Shows every change first; then updates, reads back and reports what Striven stored.
 */
function contractorCompleteTasks() {
  cwcAcquire_();
  try {
    const sh = cwcFindTracker_(SpreadsheetApp.getActiveSpreadsheet());
    const n = sh.getLastRow() - 1;
    if (n <= 0) return;
    const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const start = head.indexOf(CWC_AUDIT_HEADERS[0]) + 1;
    if (!start) throw new Error('Run "Verify Striven tasks" first.');
    const rows = sh.getRange(2, 1, n, 15).getDisplayValues();
    const audit = sh.getRange(2, start, n, CWC_AUDIT_HEADERS.length).getDisplayValues();
    const ctx = {auth: {token: null}, search: Object.create(null), task: Object.create(null), v1: Object.create(null)};
    const plan = [], skipped = [];
    for (let i = 0; i < n; i++) {
      const created = String(audit[i][4] || ''), verdict = String(audit[i][CWC_VERDICT] || '');
      if (!/^YES/.test(created) && !/^CREATED/.test(verdict)) continue;
      if (/^(OK|SKIPPED)/.test(verdict)) continue;
      if (cwcOnly_ && cwcOnly_.indexOf(rows[i][0]) < 0) continue;
      if (!cwcIsCompletionEmail_(rows[i])) { skipped.push(rows[i][2] + ': not a job-completion email; not marking Done'); continue; }
      const r = rows[i];
      const contractor = CWC.contractors.filter(c => c.name === r[0])[0];
      const taskId = String(audit[i][0] || '').split('\n')[0].trim();
      if (!contractor || !/^\d+$/.test(taskId)) continue;
      try {
        delete ctx.task[taskId];
        const t = cwcStrivenTask_(taskId, ctx);
        if (!t) throw new Error('task ' + taskId + ' not readable');
        const ids = cwcCreateIds_(contractor, ctx);
        if (!(t.type && t.type.id === ids.typeId)) { skipped.push(r[2] + ': task ' + taskId + ' is not a ' + contractor.taskType + ' task'); continue; }
        const days = cwcJobDays_(r);
        const requested = cwcRequestedBy_(contractor, r, ctx, ids);
        const want = {statusId: ids.statusId, start: days.start + 'T09:00:00', due: days.end + 'T17:00:00', requested: requested};
        const changes = [];
        if (!t.status || t.status.id !== want.statusId) changes.push('status ' + (t.status && t.status.name) + ' → ' + ids.statusName);
        if (String(t.startDateTime || '').slice(0, 19) !== want.start) changes.push('start ' + String(t.startDateTime || '').slice(0, 16) + ' → ' + want.start.slice(0, 16));
        if (String(t.dueDateTime || '').slice(0, 19) !== want.due) changes.push('end ' + String(t.dueDateTime || '').slice(0, 16) + ' → ' + want.due.slice(0, 16));
        if (!t.requestedBy || t.requestedBy.id !== requested.id) changes.push('requested by ' + (t.requestedBy && t.requestedBy.name) + ' → ' + requested.name + ' (' + requested.email + ')');
        // Email files not on the task yet.
        const email = cwcEmailDetails_(r);
        const onTask = (cwcStrivenAttachments_(taskId, null, ctx) || []);
        const norm = x => String(x).toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/[^a-z0-9]+/g, '');
        const have = onTask.map(a => norm(a.name)).concat(onTask.map(a => norm(a.alt)));
        const missing = email.files.filter(f => have.indexOf(norm(f.getName())) < 0);
        if (missing.length) changes.push('attach ' + missing.map(f => f.getName()).join(', '));
        if (!changes.length) { skipped.push(r[2] + ': task ' + taskId + ' already matches'); continue; }
        if (!String(t.description || '').trim() && email.description) changes.splice(changes.length - (missing.length ? 1 : 0), 0, 'description ← email text');
        // Done is applied last, after details and files.
        const doneIdx = changes.findIndex(c => /^status /.test(c));
        if (doneIdx >= 0) changes.push(changes.splice(doneIdx, 1)[0] + ' (last step)');
        plan.push({row: i, taskId: taskId, task: t, want: want, missing: missing, changes: changes, email: r[2], description: email.description});
      } catch (e) { skipped.push(r[2] + ': ' + (e && e.message || e)); }
    }
    if (!plan.length) { Logger.log('Nothing to change. ' + (skipped.length ? '\n• ' + skipped.join('\n• ') : 'No contractor tasks need changes.')); return {total: 0, failed: 0, skipped: skipped.length}; }
    const text = plan.map(p => '• Task ' + p.taskId + ' "' + p.task.title + '"\n   ' + p.changes.join('\n   ')).join('\n\n') + (skipped.length ? '\n\nSkipped:\n• ' + skipped.join('\n• ') : '');
    Logger.log('Updating ' + plan.length + ' Striven task(s):\n' + text);

    const results = [];
    for (const p of plan) {
      let msg;
      try {
        // 1. Details (dates, requested by, description) with the current status.
        const details = {startDateTime: p.want.start, dueDateTime: p.want.due, requestedBy: {id: p.want.requested.id, type: 'employee'}};
        if (!String(p.task.description || '').trim() && p.description) details.description = p.description;
        cwcStrivenUpdateTask_(p.task, details, ctx);
        // 2. Files from the email.
        const failed = p.missing.map(f => { try { cwcStrivenUpload_(p.taskId, f, ctx); return null; } catch (e) { return f.getName(); } }).filter(Boolean);
        // 3. Mark Done last, only when everything above worked.
        let doneNote = '';
        if (!failed.length) {
          delete ctx.task[p.taskId];
          const now = cwcStrivenTask_(p.taskId, ctx) || p.task;
          if (!now.status || now.status.id !== p.want.statusId) {
            try { cwcStrivenUpdateTask_(now, {status: {id: p.want.statusId}}, ctx); } catch (e) { doneNote = String(e && e.message || e); }
          }
        }
        delete ctx.task[p.taskId];
        const back = cwcStrivenTask_(p.taskId, ctx) || {};
        const problems = [];
        if (!back.status || back.status.id !== p.want.statusId) problems.push('status is ' + (back.status && back.status.name) + (doneNote ? ' (' + doneNote + ')' : ''));
        if (String(back.startDateTime || '').slice(0, 19) !== p.want.start) problems.push('start is ' + back.startDateTime);
        if (String(back.dueDateTime || '').slice(0, 19) !== p.want.due) problems.push('end is ' + back.dueDateTime);
        if (!back.requestedBy || back.requestedBy.id !== p.want.requested.id) problems.push('requested by is ' + (back.requestedBy && back.requestedBy.name));
        if (failed.length) problems.push('not attached: ' + failed.join(', '));
        try { const left = cwcInfoFieldChanges_(back, ctx); if (left.length) problems.push('still empty in Striven: ' + left.map(c => c.name).join(', ')); } catch (e) {}
        msg = (problems.length ? 'PARTLY UPDATED: task ' + p.taskId + '; check: ' + problems.join('; ') : 'UPDATED: task ' + p.taskId + ' is ' + back.status.name + ', dates/requested by/files set (read back OK)') + '. Run Verify to confirm.';
      } catch (e) { msg = 'ERROR updating task ' + p.taskId + ': ' + (e && e.message || e); }
      sh.getRange(p.row + 2, start + CWC_VERDICT).setValue(cwcSafe_(msg));
      if (/^(ERROR|PARTLY)/.test(msg)) cwcRunNotes_[rows[p.row][4]] = msg;
      results.push(p.email + ' → ' + msg);
    }
    Logger.log(results.join('\n'));
    return {total: results.length, failed: results.filter(x => /→ (ERROR|PARTLY)/.test(x)).length, skipped: skipped.length};
  } finally { cwcRelease_(); }
}

/**
 * Updates an existing task with PATCH v2/tasks/{id} (Striven docs), sending only the
 * changed fields. That endpoint has no Status field, so a status change goes through
 * CWC.strivenStatusUpdate, which stays blocked until Striven's status endpoint is confirmed.
 */
function cwcStrivenUpdateTask_(t, changes, ctx) {
  const body = {};
  const map = {title: 'Title', startDateTime: 'StartDateTime', dueDateTime: 'DueDateTime', description: 'Description',
    priority: 'Priority', customer: 'Customer', location: 'Location', salesOrder: 'SalesOrder', useSubContractor: 'UseSubContractor',
  };
  Object.keys(changes).forEach(k => {
    if (k === 'status') return;
    if (k === 'requestedBy') body.RequestedBy = {Id: changes.requestedBy.id, Type: changes.requestedBy.type || 'employee'};
    else if (map[k]) body[map[k]] = (changes[k] && typeof changes[k] === 'object' && changes[k].id) ? {Id: changes[k].id} : changes[k];
    else throw new Error('field "' + k + '" cannot be changed with PATCH v2/tasks/{id}');
  });
  if (Object.keys(body).length) {
    const res = cwcStriven_('patch', 'v2/tasks/' + t.id, body, ctx);
    if (res.code !== 200 && res.code !== 204) throw new Error('PATCH v2/tasks/' + t.id + ' HTTP ' + res.code + ' ' + JSON.stringify(res.json || '').slice(0, 200));
  }
  if (changes.status) {
    const su = CWC.strivenStatusUpdate;
    if (!su) throw new Error('details updated, but Striven\'s status (mark Done) endpoint is not confirmed yet; task left as "' + (t.status && t.status.name) + '"');
    if (changes.markDoneFields) {
      const res = cwcStriven_(su.method, su.path.replace('{id}', t.id), changes.markDoneFields, ctx);
      if (res.code !== 200 && res.code !== 204) throw new Error(su.method.toUpperCase() + ' ' + su.path + ' HTTP ' + res.code + ' ' + JSON.stringify(res.json || '').slice(0, 200));
      return;
    }
    cwcMarkDone_(t, ctx);
  }
}

/**
 * POST v2/tasks/{id}/mark-done with the task type's "mark done" custom fields filled
 * (see CWC.markDoneValues). Re-reads the task first so the fields and Sales Order are
 * current. If the task has no Sales Order and Striven needs one, the SO# in the task
 * title is linked first (exact number AND same customer, exactly one match), then the
 * call is retried once. Anything it cannot fill safely stops with the reason; the task
 * is then left in its current status.
 */
function cwcMarkDone_(t, ctx) {
  const su = CWC.strivenStatusUpdate, id = String(t.id);
  let soLinked = '';
  const infoSet = cwcFillInfoFields_(t, ctx);   // Installation Status etc.; throws (task untouched) if not stored
  for (let attempt = 0; attempt < 2; attempt++) {
    delete ctx.task[id];
    const now = cwcStrivenTask_(id, ctx) || t;
    const md = cwcMarkDoneFields_(now);
    if (md.needsSalesOrder && !soLinked) { soLinked = cwcLinkSalesOrder_(now, ctx); continue; }
    if (md.problems.length) throw new Error('not marked Done: ' + md.problems.join('; ') + soNote());
    const body = md.fields.length ? md.fields : su.body;
    const res = cwcStriven_(su.method, su.path.replace('{id}', id), body, ctx);
    if (res.code === 200 || res.code === 204) return;
    const text = JSON.stringify(res.json || '');
    // Striven says it needs a Sales Order the task does not have: link it from the title, retry once.
    if (res.code === 400 && /sales\s*order is required/i.test(text) && !cwcSoOf_(now).id && !soLinked) { soLinked = cwcLinkSalesOrder_(now, ctx); continue; }
    throw new Error(su.method.toUpperCase() + ' ' + su.path + ' HTTP ' + res.code + ' ' + text.slice(0, 200) +
      '; sent ' + JSON.stringify(body).slice(0, 300) + '; mark-done fields on the task: ' + cwcDescribeMarkDone_(now) + soNote());
  }
  throw new Error('not marked Done after linking the Sales Order' + soNote());
  function soNote() { return (soLinked ? ' (Sales Order ' + soLinked + ' was linked to the task)' : '') + (infoSet ? ' (set: ' + infoSet + ')' : ''); }
}

/** Info custom fields as listed on GET v2/tasks/{id}: [{id, name, value, valueText}]. */
function cwcInfoFields_(t) {
  const raw = (t && (t.infoCustomFields || t.InfoCustomFields)) || [];
  return (Array.isArray(raw) ? raw : []).filter(f => f && (f.id || f.Id)).map(f => ({
    id: f.id || f.Id, name: String(f.name || f.Name || ''),
    value: f.value !== undefined ? f.value : f.Value, valueText: f.valueText !== undefined ? f.valueText : f.ValueText}));
}

/** What cwcFillInfoFields_ would change: [{id, name, from, value, valueText}]. Read-only. */
function cwcInfoFieldChanges_(t, ctx) {
  const rules = {};
  Object.keys(CWC.infoFieldsOnDone || {}).forEach(k => rules[k.toLowerCase().replace(/\s+/g, ' ').trim()] = CWC.infoFieldsOnDone[k]);
  const fields = cwcInfoFields_(t), changes = [];
  let att = null;
  const files = () => att || (att = (cwcStrivenAttachments_(String(t.id), null, ctx) || []).map(a => String(a.name + ' ' + a.alt).toLowerCase()));
  for (const f of fields) {
    const rule = rules[f.name.toLowerCase().replace(/\s+/g, ' ').trim()];
    if (!rule) continue;
    const empty = f.value === null || f.value === undefined || String(f.value).trim() === '' || String(f.value) === '0';
    if (!empty) continue;
    if (rule.when === 'pdf' && !files().some(n => /\.pdf\b/.test(n))) continue;
    if (rule.when === 'photo' && !files().some(n => /\.(jpe?g|png|heic|webp|gif)\b/.test(n))) continue;
    changes.push({id: f.id, name: f.name, from: f.value, value: rule.value, valueText: rule.valueText || null});
  }
  return changes;
}

/**
 * Fills the task's empty info custom fields from CWC.infoFieldsOnDone with
 * POST v2/tasks/{id}/custom-fields, body [{Id, Value, ValueText}] (Striven OpenAPI,
 * api.striven.com/swagger/v1/swagger.json). PATCH v2/tasks/{id} has no custom-field
 * property (it answered 200 and stored nothing, 2026-12-01) and the mark-done body only
 * takes the type's mark-done fields. The task's whole info-field list is sent, unchanged
 * fields as they are, then read back. Returns a note of what was set; throws, before
 * anything is marked Done, if a value does not read back.
 */
function cwcFillInfoFields_(t, ctx) {
  const id = String(t.id);
  delete ctx.task[id];
  const now = cwcStrivenTask_(id, ctx) || t;
  const changes = cwcInfoFieldChanges_(now, ctx);
  if (!changes.length) return '';
  const byId = {};
  changes.forEach(c => byId[c.id] = c);
  const list = cwcInfoFields_(now).map(f => byId[f.id]
    ? {Id: f.id, Value: byId[f.id].value, ValueText: byId[f.id].valueText}
    : {Id: f.id, Value: f.value, ValueText: f.valueText});
  const res = cwcStriven_('post', 'v2/tasks/' + id + '/custom-fields', list, ctx);
  const reply = 'POST v2/tasks/' + id + '/custom-fields HTTP ' + res.code + ' ' + JSON.stringify(res.json || '').slice(0, 200);
  if (res.code !== 200 && res.code !== 204) throw new Error('not marked Done: ' + reply);
  delete ctx.task[id];
  const back = cwcInfoFields_(cwcStrivenTask_(id, ctx) || {});
  const bad = changes.filter(c => { const f = back.filter(x => x.id === c.id)[0]; return !f || String(f.value) !== String(c.value); });
  if (bad.length) throw new Error('not marked Done: ' + bad.map(c => '"' + c.name + '"').join(', ') + ' did not read back (' + reply + ')');
  return changes.map(c => c.name + ' = ' + (c.valueText || c.value)).join(', ');
}

/** The task's Sales Order as {id, number} (empty when none). */
function cwcSoOf_(t) {
  const so = (t && (t.salesOrder || t.SalesOrder)) || {};
  return {id: so.id || so.Id || null, number: String(so.number || so.Number || so.name || so.Name || '').replace(/^\D*/, '')};
}

/** Mark-done custom fields as Striven lists them on GET v2/tasks/{id}, normalised. */
function cwcMarkDoneList_(t) {
  const raw = (t && (t.markDoneCustomFields || t.MarkDoneCustomFields)) || [];
  return (Array.isArray(raw) ? raw : []).filter(f => f && (f.id || f.Id)).map(f => {
    const pick = keys => { for (const k of keys) if (f[k] !== undefined && f[k] !== null) return f[k]; return null; };
    const opts = pick(['options', 'Options', 'listItems', 'ListItems', 'items', 'Items', 'values', 'Values', 'selectOptions', 'SelectOptions', 'choices', 'Choices']);
    return {
      id: f.id || f.Id, name: String(pick(['name', 'Name', 'label', 'Label']) || ''),
      required: pick(['isRequired', 'IsRequired', 'required', 'Required']) !== false,
      type: String(pick(['fieldType', 'FieldType', 'dataType', 'DataType', 'type', 'Type', 'fieldTypeName', 'FieldTypeName']) || ''),
      value: pick(['value', 'Value']), valueText: pick(['valueText', 'ValueText']),
      options: (Array.isArray(opts) ? opts : []).map(o => (o && typeof o === 'object')
        ? {id: o.id !== undefined ? o.id : (o.Id !== undefined ? o.Id : (o.value !== undefined ? o.value : o.Value)), text: String(o.name || o.Name || o.text || o.Text || o.valueText || o.ValueText || o.label || o.Label || o.value || o.Value || '')}
        : {id: o, text: String(o)})
    };
  });
}

/** Short, value-free description of the task's mark-done fields for error messages. */
function cwcDescribeMarkDone_(t) {
  const list = cwcMarkDoneList_(t);
  if (!list.length) return 'none listed by Striven';
  return list.map(f => '"' + f.name + '" #' + f.id + (f.required ? ' required' : '') + (f.type ? ' ' + f.type : '') +
    (f.options.length ? ' options [' + f.options.map(o => o.text).join(' | ').slice(0, 200) + ']' : '')).join(', ');
}

/**
 * Builds the mark-done body [{Id, Value, ValueText}] from the task's own fields and
 * CWC.markDoneValues. Returns {fields, problems, needsSalesOrder}; never writes.
 */
function cwcMarkDoneFields_(t) {
  const fields = [], problems = [];
  let needsSalesOrder = false;
  const rules = {};
  Object.keys(CWC.markDoneValues || {}).forEach(k => rules[k.toLowerCase().replace(/\s+/g, ' ').trim()] = CWC.markDoneValues[k]);
  const so = cwcSoOf_(t);
  for (const f of cwcMarkDoneList_(t)) {
    const has = f.value !== null && f.value !== '' && !(Array.isArray(f.value) && !f.value.length);
    if (has) { fields.push({Id: f.id, Value: f.value, ValueText: f.valueText}); continue; }
    const rule = rules[f.name.toLowerCase().replace(/\s+/g, ' ').trim()];
    if (rule === 'salesOrder') {
      if (!so.id) { needsSalesOrder = true; problems.push('"' + f.name + '": task has no Sales Order'); continue; }
      // A text field gets the SO number; a lookup/list field gets the Sales Order id.
      const asText = /text|string|memo|char/i.test(f.type);
      fields.push({Id: f.id, Value: asText ? so.number : so.id, ValueText: so.number});
    } else if (rule instanceof RegExp) {
      const hits = f.options.filter(o => rule.test(o.text));
      if (hits.length === 1) fields.push({Id: f.id, Value: hits[0].id, ValueText: hits[0].text});
      else if (f.required) problems.push('"' + f.name + '": ' + (f.options.length
        ? (hits.length ? 'several options match (' + hits.map(o => o.text).join(', ') + ')' : 'no option matches; options are ' + f.options.map(o => o.text).join(', '))
        : 'Striven lists no options for it') + ' — set CWC.markDoneValues');
    } else if (f.required) {
      problems.push('"' + f.name + '" (#' + f.id + (f.type ? ', ' + f.type : '') + ') is required and has no rule in CWC.markDoneValues' +
        (f.options.length ? '; options are ' + f.options.map(o => o.text).join(', ') : ''));
    }
  }
  return {fields: fields, problems: problems, needsSalesOrder: needsSalesOrder};
}

/**
 * Links the Sales Order named in the task title ("SO#585219 - ...") when the task has
 * none. Only an exact number match owned by the task's customer, and only when exactly
 * one exists. Returns the SO number linked; throws (task unchanged) otherwise.
 */
function cwcLinkSalesOrder_(t, ctx) {
  const id = String(t.id);
  if (cwcSoOf_(t).id) return '';
  const nums = cwcOrders_(String(t.title || ''));
  const customerId = t.customer && (t.customer.id || t.customer.Id);
  if (nums.length !== 1) throw new Error('not marked Done: task ' + id + ' has no Sales Order and its title has ' + (nums.length ? 'several SO numbers (' + nums.join(', ') + ')' : 'no SO number') + '; link the Sales Order in Striven');
  let soId;
  try { soId = cwcFindSalesOrder_(nums[0], customerId, ctx); }
  catch (e) { throw new Error('not marked Done: task ' + id + ' has no Sales Order and ' + e.message + '; link it in Striven'); }
  cwcStrivenUpdateTask_(t, {salesOrder: {id: soId}}, ctx);
  delete ctx.task[id];
  const back = cwcStrivenTask_(id, ctx) || {};
  if (String(cwcSoOf_(back).id) !== String(soId)) throw new Error('not marked Done: Sales Order ' + nums[0] + ' did not read back on task ' + id);
  return nums[0];
}

/**
 * Sales Order id for an SO number owned by the customer: exact number, same customer,
 * exactly one match (same rule as the main Task Mapping order lookup). Throws the reason.
 */
function cwcFindSalesOrder_(number, customerId, ctx) {
  number = String(number || '');
  if (!/^\d{4,9}$/.test(number)) throw new Error('no valid SO number');
  if (!customerId) throw new Error('no customer to match SO ' + number + ' against');
  const key = number + ':' + customerId;
  ctx.so = ctx.so || Object.create(null);
  if (ctx.so[key]) return ctx.so[key];
  const res = cwcStriven_('post', 'v1/sales-orders/search', {Number: number, CustomerId: Number(customerId), PageIndex: 0, PageSize: 100}, ctx);
  if (res.code !== 200) throw new Error('Sales Order search HTTP ' + res.code + ' for SO ' + number);
  const hits = (cwcList_(res.json) || []).filter(o => String(o.Number !== undefined ? o.Number : o.number) === number &&
    String(((o.Customer || o.customer || {}).Id) || ((o.Customer || o.customer || {}).id) || '') === String(customerId));
  if (hits.length !== 1) throw new Error('SO ' + number + ' ' + (hits.length ? 'matches ' + hits.length + ' orders' : 'was not found for this customer'));
  return (ctx.so[key] = hits[0].Id !== undefined ? hits[0].Id : hits[0].id);
}

/**
 * Read-only: shows each task's Sales Order, its mark-done fields and what Done would send.
 * Works from the Apps Script editor (Run) and from the menu. With no task number it checks
 * every contractor task on the tracker that is not finished (verdict not OK/SKIPPED).
 * From the editor, pass one task with contractorShowMarkDoneFields(20266) in a scratch
 * function, or just run it as is. Output: View > Execution log.
 */
function contractorShowMarkDoneFields(taskId) {
  const ids = [];
  if (taskId && /^\d+$/.test(String(taskId))) ids.push(String(taskId));
  else {
    const sh = cwcFindTracker_(SpreadsheetApp.getActiveSpreadsheet());
    const n = sh.getLastRow() - 1;
    const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const start = head.indexOf(CWC_AUDIT_HEADERS[0]) + 1;
    if (n > 0 && start) sh.getRange(2, start, n, CWC_AUDIT_HEADERS.length).getDisplayValues().forEach(a => {
      const id = String(a[0] || '').split('\n')[0].trim();
      if (/^\d+$/.test(id) && !/^(OK|SKIPPED)/.test(String(a[CWC_VERDICT] || '')) && ids.indexOf(id) < 0) ids.push(id);
    });
  }
  const ctx = {auth: {token: null}, search: Object.create(null), task: Object.create(null), v1: Object.create(null)};
  const out = ids.map(id => {
    const t = cwcStrivenTask_(id, ctx);
    if (!t) return 'Task ' + id + ': not readable';
    const so = cwcSoOf_(t), md = cwcMarkDoneFields_(t), titleSo = cwcOrders_(String(t.title || ''));
    return 'Task ' + id + ' "' + t.title + '" — ' + (t.type && t.type.name) + ', status ' + (t.status && t.status.name) +
      '\n  Sales Order: ' + (so.id ? so.number + ' (#' + so.id + ')' : 'none' + (titleSo.length ? ' (title has SO ' + titleSo.join(', ') + '; Done will link it)' : '')) +
      '\n  Mark-done fields: ' + cwcDescribeMarkDone_(t) +
      '\n  Before Done, would set: ' + (cwcInfoFieldChanges_(t, ctx).map(c => c.name + ' = ' + (c.valueText || c.value)).join(', ') || 'nothing') +
      '\n  Done would send: ' + JSON.stringify(md.fields) +
      (md.problems.length ? '\n  Would stop: ' + md.problems.join('; ') : '') +
      '\n  Raw markDoneCustomFields: ' + JSON.stringify(t.markDoneCustomFields || t.MarkDoneCustomFields || null).slice(0, 1500);
  });
  const text = out.length ? out.join('\n\n') : 'No unfinished contractor tasks on the tracker.';
  Logger.log(text);
  cwcTryAlert_(text);
  return text;
}

/**
 * Read-only probe (run from the editor): where does Striven keep "Installation Status"?
 * GET mark-done fields come back null, yet mark-done answers "Installation Status is
 * required". This reads the open task 20266, the Done reference tasks 19676/19677, their
 * Sales Orders and a few likely definition endpoints (GET only, nothing is written), and
 * logs every place a key or value mentions "installation" / "status" custom fields, with
 * its path, plus HTTP codes. Send the execution log to Claude.
 */
function contractorProbeInstallationStatus() {
  const ctx = {auth: {token: null}, search: Object.create(null), task: Object.create(null), v1: Object.create(null)};
  const out = [], seenSo = {};
  const hunt = (label, json) => {
    const hits = [];
    const walk = (o, path, depth) => {
      if (depth > 8 || o === null || o === undefined) return;
      if (Array.isArray(o)) { o.forEach((x, i) => walk(x, path + '[' + i + ']', depth + 1)); return; }
      if (typeof o === 'object') {
        const named = String(o.name || o.Name || o.label || o.Label || o.fieldName || o.FieldName || '');
        if (/install|custom\s*field|status/i.test(named) && /install/i.test(named + JSON.stringify(o).slice(0, 300)))
          hits.push(path + ' = ' + JSON.stringify(o).slice(0, 700));
        Object.keys(o).forEach(k => {
          if (/customfield|markdone|install/i.test(k) && o[k] !== null && !(Array.isArray(o[k]) && !o[k].length))
            hits.push(path + '.' + k + ' = ' + JSON.stringify(o[k]).slice(0, 1500));
          walk(o[k], path + '.' + k, depth + 1);
        });
      }
    };
    walk(json, '', 0);
    out.push(label + (hits.length ? '\n  ' + cwcUnique_(hits).slice(0, 25).join('\n  ') : '  (no installation / custom-field data)'));
  };
  const get = path => { const r = cwcStriven_('get', path, null, ctx); return r; };
  for (const id of ['20266', '19676', '19677']) {
    for (const path of ['v2/tasks/' + id, 'v1/tasks/' + id]) {
      const r = get(path);
      if (r.code !== 200) { out.push('GET ' + path + ' → HTTP ' + r.code); continue; }
      const t = r.json && (r.json.data || r.json.Data) || r.json;
      out.push('GET ' + path + ' → 200; top-level keys: ' + Object.keys(t || {}).join(', '));
      hunt('  search in ' + path + ':', t);
      const soId = (t.salesOrder && (t.salesOrder.id || t.salesOrder.Id)) || t.orderId;
      if (soId && !seenSo[soId]) {
        seenSo[soId] = true;
        for (const sp of ['v1/sales-orders/' + soId, 'v2/sales-orders/' + soId]) {
          const so = get(sp);
          out.push('GET ' + sp + ' → HTTP ' + so.code);
          if (so.code === 200) hunt('  search in ' + sp + ':', so.json);
        }
      }
    }
  }
  const typeId = ((cwcStrivenTask_('20266', ctx) || {}).type || {}).id || 115;
  for (const path of ['v2/task-types/' + typeId, 'v1/task-types/' + typeId, 'v2/task-types', 'v1/task-types',
                      'v2/tasks/20266/custom-fields', 'v2/tasks/20266/mark-done-custom-fields', 'v2/custom-fields', 'v1/custom-fields']) {
    const r = get(path);
    out.push('GET ' + path + ' → HTTP ' + r.code);
    if (r.code === 200) hunt('  search in ' + path + ':', r.json);
  }
  const text = out.join('\n');
  for (let i = 0; i < text.length; i += 7000) Logger.log(text.slice(i, i + 7000));
  return text;
}

/**
 * Read-only: for every tracker email with a PDF, shows the invoice notes read from it
 * (and the start of the raw PDF text when no notes were found). Nothing is written to
 * Striven. Run from the editor or the menu; output in the execution log.
 */
function contractorShowInvoiceNotes() {
  const sh = cwcFindTracker_(SpreadsheetApp.getActiveSpreadsheet());
  const n = sh.getLastRow() - 1;
  const out = [];
  if (n > 0) sh.getRange(2, 1, n, 15).getDisplayValues().forEach(r => {
    if (!r[4] || !(Number(r[6]) > 0)) return;
    try {
      const msg = GmailApp.getMessageById(String(r[4]).split('/').pop());
      msg.getAttachments().filter(f => /\.pdf$/i.test(f.getName() || '') || f.getContentType() === 'application/pdf').forEach(f => {
        const text = cwcPdfText_(f, msg.getId() + ':' + f.getName()), lines = cwcInvoiceLines_(text);
        out.push(r[0] + ' – ' + r[2] + ' – ' + f.getName() + ':\n  ' + (lines.length ? lines.map(x => 'Invoice notes: ' + x).join('\n  ')
          : (text ? 'no line items found; PDF text starts: ' + text.slice(0, 1500).replace(/\n/g, ' ⏎ ') : 'PDF not readable (see log above)')));
      });
    } catch (e) { out.push(r[2] + ': ERROR ' + (e && e.message || e)); }
  });
  const text = out.length ? out.join('\n\n') : 'No tracker emails with PDFs.';
  for (let i = 0; i < text.length; i += 7000) Logger.log(text.slice(i, i + 7000));
  cwcTryAlert_(text);
}

/**
 * No pop-ups: the result of a menu run goes to the execution log and to the
 * "Contractor Check Report" tab (rewritten on each run, newest result only).
 */
function cwcTryAlert_(text) {
  Logger.log(String(text));
  cwcReportTab_('Contractor Check Report', String(text));
}
/** Rewrites a report tab with one line per row; never throws. */
function cwcReportTab_(name, text) {
  try {
    const book = SpreadsheetApp.getActiveSpreadsheet();
    if (!book) return;
    const tab = book.getSheetByName(name) || book.insertSheet(name);
    tab.clear();
    const rows = [['Last run ' + cwcFormat_(new Date())]].concat(String(text).split('\n').filter(x => x.trim()).map(x => [cwcSafe_(x)]));
    tab.getRange(1, 1, rows.length, 1).setValues(rows).setWrap(false);
    tab.getRange(1, 1, 2, 1).setFontWeight('bold');
  } catch (e) { Logger.log('Report tab "' + name + '" not written: ' + e); }
}

/**
 * Read-only: lists every task-related endpoint documented on Striven's API help page
 * (https://api.striven.com/Help), so the correct UPDATE / status endpoint can be set.
 */
function cwcListStrivenTaskEndpoints() {
  const get = u => { const r = UrlFetchApp.fetch(u, {muteHttpExceptions: true, followRedirects: true}); return {code: r.getResponseCode(), text: r.getContentText()}; };
  const plain = h => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
  // 1. Index pages / API descriptions that might list v2 endpoints.
  for (const u of ['https://api.striven.com/Help', 'https://api.striven.com/Help/Index/v2', 'https://api.striven.com/Help?version=v2',
                   'https://api.striven.com/swagger/docs/v2', 'https://api.striven.com/swagger/docs/v1', 'https://api.striven.com/swagger/v2/swagger.json']) {
    const r = get(u);
    const links = cwcUnique_((r.text.match(/(?:Help\/Api\/)?(?:GET|POST|PUT|PATCH|DELETE)-v\d+-[Tt]asks[A-Za-z0-9_\-]*/g) || []).map(x => x.replace('Help/Api/', '')));
    const paths = cwcUnique_((r.text.match(/"\/?v\d+\/tasks[^"]*"\s*:\s*\{\s*"(?:get|post|put|patch|delete)"/gi) || []));
    Logger.log(u + ' → HTTP ' + r.code + '; task links: ' + (links.join(' | ') || '-') + (paths.length ? '; swagger: ' + paths.join(' | ') : ''));
  }
  // 2. Help pages for the likely update / status endpoints (ASP.NET help-page naming).
  const pages = ['POST-v2-tasks', 'PUT-v2-tasks-id', 'POST-v2-tasks-id', 'PATCH-v2-tasks-id', 'PUT-v2-tasks',
    'PUT-v2-tasks-id-status', 'POST-v2-tasks-id-status', 'POST-v2-tasks-id-mark-done', 'POST-v2-tasks-id-markdone',
    'POST-v2-tasks-id-attachments', 'POST-v1-Tasks', 'PUT-v1-Tasks-id', 'POST-v1-Tasks-id', 'POST-v1-Tasks-id-Status',
    'PUT-v1-Tasks-id-Status', 'POST-v1-Tasks-id-Attachments', 'GET-v2-tasks-id', 'GET-v1-Tasks-id'];
  for (const pg of pages) {
    const r = get('https://api.striven.com/Help/Api/' + pg);
    const t = plain(r.text);
    if (r.code !== 200 || /not found|error/i.test(t.slice(0, 200)) || t.length < 200) { Logger.log(pg + ' → none (HTTP ' + r.code + ')'); continue; }
    const i = Math.max(0, t.indexOf(pg.split('-')[0] + ' v'));
    Logger.log(pg + ' → ' + t.slice(i, i + 1500));
  }
}

/* ===================== CALENDAR: STRIVEN TASK LINKS ===================== */

/**
 * How step 6 of the daily run behaves. Roll-out:
 *   1. Select a few rows on the Contractor Tracker tab, run menu 5a (dry run): it shows
 *      which event each row would get and the exact line that would be added. Nothing changes.
 *   2. Select the same rows, run menu 5b: the link is added to those events only.
 *   3. When they look right, set mode to 'live' so the daily run links every confirmed row.
 * mode: 'off'    = the daily run skips calendar links;
 *       'dryRun' = the daily run only logs what it would add (execution log);
 *       'live'   = the daily run adds links.
 * onlyTaskIds: when not empty, the daily run (dry run or live) only handles these Striven
 *       task numbers, e.g. [20266, 19975]. Leave [] for all rows.
 */
const CWC_CAL_LINKS = Object.freeze({mode: 'live', onlyTaskIds: []});

/** Menu 5a: dry run for the rows selected on the tracker tab. Changes nothing. */
function contractorCalendarLinksDryRun() {
  const res = contractorLinkTasksOnCalendar({dryRun: true, rows: cwcSelectedTrackerRows_()});
  cwcTryAlert_(res.report);
}
/** Menu 5b: adds the links for the rows selected on the tracker tab only. */
function contractorCalendarLinksSelected() {
  const res = contractorLinkTasksOnCalendar({dryRun: false, rows: cwcSelectedTrackerRows_()});
  cwcTryAlert_(res.report);
}
/** Daily run, step 6: follows CWC_CAL_LINKS.mode and onlyTaskIds. */
function cwcCalendarLinksScheduled_() {
  if (CWC_CAL_LINKS.mode === 'off') return {total: 0, failed: 0};
  return contractorLinkTasksOnCalendar({dryRun: CWC_CAL_LINKS.mode !== 'live',
    taskIds: (CWC_CAL_LINKS.onlyTaskIds || []).map(String)});
}
/**
 * Data-row indexes (0 = sheet row 2) of the cells selected on the Contractor Tracker tab.
 * Throws when the tracker is not the active tab or nothing below the header is selected,
 * so a selected-rows run can never fall back to "every row".
 */
function cwcSelectedTrackerRows_() {
  const book = SpreadsheetApp.getActiveSpreadsheet(), sh = cwcFindTracker_(book);
  const active = book.getActiveSheet();
  if (!active || active.getSheetId() !== sh.getSheetId()) throw new Error('Open the "' + sh.getName() + '" tab and select the rows to check first.');
  const rows = new Set();
  const list = book.getActiveRangeList();
  (list ? list.getRanges() : []).forEach(rg => {
    for (let r = rg.getRow(); r < rg.getRow() + rg.getNumRows(); r++) if (r >= 2 && r <= sh.getLastRow()) rows.add(r - 2);
  });
  if (!rows.size) throw new Error('Select one or more email rows (below the header) on the "' + sh.getName() + '" tab first.');
  return rows;
}

/**
 * STEP 6: STRIVEN TASK LINK ON THE CALENDAR EVENT. Writes to Google Calendar only.
 * For each tracker row with exactly one confirmed contractor task, it finds the
 * job's calendar event (the row's calendar candidate) and adds the task link to the
 * end of the event DESCRIPTION. That is the only change. Title, time, location,
 * guests and colour are left as they are:
 *  - PATCH sends only {description}, with If-Match on the event's etag, so an edit
 *    someone else makes at the same moment is never overwritten;
 *  - sendUpdates=none, so guests are not emailed;
 *  - the existing text is kept and the link is added after it;
 *  - an event that already links to this task is skipped. An event that links to a
 *    DIFFERENT task is reported and left as it is.
 * Rows are skipped, not guessed, when several calendar events or several tasks
 * match. A calendar this account cannot edit (for example Steve's own calendar) is
 * reported once and skipped. Rows that are done are remembered in Script Properties
 * (cwcCalLink:<email id>) so later runs do not read them again.
 */
function contractorLinkTasksOnCalendar(opts) {
  opts = (opts && typeof opts === 'object' && !opts.triggerUid) ? opts : {};
  const dryRun = !!opts.dryRun, onlyRows = opts.rows || null, onlyTasks = (opts.taskIds || []).length ? opts.taskIds : null;
  cwcAcquire_();
  try {
    const sh = cwcFindTracker_(SpreadsheetApp.getActiveSpreadsheet());
    const n = sh.getLastRow() - 1;
    if (n <= 0) return {total: 0, failed: 0, report: 'The tracker has no rows.'};
    const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    const start = head.indexOf(CWC_AUDIT_HEADERS[0]) + 1;
    if (!start) throw new Error('Run "Verify Striven tasks" first.');
    const rows = sh.getRange(2, 1, n, 15).getDisplayValues();
    const audit = sh.getRange(2, start, n, CWC_AUDIT_HEADERS.length).getDisplayValues();
    const props = PropertiesService.getScriptProperties();
    const why = (i, text) => { if (onlyRows) skipped.push('Row ' + (i + 2) + ' (' + rows[i][2] + '): ' + text); };
    const noEdit = {};   // calendarId -> reason, so a read-only calendar is reported once
    const out = [], skipped = [];
    let failed = 0;
    for (let i = 0; i < n; i++) {
      const r = rows[i], a = audit[i];
      if (onlyRows && !onlyRows.has(i)) continue;
      if (!r[4] || (cwcOnly_ && cwcOnly_.indexOf(r[0]) < 0)) { why(i, 'not an email row'); continue; }
      const ids = String(a[0] || '').split('\n').map(x => x.trim()).filter(Boolean);
      const verdict = String(a[CWC_VERDICT] || '');
      if (ids.length !== 1 || !/^\d+$/.test(ids[0])) { why(i, ids.length ? ids.length + ' tasks match; confirm the right one first' : 'no Striven task'); continue; }
      if (onlyTasks && onlyTasks.indexOf(ids[0]) < 0) continue;
      // "ACTION: create a ... task" rows list the job's OTHER tasks (e.g. the install) in this
      // column; only link when the contractor's own task exists (same rule as step 4).
      if (!/^YES/.test(String(a[4] || '')) && !/^CREATED/.test(verdict)) { why(i, 'task ' + ids[0] + ' is not the contractor\'s task (' + verdict.slice(0, 80) + ')'); continue; }
      if (/^(REVIEW|NOT FOUND|SKIPPED|ERROR|INCOMPLETE)/.test(verdict)) { why(i, verdict.slice(0, 120)); continue; }
      const taskId = ids[0], msgId = String(r[4]).split('/').pop();
      const doneKey = 'cwcCalLink:' + msgId;
      const contractorCfg = CWC.contractors.filter(c => c.name === r[0])[0] || {};
      const info = {label: contractorCfg.calLabel || ((contractorCfg.taskType || 'Striven') + ' Task'),
        status: String(a[2] || '').split('\n')[0].split(' / ')[0].trim() || '?',
        title: String(a[1] || '').split('\n')[0].trim() || ('Task ' + taskId)};
      const sig = [taskId, info.status, info.title, 'v2'].join('|');   // re-written when status or title changes
      if (props.getProperty(doneKey) === sig) { why(i, 'calendar already shows task ' + taskId + ' as ' + info.status); continue; }
      const label = r[0] + ' – ' + r[2] + ' (task ' + taskId + ')';
      const contractor = CWC.contractors.filter(c => c.name === r[0])[0];
      if (!contractor) continue;
      if (noEdit[contractor.calendarId]) { skipped.push(label + ': ' + noEdit[contractor.calendarId]); continue; }
      try {
        const res = cwcAddTaskLinkToEvent_(contractor.calendarId, r, taskId, dryRun, info);
        if (res.readOnly) { noEdit[contractor.calendarId] = res.note; skipped.push(label + ': ' + res.note); continue; }
        if (res.skip) { skipped.push(label + ': ' + res.note); continue; }
        if (!dryRun) props.setProperty(doneKey, sig);
        out.push(label + ': ' + res.note);
      } catch (e) {
        failed++;
        out.push(label + ': ERROR ' + (e && e.message || e));
      }
    }
    const report = (dryRun ? 'Calendar links DRY RUN (nothing was changed): ' : 'Calendar links: ') +
      (out.length ? '\n• ' + out.join('\n• ') : 'nothing ' + (dryRun ? 'would be' : 'was') + ' linked.') +
      (skipped.length ? '\nSkipped:\n• ' + skipped.join('\n• ') : '');
    Logger.log(report);
    return {total: dryRun ? 0 : out.length, failed: failed, skipped: skipped.length, report: report};
  } finally { cwcRelease_(); }
}

/**
 * Adds the Striven task link to the description of the row's calendar event.
 * Returns {note, skip?, readOnly?}; throws on unexpected API errors.
 */
function cwcAddTaskLinkToEvent_(calendarId, r, taskId, dryRun, info) {
  info = info || {label: 'Striven Task', status: '?', title: 'Task ' + taskId};
  const titles = cwcUnique_(String(r[11] || '').split('\n').map(l => l.split(' | ')[0].trim()));
  if (!titles.length) return {skip: true, note: 'no calendar event matched this email'};
  if (titles.length > 1) return {skip: true, note: titles.length + ' calendar events match (' + titles.join('; ') + '); add the link by hand'};
  const days = cwcEventDays_(r[12]);   // the matched event's first/last day
  const dayStart = Utilities.parseDate(days.start, CWC.timezone, 'yyyy-MM-dd');
  const dayEnd = Utilities.parseDate(days.end, CWC.timezone, 'yyyy-MM-dd');
  const base = 'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(calendarId) + '/events';
  const auth = {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()};
  const list = UrlFetchApp.fetch(base + '?singleEvents=true&maxResults=250' +
    '&timeMin=' + encodeURIComponent(new Date(dayStart.getTime() - 86400000).toISOString()) +
    '&timeMax=' + encodeURIComponent(new Date(dayEnd.getTime() + 2 * 86400000).toISOString()),
    {headers: auth, muteHttpExceptions: true});
  if (list.getResponseCode() === 403 || list.getResponseCode() === 404)
    return {readOnly: true, note: 'calendar ' + calendarId + ' not readable through the Calendar API (HTTP ' + list.getResponseCode() + '), so links cannot be added there'};
  if (list.getResponseCode() !== 200) throw new Error('calendar read HTTP ' + list.getResponseCode() + ' ' + list.getContentText().slice(0, 150));
  const body = JSON.parse(list.getContentText());
  const role = String(body.accessRole || '');
  if (role && role !== 'owner' && role !== 'writer')
    return {readOnly: true, note: 'this account has "' + role + '" access to calendar ' + calendarId + ', so links cannot be added there'};
  const hits = (body.items || []).filter(it => it.status !== 'cancelled' && String(it.summary || '').trim() === titles[0]);
  if (hits.length !== 1) return {skip: true, note: (hits.length ? hits.length + ' events' : 'no event') + ' titled "' + titles[0] + '" on ' + days.start + (days.end !== days.start ? ' to ' + days.end : '') + '; add the link by hand'};
  return cwcWriteTaskBlock_(calendarId, hits[0], taskId, dryRun, info, days.start);
}

/**
 * Writes this script's task lines on one calendar event (description only, no
 * notifications, If-Match on the etag). ev is an item from the Calendar API events list.
 * Returns {note, skip?, readOnly?}; throws on unexpected API errors.
 */
function cwcWriteTaskBlock_(calendarId, ev, taskId, dryRun, info, dayLabel) {
  const url = CWC.strivenTaskUrl.replace('{id}', taskId);
  const base = 'https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(calendarId) + '/events';
  const auth = {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()};
  const desc = String(ev.description || '');
  dayLabel = dayLabel || String((ev.start && (ev.start.dateTime || ev.start.date)) || '').slice(0, 10);
  const other = cwcUnique_((desc.match(/TaskID=(\d+)/g) || []).map(x => x.slice(7))).filter(x => x !== String(taskId))[0];
  if (other) return {skip: true, note: 'event "' + ev.summary + '" already links to Striven task ' + other + '; left as it is, check which task is right'};
  // The block this script writes (and the one-line form of the first version):
  //   Wood Installation Task: Done
  //   Task #<id> - <task name>   (linked to the Striven task)
  // Always written as HTML so the task name is a link; it starts with "Task #<id> - ".
  const id = String(taskId);
  const isHtml = /<(br|p|div|a|b|i|u|ul|li|span)\b[^>]*>/i.test(desc);
  info = Object.assign({}, info, {title: /^Task #\d+/.test(info.title) ? info.title : 'Task #' + id + ' - ' + info.title});
  const block = cwcCalendarBlock_(info, url, true);
  // A plain-text description becomes HTML with the same text (line breaks kept).
  const toHtml = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>');
  const ours = [
    new RegExp('<b>[^<]*Task: [^<]*</b>\\s*<br\\s*/?>\\s*<a [^>]*href="[^"]*TaskID=' + id + '"[^>]*>[^<]*</a>', 'i'),
    new RegExp('[^\\n<>]*Task: [^\\n]*\\n[^\\n]*\\nhttps?://\\S*TaskID=' + id + '\\b'),
    new RegExp('Striven task ' + id + ': (<a [^>]*TaskID=' + id + '"[^>]*>[^<]*</a>|https?://\\S*TaskID=' + id + '\\b)')];
  const found = ours.map(re => desc.match(re)).filter(Boolean)[0];
  let newDesc, action;
  if (found) {
    if (found[0] === block) return {note: 'event "' + ev.summary + '" already shows ' + info.label + ': ' + info.status + ' (no change)'};
    // only this script's own lines are rewritten
    if (isHtml) newDesc = desc.replace(found[0], block);
    else { const at = desc.indexOf(found[0]); newDesc = toHtml(desc.slice(0, at)) + block + toHtml(desc.slice(at + found[0].length)); }
    action = 'update';
  } else if (desc.indexOf('TaskID=' + id) >= 0) {
    return {note: 'event "' + ev.summary + '" already links to task ' + id + ' (written by hand; left as it is)'};
  } else {
    // Keep the existing text; add the block after it, in the same style (HTML or plain).
    const kept = desc.replace(/\s+$/, '');
    newDesc = kept ? (isHtml ? kept : toHtml(kept)) + '<br><br>' + block : block;
    action = 'add';
  }
  const shown = info.label + ': ' + info.status + ' / ' + info.title;
  if (dryRun) {
    const when = (ev.start && (ev.start.dateTime || ev.start.date)) || dayLabel;
    const tail = (found ? desc.replace(found[0], ' ') : desc).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return {note: 'WOULD ' + (action === 'add' ? 'add to' : 'update the task lines on') + ' event "' + ev.summary + '" (' + String(when).slice(0, 16) + '):' +
      '\n     ' + info.label + ': ' + info.status + '\n     ' + info.title + '  (linked to task ' + id + ')' +
      '\n     description ' + (tail ? 'otherwise ends: "…' + tail.slice(-120) + '"' : 'has no other text') + '; nothing else on the event would change'};
  }
  const res = UrlFetchApp.fetch(base + '/' + encodeURIComponent(ev.id) + '?sendUpdates=none', {
    method: 'patch', contentType: 'application/json', muteHttpExceptions: true,
    headers: Object.assign({'If-Match': ev.etag}, auth), payload: JSON.stringify({description: newDesc})});
  const code = res.getResponseCode(), text = res.getContentText();
  if (code === 403 && /insufficient|scope/i.test(text)) throw new Error('the script has read-only calendar access; appsscript.json needs "https://www.googleapis.com/auth/calendar" (then run any function from the editor and click Allow)');
  if (code === 403 || code === 404) return {readOnly: true, note: 'no edit access to calendar ' + calendarId + ' (HTTP ' + code + ')'};
  if (code === 412) return {skip: true, note: 'event "' + ev.summary + '" was being edited at the same moment; will try again next run'};
  if (code !== 200) throw new Error('calendar update HTTP ' + code + ' ' + text.slice(0, 200));
  const back = String(JSON.parse(text).description || '');
  if (back.indexOf(url) < 0) throw new Error('link did not read back on event "' + ev.summary + '"');
  return {note: (action === 'add' ? 'added to' : 'updated on') + ' event "' + ev.summary + '" (' + dayLabel + '): ' + shown};
}

/** The task lines written to the event: "<label>: <status>" then the task name (linked). */
function cwcCalendarBlock_(info, url, html) {
  if (!html) return info.label + ': ' + info.status + '\n' + info.title + '\n' + url;
  const esc = t => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return '<b>' + esc(info.label) + ': ' + esc(info.status) + '</b><br><a href="' + esc(url) + '">' + esc(info.title) + '</a>';
}

/* ============ CALENDAR: ONE-TIME LINKS FOR ALL EXISTING TASKS ============ */

/** Menu: one-time run, DRY RUN. Shows which event every existing task would be linked to. Changes nothing. */
function contractorCalendarBackfillDryRun() { contractorCalendarBackfill({dryRun: true}); }
/** Menu: one-time run, LIVE (no confirmation pop-up). Result: "Calendar Links Report" tab. */
function contractorCalendarBackfillLive() { contractorCalendarBackfill({dryRun: false}); }

/**
 * ONE-TIME: links every existing Striven task of each contractor's task type (Kawartha:
 * Wood Fireplace Installation, Steve: Custom Work) to its event on that contractor's calendar,
 * whether or not the job's email is on the tracker. Same lines and same safety as step 6
 * (description only, sendUpdates=none, If-Match, events linking another task left alone).
 * Matching, never guessed:
 *   1. an event whose description already links to the task;
 *   2. else events carrying the task's SO number (title, description or location);
 *   3. else events whose title/location contain the task's street address;
 *   several matches -> only those overlapping the task's start..due dates; still not
 *   exactly one -> skipped and listed, unless they all have the same title (a job booked
 *   as one event per day), in which case each of those events gets the lines. An event matched by two tasks is skipped for both.
 * Done tasks are remembered (cwcCalTask:<task id>), so if the 6-minute limit stops a run,
 * running it again continues where it stopped. Full report: View > Execution log.
 */
function contractorCalendarBackfill(opts) {
  opts = (opts && typeof opts === 'object' && !opts.triggerUid) ? opts : {};
  const dryRun = opts.dryRun !== false;
  const deadline = Date.now() + 270000;
  const props = PropertiesService.getScriptProperties();
  const lines = [], counts = {done: 0, same: 0, skipped: 0, failed: 0, left: 0};
  cwcAcquire_();
  try {
    const ctx = {auth: {token: null}, search: Object.create(null), task: Object.create(null), v1: Object.create(null)};
    for (const c of CWC.contractors) {
      const head = c.name + ' (' + c.taskType + ', calendar ' + c.calendarId + ')';
      const model = cwcStrivenTask_(String(c.exampleTaskId), ctx);
      if (!model || !model.type) { lines.push(head + ': model task ' + c.exampleTaskId + ' not readable; skipped'); continue; }
      // 1. Every task of this type.
      const ids = [];
      for (let page = 0; page < 40; page++) {
        const res = cwcStriven_('post', 'v2/tasks/search', {PageIndex: page, PageSize: 100}, ctx);
        if (res.code !== 200) throw new Error('Striven task search HTTP ' + res.code);
        const data = cwcList_(res.json) || [];
        data.filter(t => t.type && t.type.id === model.type.id).forEach(t => ids.push(String(t.id)));
        if (data.length < 100) break;
      }
      // 2. Task details (SO, street, dates, status, title).
      const tasks = [];
      for (const id of cwcUnique_(ids)) {
        if (Date.now() > deadline) { counts.left++; continue; }
        let t = null;
        try { t = cwcStrivenTask_(id, ctx); } catch (e) { counts.failed++; lines.push('Task ' + id + ': ERROR reading it from Striven: ' + (e && e.message || e)); continue; }
        if (!t) continue;
        const title = String(t.title || '');
        // A canceled task is never linked (it would also block the job's real task on the same event).
        if (/cancel/i.test(String((t.status && t.status.name) || ''))) { counts.skipped++; lines.push('Task ' + id + ' "' + title + '": SKIPPED, task is ' + t.status.name); continue; }
        const so = cwcUnique_([String((t.salesOrder && t.salesOrder.number) || '').replace(/^\D*/, '')].concat(cwcOrders_(title))).filter(x => /^\d{4,9}$/.test(x));
        // Street from the title ("SO#… - Name - 12 Main St, City"), else the task's location.
        let street = (title.split(/\s+-\s+/).filter(x => /^\d{1,5}\s+\S/.test(x.trim()))[0] || '').split(',')[0].trim();
        if (!street) {
          const v1 = cwcStrivenV1Task_(id, ctx) || {};
          street = String(v1.locationName || '').replace(/^[^-]*-\s*/, '').split(',')[0].trim();
          if (!/^\d/.test(street)) street = '';
        }
        // Customer name from the title: the part that is not the SO number or the address.
        const name = (title.split(/\s+-\s+/).map(x => x.trim()).filter(x => x.length >= 3 && !/\bSO\s*#?\s*\d|^\d/i.test(x))[0] || '').split(/\s+c\/o\s+/i)[0];
        tasks.push({id: id, name: name, title: title || ('Task ' + id), status: String((t.status && t.status.name) || '?'), so: so, street: street,
          start: cwcDate_(t.startDateTime), due: cwcDate_(t.dueDateTime) || cwcDate_(t.startDateTime)});
      }
      if (!tasks.length) { lines.push(head + ': no tasks of this type'); continue; }
      // 3. The calendar's events around those tasks (one read; with id, etag and description).
      const dates = tasks.map(t => t.start).filter(Boolean).map(d => d.getTime());
      const now = Date.now(), from = new Date(Math.max(Math.min.apply(null, dates.concat([now])) - 90 * 86400000, now - 3 * 365 * 86400000));
      const to = new Date(Math.max.apply(null, dates.concat([now])) + 90 * 86400000);
      const cal = cwcListCalendarEvents_(c.calendarId, from, to);
      if (cal.error) { lines.push(head + ': ' + cal.error + '; ' + tasks.length + ' tasks skipped'); counts.skipped += tasks.length; continue; }
      if (cal.readOnly) lines.push(head + ': this account has "' + cal.role + '" access, so links cannot be added' + (dryRun ? ' (matches shown anyway)' : '; skipped'));
      const events = cal.items;
      // 4. Match each task to one event.
      const near = (ev, t) => {
        if (!t.start) return false;
        const s = new Date((ev.start && (ev.start.dateTime || ev.start.date)) || 0).getTime();
        const e = new Date((ev.end && (ev.end.dateTime || ev.end.date)) || s).getTime();
        return s <= t.due.getTime() + 86400000 && e >= t.start.getTime() - 86400000;
      };
      const plan = [], byEvent = {};
      for (const t of tasks) {
        let hits = events.filter(ev => new RegExp('TaskID=' + t.id + '\\b').test(String(ev.description || '')));
        let how = 'already linked';
        if (!hits.length && t.so.length) { hits = events.filter(ev => cwcOrders_([ev.summary, ev.description, ev.location].join(' ')).some(n => t.so.indexOf(n) >= 0)); how = 'SO ' + t.so.join('/'); }
        if (!hits.length && t.street) {
          const n = cwcNormalize_(t.street);
          hits = events.filter(ev => (' ' + cwcNormalize_((ev.location || '') + ' ' + (ev.summary || '')) + ' ').indexOf(' ' + n + ' ') >= 0);
          how = 'address ' + t.street;
        }
        // Last: the customer's name in the event title/description. Full name within 60 days of
        // the task's start; surname alone only within 3 days of it.
        if (!hits.length && t.name && t.start) {
          const evText = ev => ' ' + cwcNormalize_((ev.summary || '') + ' ' + String(ev.description || '').replace(/<[^>]+>/g, ' ')) + ' ';
          const within = (ev, days) => { const s0 = new Date((ev.start && (ev.start.dateTime || ev.start.date)) || 0).getTime();
            return Math.abs(s0 - t.start.getTime()) <= days * 86400000; };
          const full = cwcNormalize_(t.name);
          hits = events.filter(ev => full.length >= 6 && within(ev, 60) && evText(ev).indexOf(' ' + full + ' ') >= 0);
          how = 'name ' + t.name;
          const sur = (full.split(' ').filter(w => w.length >= 3 && !/^(and|inc|ltd|the|construction|homes?)$/.test(w)).pop() || '');
          if (!hits.length && sur) { hits = events.filter(ev => within(ev, 3) && evText(ev).indexOf(' ' + sur + ' ') >= 0); how = 'surname ' + sur + ' within 3 days of the task date'; }
        }
        if (hits.length > 1) { const close = hits.filter(ev => near(ev, t)); if (close.length) hits = close; }
        const label = 'Task ' + t.id + ' "' + t.title + '" (' + t.status + ')';
        // A job booked as one event per day (same title on each day): all those events get the lines.
        const sameJob = hits.length > 1 && hits.length <= 10 && cwcUnique_(hits.map(ev => String(ev.summary || '').trim().toLowerCase())).length === 1;
        if (hits.length !== 1 && !sameJob) {
          counts.skipped++;
          lines.push(label + ': SKIPPED, ' + (hits.length ? hits.length + ' events match by ' + how + ' (' + hits.slice(0, 4).map(cwcEventLabel_).join('; ') + ')' : 'no event found (SO ' + (t.so.join('/') || '-') + ', address ' + (t.street || '-') + ')'));
          continue;
        }
        hits.forEach(ev => {
          plan.push({t: t, ev: ev, how: how + (sameJob ? ', ' + hits.length + ' days of the same job' : ''), label: label});
          (byEvent[ev.id] = byEvent[ev.id] || []).push(t.id);
        });
      }
      // 5. Write (or preview).
      for (const p of plan) {
        const shared = byEvent[p.ev.id];
        if (shared.length > 1) { counts.skipped++; lines.push(p.label + ': SKIPPED, event ' + cwcEventLabel_(p.ev) + ' also matches task(s) ' + shared.filter(x => x !== p.t.id).join(', ')); continue; }
        const info = {label: c.calLabel || (c.taskType + ' Task'), status: p.t.status, title: p.t.title};
        const key = 'cwcCalTask:' + p.t.id + ':' + p.ev.id, sig = [p.t.id, info.status, info.title, p.ev.id, 'v2'].join('|');
        if (props.getProperty(key) === sig) { counts.same++; continue; }
        if (cal.readOnly) { counts.skipped++; lines.push(p.label + ': matches ' + cwcEventLabel_(p.ev) + ' by ' + p.how + ', but the calendar is read-only'); continue; }
        if (Date.now() > deadline) { counts.left++; continue; }
        try {
          const res = cwcWriteTaskBlock_(c.calendarId, p.ev, p.t.id, dryRun, info);
          if (res.skip || res.readOnly) { counts.skipped++; lines.push(p.label + ': SKIPPED, ' + res.note); continue; }
          if (/\(no change\)|written by hand/.test(res.note)) counts.same++; else counts.done++;
          if (!dryRun) props.setProperty(key, sig);
          lines.push(p.label + ' [matched by ' + p.how + ']: ' + res.note);
        } catch (e) { counts.failed++; lines.push(p.label + ': ERROR ' + (e && e.message || e)); }
      }
    }
  } finally { cwcRelease_(); }
  const summary = (dryRun ? 'ONE-TIME calendar links, DRY RUN (nothing was changed): ' + counts.done + ' events would get task lines'
                          : 'ONE-TIME calendar links: ' + counts.done + ' events updated') +
    ', ' + counts.same + ' already up to date, ' + counts.skipped + ' skipped, ' + counts.failed + ' errors' +
    (counts.left ? '. STOPPED at the time limit with ' + counts.left + ' tasks left: run it again to continue' : '') +
    '.\nFull list: the "Calendar Links Report" tab (also in Extensions > Apps Script > Executions).\n\n' + lines.join('\n');
  for (let i = 0; i < summary.length; i += 7000) Logger.log(summary.slice(i, i + 7000));
  cwcReportTab_('Calendar Links Report', summary);
  return {summary: summary, counts: counts};
}

/** All events of a calendar in a window, through the Calendar API: {items, role, readOnly, error}. */
function cwcListCalendarEvents_(calendarId, from, to) {
  const items = [];
  let pageToken = '', role = '';
  do {
    const res = UrlFetchApp.fetch('https://www.googleapis.com/calendar/v3/calendars/' + encodeURIComponent(calendarId) + '/events' +
      '?singleEvents=true&maxResults=2500&timeMin=' + encodeURIComponent(from.toISOString()) + '&timeMax=' + encodeURIComponent(to.toISOString()) +
      (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''),
      {headers: {Authorization: 'Bearer ' + ScriptApp.getOAuthToken()}, muteHttpExceptions: true});
    if (res.getResponseCode() !== 200) return {items: [], error: 'calendar not readable (HTTP ' + res.getResponseCode() + ')'};
    const body = JSON.parse(res.getContentText());
    role = role || String(body.accessRole || '');
    (body.items || []).filter(it => it.status !== 'cancelled').forEach(it => items.push(it));
    pageToken = body.nextPageToken || '';
  } while (pageToken);
  return {items: items, role: role, readOnly: !!role && role !== 'owner' && role !== 'writer'};
}
function cwcEventLabel_(ev) {
  return '"' + (ev.summary || '(no title)') + '" ' + String((ev.start && (ev.start.dateTime || ev.start.date)) || '').slice(0, 10);
}

/* ===================== SCHEDULED END-TO-END RUN ===================== */
const CWC_SCHEDULE = Object.freeze({
  handler: 'contractorAutoRun',
  contractors: ['Steve Jensen', 'Kawartha / Jamie'],   // who the scheduled run handles
  // Once a day. Apps Script starts a daily trigger at some minute within runHour (Toronto).
  // Each run checks emails since the last completed check, so nothing between runs is missed.
  runHour: 7,
  startHour: 6, endHour: 22,       // safety guard: a scheduled run outside these hours does nothing
  notifyEveryRun: false            // false: email only when something changed or failed
});

/**
 * Steve Jensen email → Striven Custom Work task, end to end, no prompts:
 *  1. add new Steve emails to the tracker   2. verify Striven
 *  3. create missing Custom Work tasks      4. complete them (details, files, Done last)
 *  5. verify again so each row shows the final result
 *  6. add each confirmed task's Striven link to its calendar event (description only).
 * Runs from the time trigger installed by contractorInstallSchedule.
 */
function contractorAutoRunSteve(e) { return contractorAutoRun(e); }   // old trigger name
function contractorAutoRun(e) {
  const scheduled = !!(e && e.triggerUid);   // menu/editor runs: always run and always email
  const hour = Number(Utilities.formatDate(new Date(), CWC.timezone, 'H'));
  if (scheduled && (hour < CWC_SCHEDULE.startHour || hour >= CWC_SCHEDULE.endHour)) return;   // outside working hours
  cwcOnly_ = CWC_SCHEDULE.contractors.slice();
  cwcPreflightResult_ = {};
  cwcRunNotes_ = {};
  cwcAcquire_();
  const log = [], started = new Date();
  let before = {}, failed = null;
  try { before = cwcSnapshot_(); } catch (e) {}
  try {
    const step = (name, fn) => {
      try {
        const res = fn();
        if (res && res.failed) log.push(name + ': ' + res.failed + ' of ' + res.total + ' FAILED (see tracker)');
        else log.push(name + ': ok' + (res && res.total ? ' (' + res.total + ')' : ''));
      }
      catch (e) { log.push(name + ': ' + (e && e.message || e)); throw e; }
    };
    step('1 weekly check', contractorWeeklyCheck);
    step('2 verify', contractorAuditStrivenCandidates);
    // Pre-flight: confirm every Striven endpoint and the model task for each contractor.
    // Contractors that fail are still checked (steps 1, 2, 5) but nothing is written for them.
    const all = cwcOnly_.slice(), ready = [];
    for (const name of all) {
      const c = CWC.contractors.filter(x => x.name === name)[0];
      const pf = cwcPreflight_(c);
      cwcPreflightResult_[name] = pf;
      log.push('preflight ' + name + ': ' + (pf.ok ? 'ok' : 'BLOCKED – ' + pf.problems.join('; ')));
      if (pf.ok) ready.push(name);
    }
    cwcOnly_ = ready;
    if (ready.length) {
      step('3 create', contractorCreateMissingTasks);
      step('4 complete', contractorCompleteTasks);
    }
    cwcOnly_ = all;
    step('5 verify', contractorAuditStrivenCandidates);
    step('6 calendar links (' + CWC_CAL_LINKS.mode + ')', cwcCalendarLinksScheduled_);
  } catch (e) {
    failed = e;
  } finally {
    Logger.log('Scheduled run (' + cwcOnly_.join(', ') + '): ' + log.join(' | '));
    try { cwcNotifyRun_(started, before, log, failed, !scheduled); } catch (e) { Logger.log('Notification failed: ' + e); }
    cwcRelease_();
    cwcOnly_ = null;
  }
  if (failed) throw failed;   // still marks the run as failed in Executions
}

/** Tracker rows for the scheduled contractors, keyed by email link. */
function cwcSnapshot_() {
  const book = SpreadsheetApp.getActiveSpreadsheet(), sh = book.getSheetByName(CWC.sheetName);
  if (!sh || sh.getLastRow() < 2) return {};
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const start = head.indexOf(CWC_AUDIT_HEADERS[0]) + 1;
  const n = sh.getLastRow() - 1;
  const rows = sh.getRange(2, 1, n, 15).getDisplayValues();
  const audit = start ? sh.getRange(2, start, n, CWC_AUDIT_HEADERS.length).getDisplayValues() : rows.map(() => []);
  const out = {};
  rows.forEach((r, i) => {
    if (!r[4] || (cwcOnly_ && cwcOnly_.indexOf(r[0]) < 0)) return;
    out[r[4]] = {contractor: r[0], date: r[1], subject: r[2], link: r[4], address: String(r[10] || '').split('\n')[0].trim(), taskIds: String(audit[i][0] || '').split('\n')[0],
      status: audit[i][2] || '', verdict: audit[i][CWC_VERDICT] || '', files: audit[i][7] || ''};
  });
  return out;
}

/**
 * Emails a short notice in the TMV3 notification format. Only what needs a person:
 * each job without a finished Striven task, why in plain words, and what to do.
 * Jobs handled this run get one line each; everything else is a single count.
 */
function cwcNotifyRun_(started, before, log, failed, always) {
  const after = cwcSnapshot_();
  const changed = Object.keys(after).filter(k => !before[k] || before[k].verdict !== after[k].verdict);
  const open = Object.keys(after).filter(k => !/^(OK|SKIPPED)/.test(after[k].verdict));
  const blocked = Object.keys(cwcPreflightResult_).filter(k => !cwcPreflightResult_[k].ok);
  const noTask = Object.keys(after).filter(k => !/^(OK|SKIPPED)/.test(after[k].verdict) &&
    (!/^\d+$/.test(after[k].taskIds) || /^(NOT FOUND|REVIEW|ACTION: create|ERROR)/.test(after[k].verdict)));
  const done = changed.filter(k => /^OK/.test(after[k].verdict));
  if (!failed && !done.length && !open.length && !blocked.length && !always && !CWC_SCHEDULE.notifyEveryRun) return;
  const attention = !!failed || blocked.length > 0 || open.length > 0;
  const cfg = name => CWC.contractors.filter(c => c.name === name)[0] || {};
  const day = d => { try { return Utilities.formatDate(Utilities.parseDate(d, CWC.timezone, 'yyyy-MM-dd h:mm a'), CWC.timezone, 'MMM d'); } catch (e) { return String(d).slice(0, 10); } };
  const job = a => (a.address || a.subject) + ' (' + a.contractor + ', email ' + day(a.date) + ')';
  const blocks = [];
  if (failed) blocks.push({lines: ['The run stopped with an error: ' + String(failed && failed.message || failed), 'Run "Run automation now" again; if it repeats, check View > Executions.']});
  if (blocked.length) blocks.push({lines: ['Nothing was written to Striven for ' + blocked.join(', ') + ': ' + blocked.map(b => cwcPreflightResult_[b].problems.join('; ')).join(' / ')]});
  open.forEach((k, n) => {
    const a = after[k], type = cfg(a.contractor).taskType || 'contractor';
    const why = cwcPlainReason_(cwcRunNotes_[k] || a.verdict);
    const todo = noTask.indexOf(k) >= 0
      ? 'Create the ' + type + ' task in Striven' + (/customer|location|address/i.test(why) ? ' under the right customer and location' : '') + '. The next run finds it, attaches the email files and marks it Done.'
      : 'Open the task in Striven and fix the above; the next run checks it again.';
    blocks.push({lines: [(n + 1) + '. ' + job(a), 'Why: ' + why, 'To do: ' + todo],
      links: [['Open email', a.link]].concat(/^\d+$/.test(a.taskIds) ? [['Open Striven task', CWC.strivenTaskUrl.replace('{id}', a.taskIds)]] : [])});
  });
  if (done.length) blocks.push({lines: ['Done this run:'].concat(done.map(k => { const a = after[k], note = cwcRunNotes_[k] || '';
      return '• ' + job(a) + ': task ' + a.taskIds + (/^CREATED/.test(note) ? ' created' : '') + ', ' + (a.status.split(' / ')[0] || 'ok'); })),
    links: done.map(k => ['Task ' + after[k].taskIds, CWC.strivenTaskUrl.replace('{id}', after[k].taskIds)])});
  const since = Date.now() - CWC.lookbackDays * 86400000;
  const recent = Object.keys(after).filter(k => { try { return Utilities.parseDate(after[k].date, CWC.timezone, 'yyyy-MM-dd h:mm a').getTime() >= since; } catch (e) { return false; } });
  if (recent.length) blocks.push({lines: [recent.filter(k => noTask.indexOf(k) < 0).length + ' of ' + recent.length + ' contractor emails from the last ' + CWC.lookbackDays + ' days have their Striven task.']});
  blocks.push({links: [['Open Contractor Tracker', SpreadsheetApp.getActiveSpreadsheet().getUrl()]]});
  const s = open.length > 1;
  const subject = failed ? 'Contractor tasks: run stopped' :
    open.length ? 'Contractor tasks: ' + open.length + ' job' + (s ? 's need' : ' needs') + ' you' :
    done.length ? 'Contractor tasks: ' + done.length + ' done' : 'Contractor tasks: all up to date';
  const headline = failed ? 'The contractor run stopped before finishing.' :
    open.length ? open.length + ' job' + (s ? 's have' : ' has') + ' no finished Striven task, and the script could not fix ' + (s ? 'them' : 'it') + ' on its own.' :
    'All contractor jobs have their Striven task.';
  cwcSendNotice_(subject, headline, attention, blocks);
}

/** Turns a tracker verdict or a create-step note into one plain sentence. */
function cwcPlainReason_(t) {
  t = String(t || '').trim();
  let m;
  if ((m = t.match(/^ERROR creating task: HTTP \d+ (.*)$/))) {
    const msg = (m[1].match(/"message"\s*:\s*"([^"]+)"/) || [])[1] || m[1];
    return 'Striven refused to create the task: ' + msg.replace(/\.?$/, '.');
  }
  if ((m = t.match(/^ERROR (creating|updating) task:? (.*)$/))) return (m[1] === 'creating' ? 'Creating' : 'Updating') + ' the task failed: ' + m[2];
  if ((m = t.match(/^no Striven task for this job, and (.*?)(; create the task in Striven)?$/))) return 'No task could be created because ' + m[1] + '.';
  if (/^NOT FOUND/.test(t)) {
    const so = t.match(/SO (\d+) is in Striven \(customer ([^)]+)\)/) || [];
    return 'No Striven task exists for this job' + (so[1] ? ' (Sales Order ' + so[1] + ', ' + so[2] + ')' : '') + ', and the script could not create one.';
  }
  if ((m = t.match(/^PARTLY UPDATED: task \d+; check: (.*?)(\. Run Verify to confirm\.)?$/))) return 'The task was updated but needs checking: ' + m[1] + '.';
  return t.replace(/ Run Verify to confirm\.?$/, '').slice(0, 300);
}

/**
 * Sends one notification in the same format as the four TMV3 verticals
 * (Pre-Inspection, Install, Delivery, Service): automated-notice line, "Hi <name>,",
 * bold red headline when action is required, short paragraphs, "Open …" links,
 * sender name "Classic Fireplace & BBQ Store", plain-text body alongside the HTML.
 * Recipient: TMV3.OPERATIONS.verticalFailureAlertEmail when that config is in the
 * project, otherwise the account the script runs as.
 */
function cwcSendNotice_(subject, headline, attention, blocks) {
  if (MailApp.getRemainingDailyQuota() < 1) { Logger.log('Mail quota used up; notice not sent: ' + subject); return; }
  const to = (typeof TMV3 !== 'undefined' && TMV3.OPERATIONS && TMV3.OPERATIONS.verticalFailureAlertEmail) || Session.getEffectiveUser().getEmail();
  const first = (typeof tmv3_preInspectionCreatorFirstName_ === 'function') ? tmv3_preInspectionCreatorFirstName_(to)
    : to.split('@')[0].split(/[._-]/)[0].replace(/^./, ch => ch.toUpperCase());
  const esc = (typeof tmv3_preInspectionHtmlEscape_ === 'function') ? tmv3_preInspectionHtmlEscape_
    : t => String(t == null ? '' : t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const notice = 'This is an automated email notification from Classic Fireplace & BBQ Store.';
  const html = '<p><em>This is an automated email notification from Classic Fireplace &amp; BBQ Store.</em></p>' +
    '<p>Hi ' + esc(first) + ',</p>' +
    '<p style="' + (attention ? 'color:#B42318;' : '') + 'font-weight:700;">' + esc(headline) + '</p>' +
    blocks.map(b => (b.lines && b.lines.length ? '<p>' + b.lines.map(esc).join('<br>') + '</p>' : '') +
      (b.links && b.links.length ? '<p>' + b.links.map(l => '<a href="' + esc(l[1]) + '">' + esc(l[0]) + '</a>').join(' &nbsp;|&nbsp; ') + '</p>' : '')).join('');
  const text = notice + '\n\nHi ' + first + ',\n\n' + headline + '\n\n' +
    blocks.map(b => (b.lines || []).join('\n') + ((b.links || []).length ? '\n' + b.links.map(l => l[0] + ': ' + l[1]).join('\n') : '')).join('\n\n');
  MailApp.sendEmail({to: to, subject: subject, body: text, htmlBody: html, name: 'Classic Fireplace & BBQ Store'});
}

/** Run once: installs the schedule (replaces any earlier copy of it). */
function contractorInstallSchedule() {
  contractorRemoveSchedule();
  ScriptApp.newTrigger(CWC_SCHEDULE.handler).timeBased().everyDays(1).atHour(CWC_SCHEDULE.runHour).inTimezone(CWC.timezone).create();
  const text = 'Scheduled ' + CWC_SCHEDULE.handler + ' once a day between ' + CWC_SCHEDULE.runHour + ':00 and ' + (CWC_SCHEDULE.runHour + 1) +
    ':00 Toronto for ' + CWC_SCHEDULE.contractors.join(', ') + '. Any older contractor schedule was removed.';
  Logger.log(text);
  cwcTryAlert_(text);
}

/** Read-only: lists this project's contractor triggers and the next email check window. */
function contractorShowSchedule() {
  const mine = ScriptApp.getProjectTriggers().filter(t => ['contractorAutoRun', 'contractorAutoRunSteve'].indexOf(t.getHandlerFunction()) >= 0);
  const props = PropertiesService.getScriptProperties(), now = new Date();
  const text = (mine.length ? mine.map(t => 'Trigger ' + t.getUniqueId() + ': ' + t.getHandlerFunction() + ' (' + t.getEventType() + ')').join('\n') +
      '\nSet to: once a day, ' + CWC_SCHEDULE.runHour + ':00–' + (CWC_SCHEDULE.runHour + 1) + ':00 Toronto' +
      (mine.length > 1 ? '\n⚠ More than one contractor trigger: run contractorInstallSchedule to keep only the daily one.' : '')
    : 'No contractor schedule installed. Run contractorInstallSchedule (menu: Start schedule).') +
    '\n' + CWC.contractors.map(c => c.name + ': next run checks emails from ' + cwcFormat_(cwcCheckFrom_(c, now, props))).join('\n') +
    '\nNote: the schedule runs as the account that installed it; that account must have approved the Drive permission.';
  Logger.log(text);
  cwcTryAlert_(text);
}
/** Stops the schedule. */
function contractorRemoveSchedule() {
  ScriptApp.getProjectTriggers().filter(t => ['contractorAutoRun', 'contractorAutoRunSteve'].indexOf(t.getHandlerFunction()) >= 0)
    .forEach(t => ScriptApp.deleteTrigger(t));
}

/* ===================== PRE-FLIGHT (Striven set-up checks) ===================== */
let cwcPreflightResult_ = {};
/** What the create step did or why it could not, per email link, for this run's notice. */
let cwcRunNotes_ = {};

/**
 * Read-only checks, per contractor, of everything the automation relies on:
 *  - auth token (POST /accesstoken)              - GET v2/tasks/{id} and v1/tasks/{id} on the model task
 *  - model task type matches the contractor       - other example tasks have the same type
 *  - model task has an assignee (who new tasks are assigned to)
 *  - "mark done" custom fields: none required, or the automation cannot mark Done
 *  - Done status id is known                      - GET v2/tasks/{id}/attachments works
 *  - POST v2/tasks/search works                   - GET v1/employees works (Requested By lookup)
 *  - the contractor's calendar is readable
 * Returns {ok, problems[], notes[]} and never writes to Striven.
 */
function cwcPreflight_(c) {
  const problems = [], notes = [];
  const ctx = {auth: {token: null}, search: Object.create(null), task: Object.create(null), v1: Object.create(null)};
  if (!c) return {ok: false, problems: ['contractor not configured'], notes: notes};
  try {
    try { ctx.auth.token = cwcStrivenToken_(false); } catch (e) { problems.push('Striven login: ' + e.message); throw e; }
    const id = String(c.exampleTaskId || '');
    const t2 = id && cwcStrivenTask_(id, ctx), t1 = id && cwcStrivenV1Task_(id, ctx);
    if (!t2 || !t1) problems.push('model task ' + id + ' not readable');
    else {
      const typeName = (t2.type && t2.type.name) || '';
      notes.push('model ' + id + ': "' + t2.title + '", type ' + typeName + ' (#' + (t2.type && t2.type.id) + '), status ' + (t2.status && t2.status.name));
      if (!c.taskTypeMatch.test(typeName)) problems.push('model task ' + id + ' is "' + typeName + '", not ' + c.taskType);
      for (const other of c.alsoExampleIds || []) {
        const o = cwcStrivenTask_(String(other), ctx);
        if (o && o.type && t2.type && o.type.id !== t2.type.id) problems.push('example ' + other + ' is type "' + o.type.name + '" but model ' + id + ' is "' + typeName + '"');
      }
      const asg = (t2.assignments || []).filter(a => a && a.id);
      if (!asg.length && !t1.assignedVendorId) problems.push('model task ' + id + ' has no assignee or subcontractor');
      else notes.push('assigned to ' + (asg.map(a => a.name + ' (' + a.type + ')').join(', ') || t1.assignedVendorName + ' (subcontractor)'));
      if (c.assignTo) notes.push('new tasks assigned to ' + (c.assignTo.name || c.assignTo.id) + ' (' + c.assignTo.type + ') from settings');
      else if (asg.length && asg.every(a => /pool/i.test(a.type))) notes.push('new tasks go to the "' + asg[0].name + '" pool, as on the reference task');
      const md = cwcMarkDoneList_(t2);
      if (md.length) {
        const rules = Object.keys(CWC.markDoneValues || {}).map(k => k.toLowerCase().replace(/\s+/g, ' ').trim());
        const req = md.filter(f => f.required), noRule = req.filter(f => rules.indexOf(f.name.toLowerCase().replace(/\s+/g, ' ').trim()) < 0);
        if (noRule.length) problems.push('marking Done needs custom fields with no rule in CWC.markDoneValues: ' + noRule.map(f => f.name || f.id).join(', ') + ' (tell Claude what to fill in)');
        notes.push('mark-done fields: ' + cwcDescribeMarkDone_(t2));
      } else notes.push('model task lists no mark-done fields (Done tasks may not show them); required ones are filled from CWC.markDoneValues when marking Done');
      if (/^done$/i.test(CWC.createStatus) && !(t2.status && /^done$/i.test(t2.status.name)))
        notes.push('model task is not Done; Done status id taken from other tasks');
      const att = cwcStriven_('get', 'v2/tasks/' + id + '/attachments', null, ctx);
      if (att.code !== 200) problems.push('attachments endpoint HTTP ' + att.code);
      else notes.push('model has ' + ((cwcList_(att.json) || []).length) + ' attachments');
    }
    const sr = cwcStriven_('post', 'v2/tasks/search', {PageIndex: 0, PageSize: 1}, ctx);
    if (sr.code !== 200) problems.push('task search HTTP ' + sr.code);
    const em = cwcStriven_('get', 'v1/employees', null, ctx);
    if (em.code !== 200) problems.push('employee list HTTP ' + em.code + ' (needed for Requested By)');
    try {
      const ids = cwcCreateIds_(c, ctx);
      if (!ids.statusId) problems.push('status "' + CWC.createStatus + '" id not found');
    } catch (e) { problems.push(e.message); }
    const cal = cwcLoadEvents_(c.calendarId, new Date(Date.now() - 86400000), new Date());
    if (cal.note) problems.push('calendar: ' + cal.note);
  } catch (e) {
    if (!problems.length) problems.push(String(e && e.message || e));
  }
  return {ok: !problems.length, problems: problems, notes: notes};
}

/** Menu: runs the pre-flight for every scheduled contractor and logs/emails the result. Read-only. */
function contractorPreflightReport() {
  const lines = CWC_SCHEDULE.contractors.map(name => {
    const pf = cwcPreflight_(CWC.contractors.filter(x => x.name === name)[0]);
    return name + ': ' + (pf.ok ? 'READY' : 'BLOCKED') + '\n  ' + pf.problems.concat(pf.notes).join('\n  ');
  });
  Logger.log(lines.join('\n\n'));
  const notReady = lines.filter(l => /: BLOCKED/.test(l.split('\n')[0])).length;
  cwcSendNotice_('Contractor automation: ' + (notReady ? 'action required' : 'set-up check'),
    notReady ? 'Contractor automation set-up requires review.' : 'Contractor automation set-up check passed.',
    notReady > 0, lines.map(l => ({lines: l.split('\n').map(x => x.trim())})));
}

/** A contractor email counts as "job completed" if it says so or carries an invoice PDF. */
function cwcIsCompletionEmail_(r) {
  if (/^EXCLUDE/.test(r[13])) return false;                       // receipts / statements
  return /\b(complet\w*|finished|done|invoice)\b/i.test(r[2]) || Number(r[6]) > 0;
}

/**
 * Read-only evidence report for Jamie / Kawartha. Scans existing Striven tasks of the
 * Wood Fireplace Installation type (from model task 19676) and summarises how they are
 * really set up: who they are assigned to (employee / pool / subcontractor), who requests
 * them, title format, whether marking Done needs custom fields, attachments, and any task
 * that mentions Kawartha or Jamie. Logs and emails the result. Writes nothing.
 */
function contractorJamieReport() {
  const c = CWC.contractors.filter(x => x.name === 'Kawartha / Jamie')[0];
  const ctx = {auth: {token: null}, search: Object.create(null), task: Object.create(null), v1: Object.create(null)};
  const model = cwcStrivenTask_(String(c.exampleTaskId), ctx);
  if (!model || !model.type) throw new Error('model task ' + c.exampleTaskId + ' not readable');
  const typeId = model.type.id, lines = [];
  lines.push('Type: ' + model.type.name + ' (#' + typeId + '), model task ' + c.exampleTaskId);

  // 1. Find tasks of this type (search results carry type and status).
  const found = [];
  for (let page = 0; page < 15; page++) {
    const res = cwcStriven_('post', 'v2/tasks/search', {PageIndex: page, PageSize: 100}, ctx);
    const data = res.code === 200 ? (cwcList_(res.json) || []) : [];
    data.filter(t => t.type && t.type.id === typeId).forEach(t => found.push(t));
    if (data.length < 100) break;
  }
  const byStatus = {};
  found.forEach(t => { const k = (t.status && t.status.name) || '?'; byStatus[k] = (byStatus[k] || 0) + 1; });
  lines.push('Tasks of this type found: ' + found.length + ' — ' + Object.keys(byStatus).map(k => k + ' ' + byStatus[k]).join(', '));

  // 2. Details for the most recent Done ones and a few open ones.
  const recent = found.slice().sort((a, b) => String(b.lastUpdatedDate).localeCompare(String(a.lastUpdatedDate)));
  const sample = recent.filter(t => /done/i.test(t.status && t.status.name)).slice(0, 15)
    .concat(recent.filter(t => !/done/i.test(t.status && t.status.name)).slice(0, 5));
  const tally = (m, k) => { m[k] = (m[k] || 0) + 1; };
  const assignees = {}, vendors = {}, requesters = {}, markDone = {}, titles = [];
  const kawartha = [];
  for (const t of sample) {
    const d = cwcStrivenTask_(String(t.id), ctx) || {}, v = cwcStrivenV1Task_(String(t.id), ctx) || {};
    const done = /done/i.test(d.status && d.status.name) ? 'Done' : 'Open';
    (d.assignments || []).forEach(a => tally(assignees, done + ': ' + a.name + ' (' + a.type + ')'));
    if (!(d.assignments || []).length) tally(assignees, done + ': (none)');
    if (v.assignedVendorId) tally(vendors, done + ': ' + v.assignedVendorName + ' (#' + v.assignedVendorId + ')');
    if (d.requestedBy) requesters[t.id + ' [' + done + ']'] = d.requestedBy.name;
    (d.markDoneCustomFields || []).forEach(f => tally(markDone, (f.name || f.id) + (f.isRequired ? ' [required]' : '')));
    if (titles.length < 6) titles.push(t.id + ' [' + done + '] ' + d.title);
    if (/kawartha|jamie|khh/i.test(JSON.stringify(d) + JSON.stringify(v))) kawartha.push(t.id + ' [' + done + '] ' + d.title);
  }
  const show = (label, m) => lines.push(label + ': ' + (Object.keys(m).sort((a, b) => m[b] - m[a]).map(k => k + ' ×' + m[k]).join('; ') || 'none'));
  lines.push('Sampled ' + sample.length + ' tasks (up to 15 most recent Done + 5 open):');
  show('  Assigned to', assignees);
  show('  Subcontractor vendor', vendors);
  lines.push('  Requested by (one per task): ' + (Object.keys(requesters).map(k => k + ' ' + requesters[k]).join('; ') || 'none'));
  show('  Mark-done custom fields', markDone);
  lines.push('  Example titles:\n    ' + titles.join('\n    '));
  lines.push('  Tasks mentioning Kawartha/Jamie: ' + (kawartha.join('; ') || 'none in sample'));

  // 3. Jamie's rows on the tracker.
  const snap = (() => { const keep = cwcOnly_; cwcOnly_ = ['Kawartha / Jamie']; try { return cwcSnapshot_(); } finally { cwcOnly_ = keep; } })();
  const rows = Object.keys(snap).map(k => snap[k]);
  lines.push('Tracker rows for Kawartha / Jamie: ' + rows.length + (rows.length ? '\n    ' + rows.map(r => r.date + ' ' + r.subject + ' → ' + (r.verdict || '(not verified)')).join('\n    ') : ''));

  const text = lines.join('\n');
  Logger.log(text);
  cwcSendNotice_('Contractor automation: Wood Fireplace Installation analysis', 'Wood Fireplace Installation tasks (Jamie / Kawartha): analysis.',
    false, [{lines: text.split('\n').map(x => x.trim())}]);
}

/**
 * One-off for Jamie / Kawartha: every existing Wood Fireplace Installation task
 * (type of model task 19676) gets
 *   1. Requested By = the employee who created the job's calendar event on the Kawartha
 *      calendar (event matched by the task's SO number, else its street address), then
 *   2. status Done (POST v2/tasks/{id}/mark-done) as the last step.
 * Tasks whose calendar event or creator cannot be resolved are still marked Done, with
 * Requested By left as is and the reason reported. Each task is read back afterwards.
 * Results are logged and emailed in the standard notification format.
 */
function contractorJamieCloseExisting() {
  const c = CWC.contractors.filter(x => x.name === 'Kawartha / Jamie')[0];
  cwcAcquire_();
  try {
    const ctx = {auth: {token: null}, search: Object.create(null), task: Object.create(null), v1: Object.create(null)};
    const model = cwcStrivenTask_(String(c.exampleTaskId), ctx);
    if (!model || !model.type) throw new Error('model task ' + c.exampleTaskId + ' not readable');
    const typeId = model.type.id;
    const ids = cwcCreateIds_(c, ctx);
    if (!ids.statusId) throw new Error('Done status id not found');
    // All tasks of this type.
    const tasks = [];
    for (let page = 0; page < 15; page++) {
      const res = cwcStriven_('post', 'v2/tasks/search', {PageIndex: page, PageSize: 100}, ctx);
      const data = res.code === 200 ? (cwcList_(res.json) || []) : [];
      data.filter(t => t.type && t.type.id === typeId).forEach(t => tasks.push(t.id));
      if (data.length < 100) break;
    }
    // Employee directory for Requested By.
    const emRes = cwcStriven_('get', 'v1/employees', null, ctx);
    const employees = (cwcList_(emRes.json) || []).map(e => ({id: Number(e.Id || e.id || 0), name: String(e.Name || e.name || ''),
      email: String(e.Email || e.email || e.EmailAddress || e.emailAddress || '').trim().toLowerCase()})).filter(e => e.id && e.email);
    const results = [];
    for (const id of tasks) {
      const t = cwcStrivenTask_(String(id), ctx) || {};
      const v1 = cwcStrivenV1Task_(String(id), ctx) || {};
      const lines = ['Task ' + id + ': ' + t.title, 'Status before: ' + (t.status && t.status.name) + '; Requested By before: ' + (t.requestedBy && t.requestedBy.name)];
      try {
        // 1. Requested By from the calendar event creator.
        const so = (t.salesOrder && t.salesOrder.number) || '';
        const street = String(v1.locationName || '').replace(/^[^-]*-\s*/, '').split(',')[0].trim();
        const centre = t.startDateTime ? new Date(t.startDateTime) : new Date();
        const span = 120 * 86400000;
        const evs = cwcLoadEvents_(c.calendarId, new Date(centre.getTime() - span), new Date(centre.getTime() + span)).events;
        const ev = evs.filter(e => so && cwcOrders_(e.title + ' ' + e.desc).indexOf(so) >= 0)[0] ||
                   evs.filter(e => street && cwcNormalize_(e.title + ' ' + e.loc).indexOf(cwcNormalize_(street)) >= 0)[0];
        const emp = ev && ev.creator && employees.filter(e => e.email === ev.creator)[0];
        if (!ev) lines.push('Requested By unchanged: no calendar event found for SO ' + (so || '-') + ' / ' + (street || '-'));
        else if (!emp) lines.push('Requested By unchanged: event "' + ev.title + '" creator ' + (ev.creator || '(none)') + ' is not a Striven employee');
        else if (t.requestedBy && t.requestedBy.id === emp.id) lines.push('Requested By already ' + emp.name + ' (created event "' + ev.title + '")');
        else { cwcStrivenUpdateTask_(t, {requestedBy: {id: emp.id, type: 'employee'}}, ctx); lines.push('Requested By → ' + emp.name + ' (created event "' + ev.title + '")'); }
        // 2. Done, last.
        delete ctx.task[String(id)];
        const now = cwcStrivenTask_(String(id), ctx) || t;
        if (!now.status || now.status.id !== ids.statusId) cwcStrivenUpdateTask_(now, {status: {id: ids.statusId}}, ctx);
        delete ctx.task[String(id)];
        const back = cwcStrivenTask_(String(id), ctx) || {};
        lines.push('Read back: status ' + (back.status && back.status.name) + ', Requested By ' + (back.requestedBy && back.requestedBy.name) +
          ((back.status && back.status.id === ids.statusId) ? '' : '  ⚠ NOT Done'));
      } catch (e) { lines.push('ERROR: ' + (e && e.message || e)); }
      results.push({lines: lines, links: [['Open Striven task', CWC.strivenTaskUrl.replace('{id}', id)]]});
    }
    Logger.log(results.map(r => r.lines.join('\n')).join('\n\n'));
    const bad = results.filter(r => r.lines.some(l => /ERROR|NOT Done|unchanged/.test(l))).length;
    cwcSendNotice_('Contractor automation: ' + (bad ? 'action required' : 'run complete'),
      bad ? 'Wood Fireplace Installation tasks: ' + bad + ' of ' + results.length + ' need review.'
          : 'Wood Fireplace Installation tasks: all ' + results.length + ' are Done with Requested By from the calendar.',
      bad > 0, results);
  } finally { cwcRelease_(); }
}
