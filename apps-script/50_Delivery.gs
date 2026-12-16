// MIGRATION STAGING ONLY. Source: reconstructed V3 3.12.21. NOT APPROVED FOR DEPLOYMENT.
//
// Delivery audit fixes (2026-12-16), built on the 2026-12-15 live capture:
//  - Sales Order parsing: an ambiguous title (two Sales Orders, a Sales Order plus a different
//    "Order #") returns '' so the event goes to REVIEW. Back/Change/Special Order, Job, Ref,
//    Ticket, Serial/SN, Model, Acct, Permit and similar numbers are removed before any match.
//    Lowercase "so" with no #, : or - needs 5+ digits. A bare 6-digit number that reads as a
//    recent date is ignored.
//  - The customer-name parser removes the same references as the Sales Order parser, and removes
//    staff names only when they stand alone as the assignee part of the title (from config).
//  - tmv3_deliveryAnchorReview_: Step 3 sends a Delivery event to REVIEW when the title's Sales
//    Order disagrees with the order already linked on the event, or when the name in the title
//    shares no word with the Sales Order's customer (hook in tmv3_step3ResolveOrderAnchor_).
//  - The Delivery tab rebuild checks everything before writing, reads it back after, and puts the
//    old rows back if the write fails. Two failed rebuilds in a row email the operator.
//  - Removed tmv3_deliverySweepIntake_ / tmv3_deliveryIntakeAttention_: nothing called them, and
//    their "fall back and keep sweeping" promise is the opposite of what the live cycle does.

// ---------------------------------------------------------------------------------------------
// Shared reference patterns. Both parsers below use these, so they agree on what a Sales Order
// and an "other number" look like.
// ---------------------------------------------------------------------------------------------

// Label for a Sales Order. "SO" also matches lowercase; see tmv3_deliverySoLabelAccepted_.
const TMV3_DELIVERY_SO_LABEL_SRC = '(?:Sales\\s*Order|S\\s*\\/\\s*O|S\\.\\s*O\\.?|SO)';
// Optional "#", "No.", "Number", ":" or "-" between a label and its number.
const TMV3_DELIVERY_NUMBER_MARK_SRC = '\\s*(?:#|No\\.?|Num(?:ber)?\\.?)?\\s*[#:\\-]?\\s*';
// Labels whose numbers are never the Sales Order. Removed before any Sales Order match.
const TMV3_DELIVERY_OTHER_LABEL_SRC =
  '(?:Customer|Cust|Cst|C(?=\\s*#)|Task|Work\\s*Order|W\\s*\\/\\s*O|WO|Purchase\\s*Order|' +
  'P\\s*\\/\\s*O|PO|Invoice|Inv|Quote|Qte|Estimate|Est|Back\\s*-?\\s*Order|B\\s*\\/\\s*O|' +
  'Change\\s*Order|Special\\s*Order|Job|Ref(?:erence)?|Ticket|Tkt|Serial|S\\s*\\/\\s*N|SN|' +
  'Acct|Account|Permit|Lot|Unit|Apt|Suite)';

function tmv3_deliveryOtherNumberRe_() {
  return new RegExp(
    '\\b' + TMV3_DELIVERY_OTHER_LABEL_SRC + TMV3_DELIVERY_NUMBER_MARK_SRC + '\\d{3,10}(?!\\d)', 'gi');
}

// Model numbers are alphanumeric ("Model DVX36", "Model # B36XTE-1").
const TMV3_DELIVERY_MODEL_RE_SRC = '\\bModel\\s*(?:#|No\\.?)?\\s*[#:\\-]?\\s*[A-Z0-9][A-Z0-9\\-\\/]*';

function tmv3_deliverySoRe_() {
  return new RegExp(
    '\\b(' + TMV3_DELIVERY_SO_LABEL_SRC + ')(' + TMV3_DELIVERY_NUMBER_MARK_SRC + ')(\\d{4,8})(?!\\d)', 'gi');
}

// More numbers listed straight after a Sales Order: "SO 585729 & 585730", "SO 585729 / SO 585730".
const TMV3_DELIVERY_SO_LIST_TAIL_RE =
  /^\s*(?:&|\+|,|\/|\band\b)\s*(?:(?:SO|S\/O)\s*)?#?\s*(\d{4,8})(?!\d)/i;

/** Text with phone numbers, links and every non-Sales-Order reference number removed. */
function tmv3_deliveryStripOtherReferences_(text) {
  return tmv3_stripPhonesForOrderParsing_(text)
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(new RegExp(TMV3_DELIVERY_MODEL_RE_SRC, 'gi'), ' ')
    .replace(tmv3_deliveryOtherNumberRe_(), ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Lowercase "so" with no #, :, -, No. or Number counts only with 5+ digits ("so 2025 we…"). */
function tmv3_deliverySoLabelAccepted_(label, mark, digits) {
  if (/sales\s*order/i.test(label)) return true;
  if (label === label.toUpperCase()) return true;
  if (/[#:\-]|no|num/i.test(mark)) return true;
  return digits.length >= 5;
}

/** True when a 6-digit number reads as a date within a year of today (DDMMYY, MMDDYY or YYMMDD). */
function tmv3_deliveryLooksLikeRecentDate_(digits, now) {
  if (!/^\d{6}$/.test(digits)) return false;
  const yy = (now || new Date()).getFullYear() % 100;
  const recent = function(y) { return Math.abs(y - yy) <= 1 || Math.abs(y - yy) >= 99; };
  const valid = function(d, m, y) { return d >= 1 && d <= 31 && m >= 1 && m <= 12 && recent(y); };
  const a = Number(digits.slice(0, 2)), b = Number(digits.slice(2, 4)), c = Number(digits.slice(4, 6));
  return valid(a, b, c) || valid(b, a, c) || valid(c, b, a);
}

function tmv3_deliveryDistinct_(regex, text, group) {
  const found = [];
  let m;
  while ((m = regex.exec(text)) !== null) {
    if (found.indexOf(m[group]) < 0) found.push(m[group]);
    if (m.index === regex.lastIndex) regex.lastIndex++;
  }
  return found;
}

/**
 * Every Sales Order candidate in the text and how the number was chosen. For diagnostics and tests;
 * tmv3_extractLegacyDeliveryOrderNumber_ returns only orderNumber.
 *   source: LABELLED | HASHED | BARE_SIX_DIGIT | NONE
 *   ambiguous: true when more than one distinct candidate was found at the deciding level.
 */
function tmv3_deliveryOrderNumberCandidates_(text, now) {
  const clean = tmv3_deliveryStripOtherReferences_(text);
  const out = {orderNumber:'', source:'NONE', ambiguous:false, candidates:[]};
  if (!clean) return out;

  // 1. Labelled Sales Orders and "Order #": all of them, not only the first.
  const strong = [];
  const add = function(n) { if (strong.indexOf(n) < 0) strong.push(n); };
  const so = tmv3_deliverySoRe_();
  let m;
  while ((m = so.exec(clean)) !== null) {
    if (!tmv3_deliverySoLabelAccepted_(m[1], m[2], m[3])) continue;
    add(m[3]);
    let rest = clean.slice(so.lastIndex), tail;
    while ((tail = rest.match(TMV3_DELIVERY_SO_LIST_TAIL_RE)) !== null) {
      add(tail[1]);
      rest = rest.slice(tail[0].length);
    }
  }
  tmv3_deliveryDistinct_(
    new RegExp('\\bOrder' + TMV3_DELIVERY_NUMBER_MARK_SRC + '(\\d{5,8})(?!\\d)', 'gi'), clean, 1).forEach(add);
  if (strong.length) {
    out.source = 'LABELLED'; out.candidates = strong;
    if (strong.length === 1) out.orderNumber = strong[0]; else out.ambiguous = true;
    return out;
  }

  // 2. Unlabelled "#585729": only when exactly one distinct number.
  const hashed = tmv3_deliveryDistinct_(/#\s*(\d{5,8})(?!\d)/g, clean, 1);
  if (hashed.length) {
    out.source = 'HASHED'; out.candidates = hashed;
    if (hashed.length === 1) out.orderNumber = hashed[0]; else out.ambiguous = true;
    return out;
  }

  // 3. Bare 6-digit number: only when exactly one, and not a recent date.
  const bare = tmv3_deliveryDistinct_(/(?:^|[^\d#])(\d{6})(?!\d)/g, clean, 1)
    .filter(function(n) { return !tmv3_deliveryLooksLikeRecentDate_(n, now); });
  if (bare.length) {
    out.source = 'BARE_SIX_DIGIT'; out.candidates = bare;
    if (bare.length === 1) out.orderNumber = bare[0]; else out.ambiguous = true;
  }
  return out;
}

// Original: 30_Calendar; Function: tmv3_extractLegacyDeliveryOrderNumber_
// Returns the one Sales Order number in the text, or '' when there is none or more than one, so an
// ambiguous event goes to REVIEW instead of being matched to a guessed Sales Order.
function tmv3_extractLegacyDeliveryOrderNumber_(text) {
  return tmv3_deliveryOrderNumberCandidates_(text).orderNumber;
}

// ---------------------------------------------------------------------------------------------
// Customer name from the title
// ---------------------------------------------------------------------------------------------

function tmv3_deliveryEscapeRe_(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
}

/** Staff name patterns, longest first, from TMV3.VERTICALS.Delivery.assignees (the one list). */
function tmv3_deliveryStaffPatterns_() {
  const cfg = (TMV3.VERTICALS && TMV3.VERTICALS.Delivery) || {};
  const out = [];
  (cfg.assignees || []).forEach(function(a) {
    (a.patterns || []).concat(a.name ? [a.name] : []).forEach(function(p) {
      const v = tmv3_clean_(p).toLowerCase();
      if (v && out.indexOf(v) < 0) out.push(v);
    });
  });
  return out.sort(function(a, b) { return b.length - a.length; });
}

function tmv3_deliveryStaffRe_() {
  const patterns = tmv3_deliveryStaffPatterns_();
  if (!patterns.length) return null;
  return new RegExp('\\b(?:' + patterns.map(function(p) {
    return tmv3_deliveryEscapeRe_(p).replace(/\s+/g, '\\s+');
  }).join('|') + ')\\b', 'gi');
}

/** True when the text is only staff names joined by &, /, +, "and", "w/" or "with". */
function tmv3_deliveryIsStaffOnly_(text, staffRe) {
  if (!staffRe) return false;
  staffRe.lastIndex = 0;
  if (!staffRe.test(text)) return false;
  staffRe.lastIndex = 0;
  const rest = text.replace(staffRe, ' ')
    .replace(/\bw\/|\bwith\b|\band\b|[&+\/,()\[\]]/gi, ' ')
    .trim();
  return rest === '';
}

// Time ranges ("2-3", "9:30-11am", "10am – 12pm") and single times ("9am"). A range after Unit,
// Apt, Suite or "#" is an address ("Unit 5-12"), not a time.
const TMV3_DELIVERY_TIME_RANGE_RE = new RegExp(
  '(?<!(?:unit|apt|suite|#)\\s*)\\b(?:[01]?\\d|2[0-3])(?::[0-5]\\d)?\\s*(?:am|pm)?\\s*(?:[-–—]|to)\\s*' +
  '(?:[01]?\\d|2[0-3])(?::[0-5]\\d)?\\s*(?:am|pm)?\\b', 'gi');
const TMV3_DELIVERY_TIME_RE = /\b(?:1[0-2]|0?[1-9])(?::[0-5]\d)?\s*(?:am|pm)\b/gi;
// "Fireplace" and "BBQ" stay when they are part of a business name ("Fire and Ice Fireplace Ltd").
const TMV3_DELIVERY_JOB_WORD_RE = new RegExp(
  '\\b(?:deliver(?:y|ies)|install(?:ation)?|(?:fireplace|bbq)s?' +
  '(?!\\s+(?:&\\s*\\w+\\s+)?(?:ltd|limited|inc|incorporated|corp|corporation|co|company|group|shop|store|' +
  'centre|center|services?|supply|supplies)\\b))\\b', 'gi');

// Original: 30_Calendar; Function: tmv3_deliveryLegacyCustomerName_
function tmv3_deliveryLegacyCustomerName_(title) {
  let text = tmv3_clean_(title);
  if (!text) return '';

  // Same references the Sales Order parser removes, plus the Sales Order itself (with list tails).
  text = tmv3_deliveryStripOtherReferences_(text)
    .replace(new RegExp(
      '\\b' + TMV3_DELIVERY_SO_LABEL_SRC + TMV3_DELIVERY_NUMBER_MARK_SRC + '\\d{4,8}(?!\\d)' +
      '(?:\\s*(?:&|\\+|,|\\/|\\band\\b)\\s*(?:(?:SO|S\\/O)\\s*)?#?\\s*\\d{4,8}(?!\\d))*', 'gi'), ' ')
    .replace(new RegExp('\\bOrder' + TMV3_DELIVERY_NUMBER_MARK_SRC + '\\d{5,8}(?!\\d)', 'gi'), ' ')
    .replace(/#\s*\d{3,8}(?!\d)/g, ' ')
    .replace(/(?:^|\s)\d{5,}(?!\d)/g, ' ')
    .replace(TMV3_DELIVERY_TIME_RANGE_RE, ' ')
    .replace(TMV3_DELIVERY_TIME_RE, ' ');

  // Staff: only a part of the title that is nothing but staff names ("Smith - Jay & SF",
  // "(John) Smith"). "Jay Patel" keeps Jay because Patel is not staff.
  const staffRe = tmv3_deliveryStaffRe_();
  // "attn: John" marks who the delivery is for on our side: a separate part of the title.
  text = text.replace(/\s*\b(?:attn|att|attention)\b\.?\s*:?\s*/gi, ' - ');
  text = text.replace(/[(\[]([^()\[\]]*)[)\]]/g, function(all, inner) {
    return tmv3_deliveryIsStaffOnly_(inner, staffRe) ? ' ' : all;
  });
  text = text
    .split(/\s*[—|]\s*|\s+[-–]\s*|\s*[-–]\s+/)
    .filter(function(part) { return tmv3_clean_(part) && !tmv3_deliveryIsStaffOnly_(part, staffRe); })
    .join(' ');

  return text
    .replace(TMV3_DELIVERY_JOB_WORD_RE, ' ')
    .replace(/[+,\/]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^(?:\s*(?:&|\band\b|[-–—:#.]))+\s*|(?:\s*(?:&|\band\b|[-–—:#]))+\s*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------------------------------------------------------------------------------------------
// Step 3 guard: called from tmv3_step3ResolveOrderAnchor_ for Delivery once the order and its
// Customer are resolved. Returns null to allow, or {code, reason, evidence} to send to REVIEW.
// The new codes are not in tmv3_step4AnchorPendingIdentityAllowed_, so REVIEW here means no write.
// Script property TMV3_DELIVERY_SO_NAME_CHECK=OFF turns off the name check (not the link check).
// ---------------------------------------------------------------------------------------------

const TMV3_DELIVERY_NAME_STOP_WORDS = Object.freeze([
  'and', 'the', 'of', 'ltd', 'limited', 'inc', 'incorporated', 'corp', 'corporation', 'co', 'company',
  'mr', 'mrs', 'ms', 'miss', 'dr', 'residence', 'res', 'home', 'house', 'cottage', 'unit', 'site',
  'customer', 'client', 'new', 'job'
]);

function tmv3_deliveryNameTokens_(value) {
  return tmv3_clean_(value).toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/['’`]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(function(t) {
      return t.length >= 2 && !/^\d+$/.test(t) && TMV3_DELIVERY_NAME_STOP_WORDS.indexOf(t) < 0;
    });
}

/** True when the two names share a word, or one word of 4+ letters starts the other ("Thompson" / "Thompsons"). */
function tmv3_deliveryNamesAgree_(calendarName, customerName) {
  const a = tmv3_deliveryNameTokens_(calendarName), b = tmv3_deliveryNameTokens_(customerName);
  return a.some(function(x) {
    return b.some(function(y) {
      if (x === y) return true;
      const shorter = x.length <= y.length ? x : y, longer = x.length <= y.length ? y : x;
      return shorter.length >= 4 && longer.indexOf(shorter) === 0;
    });
  });
}

function tmv3_deliveryAnchorReview_(record, order, customer) {
  const linkedId = tmv3_clean_(record && record.existingOrderId);
  const fromLink = !!linkedId && tmv3_clean_(order && order['Order ID']) === linkedId;
  const titleNumber = tmv3_clean_(record && record.orderNumber);
  const orderNumber = tmv3_clean_(order && order['Order Number']);

  // The event links one order but its title names another: re-booked or corrected event.
  if (fromLink && titleNumber && orderNumber && titleNumber !== orderNumber) {
    return {
      code:'DELIVERY_TITLE_SO_LINK_CONFLICT',
      reason:'The Calendar title names Sales Order ' + titleNumber + ' but the event links Sales Order ' +
        orderNumber + '. Fix the title or the link.',
      evidence:['TITLE_ORDER_NUMBER_DIFFERS_FROM_LINKED_ORDER']
    };
  }

  // The order came from a number parsed out of the text: its Customer must match the title's name.
  if (!fromLink) {
    let enabled = true;
    try {
      enabled = String(PropertiesService.getScriptProperties()
        .getProperty('TMV3_DELIVERY_SO_NAME_CHECK') || 'ON').toUpperCase() !== 'OFF';
    } catch (ignored) {}
    const calendarName = tmv3_clean_(record && record.calendarCustomerName);
    const customerName = tmv3_clean_(customer && customer['Name']);
    if (enabled && tmv3_deliveryNameTokens_(calendarName).length && customerName &&
        !tmv3_deliveryNamesAgree_(calendarName, customerName)) {
      return {
        code:'DELIVERY_SO_CUSTOMER_NAME_MISMATCH',
        reason:'Sales Order ' + orderNumber + ' belongs to "' + customerName + '", which shares no name with "' +
          calendarName + '" in the Calendar title. Check the Sales Order number.',
        evidence:['ORDER_CUSTOMER_NAME_DOES_NOT_MATCH_TITLE']
      };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Automation entry points
// ---------------------------------------------------------------------------------------------

// Original: 60_Automation; Function: tmv3_runDeliveryAutomation
// Manual run from the editor. The installed path is the ordered slot chain (20_Master_Triggers.gs).
function tmv3_runDeliveryAutomation() {const r=tmv3_runFullVerticalSweep_('Delivery');Logger.log(JSON.stringify(r));return r;}

// Original: 60_Automation; Functions: tmv3_deliveryCheck0800 / 1300 / 1700
// Per-workflow slot handlers from before 2026-11-20. Still callable by hand; no longer installed
// (see tmv3_legacyVerticalSlotHandlers_).
function tmv3_deliveryCheck0800() { return tmv3_standardVerticalSlot_('Delivery','08:00'); }
function tmv3_deliveryCheck1300() { return tmv3_standardVerticalSlot_('Delivery','13:00'); }
function tmv3_deliveryCheck1700() { return tmv3_standardVerticalSlot_('Delivery','17:00'); }

// Original: 60_Automation; Function: tmv3_deliverySweepContinue
// Follow-on runs are retired: TMV3_VERTICAL_FOLLOW_ON is {} (operator 2026-11-18). An unfinished
// Delivery sweep continues in the slot chain's next pass. Kept so a leftover one-off trigger that
// points here exits cleanly, and so it is safe if follow-ons are ever re-enabled.
function tmv3_deliverySweepContinue(){
  try { tmv3_verticalClearFollowOn_('Delivery'); } catch (ignored) {}
  const enabled = typeof TMV3_VERTICAL_FOLLOW_ON !== 'undefined' && !!TMV3_VERTICAL_FOLLOW_ON.Delivery;
  if (!enabled) return {status:'RETIRED_OUTSIDE_STANDARD_SLOTS',writes:0};
  let result;
  try { result = tmv3_runFullVerticalSweep_('Delivery',{followOn:true}) || {status:'NO_RESULT'}; }
  catch (err) { result = {status:'ATTENTION',error:String(err && err.message || err).slice(0,300),writes:0}; }
  try {
    tmv3_audit_('Delivery','','','FOLLOW_ON_RUN',result.status,
      tmv3_verticalRunSummary_('FOLLOW_ON',result,1));
  } catch (ignored) {}
  return result;
}

// ---------------------------------------------------------------------------------------------
// Delivery tab rebuild
// Called by tmv3_verticalProductionCycle_ only when a new Delivery sweep starts. A thrown error
// stops that sweep (VERTICAL_INTAKE_REFRESH_FAILED_NO_SWEEP); the next slot tries again.
// No Striven or Calendar writes.
// ---------------------------------------------------------------------------------------------

const TMV3_DELIVERY_VIEW_FAILURES_KEY = 'TMV3_DELIVERY_VIEW_FAILURES';
const TMV3_DELIVERY_VIEW_ALERT_AFTER = 2;

function tmv3_deliveryRefreshView_(reason) {
  const props = PropertiesService.getScriptProperties();
  let result;
  try {
    result = tmv3_deliveryRebuildTab_(reason);
  } catch (err) {
    tmv3_deliveryRecordViewFailure_(err);
    throw err;
  }
  try {
    props.setProperty('TMV3_DELIVERY_VIEW_LAST_SUCCESS', JSON.stringify(result));
    props.deleteProperty(TMV3_DELIVERY_VIEW_FAILURES_KEY);
  } catch (ignored) {}
  return result;
}

function tmv3_deliveryConfigDays_(value, fallback, name) {
  const n = value === undefined || value === null || value === '' ? fallback : Number(value);
  if (!isFinite(n) || n < 0 || n > 3660) throw Error('DELIVERY_CONFIG_INVALID:' + name + '=' + value);
  return Math.floor(n);
}

function tmv3_deliveryRebuildTab_(reason) {
  const cfg = TMV3.VERTICALS.Delivery;
  const lookback = tmv3_deliveryConfigDays_(cfg.lookbackDays, 0, 'lookbackDays');
  const lookahead = tmv3_deliveryConfigDays_(cfg.lookaheadDays, 365, 'lookaheadDays');
  const start = new Date(), end = new Date();
  start.setDate(start.getDate() - lookback); start.setHours(0, 0, 0, 0);
  end.setDate(end.getDate() + lookahead); end.setHours(23, 59, 59, 999);

  // 1. Build every row in memory. Nothing on the sheet changes until all of it has passed.
  const input = [];
  tmv3_verticalCalendars_('Delivery', cfg).forEach(function(calCfg) {
    const calendar = CalendarApp.getCalendarById(calCfg.calendarId);
    if (!calendar) throw Error('DELIVERY_CALENDAR_UNAVAILABLE:' + calCfg.calendarId);
    const resolved = Object.assign({}, calCfg, {calendarName:calendar.getName()});
    calendar.getEvents(start, end).forEach(function(event) {
      const record = tmv3_calendarEvent_('Delivery', cfg, resolved, event, {applyEligibility:false});
      if (record) input.push(record);
    });
  });
  const records = tmv3_mergeLogicalCalendarRecords_(input);
  const stage2 = tmv3_step2CalendarRecords_(records);
  const stage3 = tmv3_step3BusinessAnchorRecords_(stage2, tmv3_step3AnchorIndex_());
  const stage4 = tmv3_step4IdentityRecords_(stage3, tmv3_step4IdentityIndex_());
  const stage5 = tmv3_step5TaskRecords_(stage4, tmv3_step5TaskIndex_());
  const startMs = function(d) { const t = new Date(d && d.start).getTime(); return isFinite(t) ? t : Infinity; };
  const decisions = tmv3_step6DecisionRecords_(stage5).sort(function(a, b) {
    const d = startMs(a) - startMs(b);
    if (d) return d;
    return String(a.eventId || a.logicalKey || '').localeCompare(String(b.eventId || b.logicalKey || ''));
  });

  const headers = TMV3_STEP1_HEADERS.slice();
  const idCol = headers.indexOf('Event ID');
  if (idCol < 0) throw Error('DELIVERY_VIEW_HEADERS_MISSING_EVENT_ID');
  const rows = decisions.map(tmv3_step6OperatorRow_);
  const expectedIds = rows.map(function(row, i) {
    if (!Array.isArray(row) || row.length !== headers.length)
      throw Error('DELIVERY_VIEW_ROW_SHAPE_INVALID_NO_WRITE:row ' + (i + 2));
    const id = tmv3_clean_(row[idCol]);
    if (!id) throw Error('DELIVERY_VIEW_ROW_WITHOUT_EVENT_ID_NO_WRITE:row ' + (i + 2));
    return id;
  });

  // 2. Keep the current tab, write, read back. Put the old rows back if anything fails.
  const sh = tmv3_sheet_(cfg.sheet);
  const prior = sh.getLastRow();
  const backup = prior ? sh.getRange(1, 1, prior, Math.max(1, sh.getLastColumn())).getValues() : [];
  try {
    tmv3_replaceRows_(cfg.sheet, headers, rows);
    SpreadsheetApp.flush();
    const lastRow = sh.getLastRow();
    if (lastRow !== rows.length + 1) throw Error('DELIVERY_VIEW_ROW_READBACK_FAILED:rows ' + (lastRow - 1) + '/' + rows.length);
    const actualIds = rows.length ? sh.getRange(2, idCol + 1, rows.length, 1).getValues() : [];
    for (let i = 0; i < expectedIds.length; i++) {
      if (tmv3_clean_(actualIds[i] && actualIds[i][0]) !== expectedIds[i])
        throw Error('DELIVERY_VIEW_ROW_READBACK_FAILED:row ' + (i + 2));
    }
  } catch (err) {
    let restored = 'RESTORED';
    try {
      sh.clearContents();
      if (backup.length) sh.getRange(1, 1, backup.length, backup[0].length).setValues(backup);
      SpreadsheetApp.flush();
    } catch (restoreErr) {
      restored = 'RESTORE_FAILED(' + String(restoreErr && restoreErr.message || restoreErr).slice(0, 120) + ')';
    }
    throw Error('DELIVERY_VIEW_WRITE_FAILED_' + restored + ':' + String(err && err.message || err).slice(0, 200));
  }

  // 3. The rows are right; formatting is cosmetic and never undoes them.
  let formatting = 'APPLIED';
  try { tmv3_step1FormatOperatorView_(cfg.sheet, 'Delivery', decisions, prior); }
  catch (err) { formatting = 'FAILED: ' + String(err && err.message || err).slice(0, 160); }

  return {status:'DELIVERY_VIEW_REFRESHED', at:new Date().toISOString(), reason:reason, rows:rows.length,
    formatting:formatting, strivenWrites:0, calendarWrites:0};
}

/** Counts failed rebuilds in a row; from the second, emails the operator once a day. Never throws. */
function tmv3_deliveryRecordViewFailure_(err) {
  try {
    const props = PropertiesService.getScriptProperties();
    const message = String(err && err.message || err).slice(0, 300);
    const failures = Number(props.getProperty(TMV3_DELIVERY_VIEW_FAILURES_KEY) || 0) + 1;
    props.setProperty(TMV3_DELIVERY_VIEW_FAILURES_KEY, String(failures));
    if (failures < TMV3_DELIVERY_VIEW_ALERT_AFTER) return;
    const day = Utilities.formatDate(new Date(), TMV3_TIMEZONE, 'yyyy-MM-dd');
    const key = 'TMV3_DELIVERY_VIEW_ALERT_' + day;
    if (props.getProperty(key) || MailApp.getRemainingDailyQuota() < 1) return;
    props.setProperty(key, 'SENDING');
    MailApp.sendEmail({
      to:TMV3.OPERATIONS.verticalFailureAlertEmail,
      subject:tmv3_brandSubject_('Delivery', 'Delivery automation: no sweep for ' + failures + ' slots'),
      body:'This is an automated email notification from Classic Fireplace & BBQ Store.\n\n' +
        'The Delivery tab could not be rebuilt from the Delivery Calendar for ' + failures +
        ' slots in a row, so no Delivery events were checked or updated in Striven.\n\n' +
        'Last error: ' + message + '\n\nNothing was written to Striven. It will try again at the next slot.',
      name:'Classic Fireplace & BBQ Store'
    });
    props.setProperty(key, 'SENT');
  } catch (ignored) {}
}

// ---------------------------------------------------------------------------------------------
// Delivery Task names (called from tmv3_desiredTaskName_ for Delivery only)
// A Task name with more than one SO number used to be held for REVIEW for good. Now, when the
// verified (Approved) Sales Order is one of them and none of the others is still an Approved Sales
// Order, the others are removed: "SO#587350 - SO #583953: NAPKITCHEN - Scott Rutledge - -" becomes
// "SO#587350 - NAPKITCHEN - Scott Rutledge". Two Approved Sales Orders may be one combined delivery,
// so that, and a name without the verified SO, still goes to REVIEW.
// ---------------------------------------------------------------------------------------------

const TMV3_DELIVERY_TASK_SO_SRC = '\\bSO\\s*#?\\s*(\\d{4,9})\\b';
let TMV3_DELIVERY_APPROVED_SO_CACHE = null;

/** Sales Order numbers in Source Orders that Delivery accepts (Approved / Delivery Approved). Cached per run. */
function tmv3_deliveryApprovedSalesOrderNumbers_() {
  if (TMV3_DELIVERY_APPROVED_SO_CACHE) return TMV3_DELIVERY_APPROVED_SO_CACHE;
  const out = {};
  tmv3_rows_(TMV3.SHEETS.ORDERS).forEach(function(order) {
    const number = tmv3_clean_(order['Order Number']);
    if (number && tmv3_step3OrderMatchesVertical_(order, 'Delivery')) out[number] = true;
  });
  TMV3_DELIVERY_APPROVED_SO_CACHE = out;
  return out;
}

function tmv3_deliveryTaskNameSoNumbers_(name) {
  const re = new RegExp(TMV3_DELIVERY_TASK_SO_SRC, 'gi'), found = [];
  let m;
  while ((m = re.exec(String(name || ''))) !== null) if (found.indexOf(m[1]) < 0) found.push(m[1]);
  return found;
}

/**
 * Prepares an existing Delivery Task name for renaming. Returns {status:'READY', source} with at most
 * one SO number left, or {status:'BLOCKED', reason}. approvedNumbers is for tests; omitted, it reads
 * Source Orders.
 */
function tmv3_deliveryPrepareTaskNameSource_(source, verifiedOrderNumber, approvedNumbers, customerName) {
  const name = tmv3_clean_(source), verified = tmv3_clean_(verifiedOrderNumber);
  const occurrences = (name.match(new RegExp(TMV3_DELIVERY_TASK_SO_SRC, 'gi')) || []).length;
  const numbers = tmv3_deliveryTaskNameSoNumbers_(name);
  // One SO number, once: the shared rule handles it (the name is kept as it is).
  if (occurrences <= 1) return {status:'READY', source:name};
  if (numbers.indexOf(verified) < 0) {
    return {status:'BLOCKED', reason:'Existing Task name lists ' + numbers.map(function(n) { return 'SO#' + n; }).join(', ') +
      ' but not the verified Sales Order SO#' + verified + '; review before renaming.'};
  }
  const others = numbers.filter(function(n) { return n !== verified; });
  if (others.length) {
    let approved;
    try { approved = approvedNumbers || tmv3_deliveryApprovedSalesOrderNumbers_(); }
    catch (err) { return {status:'BLOCKED', reason:'Could not read Source Orders to check the other SO numbers in the Task name.'}; }
    const stillApproved = others.filter(function(n) { return approved[n] === true; });
    if (stillApproved.length) {
      return {status:'BLOCKED', reason:'Existing Task name also lists ' + stillApproved.map(function(n) { return 'SO#' + n; }).join(', ') +
        ', which is still an Approved Sales Order (possibly a combined delivery); review before renaming.'};
    }
  }
  if (!tmv3_clean_(customerName)) {
    return {status:'BLOCKED', reason:'Verified Customer name is needed to rename a Task name with several SO numbers.'};
  }
  // Everything after the SO numbers. A name with several (or repeated) SO numbers was often copied from
  // another job ("NAPKITCHEN - Scott Rutledge" on Michelle Scarlett's Task, 2026-12-16): keep the rest
  // only when it names the verified Customer; otherwise use the standard "SO# - Customer - Phone" name.
  const rest = tmv3_deliveryTidyTaskName_(' - ' +
    name.replace(new RegExp(TMV3_DELIVERY_TASK_SO_SRC + '\\s*[:;,]?', 'gi'), ' - ') + ' - ');
  if (!rest || !tmv3_deliveryNamesAgree_(rest, customerName)) {
    return {status:'READY', source:'', removed:others, rebuilt:true};
  }
  return {status:'READY', source:'SO#' + verified + ' - ' + rest, removed:others};
}

/** Drops empty " - " parts and stray colons: "SO#1 -  - Name - -" -> "SO#1 - Name". Hyphenated words stay. */
// A name with nothing to tidy is returned exactly as it was, so clean Task names are never renamed.
// Separators are dashes standing alone between spaces; "Smith-Jones" and "820-5500" are not.
function tmv3_deliveryTidyTaskName_(name) {
  const original = String(name || '');
  // "SO#587350: Smith" -> "SO#587350 - Smith"
  const separated = original.replace(/\b(SO#\d{4,9})\s*[:;]\s*(?=\S)(?![-–—]\s)/gi, '$1 - ');
  const DELIM = '\u0000';
  const raw = separated.replace(/(?:^|\s+)[-–—](?:\s+[-–—])*(?=\s|$)\s*/g, DELIM).split(DELIM);
  const parts = raw.map(function(part) { return tmv3_clean_(part).replace(/^[:;,\s]+|[:;,\s]+$/g, ''); });
  const dashRun = /(?:^|\s)[-–—](?:\s+[-–—])+(?=\s|$)/.test(separated) ||
    /^\s*[-–—](?:\s|$)/.test(separated) || /\s[-–—]\s*$/.test(separated);
  const broken = separated !== original || dashRun ||
    parts.some(function(part, i) { return !part || part !== tmv3_clean_(raw[i]); });
  if (!broken) return original;
  return parts.filter(Boolean).join(' - ');
}

// ---------------------------------------------------------------------------------------------
// Diagnostics (read-only: no Striven, Calendar or Sheet writes)
// ---------------------------------------------------------------------------------------------

/**
 * Explains why Delivery events were held or sent to REVIEW: the parsed Sales Order and name, the
 * Step 2-6 decision codes, and any held write state. Run from the editor with no argument to explain
 * every non-verified event in the last Delivery run, or pass one Event ID (or a list).
 */
function tmv3_deliveryExplainPlans_(id) {
  try {
    return tmv3_step7FreshPlansForEvent_('Delivery', id).map(function(p) {
      return {taskId:p.taskId, plan:p.plan, actions:p.actions, blocker:p.blocker || '',
        actualTaskName:p.actualTaskName, desiredTaskName:p.desiredTaskName, taskNameBlocker:p.taskNameBlocker || ''};
    });
  } catch (err) {
    return {error:String(err && err.message || err)};
  }
}

function tmv3_deliveryExplainEvents(eventIds) {
  let ids = eventIds ? [].concat(eventIds) : [];
  if (!ids.length) {
    const recent = JSON.parse(tmv3_statusNoteGet_('TMV3_VERTICAL_RESULT_Delivery') || 'null') || {};
    ids = (recent.results || []).filter(function(r) {
      return ['VERIFIED_CONVERGENCE', 'FULFILLED_NO_RECREATE', 'ALREADY_ALIGNED_READ_ONLY', 'SKIPPED_UNCHANGED']
        .indexOf(r.status) < 0;
    }).map(function(r) { return r.eventId; });
  }
  const props = PropertiesService.getScriptProperties();
  const out = ids.map(function(id) {
    try {
      const record = tmv3_findFreshEventRecord_('Delivery', id);
      const parse = tmv3_deliveryOrderNumberCandidates_(
        tmv3_clean_(record.title) + ' ' + tmv3_clean_(record.descriptionClean));
      const s2 = tmv3_step2CalendarRecords_([record]);
      const s3 = tmv3_step3BusinessAnchorRecords_(s2, tmv3_step3AnchorIndex_());
      const s4 = tmv3_step4IdentityRecords_(s3, tmv3_step4IdentityIndex_());
      const s5 = tmv3_step5TaskRecords_(s4, tmv3_step5TaskIndex_());
      const s6 = tmv3_step6DecisionRecords_(s5);
      const step = function(r, k) { const d = (r && r[0] && r[0][k]) || {}; return {disposition:d.disposition, code:d.code, reason:d.reason}; };
      const held = JSON.parse(props.getProperty('TMV3_VERTICAL_EVENT_' + tmv3_hash_('Delivery|' + id)) || 'null');
      return {eventId:id, title:record.title, start:record.start,
        orderNumber:record.orderNumber, orderParse:{source:parse.source, ambiguous:parse.ambiguous, candidates:parse.candidates},
        existingOrderId:record.existingOrderId || '', calendarCustomerName:record.calendarCustomerName,
        step2:step(s2, 'step2'), step3:step(s3, 'step3'), step4:step(s4, 'step4'), step5:step(s5, 'step5'), step6:step(s6, 'step6'),
        heldWrite:held ? {state:held.state, since:new Date(Number(held.at || 0)).toISOString(), plan:held.plan || '', error:held.error || ''} : null,
        // What the next sweep would do (fresh read-only Task GET; nothing is written).
        nextPlan:tmv3_deliveryExplainPlans_(id)};
    } catch (err) {
      return {eventId:id, error:String(err && err.message || err)};
    }
  });
  Logger.log(JSON.stringify(out, null, 2));
  return out;
}

/**
 * Releases a Delivery event held since a CREATE whose only failure was the old multiple-SO Task-name
 * check ("CREATE read-back did not converge to Step 7 NO_CHANGE; fresh plan is REVIEW_TASK_NAME_EVIDENCE."),
 * or since a Task rename (PATCH_TASK_NAME) that never reported back. A rename hold is released only for the
 * same Task, and only when the rename and link check are all that is left.
 * Run from the editor, with one Event ID or none (none = every held event in the last Delivery run).
 * Releases only when a fresh read shows the Task was created: exactly one existing Task matched, Customer
 * and Order match, no blocker, and no create/recreate action left. It writes nothing to Striven or
 * Calendar; it only clears the hold so the next sweep re-plans the event (normally PATCH_TASK_NAME).
 */
function tmv3_deliveryReleaseHeldCreate(eventId) {
  const HELD_ERROR = /^CREATE read-back did not converge to Step 7 NO_CHANGE; fresh plan is REVIEW_TASK_NAME_EVIDENCE\.$/;
  const FORBIDDEN = ['CREATE_TASK', 'RECREATE_TASK', 'CREATE_LOCATION'];
  let ids = eventId ? [].concat(eventId) : [];
  if (!ids.length) {
    const recent = JSON.parse(tmv3_statusNoteGet_('TMV3_VERTICAL_RESULT_Delivery') || 'null') || {};
    ids = (recent.results || []).filter(function(r) { return r.status === 'UNCERTAIN_RECONCILIATION_REQUIRED'; })
      .map(function(r) { return r.eventId; });
  }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return {status:'LOCK_BUSY_TRY_AGAIN'};
  try {
    const props = PropertiesService.getScriptProperties();
    const out = ids.map(function(id) {
      try {
        const key = 'TMV3_VERTICAL_EVENT_' + tmv3_hash_('Delivery|' + id);
        const held = JSON.parse(props.getProperty(key) || 'null');
        if (!held) return {eventId:id, status:'NOT_HELD'};
        const createHold = held.state === 'UNCERTAIN' && held.plan === 'CREATE_TASK' && HELD_ERROR.test(held.error || '');
        // A rename that started and never reported back (execution ended mid-write). A name change is
        // safe to redo from a fresh read: the next sweep renames it, or finds it already renamed.
        const nameHold = ['INTENT', 'UNCERTAIN'].indexOf(held.state) >= 0 && held.plan === 'PATCH_TASK_NAME';
        if (!createHold && !nameHold) return {eventId:id, status:'NOT_RELEASED_DIFFERENT_HOLD', held:held};
        const plans = tmv3_step7FreshPlansForEvent_('Delivery', id);
        const summary = plans.map(function(p) {
          return {taskId:p.taskId, disposition:p.disposition, plan:p.plan, actions:p.actions, blocker:p.blocker || '',
            customerCheck:p.customerCheck, orderCheck:p.orderCheck, actualTaskName:p.actualTaskName, desiredTaskName:p.desiredTaskName,
            taskNameBlocker:p.taskNameBlocker || ''};
        });
        const p = plans[0];
        const NAME_ONLY = ['PATCH_TASK_NAME', 'VERIFY_CALENDAR_LINKS'];
        const ok = plans.length === 1 && !!p.taskId && p.disposition === 'MATCH_EXISTING' && !tmv3_clean_(p.blocker) &&
          p.customerCheck === 'MATCH' && p.orderCheck === 'MATCH' &&
          !(p.actions || []).some(function(a) { return FORBIDDEN.indexOf(a) >= 0; }) &&
          (!nameHold || String(p.taskId) === String(held.taskId || '') &&
            (p.actions || []).every(function(a) { return NAME_ONLY.indexOf(a) >= 0; }));
        if (!ok) return {eventId:id, status:'NOT_RELEASED_CHECKS_FAILED', held:held, plans:summary};
        props.deleteProperty(key);
        tmv3_audit_('Delivery', id, p.taskId, createHold ? 'HELD_CREATE_RELEASED' : 'HELD_RENAME_RELEASED', 'PASS',
          JSON.stringify({heldSince:new Date(Number(held.at || 0)).toISOString(), heldError:held.error, nextPlan:summary[0]}));
        return {eventId:id, status:'RELEASED', taskId:p.taskId, nextPlan:summary[0]};
      } catch (err) {
        return {eventId:id, status:'ERROR', error:String(err && err.message || err)};
      }
    });
    Logger.log(JSON.stringify(out, null, 2));
    return out;
  } finally {
    lock.releaseLock();
  }
}

/**
 * True when the Delivery link block after `heading` still uses the retired sectioned layout:
 * a "Sales Order" or "Delivery Task" sub-heading line between the heading and the links.
 * Works on HTML (<br>) and plain-text (newline) descriptions.
 */
function tmv3_deliveryLegacyLinkLayout_(description, heading) {
  const raw = String(description || '');
  const at = raw.indexOf(String(heading || ''));
  if (!heading || at < 0) return false;
  const after = raw.slice(at + heading.length)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;| /gi, ' ');
  const lines = after.split(/\r?\n/).map(function(line) { return line.trim(); });
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    if (/^-{5,}$/.test(line)) return false;
    if (/^(?:Sales Order|Delivery Task)$/i.test(line)) return true;
  }
  return false;
}
