// Service appointment notifications (customer-facing) for Service Work Orders.
//
// The whole customer journey for one Service appointment, run from one 30-minute trigger:
//
//   Customer emails
//     CONFIRMATION      Work Order In Progress + its Service Task scheduled          (as soon as it is ready)
//     UPDATED           the appointment date, window or address changes after that  (next run)
//     CANCELLED         the Work Order is Canceled after the customer was told       (next run)
//     CONFIRM_REMINDER  "Please confirm": 2 office days before, only if not confirmed (CONFIRM_REMINDER_TIME)
//     DAY_BEFORE        "See you tomorrow": last office day before the appointment   (DAY_BEFORE_TIME)
//   Customer response page (Apps Script web app, signed links in every email)
//     "Yes, I'll be home and ready" (3-item checklist) or "I need a different time" (preferred times + note)
//     -> Service Customer Responses sheet; reschedule requests alert the office immediately.
//   Office emails
//     DIGEST            today's and next service day's appointments with customer status, open reschedule
//                       requests, orders needing attention, held orders and the last 24 hours (DIGEST_TIME)
//     CALL_LIST         appointments on the next service day the customer has not confirmed (CALL_LIST_TIME)
//   Records
//     Service Notification Log sheet (one row per email), the Task Mapping audit log, and per-order state.
//
// Striven is read-only from here. The Service Task is the source of truth for date and time; the
// Work Order fields Scheduled?/Scheduled Date/Scheduled Time are a soft check shown in the digest
// (APPOINTMENT_SOURCE 'TASK_AND_WORK_ORDER' makes them a hard requirement again).
// An interrupted send is never retried automatically. TEST_MODE sends everything to TEST_RECIPIENT.

const TMV3_SN = Object.freeze({
  // ===== Switches =====
  SEND_ENABLED: false,              // master switch for the trigger; preview and test functions work while false
  // TEST MODE: every email (customer and office) goes to TEST_RECIPIENT, marked [TEST] and showing the
  // intended recipient. Test runs keep their own state, so going live later still notifies every customer.
  TEST_MODE: true,
  TEST_RECIPIENT: '',               // blank = TMV3.OPERATIONS.verticalFailureAlertEmail
  // Work Order used when the test functions are run from the editor's Run button (it cannot pass a value).
  TEST_WORK_ORDER_ID: '28790',
  // Go-live cut-off, 'yyyy-MM-dd': only appointments on or after this date are emailed, so customers the
  // office already confirmed by hand are not confirmed twice. Blank = no cut-off.
  GO_LIVE_DATE: '',

  // ===== Who sends and who hears about it =====
  SENDER_NAME: 'Classic Fireplace & BBQ Store',
  REPLY_TO: '',                     // service mailbox: customer replies go here. Install the trigger from that account.
  BCC: '',
  OFFICE_EMAIL: '',                 // digest, call list and alerts (comma-separated). Blank in live mode = not sent.

  // ===== Customer response page =====
  // The Apps Script web app's /exec URL (Deploy > New deployment > Web app, Execute as: Me, Who has access: Anyone).
  // Blank = Script Property TMV3_SN_WEB_APP_URL, then the current deployment's URL. With no web app the
  // buttons fall back to a pre-filled email to REPLY_TO, and with neither they are left out.
  WEB_APP_URL: 'https://script.google.com/macros/s/AKfycbyjf4IoNxKm32bG6M83GQqsJZ252-3265p_C3UfHSW8Xizr826gVr873GGpKK08OFxY/exec',
  // The page customers see when they press a button: a page on our own website that talks to this
  // script in the background, so customers never see a script.google.com address. Leave '' to send
  // customers to the script's own page (WEB_APP_URL) instead. Needs WEB_APP_URL as well.
  PUBLIC_PAGE_URL: 'https://classicfireplace.ca/pages/appointment',
  CONFIRM_CHECKLIST_REQUIRED: true, // the customer must tick all three readiness items to confirm

  // ===== What gets sent =====
  UPDATE_POLICY: 'SEND',            // 'SEND' customer gets an Updated email | 'ALERT_OFFICE' office only
  CANCEL_POLICY: 'SEND',            // 'SEND' customer gets a Cancelled email | 'ALERT_OFFICE' office only
  SEND_CONFIRM_REMINDER: true,
  SEND_DAY_BEFORE_REMINDER: true,
  SEND_CALL_LIST: true,
  SEND_DIGEST: true,

  // ===== Customer's answer in the Work Order's Internal Notes (the only Striven write from this file) =====
  // Each answer (confirmed / wants a different time) becomes one new line at the TOP of the Service Work Order's
  // Internal Notes; the existing notes stay below it. Striven only allows a full-order update, so the whole order
  // is sent back as read and checked line by line afterwards; any other change stops all such writes.
  //   'OFF'                   never write
  //   'TEST_WORK_ORDER_ONLY'  only TEST_WORK_ORDER_ID (also the most allowed while TEST_MODE is on)
  //   'ON'                    every notified appointment (live mode)
  ORDER_NOTES_MODE: 'OFF',
  MAX_NOTE_WRITES_PER_RUN: 5,        // Work Orders per run; each costs 3 Striven calls

  // ===== Schedule (Toronto time) =====
  TRIGGER_MINUTES: 30,
  RUN_HOURS: Object.freeze({ from: 7, to: 20 }),     // start inclusive, end exclusive
  OFFICE_DAYS: Object.freeze([1, 2, 3, 4, 5]),       // 0 = Sunday ... 6 = Saturday; jobs run on these days
  HOLIDAYS: Object.freeze([]),                        // 'yyyy-MM-dd' office closed (no jobs, not counted as office days)
  DIGEST_TIME: '07:30',
  CONFIRM_REMINDER_TIME: '10:00',
  CALL_LIST_TIME: '12:00',
  DAY_BEFORE_TIME: '14:00',
  CONFIRM_REMINDER_OFFICE_DAYS: 2,  // "Please confirm" goes this many office days before the appointment

  WORK_ORDER: Object.freeze({
    statusId: '25',                 // Striven Order Status: In Progress
    statusName: 'in progress',
    canceledStatusId: '23',
    completedStatusId: '27',
    // Work Order custom fields (confirmed from Striven Work Order 29095), matched by ID or name.
    dateField: Object.freeze({ names: ['Scheduled Date'], ids: [661] }),         // Date Field
    timeField: Object.freeze({ names: ['Scheduled Time'], ids: [662] }),         // Time Field: appointment start
    scheduledFlag: Object.freeze({ names: ['Scheduled?'], ids: [164] }),         // Yes/No Field
    // Optional per-order opt-out (a Striven admin creates it as a Yes/No field). No = no customer emails.
    // Missing field or blank value = emails are sent.
    optOutField: Object.freeze({ names: ['Send Customer Notifications?', 'Customer Notifications?'], ids: [] }),
    dateFormat: 'MDY',              // only used if a date ever arrives as 12/03/2026
    typeNames: ['Service Work Order'] // order Type.Name must be one of these; [] = not checked
  }),

  // Where the appointment date and time come from:
  //   'TASK'                 Service Task start/end. Work Order fields are reported in the digest, not required.
  //   'TASK_AND_WORK_ORDER'  Task must also match Scheduled? = Yes, Scheduled Date and Scheduled Time.
  APPOINTMENT_SOURCE: 'TASK',

  // Arrival Window shown to the customer:
  //   0  = the Service Task's booked start to end time
  //   N  = start time plus N minutes (e.g. 120 for a 2-hour window)
  ARRIVAL_WINDOW_MINUTES: 0,

  REPORT_COLUMNS: Object.freeze({
    // Live Service Work Orders report columns: SOId, SONumber, SOStatus (checked 2026-12-10).
    orderId: ['SOId', 'WorkOrderId', 'Work Order ID', 'WorkOrder ID', 'SalesOrderId', 'Sales Order ID', 'OrderId', 'Order ID', 'Id'],
    orderStatus: ['Status', 'SOStatus', 'SalesOrderStatus', 'Order Status'],
    orderNumber: ['SONumber', 'OrderNumber', 'Order Number', 'SO Number', 'SalesOrderNumber', 'Sales Order Number', 'WorkOrderNumber', 'Work Order Number', 'SO #'],
    taskId: ['TaskId', 'Task ID', 'ServiceTaskId', 'Id'],
    taskOrderId: ['SalesOrderId', 'Sales Order ID', 'WorkOrderId', 'Work Order ID', 'OrderId', 'Order ID'],
    // Live Service Tasks report columns: Type, TaskId, TaskName, Status, SONumber, ... (no order ID column).
    taskOrderNumber: ['SONumber', 'SalesOrderNumber', 'Sales Order Number', 'OrderNumber', 'Order Number', 'WorkOrderNumber', 'Work Order Number', 'SO Number', 'SO #'],
    taskStatus: ['TaskStatus', 'Task Status', 'Status'],
    taskType: ['TaskType', 'Task Type', 'TaskTypeName', 'Task Type Name', 'Type']
  }),
  SERVICE_TASK_TYPES: ['service'],
  CLOSED_TASK_STATUSES: ['completed', 'complete', 'closed', 'cancelled', 'canceled', 'done'],

  // Striven API budget (shared 5,000/day plan): fresh reads only when needed.
  MAX_FRESH_ORDERS_PER_RUN: 15,
  HELD_RECHECK_MINUTES: 120,        // held orders whose report rows did not change
  SENT_RECHECK_MINUTES: 360,        // notified orders, to notice a change
  MAX_SENDS_PER_RUN: 25,
  STATE_RETENTION_DAYS: 45,         // saved state is removed this long after the appointment

  // Optional extras in the customer email.
  // Striven's Sales Order API has no print/PDF/portal link field, so this stays off.
  SHOW_WORK_ORDER_LINK: false,
  SHOW_MAP_LINK: false,             // "View on map" under the address
  SHOW_CALENDAR_LINK: false,        // "Add to calendar" for the arrival window
  SHOW_ORDER_REFERENCE: false,      // "Reference: Work Order #"
  WORK_ORDER_LINK_HOSTS: ['classicfireplace.striven.com', 'striven.com'],

  // Brand. PNG in emails (Gmail and Outlook do not show SVG); the response page can use the SVG.
  LOGO_EMAIL_URL: 'https://cdn.shopify.com/s/files/1/0798/7842/2828/files/Classic_Fireplace_-_NEW_Horizontal-01.png?v=1704810665',
  LOGO_EMAIL_WIDTH: 240,
  LOGO_PAGE_URL: 'https://cdn.shopify.com/s/files/1/0798/7842/2828/files/Classic-Fireplace-_-BBQ-Logo-Sticker-FINAL.svg?v=1753888338',

  SUBJECT: 'Appointment Confirmation - Classic Fireplace & BBQ Store',
  UPDATED_SUBJECT: 'Updated Appointment Confirmation - Classic Fireplace & BBQ Store',
  CANCELLED_SUBJECT: 'Appointment Cancelled - Classic Fireplace & BBQ Store',
  CONFIRM_REMINDER_SUBJECT: 'Please Confirm Your Appointment - Classic Fireplace & BBQ Store',
  DAY_BEFORE_SUBJECT: 'Appointment Reminder - Classic Fireplace & BBQ Store',
  PHONE_TEXT: '289-624-2929 Ext 1',
  PHONE_TEL: '+12896242929,1',

  HANDLER: 'tmv3_runServiceNotifications',
  STATE_PREFIX: 'TMV3_SN_S_',       // per-order state (TEST_ inserted in test mode)
  RESPONSE_PREFIX: 'TMV3_SN_R_',    // customer responses, written only by the response page
  JOB_PREFIX: 'TMV3_SN_J_',         // last day each daily job ran
  NOTES_WRITE_HALT_PROPERTY: 'TMV3_SN_NOTES_WRITE_HALT', // set when a Work Order readback check fails
  SECRET_PROPERTY: 'TMV3_SN_LINK_SECRET',
  WEB_APP_URL_PROPERTY: 'TMV3_SN_WEB_APP_URL',
  // Spreadsheet for the two tabs below. Blank = the Task Mapping spreadsheet. If that large spreadsheet keeps
  // timing out, create a small spreadsheet, share nothing, and put its ID here.
  LOG_SPREADSHEET_ID: '',
  LOG_SHEET: 'Service Notification Log',
  RESPONSE_SHEET: 'Service Customer Responses'
});

// ---------- small helpers ----------
function tmv3_sn_clean_(v) { return v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim(); }
function tmv3_sn_norm_(v) { return tmv3_sn_clean_(v).toLowerCase(); }
function tmv3_sn_first_(obj, keys) {
  obj = obj || {};
  for (let i = 0; i < keys.length; i++) {
    const v = obj[keys[i]];
    if (v !== undefined && v !== null && tmv3_sn_clean_(v) !== '') return v;
  }
  return '';
}
function tmv3_sn_id_(obj) { return tmv3_sn_clean_(tmv3_sn_first_(obj, ['id', 'Id'])); }
function tmv3_sn_esc_(v) {
  return String(v === null || v === undefined ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function tmv3_sn_pad_(n) { return (n < 10 ? '0' : '') + n; }

// ---------- parsing ----------
const TMV3_SN_MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];

/** Custom-field date → 'yyyy-MM-dd' or ''. Accepts ISO, slash dates and "December 13, 2026". */
function tmv3_sn_parseDate_(value, dateFormat) {
  const s = tmv3_sn_clean_(value);
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  let y, mo, d;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\b/))) {
    if ((dateFormat || 'MDY') === 'DMY') { d = +m[1]; mo = +m[2]; } else { mo = +m[1]; d = +m[2]; }
    y = +m[3];
  } else if ((m = s.match(/^(?:[a-z]+,\s*)?([a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/i))) {
    const idx = TMV3_SN_MONTHS.findIndex(function(name) { return name.indexOf(m[1].toLowerCase()) === 0 && m[1].length >= 3; });
    if (idx < 0) return '';
    mo = idx + 1; d = +m[2]; y = +m[3];
  } else return '';
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return '';
  return y + '-' + tmv3_sn_pad_(mo) + '-' + tmv3_sn_pad_(d);
}

/** Striven date-time → Toronto wall clock {date:'yyyy-MM-dd', minutes}. No offset = already Toronto time. */
function tmv3_sn_parseDateTime_(value) {
  const s = tmv3_sn_clean_(value);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/);
  if (!m) return null;
  if (!m[6]) return { date: m[1] + '-' + m[2] + '-' + m[3], minutes: +m[4] * 60 + +m[5] };
  const dt = new Date(s);
  if (!isFinite(dt.getTime())) return null;
  return { date: Utilities.formatDate(dt, TMV3_TIMEZONE, 'yyyy-MM-dd'),
    minutes: +Utilities.formatDate(dt, TMV3_TIMEZONE, 'H') * 60 + +Utilities.formatDate(dt, TMV3_TIMEZONE, 'm') };
}

/** "9-11 AM", "9:00 AM – 11:00 AM", "1pm to 3pm", "13:00-15:00" → {start, end} minutes, or null if ambiguous. */
function tmv3_sn_parseWindow_(value) {
  const parts = tmv3_sn_clean_(value).toLowerCase().replace(/\./g, '').split(/\s*(?:-|–|—|\bto\b)\s*/);
  if (parts.length !== 2) return null;
  const rx = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/;
  const a = parts[0].match(rx), b = parts[1].match(rx);
  if (!a || !b) return null;
  const toMin = function(h, mi, mer) {
    h = +h; mi = +(mi || 0);
    if (mi > 59 || h > 23) return null;
    if (mer) { if (h < 1 || h > 12) return null; h = (h % 12) + (mer === 'pm' ? 12 : 0); }
    return h * 60 + mi;
  };
  let am = a[3], bm = b[3];
  const twentyFour = !am && !bm && (+a[1] > 12 || +b[1] > 12 || /^0/.test(a[1]) || /^0/.test(b[1]));
  if (!twentyFour) {
    if (!am && !bm) return null;                         // "9-11" with no AM/PM: ambiguous
    if (!am && bm === 'am' && +b[1] === 12 && +a[1] < 12) { am = 'am'; bm = 'pm'; }  // "10-12 AM" means 10 AM to noon
    if (!am) {                                           // "9-11 am", "11-1 pm"
      am = bm;
      if (toMin(a[1], a[2], am) >= toMin(b[1], b[2], bm)) am = bm === 'pm' ? 'am' : null;
      if (!am) return null;
    }
    if (!bm) return null;
  }
  const start = toMin(a[1], a[2], twentyFour ? null : am), end = toMin(b[1], b[2], twentyFour ? null : bm);
  if (start === null || end === null || end <= start) return null;
  return { start: start, end: end };
}

/** Striven Time Field → minutes after midnight, or null. Accepts "09:30:00", "9:30 AM",
 *  "1900-01-01 09:30:00.0000000" and ISO date-times (the date part is ignored). */
function tmv3_sn_parseTime_(value) {
  let s = tmv3_sn_clean_(value).toLowerCase().replace(/\./g, '');
  if (!s) return null;
  const dt = s.match(/^\d{4}-\d{2}-\d{2}[t ](.+)$/);
  if (dt) s = dt[1];
  const m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2}(?:\d+)?)?\s*(am|pm)?(?:z|[+-]\d{2}:?\d{2})?$/);
  if (!m) return null;
  let h = +m[1]; const mi = +m[2];
  if (mi > 59) return null;
  if (m[3]) { if (h < 1 || h > 12) return null; h = (h % 12) + (m[3] === 'pm' ? 12 : 0); }
  else if (h > 23) return null;
  return h * 60 + mi;
}

function tmv3_sn_formatMinutes_(min) {
  const h = Math.floor(min / 60), m = min % 60;
  return ((h % 12) || 12) + ':' + tmv3_sn_pad_(m) + ' ' + (h < 12 ? 'AM' : 'PM');
}
function tmv3_sn_formatDate_(ymd) {
  const p = ymd.split('-').map(Number);
  return Utilities.formatDate(new Date(Date.UTC(p[0], p[1] - 1, p[2], 12)), 'UTC', 'EEEE, MMMM d, yyyy');
}

// ---------- Striven field readers ----------
function tmv3_sn_customField_(order, spec) {
  const fields = order.customFields || order.CustomFields || order.infoCustomFields || order.InfoCustomFields || [];
  if (!Array.isArray(fields)) return { found: false };
  const names = spec.names.map(tmv3_sn_norm_), ids = spec.ids.map(String);
  const hits = fields.filter(function(f) {
    return ids.indexOf(tmv3_sn_clean_(tmv3_sn_first_(f, ['id', 'Id', 'customFieldId', 'CustomFieldId']))) >= 0 ||
      names.indexOf(tmv3_sn_norm_(tmv3_sn_first_(f, ['name', 'Name', 'label', 'Label', 'fieldName', 'FieldName']))) >= 0;
  });
  if (hits.length !== 1) return { found: false, ambiguous: hits.length > 1 };
  const f = hits[0];
  // Striven CustomFields carry Value and ValueText; for dropdowns Value can be the option ID,
  // so the display text wins when present.
  const text = f.ValueText !== undefined ? f.ValueText : f.valueText;
  let v = tmv3_sn_clean_(text) !== '' ? text : (f.Value !== undefined ? f.Value : f.value);
  if (v && typeof v === 'object') v = tmv3_sn_first_(v, ['name', 'Name', 'text', 'Text', 'value', 'Value']);
  return { found: true, value: tmv3_sn_clean_(v) };
}

/** A printable/PDF link on the Striven order response, if any, restricted to allowed hosts. */
function tmv3_sn_orderDocumentLink_(order) {
  const hosts = TMV3_SN.WORK_ORDER_LINK_HOSTS.map(tmv3_sn_norm_);
  const keyRx = /(public.*(print|link|url|pdf))|(print.*(link|url))|pdf/i;
  const found = [];
  const walk = function(obj, depth) {
    if (!obj || typeof obj !== 'object' || depth > 2) return;
    Object.keys(obj).forEach(function(k) {
      const val = obj[k];
      if (typeof val === 'string' && keyRx.test(k) && /^https:\/\//i.test(val.trim())) {
        const host = tmv3_sn_norm_(val.trim().replace(/^https:\/\//i, '').split(/[\/?#]/)[0]);
        if (hosts.some(function(h) { return host === h || host.slice(-(h.length + 1)) === '.' + h; })) found.push(val.trim());
      } else if (val && typeof val === 'object') walk(val, depth + 1);
    });
  };
  walk(order, 0);
  return found.length ? found[0] : '';
}

function tmv3_sn_orderStatusOk_(order) {
  const raw = order.status !== undefined ? order.status : order.Status;
  const obj = raw && typeof raw === 'object' ? raw : {};
  const id = tmv3_sn_clean_(tmv3_sn_first_(obj, ['id', 'Id']) || tmv3_sn_first_(order, ['statusId', 'StatusId']) || (/^\d+$/.test(String(raw)) ? raw : ''));
  const name = tmv3_sn_norm_(tmv3_sn_first_(obj, ['name', 'Name']) || (typeof raw === 'string' && !/^\d+$/.test(raw) ? raw : ''));
  if (id) return id === TMV3_SN.WORK_ORDER.statusId && (!name || name === TMV3_SN.WORK_ORDER.statusName);
  return name === TMV3_SN.WORK_ORDER.statusName;
}

function tmv3_sn_orderAddress_(order) {
  const loc = order.ShipToLocation || order.shipToLocation || {};
  const a = loc.Address || loc.address || loc;
  const st = a.State !== undefined ? a.State : a.state;
  const state = st && typeof st === 'object' ? tmv3_sn_clean_(tmv3_sn_first_(st, ['abbreviation', 'Abbreviation', 'code', 'Code', 'name', 'Name']))
    : tmv3_sn_clean_(st || tmv3_sn_first_(a, ['Province', 'province']));
  const street = [tmv3_sn_first_(a, ['Address1', 'address1', 'AddressLine1', 'addressLine1']),
    tmv3_sn_first_(a, ['Address2', 'address2', 'AddressLine2', 'addressLine2'])].map(tmv3_sn_clean_).filter(Boolean).join(' ');
  const city = tmv3_sn_clean_(tmv3_sn_first_(a, ['City', 'city']));
  const postal = tmv3_sn_clean_(tmv3_sn_first_(a, ['PostalCode', 'postalCode', 'Zip', 'zip', 'ZipCode', 'zipCode']));
  if (!street || !city) return '';
  return [street, city, [state, postal].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

// ---------- decision (pure given its inputs) ----------
/** schedules: [{taskId, start, end}] raw Striven values. Returns {status, ...}. */
function tmv3_sn_matchAppointment_(order, schedules) {
  const parsed = schedules.map(function(s) {
    return { taskId: s.taskId, start: tmv3_sn_parseDateTime_(s.start), end: tmv3_sn_parseDateTime_(s.end) };
  });
  if (!parsed.length) return { status: 'NO_OPEN_SERVICE_TASK' };
  if (parsed.some(function(p) { return !p.start || !p.end; })) return { status: 'TASK_SCHEDULE_MISSING' };
  const keys = {};
  parsed.forEach(function(p) { keys[p.start.date + '|' + p.start.minutes + '|' + p.end.date + '|' + p.end.minutes] = p; });
  if (Object.keys(keys).length !== 1) return { status: 'TASKS_SCHEDULED_DIFFERENTLY', taskIds: parsed.map(function(p) { return p.taskId; }) };
  const task = parsed[0];
  if (task.start.date !== task.end.date || task.end.minutes <= task.start.minutes) return { status: 'TASK_SCHEDULE_NOT_SAME_DAY' };

  if (TMV3_SN.APPOINTMENT_SOURCE === 'TASK') {
    const ids0 = parsed.map(function(p) { return p.taskId; });
    const extra0 = Number(TMV3_SN.ARRIVAL_WINDOW_MINUTES || 0);
    const end0 = extra0 > 0 ? Math.min(task.start.minutes + extra0, 23 * 60 + 59) : task.end.minutes;
    const notes = [];
    const f0 = tmv3_sn_customField_(order, TMV3_SN.WORK_ORDER.scheduledFlag);
    if (!f0.found || tmv3_sn_norm_(f0.value) !== 'true') notes.push('Scheduled? is not Yes');
    const d0 = tmv3_sn_customField_(order, TMV3_SN.WORK_ORDER.dateField);
    const dv = d0.found && d0.value ? tmv3_sn_parseDate_(d0.value, TMV3_SN.WORK_ORDER.dateFormat) : '';
    if (!dv) notes.push('Scheduled Date is empty');
    else if (dv !== task.start.date) notes.push('Scheduled Date ' + dv + ' differs from Task date ' + task.start.date);
    const t0 = tmv3_sn_customField_(order, TMV3_SN.WORK_ORDER.timeField);
    const tv = t0.found && t0.value ? tmv3_sn_parseTime_(t0.value) : null;
    if (tv === null) notes.push('Scheduled Time is empty');
    else if (tv !== task.start.minutes) notes.push('Scheduled Time ' + tmv3_sn_formatMinutes_(tv) + ' differs from Task start ' + tmv3_sn_formatMinutes_(task.start.minutes));
    return { status: 'MATCHED', source: 'TASK', date: task.start.date, windowStart: task.start.minutes, windowEnd: end0,
      dateText: tmv3_sn_formatDate_(task.start.date),
      windowText: tmv3_sn_formatMinutes_(task.start.minutes) + ' – ' + tmv3_sn_formatMinutes_(end0),
      taskIds: ids0, workOrderNotes: notes };
  }

  const flag = tmv3_sn_customField_(order, TMV3_SN.WORK_ORDER.scheduledFlag);
  if (!flag.found || tmv3_sn_norm_(flag.value) !== 'true') return { status: 'NOT_MARKED_SCHEDULED' };

  const dateField = tmv3_sn_customField_(order, TMV3_SN.WORK_ORDER.dateField);
  if (!dateField.found || !dateField.value) return { status: dateField.ambiguous ? 'DATE_FIELD_AMBIGUOUS' : 'SCHEDULED_DATE_EMPTY' };
  const woDate = tmv3_sn_parseDate_(dateField.value, TMV3_SN.WORK_ORDER.dateFormat);
  if (!woDate) return { status: 'SCHEDULED_DATE_UNREADABLE', value: dateField.value };

  const timeField = tmv3_sn_customField_(order, TMV3_SN.WORK_ORDER.timeField);
  if (!timeField.found || !timeField.value) return { status: timeField.ambiguous ? 'TIME_FIELD_AMBIGUOUS' : 'SCHEDULED_TIME_EMPTY' };
  const woTime = tmv3_sn_parseTime_(timeField.value);
  if (woTime === null) return { status: 'SCHEDULED_TIME_UNREADABLE', value: timeField.value };

  const ids = parsed.map(function(p) { return p.taskId; });
  const taskText = task.start.date + ' ' + tmv3_sn_formatMinutes_(task.start.minutes) + '–' + tmv3_sn_formatMinutes_(task.end.minutes);
  const woText = woDate + ' ' + tmv3_sn_formatMinutes_(woTime);
  if (woDate !== task.start.date || woTime !== task.start.minutes) {
    return { status: 'MISMATCH', mismatch: true, task: taskText, workOrder: woText, taskIds: ids };
  }
  const extra = Number(TMV3_SN.ARRIVAL_WINDOW_MINUTES || 0);
  const winEnd = extra > 0 ? Math.min(woTime + extra, 23 * 60 + 59) : task.end.minutes;
  return { status: 'MATCHED', date: woDate, windowStart: woTime, windowEnd: winEnd,
    dateText: tmv3_sn_formatDate_(woDate), windowText: tmv3_sn_formatMinutes_(woTime) + ' – ' + tmv3_sn_formatMinutes_(winEnd),
    taskIds: ids };
}

// ---------- calendar helpers (pure date arithmetic on 'yyyy-MM-dd', Toronto wall clock) ----------
const TMV3_SN_WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const TMV3_SN_MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function tmv3_sn_nowWall_(now) {
  now = now || new Date();
  return { ms: now.getTime(), date: Utilities.formatDate(now, TMV3_TIMEZONE, 'yyyy-MM-dd'),
    minutes: +Utilities.formatDate(now, TMV3_TIMEZONE, 'H') * 60 + +Utilities.formatDate(now, TMV3_TIMEZONE, 'm') };
}
function tmv3_sn_utc_(ymd) { const p = String(ymd).split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2])); }
function tmv3_sn_addDays_(ymd, n) {
  const d = tmv3_sn_utc_(ymd); d.setUTCDate(d.getUTCDate() + n);
  return d.getUTCFullYear() + '-' + tmv3_sn_pad_(d.getUTCMonth() + 1) + '-' + tmv3_sn_pad_(d.getUTCDate());
}
function tmv3_sn_weekday_(ymd) { return tmv3_sn_utc_(ymd).getUTCDay(); }
function tmv3_sn_isOfficeDay_(ymd) {
  return TMV3_SN.OFFICE_DAYS.indexOf(tmv3_sn_weekday_(ymd)) >= 0 && TMV3_SN.HOLIDAYS.indexOf(ymd) < 0;
}
/** The office day `count` office days before ymd (1 = the last office day before it). */
function tmv3_sn_officeDayBefore_(ymd, count) {
  let d = ymd, found = 0;
  for (let i = 0; i < 60 && found < count; i++) { d = tmv3_sn_addDays_(d, -1); if (tmv3_sn_isOfficeDay_(d)) found++; }
  return d;
}
function tmv3_sn_nextOfficeDay_(ymd) {
  let d = ymd;
  for (let i = 0; i < 60; i++) { d = tmv3_sn_addDays_(d, 1); if (tmv3_sn_isOfficeDay_(d)) return d; }
  return d;
}
function tmv3_sn_shortDate_(ymd) {
  const d = tmv3_sn_utc_(ymd);
  return TMV3_SN_WEEKDAYS[d.getUTCDay()].slice(0, 3) + ', ' + TMV3_SN_MONTHS_SHORT[d.getUTCMonth()] + ' ' + d.getUTCDate();
}
/** 'tomorrow', or 'on Monday' when the appointment is further away. */
function tmv3_sn_dayWord_(apptDate, fromDate) {
  if (tmv3_sn_addDays_(fromDate, 1) === apptDate) return 'tomorrow';
  if (fromDate === apptDate) return 'today';
  return 'on ' + TMV3_SN_WEEKDAYS[tmv3_sn_weekday_(apptDate)];
}
function tmv3_sn_hm_(text) { const m = String(text || '').match(/^(\d{1,2}):(\d{2})$/); return m ? +m[1] * 60 + +m[2] : 0; }
function tmv3_sn_torontoDate_(iso) {
  const d = new Date(iso);
  return isFinite(d.getTime()) ? Utilities.formatDate(d, TMV3_TIMEZONE, 'yyyy-MM-dd') : '';
}

// ---------- appointment record ----------
/** What the customer is told: one record, stored on the order's state. */
function tmv3_sn_apptFromEv_(ev, orderId) {
  const appt = { orderId: String(orderId), orderNumber: tmv3_sn_clean_(ev.orderNumber), date: ev.date,
    windowStart: ev.windowStart, windowEnd: ev.windowEnd, dateText: ev.dateText, windowText: ev.windowText,
    address: tmv3_sn_clean_(ev.address), customerName: tmv3_sn_clean_(ev.customerName), email: tmv3_sn_norm_(ev.email),
    workOrderUrl: tmv3_sn_clean_(ev.workOrderUrl), taskIds: (ev.taskIds || []).slice() };
  appt.key = tmv3_sn_apptKey_(appt);
  return appt;
}
/** Changes when anything the customer was told changes: date, window or address. */
function tmv3_sn_apptKey_(a) { return [a.date, a.windowStart, a.windowEnd, tmv3_sn_norm_(a.address)].join('|'); }
function tmv3_sn_apptText_(a) { return a ? a.dateText + ', ' + a.windowText : ''; }
function tmv3_sn_apptStarted_(a, nowWall) {
  return a.date < nowWall.date || (a.date === nowWall.date && a.windowStart <= nowWall.minutes);
}
/** "by 7:00 AM tomorrow" / "the night before your appointment": 6 hours before the window opens. */
function tmv3_sn_fireplaceOffText_(appt, today) {
  const cutoff = appt.windowStart - 360;
  if (cutoff < 7 * 60) return 'the night before your appointment';
  const when = today ? tmv3_sn_dayWord_(appt.date, today) : 'on the day';
  return 'by ' + tmv3_sn_formatMinutes_(cutoff) + ' ' + when;
}

// ---------- customer emails ----------
// The approved confirmation wording is kept word for word; every other email reuses its sections.
const TMV3_SN_TEXT = Object.freeze({
  confirmedLead: 'Your fireplace service appointment has been confirmed.  Please find the appointment details below:',
  updatedLead: 'Your fireplace service appointment has been updated.  Please find the new appointment details below:',
  before1: 'Please ensure the area around the fireplace is accessible and clear of furniture or personal belongings.',
  before2: 'The fireplace should be turned off at least 6 hours before the appointment to allow it to cool.',
  payment: 'Our technicians carry mobile payment terminals and can accept all major credit cards (Visa, Mastercard and American Express), debit and cash.  E-transfer payments can also be arranged through our office.',
  questions: 'If you have any questions or need to make changes to your appointment, please contact our service department at ',
  thanks: 'Thank you for choosing Classic Fireplace & BBQ Store!'
});

/**
 * kind: CONFIRMATION | UPDATED | CANCELLED | CONFIRM_REMINDER | DAY_BEFORE
 * appt: tmv3_sn_apptFromEv_ record. opts: {links:{confirm,reschedule,via}, confirmed, previous (appt), today ('yyyy-MM-dd')}
 */
function tmv3_sn_renderNotice_(kind, appt, opts) {
  opts = opts || {};
  const T = TMV3_SN_TEXT;
  const name = tmv3_sn_clean_(appt.customerName), dateText = tmv3_sn_clean_(appt.dateText);
  const windowText = tmv3_sn_clean_(appt.windowText), address = tmv3_sn_clean_(appt.address);
  if (!name || !dateText || !windowText || !address) throw new Error('EMAIL_INCOMPLETE_DATA');
  const links = opts.links && opts.links.confirm && opts.links.reschedule ? opts.links : null;
  const confirmed = opts.confirmed === true;
  const prev = opts.previous || null;
  const today = opts.today || '';

  const factsText = 'Date: ' + dateText + '\nArrival Window: ' + windowText + '\nService Address: ' + address + '\n\n';
  const docText = TMV3_SN.SHOW_WORK_ORDER_LINK && tmv3_sn_clean_(appt.workOrderUrl) ? 'View your Work Order: ' + tmv3_sn_clean_(appt.workOrderUrl) + '\n\n' : '';
  const askText = !links ? '' : confirmed
    ? 'Thank you for confirming you will be home and ready.  Need a different time? ' + links.reschedule + '\n\n'
    : 'Will you be home and ready?  Please let us know:\n' +
      "- Yes, I'll be home and ready: " + links.confirm + '\n' +
      '- I need a different time: ' + links.reschedule + '\n\n';
  const beforeText = 'Before Our Visit:\n\n* ' + T.before1 + '\n* ' + T.before2 + '\n\n';
  const paymentText = 'Payment Options:\n' + T.payment + '\n\n';
  const questionsText = T.questions + TMV3_SN.PHONE_TEXT + '.\n\n';

  let subject, text, view;
  const base = { name: name, dateText: dateText, windowText: windowText, address: address, date: appt.date,
    windowStart: appt.windowStart, windowEnd: appt.windowEnd, orderNumber: tmv3_sn_clean_(appt.orderNumber),
    workOrderUrl: tmv3_sn_clean_(appt.workOrderUrl), links: links, confirmed: confirmed };

  if (kind === 'CONFIRMATION' || kind === 'UPDATED') {
    const updated = kind === 'UPDATED';
    subject = updated ? TMV3_SN.UPDATED_SUBJECT : TMV3_SN.SUBJECT;
    text = 'Hi ' + name + ',\n\n' + (updated ? T.updatedLead : T.confirmedLead) + '\n\n' + factsText +
      (updated && prev ? 'Previously: ' + tmv3_sn_apptText_(prev) + (tmv3_sn_norm_(prev.address) !== tmv3_sn_norm_(address) ? ' at ' + prev.address : '') + '\n\n' : '') +
      docText + askText + beforeText + paymentText + questionsText + T.thanks;
    view = Object.assign(base, { badge: updated ? 'APPOINTMENT UPDATED' : 'APPOINTMENT CONFIRMED', tone: updated ? 'update' : 'ok',
      preheader: (updated ? 'Updated: ' : 'Confirmed: ') + dateText + ', ' + windowText + '.',
      lead: tmv3_sn_esc_(updated ? T.updatedLead : T.confirmedLead).replace('.  ', '.&nbsp; '),
      previous: updated && prev ? tmv3_sn_apptText_(prev) + (tmv3_sn_norm_(prev.address) !== tmv3_sn_norm_(address) ? ' at ' + prev.address : '') : '',
      showFacts: true, showAsk: true, showBefore: true, showPayment: true, showDocLink: true });
  } else if (kind === 'CANCELLED') {
    subject = TMV3_SN.CANCELLED_SUBJECT;
    const lead = 'Your fireplace service appointment on ' + dateText + ' (' + windowText + ') has been cancelled.';
    const follow = 'If you did not expect this, or would like to book a new appointment, please contact our service department at ';
    text = 'Hi ' + name + ',\n\n' + lead + '\n\nService Address: ' + address + '\n\n' + follow + TMV3_SN.PHONE_TEXT + '.\n\n' + T.thanks;
    view = Object.assign(base, { badge: 'APPOINTMENT CANCELLED', tone: 'cancel', preheader: 'Cancelled: ' + dateText + ', ' + windowText + '.',
      lead: tmv3_sn_esc_(lead), cancelled: true, questionsLead: follow, showFacts: true, links: null });
  } else if (kind === 'CONFIRM_REMINDER') {
    subject = TMV3_SN.CONFIRM_REMINDER_SUBJECT;
    const lead = 'Your fireplace service appointment is coming up.  Please let us know you will be home and ready, so our technician can plan the day.';
    text = 'Hi ' + name + ',\n\n' + lead + '\n\n' + factsText + askText + beforeText + questionsText + T.thanks;
    view = Object.assign(base, { badge: 'PLEASE CONFIRM', tone: 'ask', preheader: 'Please confirm: ' + dateText + ', ' + windowText + '.',
      lead: tmv3_sn_esc_(lead).replace('.  ', '.&nbsp; '), showFacts: true, showAsk: true, showBefore: true });
  } else if (kind === 'DAY_BEFORE') {
    subject = TMV3_SN.DAY_BEFORE_SUBJECT;
    const when = today ? tmv3_sn_dayWord_(appt.date, today) : 'soon';
    const lead = 'This is a friendly reminder that our technician will see you ' + when + '.';
    const off = 'Please turn off your fireplace ' + tmv3_sn_fireplaceOffText_(appt, today) + ', so it has at least 6 hours to cool before we arrive.';
    text = 'Hi ' + name + ',\n\n' + lead + '\n\n' + factsText + off + '\n\n' + askText +
      'Before Our Visit:\n\n* ' + T.before1 + '\n\n' + paymentText + questionsText + T.thanks;
    view = Object.assign(base, { badge: 'SEE YOU ' + when.replace(/^on /, '').toUpperCase(), tone: 'remind',
      preheader: 'Reminder: ' + dateText + ', ' + windowText + '.', lead: tmv3_sn_esc_(lead), callout: off,
      showFacts: true, showAsk: true, showBefore: true, beforeItems: [T.before1], showPayment: true });
  } else {
    throw new Error('UNKNOWN_NOTICE_KIND ' + kind);
  }
  return { subject: subject, body: text, htmlBody: tmv3_sn_renderHtml_(view) };
}

/** Kept for the single-order test and older callers: the confirmation (or updated) email. */
function tmv3_sn_renderEmail_(input, updated) {
  return tmv3_sn_renderNotice_(updated ? 'UPDATED' : 'CONFIRMATION', {
    customerName: input.customerName, dateText: input.dateText, windowText: input.windowText, address: input.address,
    orderNumber: input.orderNumber, date: input.date, windowStart: input.windowStart, windowEnd: input.windowEnd,
    workOrderUrl: input.workOrderUrl }, { links: input.links, previous: input.previous });
}

// ---------- HTML email (table layout + inline styles: Gmail, Outlook and phone mail apps) ----------
const TMV3_SN_STYLE = Object.freeze({
  font: "Arial,'Helvetica Neue',Helvetica,sans-serif",
  ink: '#1F2933', muted: '#5F6B76', line: '#E6E1DA', page: '#F4F1EC',
  brand: '#231F1C', accent: '#B4531A', card: '#FFF8F1', ok: '#1E7B4F', okBg: '#E7F4EC',
  tones: {
    ok: ['#1E7B4F', '#E7F4EC'], update: ['#8A5300', '#FFF1D6'], cancel: ['#A12C2C', '#FBE9E9'],
    ask: ['#B4531A', '#FCEBDD'], remind: ['#1F5F8B', '#E5F0F8']
  }
});

function tmv3_sn_calendarLink_(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v.date || '')) || !(v.windowEnd > v.windowStart)) return '';
  const d = String(v.date).replace(/-/g, '');
  const t = function(min) { return tmv3_sn_pad_(Math.floor(min / 60)) + tmv3_sn_pad_(min % 60) + '00'; };
  return 'https://calendar.google.com/calendar/render?action=TEMPLATE' +
    '&text=' + encodeURIComponent('Fireplace service - Classic Fireplace & BBQ Store') +
    '&dates=' + d + 'T' + t(v.windowStart) + '/' + d + 'T' + t(v.windowEnd) +
    '&ctz=' + encodeURIComponent(TMV3_TIMEZONE) +
    '&details=' + encodeURIComponent('Technician arrival window. Questions or changes: ' + TMV3_SN.PHONE_TEXT) +
    '&location=' + encodeURIComponent(v.address);
}

function tmv3_sn_logoHeaderHtml_() {
  const S = TMV3_SN_STYLE, w = Number(TMV3_SN.LOGO_EMAIL_WIDTH) || 240;
  return '<tr><td style="background:#FFFFFF;padding:22px 32px 16px 32px;border-bottom:3px solid ' + S.accent + ';">' +
    (TMV3_SN.LOGO_EMAIL_URL
      ? '<img src="' + tmv3_sn_esc_(TMV3_SN.LOGO_EMAIL_URL) + '" width="' + w + '" alt="Classic Fireplace &amp; BBQ Store" ' +
        'style="display:block;width:' + w + 'px;max-width:100%;height:auto;border:0;outline:none;text-decoration:none;' +
        'font-family:' + S.font + ';font-size:20px;font-weight:bold;color:' + S.brand + ';">'
      : '<div style="font-family:' + S.font + ';font-size:20px;font-weight:bold;color:' + S.brand + ';">Classic Fireplace &amp; BBQ Store</div>') +
    '<div style="font-family:' + S.font + ';font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:' + S.muted + ';padding-top:10px;">Service Department</div>' +
    '</td></tr>';
}

function tmv3_sn_button_(url, html, solid, color) {
  const S = TMV3_SN_STYLE;
  return '<a href="' + tmv3_sn_esc_(url) + '" style="display:inline-block;margin:0 8px 8px 0;padding:12px 20px;border-radius:6px;' +
    'font-family:' + S.font + ';font-size:15px;font-weight:bold;text-decoration:none;' +
    (solid ? 'background:' + color + ';color:#FFFFFF;border:2px solid ' + color + ';' : 'background:#FFFFFF;color:' + color + ';border:2px solid ' + color + ';') +
    '">' + html + '</a>';
}

function tmv3_sn_renderHtml_(v) {
  const S = TMV3_SN_STYLE, e = tmv3_sn_esc_;
  const tone = S.tones[v.tone] || S.tones.ok;
  const mapUrl = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(v.address);
  const label = function(text) {
    return '<div style="font-family:' + S.font + ';font-size:11px;letter-spacing:1px;text-transform:uppercase;color:' + S.muted + ';font-weight:bold;padding-bottom:4px;">' + text + '</div>';
  };
  const fact = function(lbl, value, extra, struck) {
    return '<tr><td style="padding:14px 20px;border-bottom:1px solid ' + S.line + ';">' + label(lbl) +
      '<div style="font-family:' + S.font + ';font-size:18px;line-height:24px;color:' + (struck ? S.muted : S.ink) + ';font-weight:bold;' +
      (struck ? 'text-decoration:line-through;' : '') + '">' + value + '</div>' + (extra || '') + '</td></tr>';
  };
  const smallLink = function(url, text) {
    return '<a href="' + e(url) + '" style="font-family:' + S.font + ';font-size:13px;color:' + S.accent + ';text-decoration:underline;">' + text + '</a>';
  };
  const calUrl = TMV3_SN.SHOW_CALENDAR_LINK && !v.cancelled ? tmv3_sn_calendarLink_(v) : '';
  const addressLinks = [TMV3_SN.SHOW_MAP_LINK && !v.cancelled ? smallLink(mapUrl, 'View on map') : '', calUrl ? smallLink(calUrl, 'Add to calendar') : '']
    .filter(Boolean).join('&nbsp;&nbsp;&middot;&nbsp;&nbsp;');
  const check = function(text) {
    return '<tr><td valign="top" style="width:28px;padding:6px 0;"><div style="width:20px;height:20px;line-height:20px;border-radius:10px;background:' + S.okBg +
      ';color:' + S.ok + ';font-family:' + S.font + ';font-size:13px;font-weight:bold;text-align:center;">&#10003;</div></td>' +
      '<td style="padding:6px 0;font-family:' + S.font + ';font-size:15px;line-height:22px;color:' + S.ink + ';">' + e(text) + '</td></tr>';
  };
  const chip = function(text) {
    return '<span style="display:inline-block;margin:0 6px 6px 0;padding:5px 10px;border:1px solid ' + S.line +
      ';border-radius:14px;background:#FFFFFF;font-family:' + S.font + ';font-size:13px;color:' + S.ink + ';white-space:nowrap;">' + text + '</span>';
  };
  const section = function(title, inner) {
    return '<tr><td style="padding:24px 32px 0 32px;">' +
      '<div style="font-family:' + S.font + ';font-size:16px;font-weight:bold;color:' + S.ink + ';padding-bottom:8px;border-bottom:2px solid ' + S.accent + ';display:inline-block;">' + title + '</div>' +
      inner + '</td></tr>';
  };

  // "Will you be home and ready?" — the customer's two answers
  let ask = '';
  if (v.showAsk && v.links) {
    ask = '<tr><td style="padding:22px 32px 0 32px;">' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F3F8F5;border:1px solid #CFE5D8;border-radius:6px;">' +
      '<tr><td style="padding:18px 20px 10px 20px;">' +
      (v.confirmed
        ? '<div style="font-family:' + S.font + ';font-size:16px;font-weight:bold;color:' + S.ok + ';">&#10003;&nbsp; Thank you for confirming you&#39;ll be home and ready.</div>' +
          '<div style="font-family:' + S.font + ';font-size:14px;line-height:21px;color:' + S.muted + ';padding:6px 0 8px 0;">Plans changed? ' + smallLink(v.links.reschedule, 'Request a different time') + '</div>'
        : '<div style="font-family:' + S.font + ';font-size:17px;font-weight:bold;color:' + S.ink + ';">Will you be home and ready?</div>' +
          '<div style="font-family:' + S.font + ';font-size:14px;line-height:21px;color:' + S.muted + ';padding:4px 0 14px 0;">Please let us know, so our technician can plan the day. It takes a few seconds.</div>' +
          tmv3_sn_button_(v.links.confirm, '&#10003;&nbsp; Yes, I&#39;ll be home and ready', true, S.ok) +
          tmv3_sn_button_(v.links.reschedule, 'I need a different time', false, S.ink)) +
      '</td></tr></table></td></tr>';
  }

  return '' +
    // inbox preview text (hidden)
    '<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:' + S.page + ';">' + e(v.preheader) + '</div>' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:' + S.page + ';">' +
    '<tr><td align="center" style="padding:24px 12px;">' +
    '<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#FFFFFF;border:1px solid ' + S.line + ';border-radius:8px;overflow:hidden;">' +

    tmv3_sn_logoHeaderHtml_() +

    // badge + greeting
    '<tr><td style="padding:26px 32px 0 32px;">' +
      '<span style="display:inline-block;padding:6px 12px;border-radius:14px;background:' + tone[1] + ';color:' + tone[0] +
        ';font-family:' + S.font + ';font-size:12px;font-weight:bold;letter-spacing:1px;">' + (v.tone === 'cancel' ? '&#10005;' : '&#10003;') + '&nbsp; ' + e(v.badge) + '</span>' +
      '<div style="font-family:' + S.font + ';font-size:22px;line-height:30px;font-weight:bold;color:' + S.ink + ';padding-top:16px;">Hi ' + e(v.name) + ',</div>' +
      '<div style="font-family:' + S.font + ';font-size:15px;line-height:23px;color:' + S.ink + ';padding-top:6px;">' + v.lead + '</div></td></tr>' +

    // key facts card
    (v.showFacts ?
    '<tr><td style="padding:20px 32px 0 32px;">' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:' + (v.cancelled ? '#FAFAFA' : S.card) +
        ';border:1px solid ' + S.line + ';border-left:4px solid ' + tone[0] + ';border-radius:6px;">' +
      fact('Date', e(v.dateText), '', v.cancelled) +
      fact('Arrival Window', e(v.windowText), '', v.cancelled) +
      fact('Service Address', e(v.address), addressLinks ? '<div style="padding-top:6px;">' + addressLinks + '</div>' : '') +
      (v.previous ? '<tr><td style="padding:10px 20px;font-family:' + S.font + ';font-size:13px;color:' + S.muted + ';">Previously: <span style="text-decoration:line-through;">' + e(v.previous) + '</span></td></tr>' : '') +
      (TMV3_SN.SHOW_ORDER_REFERENCE && v.orderNumber ? '<tr><td style="padding:10px 20px;font-family:' + S.font + ';font-size:13px;color:' + S.muted + ';">Reference: Work Order #' + e(v.orderNumber) + '</td></tr>' : '') +
      '</table></td></tr>' : '') +

    // fireplace-off callout (day-before reminder)
    (v.callout ?
    '<tr><td style="padding:18px 32px 0 32px;">' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#FFF1D6;border-left:4px solid #E0A100;border-radius:6px;">' +
      '<tr><td style="padding:14px 18px;font-family:' + S.font + ';font-size:15px;line-height:22px;color:' + S.ink + ';"><b>' + e(v.callout) + '</b></td></tr></table></td></tr>' : '') +

    (TMV3_SN.SHOW_WORK_ORDER_LINK && v.showDocLink && v.workOrderUrl ?
      '<tr><td style="padding:16px 32px 0 32px;">' + tmv3_sn_button_(v.workOrderUrl, 'View Work Order (PDF)', false, S.accent) + '</td></tr>' : '') +

    ask +

    (v.showBefore ? section('Before Our Visit',
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:10px;">' +
      (v.beforeItems || [TMV3_SN_TEXT.before1, TMV3_SN_TEXT.before2]).map(check).join('') + '</table>') : '') +

    (v.showPayment ? section('Payment Options',
      '<div style="font-family:' + S.font + ';font-size:15px;line-height:22px;color:' + S.ink + ';padding:12px 0 8px 0;">Our technicians carry mobile payment terminals and accept:</div>' +
      '<div>' + chip('Visa') + chip('Mastercard') + chip('American Express') + chip('Debit') + chip('Cash') + '</div>' +
      '<div style="font-family:' + S.font + ';font-size:14px;line-height:21px;color:' + S.muted + ';padding-top:4px;">E-transfer payments can also be arranged through our office.</div>') : '') +

    // questions + call button
    '<tr><td style="padding:28px 32px 0 32px;">' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F8F6F3;border-radius:6px;">' +
      '<tr><td style="padding:20px;">' +
        '<div style="font-family:' + S.font + ';font-size:15px;line-height:22px;color:' + S.ink + ';padding-bottom:14px;">' + e(v.questionsLead || TMV3_SN_TEXT.questions) +
          '<a href="tel:' + TMV3_SN.PHONE_TEL + '" style="color:' + S.accent + ';font-weight:bold;text-decoration:none;white-space:nowrap;">' + e(TMV3_SN.PHONE_TEXT) + '</a>.</div>' +
        '<a href="tel:' + TMV3_SN.PHONE_TEL + '" style="display:inline-block;background:' + S.accent + ';color:#FFFFFF;font-family:' + S.font +
          ';font-size:15px;font-weight:bold;text-decoration:none;padding:12px 22px;border-radius:6px;">Call ' + e(TMV3_SN.PHONE_TEXT) + '</a>' +
      '</td></tr></table></td></tr>' +

    // sign-off
    '<tr><td style="padding:28px 32px 28px 32px;font-family:' + S.font + ';font-size:15px;line-height:22px;color:' + S.ink + ';">' + e(TMV3_SN_TEXT.thanks) + '</td></tr>' +

    // footer
    '<tr><td style="background:#F8F6F3;border-top:1px solid ' + S.line + ';padding:16px 32px;font-family:' + S.font + ';font-size:12px;line-height:18px;color:' + S.muted + ';">' +
      'Classic Fireplace &amp; BBQ Store &middot; Service Department &middot; ' + e(TMV3_SN.PHONE_TEXT) + '<br>' +
      'You are receiving this email because a service appointment was booked for this address.</td></tr>' +

    '</table></td></tr></table>';
}

// ---------- office emails (digest, call list, alerts) ----------
/** sections: [{title, headers:[...], rows:[[cell,...]], empty:'text', note:'text'}] -> {body, htmlBody} */
function tmv3_sn_officeEmail_(title, intro, sections) {
  const S = TMV3_SN_STYLE, e = tmv3_sn_esc_;
  let text = title + '\n' + (intro ? intro + '\n' : '') + '\n';
  let html = '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:' + S.page + ';">' +
    '<tr><td align="center" style="padding:20px 10px;">' +
    '<table role="presentation" width="760" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:760px;background:#FFFFFF;border:1px solid ' + S.line + ';border-radius:8px;">' +
    tmv3_sn_logoHeaderHtml_() +
    '<tr><td style="padding:20px 28px 0 28px;font-family:' + S.font + ';">' +
      '<div style="font-size:20px;font-weight:bold;color:' + S.ink + ';">' + e(title) + '</div>' +
      (intro ? '<div style="font-size:14px;line-height:21px;color:' + S.muted + ';padding-top:4px;">' + e(intro) + '</div>' : '') + '</td></tr>';
  sections.forEach(function(sec) {
    const rows = sec.rows || [];
    text += '== ' + sec.title + ' (' + rows.length + ') ==\n';
    html += '<tr><td style="padding:20px 28px 0 28px;font-family:' + S.font + ';">' +
      '<div style="font-size:15px;font-weight:bold;color:' + S.ink + ';padding-bottom:6px;border-bottom:2px solid ' + S.accent + ';">' + e(sec.title) +
      ' <span style="color:' + S.muted + ';font-weight:normal;">(' + rows.length + ')</span></div>' +
      (sec.note ? '<div style="font-size:13px;color:' + S.muted + ';padding-top:6px;">' + e(sec.note) + '</div>' : '');
    if (!rows.length) {
      text += (sec.empty || 'None') + '\n\n';
      html += '<div style="font-size:14px;color:' + S.muted + ';padding:10px 0;">' + e(sec.empty || 'None') + '</div></td></tr>';
      return;
    }
    html += '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:8px;border-collapse:collapse;">' +
      '<tr>' + sec.headers.map(function(h) {
        return '<td style="font-size:11px;letter-spacing:.5px;text-transform:uppercase;color:' + S.muted + ';font-weight:bold;padding:6px 8px;border-bottom:1px solid ' + S.line + ';">' + e(h) + '</td>';
      }).join('') + '</tr>';
    rows.forEach(function(r) {
      text += '- ' + r.map(function(c) { return tmv3_sn_clean_(c && c.text !== undefined ? c.text : c); }).filter(Boolean).join(' | ') + '\n';
      html += '<tr>' + r.map(function(c) {
        const isObj = c && typeof c === 'object';
        const val = isObj ? c.text : c;
        const color = isObj && c.color ? c.color : S.ink;
        return '<td valign="top" style="font-size:13px;line-height:19px;color:' + color + ';padding:7px 8px;border-bottom:1px solid ' + S.line + ';' +
          (isObj && c.bold ? 'font-weight:bold;' : '') + '">' + e(val) + '</td>';
      }).join('') + '</tr>';
    });
    text += '\n';
    html += '</table></td></tr>';
  });
  html += '<tr><td style="padding:20px 28px;font-family:' + S.font + ';font-size:12px;color:' + S.muted + ';">' +
    'Sent by Task Mapping (Service notifications). Responses: "' + e(TMV3_SN.RESPONSE_SHEET) + '" tab. Every email: "' + e(TMV3_SN.LOG_SHEET) + '" tab.</td></tr>' +
    '</table></td></tr></table>';
  return { body: text, htmlBody: html };
}

// ---------- Striven reads (Task Mapping shared core) ----------
function tmv3_sn_reportRows_(which) {
  return tmv3_reportRows_(which === 'TASKS' ? TMV3.PROPERTIES.SERVICE_TASKS : TMV3.PROPERTIES.SERVICE_WORK_ORDERS);
}
function tmv3_sn_getOrder_(orderId) {
  return tmv3_fetchJson_(TMV3.API_BASE + '/v1/sales-orders/' + encodeURIComponent(orderId), { method: 'get' }) || {};
}
function tmv3_sn_getTaskSchedule_(taskId) {
  const s = tmv3_getCanonicalV1TaskSchedule_(taskId);
  return { taskId: String(taskId), start: s.startDateTime, end: s.dueDateTime };
}
/** Service address = the order's ShipToLocation, read fresh from the Customer's own locations. */
function tmv3_sn_getShipToAddress_(customerId, locationId) {
  const match = tmv3_preInspectionCustomerLocationsFresh_(customerId).filter(function(l) {
    return String(l['Location ID']) === String(locationId);
  });
  if (match.length !== 1) return '';
  const l = match[0];
  const province = /\[object/i.test(l['Province']) ? '' : tmv3_sn_clean_(l['Province']);
  const street = [l['Address 1'], l['Address 2']].map(tmv3_sn_clean_).filter(Boolean).join(' ');
  const city = tmv3_sn_clean_(l['City']);
  if (!street || !city) return '';
  return [street, city, [province, tmv3_sn_clean_(l['Postal Code'])].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

function tmv3_sn_getContact_(contactId, customerId) {
  const c = tmv3_getContactById_(contactId, customerId) || {};
  return { verified: c.__ownershipVerified === true, email: tmv3_sn_norm_(c.Email), name: tmv3_sn_clean_(c.Name) };
}
function tmv3_sn_audit_(orderId, taskIds, action, result, detail) {
  tmv3_audit_('Service', '', (taskIds || []).join(','), action, result,
    JSON.stringify(Object.assign({ workOrderId: orderId }, detail || {})));
}

// ---------- gathering ----------
/**
 * One pass over both reports.
 *   candidates: In Progress Work Orders with their open Service Task IDs and a row fingerprint
 *   statusById: every Work Order in the report -> {status, number} (to notice Canceled / Completed)
 */
function tmv3_sn_scan_() {
  const C = TMV3_SN.REPORT_COLUMNS, byId = {}, byNumber = {}, rowsById = {}, rowsByNumber = {}, out = [], statusById = {};
  const add = function(map, rowMap, key, taskId, row) {
    (map[key] = map[key] || []);
    if (map[key].indexOf(taskId) < 0) map[key].push(taskId);
    (rowMap[key] = rowMap[key] || []).push(JSON.stringify(row));
  };
  tmv3_sn_reportRows_('TASKS').forEach(function(r) {
    const taskId = tmv3_sn_clean_(tmv3_sn_first_(r, C.taskId));
    if (!/^\d+$/.test(taskId)) return;
    const type = tmv3_sn_norm_(tmv3_sn_first_(r, C.taskType));
    if (type && !TMV3_SN.SERVICE_TASK_TYPES.some(function(t) { return type.indexOf(t) >= 0; })) return;
    if (TMV3_SN.CLOSED_TASK_STATUSES.indexOf(tmv3_sn_norm_(tmv3_sn_first_(r, C.taskStatus))) >= 0) return;
    const orderId = tmv3_sn_clean_(tmv3_sn_first_(r, C.taskOrderId));
    const orderNumber = tmv3_sn_clean_(tmv3_sn_first_(r, C.taskOrderNumber));
    if (/^\d+$/.test(orderId)) add(byId, rowsById, orderId, taskId, r);
    if (orderNumber) add(byNumber, rowsByNumber, orderNumber, taskId, r);
  });
  const seen = {};
  tmv3_sn_reportRows_('WORK_ORDERS').forEach(function(r) {
    const id = tmv3_sn_clean_(tmv3_sn_first_(r, C.orderId)), status = tmv3_sn_norm_(tmv3_sn_first_(r, C.orderStatus));
    if (!/^\d+$/.test(id) || seen[id]) return;
    seen[id] = true;
    const number = tmv3_sn_clean_(tmv3_sn_first_(r, C.orderNumber));
    statusById[id] = { status: status, number: number };
    if (status && status !== TMV3_SN.WORK_ORDER.statusName) return;
    const taskIds = (byId[id] || []).slice();
    (number ? byNumber[number] || [] : []).forEach(function(t) { if (taskIds.indexOf(t) < 0) taskIds.push(t); });
    const rows = (rowsById[id] || []).concat(number ? rowsByNumber[number] || [] : []);
    out.push({ orderId: id, orderNumber: number, taskIds: taskIds.sort(),
      fingerprint: tmv3_hash_(JSON.stringify(r) + '|' + rows.sort().join('|')) });
  });
  return { candidates: out, statusById: statusById };
}
function tmv3_sn_candidates_() { return tmv3_sn_scan_().candidates; }

/** Open Service Task IDs for one order (by ID, or by its order number), straight from the tasks report. */
function tmv3_sn_taskIdsForOrder_(orderId) {
  const C = TMV3_SN.REPORT_COLUMNS;
  const number = tmv3_sn_clean_(tmv3_sn_first_(tmv3_sn_getOrder_(orderId), ['orderNumber', 'OrderNumber']));
  const ids = [];
  tmv3_sn_reportRows_('TASKS').forEach(function(r) {
    const taskId = tmv3_sn_clean_(tmv3_sn_first_(r, C.taskId));
    if (!/^\d+$/.test(taskId)) return;
    const type = tmv3_sn_norm_(tmv3_sn_first_(r, C.taskType));
    if (type && !TMV3_SN.SERVICE_TASK_TYPES.some(function(t) { return type.indexOf(t) >= 0; })) return;
    if (TMV3_SN.CLOSED_TASK_STATUSES.indexOf(tmv3_sn_norm_(tmv3_sn_first_(r, C.taskStatus))) >= 0) return;
    const byId = tmv3_sn_clean_(tmv3_sn_first_(r, C.taskOrderId)) === orderId;
    const byNumber = number && tmv3_sn_clean_(tmv3_sn_first_(r, C.taskOrderNumber)) === number;
    if ((byId || byNumber) && ids.indexOf(taskId) < 0) ids.push(taskId);
  });
  return ids.sort();
}

function tmv3_sn_statusId_(order) {
  const raw = order.status !== undefined ? order.status : order.Status;
  const obj = raw && typeof raw === 'object' ? raw : {};
  return tmv3_sn_clean_(tmv3_sn_first_(obj, ['id', 'Id']) || tmv3_sn_first_(order, ['statusId', 'StatusId']) || (/^\d+$/.test(String(raw)) ? raw : ''));
}

/** Fresh Striven evidence for one Work Order. */
function tmv3_sn_evaluate_(orderId, taskIds, nowWall, options) {
  options = options || {};
  const order = tmv3_sn_getOrder_(orderId);
  if (tmv3_sn_id_(order) !== String(orderId)) return { status: 'ORDER_READ_MISMATCH' };
  const base = { orderNumber: tmv3_sn_clean_(tmv3_sn_first_(order, ['orderNumber', 'OrderNumber', 'number', 'Number'])) };
  if (!tmv3_sn_orderStatusOk_(order)) return Object.assign(base, { status: 'NOT_IN_PROGRESS' });
  const allowedTypes = TMV3_SN.WORK_ORDER.typeNames.map(tmv3_sn_norm_);
  if (allowedTypes.length) {
    const typeName = tmv3_sn_norm_(tmv3_sn_first_(order.Type || order.type || {}, ['Name', 'name']));
    if (allowedTypes.indexOf(typeName) < 0) return Object.assign(base, { status: 'ORDER_TYPE_NOT_SERVICE', orderType: typeName });
  }
  const optOut = tmv3_sn_customField_(order, TMV3_SN.WORK_ORDER.optOutField);
  if (optOut.found && /^(false|no|0)$/.test(tmv3_sn_norm_(optOut.value))) return Object.assign(base, { status: 'OPTED_OUT' });
  const appt = tmv3_sn_matchAppointment_(order, (taskIds || []).map(tmv3_sn_getTaskSchedule_));
  if (appt.status !== 'MATCHED') return Object.assign(base, appt);
  const past = appt.date < nowWall.date || (appt.date === nowWall.date && appt.windowStart <= nowWall.minutes);
  if (past && !options.allowPast) return Object.assign(base, { status: 'APPOINTMENT_IN_PAST', date: appt.date });
  if (past) appt.inPast = true;
  const goLive = tmv3_sn_clean_(TMV3_SN.GO_LIVE_DATE);
  if (goLive && appt.date < goLive && !options.ignoreGoLive) return Object.assign(base, { status: 'BEFORE_GO_LIVE', date: appt.date });
  const customer = order.customer || order.Customer || {}, customerId = tmv3_sn_id_(customer);
  const contactId = tmv3_sn_id_(order.contact || order.Contact || {});
  if (!/^\d+$/.test(customerId)) return Object.assign(base, { status: 'ORDER_CUSTOMER_MISSING' });
  if (!/^\d+$/.test(contactId)) return Object.assign(base, { status: 'ORDER_CONTACT_MISSING' });
  const contact = tmv3_sn_getContact_(contactId, customerId);
  if (!contact.verified) return Object.assign(base, { status: 'CONTACT_NOT_OWNED_BY_CUSTOMER' });
  const noEmail = !/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(contact.email);
  // Only the single-order test in TEST_MODE goes on without an email; every email it sends goes to the tester.
  if (noEmail && !options.allowMissingEmail) return Object.assign(base, { status: 'CONTACT_EMAIL_MISSING' });
  const customerName = contact.name || tmv3_sn_clean_(tmv3_sn_first_(customer, ['name', 'Name']));
  if (!customerName) return Object.assign(base, { status: 'CUSTOMER_NAME_MISSING' });
  // The order only carries ShipToLocation {Id, Name}; the address comes from the location itself.
  let address = tmv3_sn_orderAddress_(order);
  if (!address) {
    const shipTo = order.ShipToLocation || order.shipToLocation || {};
    const locationId = tmv3_sn_id_(shipTo);
    if (!/^\d+$/.test(locationId) || locationId === '0') return Object.assign(base, { status: 'SHIP_TO_LOCATION_MISSING' });
    address = tmv3_sn_getShipToAddress_(customerId, locationId);
    if (!address) {
      // Striven names locations "Last, First - 3531 Garrard Road, Whitby, ON L1R 3L1".
      const fromName = tmv3_sn_clean_(tmv3_sn_first_(shipTo, ['name', 'Name'])).split(' - ').slice(1).join(' - ');
      if (/^\d+\s+\S.*,/.test(fromName)) address = fromName;
    }
    if (!address) return Object.assign(base, { status: 'SHIP_TO_LOCATION_NOT_FOUND', locationId: locationId });
  }
  return Object.assign(base, appt, { status: 'READY', email: noEmail ? '' : contact.email, contactEmailMissing: noEmail || undefined,
    customerName: customerName, address: address,
    workOrderUrl: tmv3_sn_orderDocumentLink_(order) });
}

/** "Work Order #587359 (Striven ID 29095)": the order number staff see, plus the ID used to read it. */
function tmv3_sn_label_(orderNumber, orderId) {
  return 'Work Order ' + (orderNumber ? '#' + orderNumber + ' (Striven ID ' + orderId + ')' : 'Striven ID ' + orderId);
}

// ---------- delivery ----------
function tmv3_sn_testRecipient_() {
  const to = tmv3_sn_norm_(TMV3_SN.TEST_RECIPIENT || (TMV3.OPERATIONS && TMV3.OPERATIONS.verticalFailureAlertEmail));
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(to)) throw new Error('SERVICE_NOTIFICATIONS_TEST_RECIPIENT_MISSING');
  return to;
}
function tmv3_sn_testing_() { return TMV3_SN.TEST_MODE !== false; }

/** Every email from this file goes through here. In TEST_MODE it is redirected and labelled. */
function tmv3_sn_deliver_(msg, context) {
  const out = Object.assign({}, msg);
  if (tmv3_sn_testing_()) {
    const intended = msg.to + (msg.bcc ? ' (bcc ' + msg.bcc + ')' : '');
    const note = 'TEST EMAIL - not sent to the customer or office. Live mode would send this to: ' + intended +
      (context ? ' | ' + context : '');
    out.to = tmv3_sn_testRecipient_();
    delete out.bcc;
    out.subject = '[TEST] ' + msg.subject;
    out.body = note + '\n\n' + msg.body;
    if (msg.htmlBody) out.htmlBody = '<div style="background:#FFF4CE;border:1px solid #E0B000;padding:8px 12px;margin-bottom:16px;font-family:Arial,sans-serif;font-size:13px;">' +
      tmv3_sn_esc_(note) + '</div>' + msg.htmlBody;
  }
  MailApp.sendEmail(out);
  return out.to;
}

/** Office recipients; in test mode the test recipient stands in when none is set. */
function tmv3_sn_officeTo_() {
  const to = tmv3_sn_clean_(TMV3_SN.OFFICE_EMAIL);
  if (to) return to;
  return tmv3_sn_testing_() ? tmv3_sn_testRecipient_() : '';
}
function tmv3_sn_alertOffice_(subject, text, html) {
  const to = tmv3_sn_officeTo_();
  if (!to || MailApp.getRemainingDailyQuota() < 2) return false;
  const msg = { to: to, subject: subject, body: text, name: TMV3_SN.SENDER_NAME };
  if (html) msg.htmlBody = html;
  tmv3_sn_deliver_(msg, 'office');
  return true;
}

// ---------- sheets: Notification Log and Customer Responses ----------
const TMV3_SN_LOG_HEADERS = ['Logged At', 'Mode', 'Work Order #', 'Striven ID', 'Customer', 'Notification', 'Appointment',
  'Intended Recipient', 'Delivered To', 'Result', 'Detail'];
const TMV3_SN_RESPONSE_HEADERS = ['Received At', 'Mode', 'Work Order #', 'Striven ID', 'Customer', 'Appointment', 'Service Address',
  'Response', 'Someone 18+ Home', 'Area Clear', 'Fireplace Off 6h', 'Preferred Times', 'Phone', 'Note', 'Office Follow-up', 'Handled By'];

/** Retries Google service timeouts ("Service Spreadsheets timed out ...") with a short back-off. */
function tmv3_sn_retry_(fn, attempts) {
  attempts = attempts || 3;
  let last;
  for (let i = 0; i < attempts; i++) {
    try { return fn(); } catch (err) {
      last = err;
      if (!/timed out|timeout|temporar|try again|too many|Service error/i.test(String(err && err.message || err))) throw err;
      if (i < attempts - 1) Utilities.sleep(1500 * Math.pow(2, i));
    }
  }
  throw last;
}
function tmv3_sn_ss_() {
  const id = tmv3_sn_clean_(TMV3_SN.LOG_SPREADSHEET_ID);
  return id ? SpreadsheetApp.openById(id) : tmv3_ss_();
}
/** The tab, created if missing. Writes the header row if it is empty (e.g. after an interrupted create). */
function tmv3_sn_sheet_(name, headers) {
  return tmv3_sn_retry_(function() {
    const ss = tmv3_sn_ss_();
    const sh = ss.getSheetByName(name) || ss.insertSheet(name);
    if (sh.getLastRow() === 0) {
      sh.getRange(1, 1, 1, headers.length).setValues([headers]);   // idempotent, safe to retry
      sh.setFrozenRows(1);
    }
    return sh;
  });
}
/** Spreadsheet-safe text: customer-typed values never become formulas. */
function tmv3_sn_cell_(v) {
  if (v instanceof Date) return v;
  const s = v === null || v === undefined ? '' : String(v);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}
function tmv3_sn_appendRow_(name, headers, values) {
  try { tmv3_sn_sheet_(name, headers).appendRow(values.map(tmv3_sn_cell_)); return true; }
  catch (err) { return false; }   // a sheet problem never blocks or repeats an email
}
function tmv3_sn_log_(appt, kind, result, deliveredTo, detail) {
  return tmv3_sn_appendRow_(TMV3_SN.LOG_SHEET, TMV3_SN_LOG_HEADERS, [new Date(), tmv3_sn_testing_() ? 'TEST' : 'LIVE',
    appt.orderNumber || '', appt.orderId || '', appt.customerName || '', kind, tmv3_sn_apptText_(appt), appt.email || '',
    deliveredTo || '', result, detail || '']);
}

// ---------- state ----------
function tmv3_sn_tag_() { return tmv3_sn_testing_() ? 'TEST_' : ''; }
function tmv3_sn_stateKey_(orderId, tag) { return TMV3_SN.STATE_PREFIX + (tag === undefined ? tmv3_sn_tag_() : tag) + orderId; }
function tmv3_sn_responseKey_(orderId, tag) { return TMV3_SN.RESPONSE_PREFIX + (tag === undefined ? tmv3_sn_tag_() : tag) + orderId; }
function tmv3_sn_readJson_(props, key) {
  const raw = props.getProperty(key);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return { status: 'UNREADABLE' }; }
}
function tmv3_sn_readState_(props, orderId) { return tmv3_sn_readJson_(props, tmv3_sn_stateKey_(orderId)); }
function tmv3_sn_writeState_(props, orderId, state) { props.setProperty(tmv3_sn_stateKey_(orderId), JSON.stringify(state)); }

/** Every saved order state for the current mode: [{orderId, state}]. */
function tmv3_sn_allStates_(props) {
  const all = props.getProperties(), pre = TMV3_SN.STATE_PREFIX + tmv3_sn_tag_(), out = [];
  Object.keys(all).forEach(function(k) {
    if (k.indexOf(pre) !== 0 || !/^\d+$/.test(k.slice(pre.length))) return;
    let s; try { s = JSON.parse(all[k]); } catch (e) { s = { status: 'UNREADABLE' }; }
    out.push({ orderId: k.slice(pre.length), state: s });
  });
  return out.sort(function(a, b) {
    const da = a.state.appt ? a.state.appt.date + tmv3_sn_pad_(Math.floor(a.state.appt.windowStart / 60)) : 'z';
    const db = b.state.appt ? b.state.appt.date + tmv3_sn_pad_(Math.floor(b.state.appt.windowStart / 60)) : 'z';
    return da < db ? -1 : da > db ? 1 : 0;
  });
}
/** The customer's answer for the appointment they were last told about, or null. */
function tmv3_sn_currentResponse_(props, orderId, state) {
  const r = tmv3_sn_readJson_(props, tmv3_sn_responseKey_(orderId));
  return r && state && state.appt && r.apptKey === state.appt.key ? r : null;
}

/** Is a fresh Striven read worth spending on this candidate now? */
function tmv3_sn_due_(state, fingerprint, nowMs) {
  if (!state) return true;
  if (state.status === 'SENDING' || state.status === 'UNREADABLE') return false;
  if (state.fingerprint !== fingerprint) return true;
  const age = (nowMs - Number(state.checkedAt || 0)) / 60000;
  return age >= (state.status === 'ACTIVE' ? TMV3_SN.SENT_RECHECK_MINUTES : TMV3_SN.HELD_RECHECK_MINUTES);
}

function tmv3_sn_hasNotice_(state, kind, apptKey) {
  return (state && state.notices || []).some(function(n) { return n.kind === kind && (!apptKey || n.apptKey === apptKey); });
}
/** When the customer was last told about this appointment (Confirmation or Updated), or null. */
function tmv3_sn_lastToldAt_(state, apptKey) {
  const told = (state && state.notices || []).filter(function(n) {
    return (n.kind === 'CONFIRMATION' || n.kind === 'UPDATED') && n.apptKey === apptKey;
  });
  return told.length ? told[told.length - 1].at : null;
}

// ---------- signed links for the response page ----------
function tmv3_sn_secret_() {
  const props = PropertiesService.getScriptProperties();
  let s = props.getProperty(TMV3_SN.SECRET_PROPERTY);
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); props.setProperty(TMV3_SN.SECRET_PROPERTY, s); }
  return s;
}
function tmv3_sn_sign_(payload) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(payload, tmv3_sn_secret_())).replace(/=+$/, '').slice(0, 32);
}
function tmv3_sn_apptHash_(apptKey) { return String(tmv3_hash_(apptKey)).slice(0, 12); }
/** Token = mode . orderId . appointment hash . signature. A changed appointment makes old links stale. */
function tmv3_sn_token_(orderId, apptKey, tag) {
  const payload = ((tag === undefined ? tmv3_sn_tag_() : tag) ? 'T' : 'L') + '.' + orderId + '.' + tmv3_sn_apptHash_(apptKey);
  return payload + '.' + tmv3_sn_sign_(payload);
}
function tmv3_sn_readToken_(token) {
  const m = String(token || '').match(/^([TL])\.(\d{1,12})\.([0-9a-f]{12})\.([A-Za-z0-9_-]{20,64})$/);
  if (!m) return null;
  const want = tmv3_sn_sign_(m[1] + '.' + m[2] + '.' + m[3]);
  if (want.length !== m[4].length) return null;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ m[4].charCodeAt(i);
  if (diff) return null;
  return { tag: m[1] === 'T' ? 'TEST_' : '', orderId: m[2], apptHash: m[3] };
}
const TMV3_SN_EXEC_URL = /^https:\/\/script\.google\.com\/(a\/macros\/[^\/]+|macros)\/s\/[^\/?#]+\/exec$/;
/** The response page's /exec URL: WEB_APP_URL, else the copy setup saved in Script Properties
 *  (so pasting a new version of this file does not lose it), else the deployment's own URL. */
function tmv3_sn_webAppUrl_() { return tmv3_sn_webAppUrlSource_().url; }
function tmv3_sn_webAppUrlSource_() {
  const cfg = tmv3_sn_clean_(TMV3_SN.WEB_APP_URL);
  if (TMV3_SN_EXEC_URL.test(cfg)) return { url: cfg, source: 'WEB_APP_URL setting' };
  let saved = '';
  try { saved = tmv3_sn_clean_(PropertiesService.getScriptProperties().getProperty(TMV3_SN.WEB_APP_URL_PROPERTY)); } catch (e) { saved = ''; }
  if (TMV3_SN_EXEC_URL.test(saved)) return { url: saved, source: 'saved by setup (Script Property ' + TMV3_SN.WEB_APP_URL_PROPERTY + ')' };
  let live = '';
  try { live = tmv3_sn_clean_(ScriptApp.getService().getUrl()); } catch (e) { live = ''; }
  if (TMV3_SN_EXEC_URL.test(live)) return { url: live, source: 'current deployment' };
  return { url: '', source: cfg ? 'WEB_APP_URL is not a /exec web app URL: ' + cfg : 'not found' };
}
/** {confirm, reschedule, via:'page'|'email'} for one appointment, or null when there is no way to answer. */
function tmv3_sn_publicPageUrl_() {
  const u = tmv3_sn_clean_(TMV3_SN.PUBLIC_PAGE_URL);
  return /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\/[^?#\s]*$/i.test(u) ? u : '';
}
function tmv3_sn_responseLinks_(orderId, appt) {
  const execUrl = tmv3_sn_webAppUrl_();
  // The website page needs the script behind it, so it is used only when the script's URL is known.
  const url = execUrl ? (tmv3_sn_publicPageUrl_() || execUrl) : '';
  if (url) {
    const t = encodeURIComponent(tmv3_sn_token_(orderId, appt.key));
    return { via: 'page', confirm: url + '?sn=' + t + '&a=c', reschedule: url + '?sn=' + t + '&a=r' };
  }
  const box = tmv3_sn_clean_(TMV3_SN.REPLY_TO);
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(box)) return null;
  const ref = appt.orderNumber ? ' - Work Order #' + appt.orderNumber : '';
  const mail = function(subject, body) {
    return 'mailto:' + box + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
  };
  return { via: 'email',
    confirm: mail('Confirmed: ' + tmv3_sn_apptText_(appt) + ref,
      "Yes, I'll be home and ready for my fireplace service appointment on " + tmv3_sn_apptText_(appt) + ' at ' + appt.address + '.'),
    reschedule: mail('Reschedule request' + ref,
      'I need a different time for my appointment on ' + tmv3_sn_apptText_(appt) + '.\n\nDays and times that work better for me:\n\nBest phone number:\n') };
}

// ---------- the one way a customer email is sent ----------
/**
 * Durable intent first: the state says SENDING before MailApp runs, so an interrupted send is never
 * replayed automatically. state is the order's current state object (updated and saved here).
 */
function tmv3_sn_sendNotice_(props, orderId, state, kind, appt, extra) {
  extra = extra || {};
  const today = tmv3_sn_nowWall_().date;
  const email = tmv3_sn_renderNotice_(kind, appt, { links: kind === 'CANCELLED' ? null : tmv3_sn_responseLinks_(orderId, appt),
    confirmed: extra.confirmed === true, previous: extra.previous || null, today: today });
  state.status = 'SENDING';
  state.pending = { kind: kind, apptKey: appt.key, at: new Date().toISOString() };
  if (kind !== 'CANCELLED') state.appt = appt;
  state.sends = Number(state.sends || 0) + 1;
  tmv3_sn_writeState_(props, orderId, state);
  const msg = { to: appt.email, subject: email.subject, body: email.body, htmlBody: email.htmlBody, name: TMV3_SN.SENDER_NAME };
  if (TMV3_SN.REPLY_TO) msg.replyTo = TMV3_SN.REPLY_TO;
  if (TMV3_SN.BCC) msg.bcc = TMV3_SN.BCC;
  const deliveredTo = tmv3_sn_deliver_(msg, tmv3_sn_label_(appt.orderNumber, orderId) + ' | ' + kind);
  delete state.pending;
  state.status = kind === 'CANCELLED' ? 'CANCELLED' : 'ACTIVE';
  state.notices = (state.notices || []).concat([{ kind: kind, apptKey: appt.key, at: new Date().toISOString(), to: appt.email }]).slice(-12);
  tmv3_sn_writeState_(props, orderId, state);
  tmv3_sn_log_(appt, kind, 'SENT', deliveredTo, extra.previous ? 'Previously ' + tmv3_sn_apptText_(extra.previous) : '');
  tmv3_sn_audit_(orderId, appt.taskIds || [], 'SERVICE_NOTICE_' + kind, 'SENT',
    { orderNumber: appt.orderNumber, to: appt.email, deliveredTo: deliveredTo, testMode: tmv3_sn_testing_(), appointment: appt.key });
  return deliveredTo;
}

// ---------- the sweep: confirmations, updates, cancellations ----------
function tmv3_sn_run_(send, options) {
  options = options || {};
  const props = PropertiesService.getScriptProperties();
  const nowWall = tmv3_sn_nowWall_(), nowMs = nowWall.ms;
  const out = { mode: send ? (tmv3_sn_testing_() ? 'SEND_TEST' : 'SEND_LIVE') : 'PREVIEW', candidates: 0, evaluated: 0, deferred: 0,
    sent: 0, held: 0, unchanged: 0, cancelled: 0, completed: 0, errors: 0, items: [] };
  const scan = tmv3_sn_scan_();
  out.candidates = scan.candidates.length;
  const atLimit = function() { return out.evaluated >= TMV3_SN.MAX_FRESH_ORDERS_PER_RUN || (send && out.sent >= TMV3_SN.MAX_SENDS_PER_RUN); };
  const isCandidate = {};

  scan.candidates.forEach(function(c) {
    const orderId = c.orderId, state = tmv3_sn_readState_(props, orderId);
    isCandidate[orderId] = true;
    const item = { orderId: orderId, orderNumber: c.orderNumber, taskIds: c.taskIds };
    if (state && (state.status === 'SENDING' || state.status === 'UNREADABLE')) {
      item.status = 'UNCERTAIN_PREVIOUS_SEND_NO_RETRY'; out.held++; out.items.push(item); return;
    }
    if (!options.forceAll && !tmv3_sn_due_(state, c.fingerprint, nowMs)) {
      out.unchanged++; item.status = state.status === 'ACTIVE' ? 'NOTIFIED_NO_CHANGE' : 'HELD_NO_CHANGE';
      item.lastResult = state.lastResult; out.items.push(item); return;
    }
    if (atLimit()) { out.deferred++; item.status = 'DEFERRED_NEXT_RUN'; out.items.push(item); return; }
    out.evaluated++;
    try {
      const ev = tmv3_sn_evaluate_(orderId, c.taskIds, nowWall);
      // told = the customer holds a notice for an appointment that has not happened yet
      const told = !!(state && state.status === 'ACTIVE' && state.appt && !tmv3_sn_apptStarted_(state.appt, nowWall));
      const next = Object.assign({}, state || {}, { fingerprint: c.fingerprint, checkedAt: nowMs, lastResult: ev.status,
        orderNumber: ev.orderNumber || c.orderNumber || (state && state.orderNumber) || '' });

      if (ev.status !== 'READY') {
        out.held++;
        Object.assign(item, ev, { notified: told });
        if (told) next.attention = ev.status;   // customer holds an appointment that Striven no longer supports
        else if (!(state && state.status === 'ACTIVE')) next.status = 'HELD';
        if (send && ev.mismatch) {
          const fp = 'MISMATCH|' + ev.task + '|' + ev.workOrder;
          if (next.lastAlert !== fp) {
            tmv3_sn_alertOffice_('Service appointment mismatch - Work Order ' + (ev.orderNumber || orderId),
              'The appointment email for ' + tmv3_sn_label_(ev.orderNumber, orderId) + ' is on hold because Striven disagrees with itself.\n\n' +
              'Service Task: ' + ev.task + '\nWork Order fields: ' + ev.workOrder + '\n\nCorrect one of them; the email goes out on the next run.');
            next.lastAlert = fp;
            tmv3_sn_audit_(orderId, c.taskIds, 'SERVICE_NOTICE_MISMATCH', 'ATTENTION', { task: ev.task, workOrder: ev.workOrder });
          }
        } else if (send && (!state || state.lastResult !== ev.status)) {
          tmv3_sn_audit_(orderId, c.taskIds, 'SERVICE_NOTICE_HELD', 'INFO', ev);
        }
        if (send) tmv3_sn_writeState_(props, orderId, next);
        out.items.push(item); return;
      }

      delete next.attention;
      next.workOrderNotes = ev.workOrderNotes || [];
      const appt = tmv3_sn_apptFromEv_(ev, orderId);
      appt.taskIds = c.taskIds;
      item.appointment = tmv3_sn_apptText_(appt); item.to = appt.email;
      if (told && state.appt.key === appt.key) {
        out.unchanged++; item.status = 'ALREADY_NOTIFIED';
        if (send) tmv3_sn_writeState_(props, orderId, next);
        out.items.push(item); return;
      }
      let kind = 'CONFIRMATION';
      if (told) {
        if (TMV3_SN.UPDATE_POLICY !== 'SEND') {
          item.status = 'CHANGED_OFFICE_ALERT'; out.held++;
          if (send && next.lastAlert !== 'CHANGED|' + appt.key) {
            tmv3_sn_alertOffice_('Service appointment changed - ' + tmv3_sn_label_(ev.orderNumber, orderId),
              'The customer was told: ' + tmv3_sn_apptText_(state.appt) + ' at ' + state.appt.address + '\n' +
              'Striven now says: ' + tmv3_sn_apptText_(appt) + ' at ' + appt.address + '\n\nThe customer has not been emailed again (UPDATE_POLICY).');
            next.lastAlert = 'CHANGED|' + appt.key;
            tmv3_sn_audit_(orderId, c.taskIds, 'SERVICE_NOTICE_CHANGED', 'ATTENTION', { was: state.appt.key, now: appt.key });
          }
          if (send) tmv3_sn_writeState_(props, orderId, next);
          out.items.push(item); return;
        }
        kind = 'UPDATED';
      }
      item.status = kind === 'UPDATED' ? 'WOULD_SEND_UPDATE' : 'WOULD_SEND';
      if (!send) { out.items.push(item); return; }
      if (MailApp.getRemainingDailyQuota() < 3) { item.status = 'EMAIL_QUOTA_DEFERRED'; out.items.push(item); return; }
      tmv3_sn_sendNotice_(props, orderId, next, kind, appt, { previous: told ? state.appt : null });
      out.sent++; item.status = kind === 'UPDATED' ? 'SENT_UPDATE' : 'SENT'; out.items.push(item);
    } catch (err) {
      out.errors++; item.status = 'ERROR'; item.error = String(err && err.message || err); out.items.push(item);
      if (send) tmv3_sn_audit_(orderId, c.taskIds, 'SERVICE_NOTICE', 'ATTENTION', { error: item.error });
    }
  });

  // Customers who were told about an appointment whose Work Order has left In Progress.
  tmv3_sn_allStates_(props).forEach(function(entry) {
    const orderId = entry.orderId, state = entry.state;
    if (isCandidate[orderId] || state.status !== 'ACTIVE' || !state.appt) return;
    const row = scan.statusById[orderId];
    if (!row) return;
    const item = { orderId: orderId, orderNumber: state.appt.orderNumber, appointment: tmv3_sn_apptText_(state.appt) };
    try {
      if (/^cancell?ed$/.test(row.status)) {
        if (atLimit()) { out.deferred++; item.status = 'DEFERRED_NEXT_RUN'; out.items.push(item); return; }
        out.evaluated++;
        const order = tmv3_sn_getOrder_(orderId);
        if (tmv3_sn_id_(order) !== String(orderId) || tmv3_sn_statusId_(order) !== TMV3_SN.WORK_ORDER.canceledStatusId) return;
        const started = tmv3_sn_apptStarted_(state.appt, nowWall);
        if (TMV3_SN.CANCEL_POLICY === 'SEND' && !started) {
          item.status = 'WOULD_SEND_CANCELLED';
          if (!send) { out.items.push(item); return; }
          if (MailApp.getRemainingDailyQuota() < 3) { item.status = 'EMAIL_QUOTA_DEFERRED'; out.items.push(item); return; }
          tmv3_sn_sendNotice_(props, orderId, state, 'CANCELLED', state.appt);
          out.sent++; out.cancelled++; item.status = 'SENT_CANCELLED'; out.items.push(item); return;
        }
        item.status = started ? 'CANCELLED_AFTER_VISIT_TIME' : 'CANCELLED_OFFICE_ALERT';
        if (send) {
          if (!started) {
            tmv3_sn_alertOffice_('Service appointment cancelled - ' + tmv3_sn_label_(state.appt.orderNumber, orderId),
              'The Work Order was cancelled after the customer was told: ' + tmv3_sn_apptText_(state.appt) + ' at ' + state.appt.address +
              '.\nThe customer has not been emailed (CANCEL_POLICY).');
          }
          state.status = 'CANCELLED';
          tmv3_sn_writeState_(props, orderId, state);
          tmv3_sn_audit_(orderId, state.appt.taskIds || [], 'SERVICE_NOTICE_CANCELLED', 'INFO', { emailed: false });
        }
        out.cancelled++; out.items.push(item);
      } else if (row.status === 'completed') {
        item.status = 'COMPLETED'; out.completed++;
        if (send) { state.status = 'COMPLETED'; tmv3_sn_writeState_(props, orderId, state); }
        out.items.push(item);
      } else if (row.status && row.status !== TMV3_SN.WORK_ORDER.statusName && state.attention !== 'STATUS ' + row.status) {
        item.status = 'NOTIFIED_STATUS_CHANGED'; out.items.push(item);
        if (send) { state.attention = 'STATUS ' + row.status; tmv3_sn_writeState_(props, orderId, state); }
      }
    } catch (err) {
      out.errors++; item.status = 'ERROR'; item.error = String(err && err.message || err); out.items.push(item);
      if (send) tmv3_sn_audit_(orderId, [], 'SERVICE_NOTICE', 'ATTENTION', { error: item.error });
    }
  });

  if (send) tmv3_sn_cleanup_(props, nowWall);
  return out;
}

/** Forget orders whose appointment (or last check) is long past. */
function tmv3_sn_cleanup_(props, nowWall) {
  const cutoff = tmv3_sn_addDays_(nowWall.date, -TMV3_SN.STATE_RETENTION_DAYS);
  const cutoffMs = nowWall.ms - TMV3_SN.STATE_RETENTION_DAYS * 86400000;
  let removed = 0;
  tmv3_sn_allStates_(props).forEach(function(entry) {
    const s = entry.state;
    if (s.status === 'SENDING' || s.status === 'UNREADABLE') return;   // kept until someone looks at it
    const old = s.appt ? s.appt.date < cutoff : Number(s.checkedAt || 0) < cutoffMs;
    if (!old) return;
    props.deleteProperty(tmv3_sn_stateKey_(entry.orderId));
    props.deleteProperty(tmv3_sn_responseKey_(entry.orderId));
    removed++;
  });
  return removed;
}

// ---------- the customer's answer in the Work Order's Internal Notes ----------
// Everything Service notifications need is in this file; nothing extra is needed in 00 or 10.
function tmv3_sn_sharedFilesStale_() { return []; }
function tmv3_sn_when_(iso) {
  const d = new Date(iso);
  if (!isFinite(d.getTime())) return '';
  return tmv3_sn_shortDate_(Utilities.formatDate(d, TMV3_TIMEZONE, 'yyyy-MM-dd')) + ' ' +
    tmv3_sn_formatMinutes_(+Utilities.formatDate(d, TMV3_TIMEZONE, 'H') * 60 + +Utilities.formatDate(d, TMV3_TIMEZONE, 'm'));
}
/** The Internal Notes line for a customer's answer, or '' when there is nothing to record. */
function tmv3_sn_noteLine_(state, response) {
  if (!response || !state || !state.appt) return '';
  const appt = tmv3_sn_apptText_(state.appt), when = tmv3_sn_when_(response.at);
  if (response.type === 'CONFIRMED') {
    return when + ' - CUSTOMER CONFIRMED (appointment email): home and ready for ' + appt +
      '. Someone 18+ home, area clear, fireplace off 6 hours.';
  }
  if (response.type === 'RESCHEDULE') {
    return (when + ' - CUSTOMER WANTS A DIFFERENT TIME (appointment email) than ' + appt + '.' +
      (response.preferred ? ' Prefers: ' + response.preferred + '.' : '') + (response.phone ? ' Phone: ' + response.phone + '.' : '') +
      (response.note ? ' Note: ' + response.note : '')).replace(/\s+/g, ' ').slice(0, 1000);
  }
  return '';
}
/** The mode in force: TEST_MODE caps it at the test Work Order. */
function tmv3_sn_notesMode_() {
  const m = String(TMV3_SN.ORDER_NOTES_MODE || 'OFF').toUpperCase();
  if (m === 'ON' && tmv3_sn_testing_()) return 'TEST_WORK_ORDER_ONLY';
  return m === 'ON' || m === 'TEST_WORK_ORDER_ONLY' ? m : 'OFF';
}

/**
 * Service notifications: add one line at the top of a Service Work
 * Order's Internal Notes, for the customer's answer to the appointment email.
 *
 * Striven has no partial update for Sales Orders: POST /v1/sales-orders "performs full update for an
 * existing sales order". So the order is read fresh (GET /v1/sales-orders/{id}), sent back exactly as read
 * except Internal Notes (NotesText and NotesHtml, the new line first and the old notes kept below it), and
 * read back. The whole order is compared before and after, every line item and custom field included, ignoring
 * only Internal Notes and Striven's last-updated stamps. Any other difference, or notes that are not exactly
 * the new line plus the old notes, throws SERVICE_NOTIFICATION_ORDER_NOTE_READBACK_MISMATCH with the order as it
 * was before (err.beforeOrder) and the differences (err.differences).
 *
 * opts.allowedStatusIds: the order's status must be one of these (the caller passes In Progress).
 * opts.onBeforeWrite(orderJson): called with the order as read, before anything is sent, so the caller can keep it.
 */
function tmv3_sn_prependOrderNote_(orderId, line, opts) {
  // The project's production gate and hard rules apply; ORDER_NOTES_MODE (checked by the caller) decides the rest.
  if (typeof tmv3_assertHardRules_ === 'function') tmv3_assertHardRules_();
  if (TMV3.MODE !== 'PRODUCTION_WRITE') throw new Error('TM V3 serviceNotificationOrderNotes external write is gated by configuration.');
  opts = opts || {};
  const id = Number(orderId || 0);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('SERVICE_NOTIFICATION_ORDER_ID_REQUIRED');
  const text = String(line === null || line === undefined ? '' : line).replace(/\s+/g, ' ').trim();
  if (!text) throw new Error('SERVICE_NOTIFICATION_ORDER_NOTE_EMPTY');
  if (text.length > 1000) throw new Error('SERVICE_NOTIFICATION_ORDER_NOTE_TOO_LONG');

  const url = TMV3.API_BASE + '/v1/sales-orders/' + encodeURIComponent(id);
  const read = function() {
    const o = tmv3_fetchJson_(url, { method: 'get' });
    if (!o || typeof o !== 'object' || Number(tmv3_first_(o, ['id', 'Id']) || 0) !== id) {
      throw new Error('SERVICE_NOTIFICATION_ORDER_READ_MISMATCH');
    }
    return o;
  };
  const keyOf = function(obj, name) {
    const k = Object.keys(obj || {}).filter(function(x) { return x.toLowerCase() === name.toLowerCase(); });
    return k.length ? k[0] : null;
  };
  const get = function(obj, name) { const k = keyOf(obj, name); return k ? obj[k] : undefined; };
  const notesText = function(n) { const v = get(n || {}, 'notesText'); return v === null || v === undefined ? '' : String(v); };
  const notesHtml = function(n) { const v = get(n || {}, 'notesHtml'); return v === null || v === undefined ? '' : String(v); };
  const flat = function(v) { return String(v || '').replace(/\s+/g, ' ').trim(); };
  const htmlToText = function(h) {
    return flat(String(h || '').replace(/<br\s*\/?>|<\/(p|div|li)>/gi, ' ').replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'));
  };
  const escapeHtml = function(v) {
    return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  };
  const ignored = ['internalnotes', 'lastupdateddate', 'lastupdatedby'];
  const canonical = function(v) {
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === 'object') {
      const o = {};
      Object.keys(v).sort().forEach(function(k) { o[k.toLowerCase()] = canonical(v[k]); });
      return o;
    }
    return v === undefined ? null : v;
  };
  const differences = function(a, b, path, out) {
    if (out.length >= 15) return out;
    if (JSON.stringify(a) === JSON.stringify(b)) return out;
    if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
      const keys = Object.keys(a).concat(Object.keys(b)).filter(function(k, i, all) { return all.indexOf(k) === i; });
      keys.forEach(function(k) { differences(a[k], b[k], path + (Array.isArray(a) ? '[' + k + ']' : '.' + k), out); });
      return out;
    }
    out.push(path + ': ' + JSON.stringify(a === undefined ? null : a).slice(0, 120) + ' -> ' + JSON.stringify(b === undefined ? null : b).slice(0, 120));
    return out;
  };
  const comparable = function(order) {
    const c = canonical(order);
    ignored.forEach(function(k) { delete c[k]; });
    return c;
  };

  const before = read();
  const status = get(before, 'status');
  const statusId = Number(status && tmv3_first_(status, ['id', 'Id']) || 0);
  if (Array.isArray(opts.allowedStatusIds) && opts.allowedStatusIds.map(Number).indexOf(statusId) < 0) {
    return { status: 'ORDER_STATUS_NOT_ALLOWED', orderId: id, orderStatusId: statusId };
  }
  const notesKey = keyOf(before, 'internalNotes');
  if (!notesKey) throw new Error('SERVICE_NOTIFICATION_ORDER_NOTES_PROPERTY_MISSING');
  const oldNotes = before[notesKey];
  const oldText = notesText(oldNotes), oldHtml = notesHtml(oldNotes);
  if (flat(oldText).indexOf(text) >= 0 || htmlToText(oldHtml).indexOf(text) >= 0) {
    return { status: 'NOT_NEEDED', orderId: id };
  }

  // Striven reads some order custom fields in a form it will not accept back (live test 2026-12-10):
  // attachment fields cannot be saved through the API at all, and date fields come back as
  // "2026-12-18 00:00:00.0000000" but must be sent as "2026-12-18". So the copy sent leaves attachment
  // fields out and sends dates in plain form. Neither changes any value; the readback still compares every
  // field, attachment fields included, with what was read.
  const fieldTypeName = function(f) {
    const t = get(f, 'fieldType');
    return String(t && typeof t === 'object' ? tmv3_first_(t, ['name', 'Name']) : (t || ''));
  };
  const isAttachmentField = function(f) { return /attach|file|photo|image|picture|signature/i.test(fieldTypeName(f)); };
  const sendable = function(order) {
    const copy = JSON.parse(JSON.stringify(order));
    const cfKey = keyOf(copy, 'customFields');
    if (cfKey && Array.isArray(copy[cfKey])) {
      copy[cfKey] = copy[cfKey].filter(function(f) { return !isAttachmentField(f); }).map(function(f) {
        const vKey = keyOf(f, 'value');
        const v = vKey ? f[vKey] : null;
        if (vKey && typeof v === 'string' && /^\d{4}-\d{2}-\d{2}[ T]00:00:00(\.0+)?$/.test(v) &&
            (/date/i.test(fieldTypeName(f)) || !fieldTypeName(f))) {
          f[vKey] = v.slice(0, 10);
        }
        return f;
      });
    }
    return copy;
  };
  const payload = sendable(before);
  const notes = oldNotes && typeof oldNotes === 'object' ? JSON.parse(JSON.stringify(oldNotes)) : { Id: 0 };
  notes[keyOf(notes, 'notesText') || 'NotesText'] = text + (oldText ? '\n' + oldText : '');
  notes[keyOf(notes, 'notesHtml') || 'NotesHtml'] = '<p>' + escapeHtml(text) + '</p>' + oldHtml;
  payload[notesKey] = notes;
  // Only Internal Notes may differ from the sendable copy of what was read.
  const sentDiff = differences(comparable(sendable(before)), comparable(payload), 'order', []);
  if (sentDiff.length) throw new Error('SERVICE_NOTIFICATION_ORDER_PAYLOAD_SHAPE: ' + sentDiff.join('; '));
  if (typeof opts.onBeforeWrite === 'function') opts.onBeforeWrite(JSON.stringify(before));

  tmv3_fetchJson_(TMV3.API_BASE + '/v1/sales-orders', {
    method: 'post', contentType: 'application/json', payload: JSON.stringify(payload)
  });

  const after = read();
  const problems = differences(comparable(before), comparable(after), 'order', []);
  const afterNotes = after[keyOf(after, 'internalNotes')];
  const expected = flat(text + ' ' + oldText);
  if (flat(notesText(afterNotes)) !== expected && htmlToText(notesHtml(afterNotes)) !== flat(text + ' ' + htmlToText(oldHtml))) {
    problems.push('Internal Notes are not the new line followed by the old notes: ' + JSON.stringify(flat(notesText(afterNotes))).slice(0, 300));
  }
  if (problems.length) {
    const err = new Error('SERVICE_NOTIFICATION_ORDER_NOTE_READBACK_MISMATCH Work Order ' + id + ': ' + problems.join('; '));
    err.beforeOrder = JSON.stringify(before);
    err.differences = problems;
    throw err;
  }
  return { status: 'PREPENDED_AND_VERIFIED', orderId: id };
}

/** Adds each new customer answer to the top of its Work Order's Internal Notes, once. */
function tmv3_sn_syncOrderNotes_(props, nowWall) {
  const mode = tmv3_sn_notesMode_();
  const out = { mode: mode, written: 0, notNeeded: 0, deferred: 0, skipped: 0, errors: 0, items: [] };
  if (mode === 'OFF') return out;
  const halt = props.getProperty(TMV3_SN.NOTES_WRITE_HALT_PROPERTY);
  if (halt) { out.halted = halt; return out; }
  const onlyOrder = mode === 'TEST_WORK_ORDER_ONLY' ? tmv3_sn_clean_(TMV3_SN.TEST_WORK_ORDER_ID) : '';
  let done = 0, stop = false;
  tmv3_sn_upcoming_(props, nowWall).forEach(function(x) {
    if (stop || (onlyOrder && x.orderId !== onlyOrder)) return;
    const line = tmv3_sn_noteLine_(x.state, x.response);
    if (!line) return;
    const key = tmv3_hash_(line);
    const prev = x.state.orderNote || {};
    if (prev.key === key && (prev.status === 'WRITTEN' || nowWall.ms - Number(prev.checkedMs || 0) < 86400000)) return;
    const item = { orderId: x.orderId, orderNumber: x.appt.orderNumber, answer: x.response.type };
    if (done >= TMV3_SN.MAX_NOTE_WRITES_PER_RUN) { item.status = 'DEFERRED_NEXT_RUN'; out.deferred++; out.items.push(item); return; }
    done++;
    let result;
    try {
      result = tmv3_sn_prependOrderNote_(x.orderId, line, {
        allowedStatusIds: [Number(TMV3_SN.WORK_ORDER.statusId)],
        onBeforeWrite: function(orderJson) {
          tmv3_sn_audit_(x.orderId, x.appt.taskIds || [], 'SERVICE_ORDER_NOTE', 'BEFORE_WRITE', { line: line, orderBefore: orderJson.slice(0, 45000) });
        }
      });
    } catch (err) {
      stop = true; out.errors++;
      const msg = String(err && err.message || err);
      item.status = 'ERROR'; item.error = msg; out.items.push(item);
      tmv3_sn_audit_(x.orderId, x.appt.taskIds || [], 'SERVICE_ORDER_NOTE', 'ATTENTION',
        { error: msg, differences: err && err.differences ? err.differences : [], orderBefore: err && err.beforeOrder ? err.beforeOrder.slice(0, 45000) : '' });
      if (/READBACK_MISMATCH/.test(msg)) {
        // Something other than Internal Notes changed, or the note did not save: stop all Work Order writes until a person looks.
        props.setProperty(TMV3_SN.NOTES_WRITE_HALT_PROPERTY, new Date().toISOString() + ' ' + msg.slice(0, 400));
        try {
          tmv3_sn_alertOffice_('Service Work Order update stopped - ' + tmv3_sn_label_(x.appt.orderNumber, x.orderId),
            'Adding the customer\'s answer to the Work Order\'s Internal Notes did not check out, so these updates are stopped.\n\n' +
            msg + '\n\nThe whole Work Order as it was before the write is in the Task Mapping audit log (SERVICE_ORDER_NOTE).\n' +
            'Check the Work Order in Striven (line items, prices, notes), then run tmv3_resumeServiceWorkOrderNoteWrites to resume.');
        } catch (e) { /* audit already has it */ }
      }
      return;
    }
    const fresh = tmv3_sn_readState_(props, x.orderId) || x.state;   // the sweep may have saved it this run
    const written = result.status === 'PREPENDED_AND_VERIFIED' || result.status === 'NOT_NEEDED';
    fresh.orderNote = { key: key, status: written ? 'WRITTEN' : result.status, checkedMs: nowWall.ms, at: new Date().toISOString() };
    tmv3_sn_writeState_(props, x.orderId, fresh);
    item.status = result.status === 'PREPENDED_AND_VERIFIED' ? 'WRITTEN' : result.status;
    if (result.status === 'PREPENDED_AND_VERIFIED') {
      out.written++;
      tmv3_sn_audit_(x.orderId, x.appt.taskIds || [], 'SERVICE_ORDER_NOTE', 'WRITTEN', { line: line, testMode: tmv3_sn_testing_() });
      tmv3_sn_appendRow_(TMV3_SN.LOG_SHEET, TMV3_SN_LOG_HEADERS, [new Date(), tmv3_sn_testing_() ? 'TEST' : 'LIVE', x.appt.orderNumber || '',
        x.orderId, x.appt.customerName || '', 'ORDER_NOTE', tmv3_sn_apptText_(x.appt), '', 'Internal Notes', 'WRITTEN', line]);
    } else if (result.status === 'NOT_NEEDED') out.notNeeded++;
    else { item.orderStatusId = result.orderStatusId; out.skipped++; }
    out.items.push(item);
  });
  return out;
}

// ---------- daily jobs: reminders, call list, digest ----------
const TMV3_SN_JOBS = Object.freeze([
  { job: 'DIGEST', time: 'DIGEST_TIME', enabled: 'SEND_DIGEST' },
  { job: 'CONFIRM_REMINDER', time: 'CONFIRM_REMINDER_TIME', enabled: 'SEND_CONFIRM_REMINDER' },
  { job: 'CALL_LIST', time: 'CALL_LIST_TIME', enabled: 'SEND_CALL_LIST' },
  { job: 'DAY_BEFORE', time: 'DAY_BEFORE_TIME', enabled: 'SEND_DAY_BEFORE_REMINDER' }
]);
function tmv3_sn_jobKey_(job) { return TMV3_SN.JOB_PREFIX + tmv3_sn_tag_() + job; }

/** Runs each daily job once per office day, at or after its time. */
function tmv3_sn_runJobs_(nowWall) {
  const props = PropertiesService.getScriptProperties(), out = {};
  if (!tmv3_sn_isOfficeDay_(nowWall.date)) return { skipped: 'NOT_AN_OFFICE_DAY' };
  TMV3_SN_JOBS.forEach(function(j) {
    if (TMV3_SN[j.enabled] !== true) return;
    if (nowWall.minutes < tmv3_sn_hm_(TMV3_SN[j.time])) return;
    if (props.getProperty(tmv3_sn_jobKey_(j.job)) === nowWall.date) return;
    try {
      out[j.job] = tmv3_sn_job_(j.job, props, nowWall, true);
      props.setProperty(tmv3_sn_jobKey_(j.job), nowWall.date);
    } catch (err) {
      out[j.job] = { error: String(err && err.message || err) };
      tmv3_sn_audit_('', [], 'SERVICE_JOB_' + j.job, 'ATTENTION', out[j.job]);
    }
  });
  return out;
}
function tmv3_sn_job_(job, props, nowWall, send) {
  if (job === 'DIGEST') return tmv3_sn_digest_(props, nowWall, send);
  if (job === 'CALL_LIST') return tmv3_sn_callList_(props, nowWall, send);
  return tmv3_sn_reminders_(job, props, nowWall, send);
}

/** Customers holding a current appointment notice: [{orderId, state, appt, response}], soonest first. */
function tmv3_sn_upcoming_(props, nowWall) {
  return tmv3_sn_allStates_(props).filter(function(e) {
    return e.state.status === 'ACTIVE' && e.state.appt && !tmv3_sn_apptStarted_(e.state.appt, nowWall);
  }).map(function(e) {
    return { orderId: e.orderId, state: e.state, appt: e.state.appt, response: tmv3_sn_currentResponse_(props, e.orderId, e.state) };
  });
}

/** CONFIRM_REMINDER ("please confirm", only if not answered) and DAY_BEFORE ("see you tomorrow"). */
function tmv3_sn_reminders_(kind, props, nowWall, send) {
  const out = { kind: kind, sent: 0, wouldSend: 0, skipped: 0, items: [] };
  tmv3_sn_upcoming_(props, nowWall).forEach(function(x) {
    const D = x.appt.date, today = nowWall.date;
    const dayBefore = tmv3_sn_officeDayBefore_(D, 1);
    const item = { orderId: x.orderId, orderNumber: x.appt.orderNumber, appointment: tmv3_sn_apptText_(x.appt) };
    if (tmv3_sn_hasNotice_(x.state, kind, x.appt.key)) return;
    const toldAt = tmv3_sn_lastToldAt_(x.state, x.appt.key);
    const answered = x.response ? x.response.type : '';
    if (kind === 'CONFIRM_REMINDER') {
      const askDay = tmv3_sn_officeDayBefore_(D, TMV3_SN.CONFIRM_REMINDER_OFFICE_DAYS);
      if (today < askDay || today >= dayBefore) return;
      if (answered) return;
      if (toldAt && nowWall.ms - new Date(toldAt).getTime() < 20 * 3600000) { item.status = 'SKIPPED_JUST_TOLD'; out.skipped++; out.items.push(item); return; }
    } else {
      if (today < dayBefore || today >= D) return;
      if (answered === 'RESCHEDULE') { item.status = 'SKIPPED_RESCHEDULE_REQUESTED'; out.skipped++; out.items.push(item); return; }
      if (toldAt && tmv3_sn_torontoDate_(toldAt) === today) { item.status = 'SKIPPED_TOLD_TODAY'; out.skipped++; out.items.push(item); return; }
    }
    if (x.state.attention) { item.status = 'SKIPPED_NEEDS_ATTENTION'; item.attention = x.state.attention; out.skipped++; out.items.push(item); return; }
    item.status = 'WOULD_SEND';
    if (!send) { out.wouldSend++; out.items.push(item); return; }
    if (MailApp.getRemainingDailyQuota() < 5) { item.status = 'EMAIL_QUOTA_DEFERRED'; out.items.push(item); return; }
    try {
      tmv3_sn_sendNotice_(props, x.orderId, x.state, kind, x.appt, { confirmed: answered === 'CONFIRMED' });
      item.status = 'SENT'; out.sent++;
    } catch (err) {
      item.status = 'ERROR'; item.error = String(err && err.message || err);
      tmv3_sn_audit_(x.orderId, x.appt.taskIds || [], 'SERVICE_NOTICE_' + kind, 'ATTENTION', { error: item.error });
    }
    out.items.push(item);
  });
  return out;
}

function tmv3_sn_answerCell_(response) {
  if (!response) return { text: 'No response yet', color: '#8A5300', bold: true };
  if (response.type === 'CONFIRMED') return { text: 'Confirmed - home and ready', color: '#1E7B4F', bold: true };
  return { text: 'Wants a different time', color: '#A12C2C', bold: true };
}
function tmv3_sn_apptRow_(x, withDate) {
  return [ { text: (withDate ? tmv3_sn_shortDate_(x.appt.date) + ' ' : '') + x.appt.windowText, bold: true },
    x.appt.customerName, x.appt.address, '#' + (x.appt.orderNumber || x.orderId), tmv3_sn_answerCell_(x.response) ];
}

/** Noon list for the office: next service day's appointments the customer has not confirmed. */
function tmv3_sn_callList_(props, nowWall, send) {
  const list = tmv3_sn_upcoming_(props, nowWall).filter(function(x) {
    const D = x.appt.date;
    return tmv3_sn_officeDayBefore_(D, 1) <= nowWall.date && nowWall.date < D && !(x.response && x.response.type === 'CONFIRMED');
  });
  const out = { count: list.length, items: list.map(function(x) { return { orderId: x.orderId, appointment: tmv3_sn_apptText_(x.appt) }; }) };
  if (!list.length || !send) return out;
  const mail = tmv3_sn_officeEmail_('Please call: ' + list.length + ' appointment' + (list.length === 1 ? '' : 's') + ' not confirmed',
    'These customers have not confirmed they will be home and ready. Call them today so the technician does not arrive to an empty house.',
    [{ title: 'Not confirmed', headers: ['When', 'Customer', 'Address', 'Work Order', 'Answer'],
      rows: list.map(function(x) { return tmv3_sn_apptRow_(x, true); }) }]);
  out.sent = tmv3_sn_alertOffice_('Service call list - ' + list.length + ' not confirmed - ' + tmv3_sn_shortDate_(nowWall.date), mail.body, mail.htmlBody);
  return out;
}

const TMV3_SN_QUIET_HOLDS = ['APPOINTMENT_IN_PAST', 'NOT_IN_PROGRESS', 'BEFORE_GO_LIVE', 'ORDER_TYPE_NOT_SERVICE', 'OPTED_OUT'];

/** Morning digest for the service office. Reads saved state only: no Striven calls. */
function tmv3_sn_digest_(props, nowWall, send) {
  const today = nowWall.date, through = tmv3_sn_nextOfficeDay_(today), dayAgo = nowWall.ms - 86400000;
  const all = tmv3_sn_allStates_(props);
  const upcoming = tmv3_sn_upcoming_(props, Object.assign({}, nowWall, { minutes: -1 }));   // all of today counts
  const todays = upcoming.filter(function(x) { return x.appt.date === today; });
  const next = upcoming.filter(function(x) { return x.appt.date > today && x.appt.date <= through; });
  const reschedule = upcoming.filter(function(x) { return x.response && x.response.type === 'RESCHEDULE'; });
  const attention = [], held = [], activity = [];
  all.forEach(function(e) {
    const s = e.state, ref = '#' + (s.orderNumber || (s.appt && s.appt.orderNumber) || e.orderId);
    if (s.status === 'SENDING' || s.status === 'UNREADABLE') {
      attention.push([ref, s.appt ? s.appt.customerName : '', { text: 'Email may not have been sent (' + (s.pending ? s.pending.kind : s.status) + '). Check the customer and run tmv3_resetServiceNotificationState(' + e.orderId + ').', color: '#A12C2C' }]);
    } else if (s.status === 'ACTIVE' && s.appt && s.appt.date >= today && s.attention) {
      attention.push([ref, s.appt.customerName, { text: 'Customer was told ' + tmv3_sn_apptText_(s.appt) + ', but now: ' + tmv3_sn_reasonText_({ status: s.attention }), color: '#A12C2C' }]);
    } else if (s.status === 'ACTIVE' && s.appt && s.appt.date >= today && s.workOrderNotes && s.workOrderNotes.length) {
      attention.push([ref, s.appt.customerName, { text: 'Work Order fields: ' + s.workOrderNotes.join('; '), color: '#8A5300' }]);
    }
    if (s.status === 'HELD' && TMV3_SN_QUIET_HOLDS.indexOf(s.lastResult) < 0 && nowWall.ms - Number(s.checkedAt || 0) < 7 * 86400000) {
      held.push([ref, tmv3_sn_reasonText_({ status: s.lastResult })]);
    }
    (s.notices || []).forEach(function(n) {
      const t = new Date(n.at).getTime();
      if (t >= dayAgo) activity.push({ t: t, row: [Utilities.formatDate(new Date(t), TMV3_TIMEZONE, 'EEE h:mm a'), ref,
        s.appt ? s.appt.customerName : '', tmv3_sn_noticeName_(n.kind)] });
    });
    const r = tmv3_sn_readJson_(props, tmv3_sn_responseKey_(e.orderId));
    if (r && r.at && new Date(r.at).getTime() >= dayAgo) {
      activity.push({ t: new Date(r.at).getTime(), row: [Utilities.formatDate(new Date(r.at), TMV3_TIMEZONE, 'EEE h:mm a'), ref,
        s.appt ? s.appt.customerName : '', r.type === 'CONFIRMED' ? 'Customer confirmed' : 'Customer asked for a different time'] });
    }
  });
  activity.sort(function(a, b) { return a.t - b.t; });
  const nextTitle = through === tmv3_sn_addDays_(today, 1) ? 'Tomorrow' : 'Next service days (through ' + tmv3_sn_shortDate_(through) + ')';
  const result = { today: todays.length, next: next.length, rescheduleRequests: reschedule.length, attention: attention.length,
    held: held.length, activity: activity.length };
  if (!send) return result;
  const head = ['Window', 'Customer', 'Address', 'Work Order', 'Customer answer'];
  const mail = tmv3_sn_officeEmail_('Service appointments - ' + tmv3_sn_shortDate_(today),
    todays.length + ' today, ' + next.length + ' next service day. ' +
    (reschedule.length ? reschedule.length + ' customer' + (reschedule.length === 1 ? ' wants' : 's want') + ' a different time. ' : '') +
    (attention.length ? attention.length + ' need attention.' : ''),
    [
      { title: 'Today', headers: head, rows: todays.map(function(x) { return tmv3_sn_apptRow_(x, false); }), empty: 'No notified appointments today.' },
      { title: nextTitle, headers: ['When'].concat(head.slice(1)), rows: next.map(function(x) { return tmv3_sn_apptRow_(x, true); }), empty: 'No notified appointments.' },
      { title: 'Reschedule requests waiting', headers: ['Appointment', 'Customer', 'Work Order', 'Preferred times', 'Phone / note'],
        rows: reschedule.map(function(x) {
          return [tmv3_sn_shortDate_(x.appt.date) + ' ' + x.appt.windowText, x.appt.customerName, '#' + (x.appt.orderNumber || x.orderId),
            x.response.preferred || '', [x.response.phone, x.response.note].filter(Boolean).join(' - ')];
        }), empty: 'None.', note: 'Change the Service Task in Striven and the customer gets an Updated email automatically.' },
      { title: 'Needs attention', headers: ['Work Order', 'Customer', 'What'], rows: attention, empty: 'Nothing.' },
      { title: 'Not emailed yet (held)', headers: ['Work Order', 'Why'], rows: held, empty: 'Nothing held.',
        note: 'In Progress Service Work Orders the customer has not been emailed about. Fix the item in Striven and the email goes out on the next run.' },
      { title: 'Last 24 hours', headers: ['When', 'Work Order', 'Customer', 'What'], rows: activity.map(function(a) { return a.row; }), empty: 'No emails or responses.' }
    ]);
  result.sent = tmv3_sn_alertOffice_('Service appointments digest - ' + tmv3_sn_shortDate_(today), mail.body, mail.htmlBody);
  return result;
}

function tmv3_sn_noticeName_(kind) {
  return { CONFIRMATION: 'Confirmation emailed', UPDATED: 'Updated appointment emailed', CANCELLED: 'Cancellation emailed',
    CONFIRM_REMINDER: '"Please confirm" reminder emailed', DAY_BEFORE: 'Day-before reminder emailed' }[kind] || kind;
}

// ---------- customer response page (Apps Script web app) ----------
// Deploy: Deploy > New deployment > Web app, Execute as: Me, Who has access: Anyone. Put the /exec URL in
// WEB_APP_URL (or Script Property TMV3_SN_WEB_APP_URL). Opening a link only shows the page; the answer is
// recorded when the customer presses the button, so mail scanners that open links cannot answer for them.

/** Web app entry point. Only answers Service response links (?sn=...). */
function doGet(e) {
  const p = (e && e.parameter) || {};
  try {
    if (p.ping) return HtmlService.createHtmlOutput('<p style="font-family:Arial,sans-serif;padding:24px;">Service response page is running.</p>');
    if (p.api) return tmv3_sn_api_(p);
    if (p.sn) return tmv3_serviceResponsePage_(p);
    return HtmlService.createHtmlOutput('<p style="font-family:Arial,sans-serif;padding:24px;">Classic Fireplace &amp; BBQ Store</p>')
      .setTitle('Classic Fireplace & BBQ Store');
  } catch (err) {
    console.error('Service response page failed: ' + (err && err.stack || err));
    return HtmlService.createHtmlOutput('<div style="font-family:Arial,sans-serif;padding:24px;max-width:520px;">' +
      '<h2>Sorry, this page could not be loaded.</h2><p>Please call our service department at ' + tmv3_sn_esc_(TMV3_SN.PHONE_TEXT) + '.</p>' +
      '<p style="color:#888;font-size:12px;">' + tmv3_sn_esc_(String(err && err.message || err)) + '</p></div>');
  }
}

const TMV3_SN_PAGE_MESSAGES = Object.freeze({
  INVALID: 'We could not find this appointment. Please use the button in your most recent email from us, or call us.',
  NOT_FOUND: 'We could not find this appointment. Please use the button in your most recent email from us, or call us.',
  CHANGED: 'Your appointment details have changed since this email was sent. Please use the button in your most recent email from us, or call us.',
  CANCELLED: 'This appointment has been cancelled. To book a new appointment, please call us.',
  PAST: 'This appointment time has already passed. If you need anything, please call us.',
  CHECKLIST: 'Please tick all three boxes so we know you are ready for our visit, or choose "I need a different time".',
  PREFERRED: 'Please tell us which days or times work better for you.',
  LIMIT: 'We have already received several answers for this appointment today. Please call us if anything else has changed.',
  BUSY: 'Something went wrong on our side. Please try again in a minute, or call us.'
});

/** The appointment a signed link refers to, if it is still current. */
function tmv3_sn_responseContext_(token) {
  if (token === 'SAMPLE') {
    const ymd = tmv3_sn_addDays_(tmv3_sn_nowWall_().date, 3);
    return { sample: true, tag: 'TEST_', orderId: '0', appt: { orderId: '0', orderNumber: '00000', date: ymd, windowStart: 540, windowEnd: 660,
      dateText: tmv3_sn_formatDate_(ymd), windowText: '9:00 AM – 11:00 AM', address: '123 Sample St, Ajax, ON L1S 1A1', customerName: 'Sample Customer' } };
  }
  const t = tmv3_sn_readToken_(token);
  if (!t) return { error: 'INVALID' };
  const props = PropertiesService.getScriptProperties();
  const state = tmv3_sn_readJson_(props, tmv3_sn_stateKey_(t.orderId, t.tag));
  if (!state || !state.appt) return { error: 'NOT_FOUND' };
  if (state.status === 'CANCELLED') return { error: 'CANCELLED' };
  if (tmv3_sn_apptHash_(state.appt.key) !== t.apptHash) return { error: 'CHANGED' };
  if (tmv3_sn_apptStarted_(state.appt, tmv3_sn_nowWall_())) return { error: 'PAST' };
  const r = tmv3_sn_readJson_(props, tmv3_sn_responseKey_(t.orderId, t.tag));
  return { tag: t.tag, orderId: t.orderId, state: state, appt: state.appt, response: r && r.apptKey === state.appt.key ? r : null, previous: r };
}

/**
 * Background API for the response page on our website (PUBLIC_PAGE_URL), answered as JSONP so the page can
 * call it from classicfireplace.ca: ?api=ctx&sn=TOKEN&callback=fn reads the appointment;
 * ?api=submit&sn=TOKEN&type=CONFIRMED|RESCHEDULE&home=1&clear=1&off=1&preferred=&phone=&note=&callback=fn records
 * an answer through tmv3_serviceResponseSubmit (same checks, limits and records as the script's own page).
 * Opening an email link never records anything: only the page's button calls api=submit.
 */
function tmv3_sn_api_(p) {
  const cb = String(p.callback || '');
  const reply = function(obj) {
    // Plain ASCII only, so the reply reads the same whatever character set the browser assumes; no raw "<".
    const json = JSON.stringify(obj).replace(/[<\u007f-\uffff]/g, function(c) { return '\\u' + ('000' + c.charCodeAt(0).toString(16)).slice(-4); });
    if (/^[A-Za-z_$][\w$]{0,60}$/.test(cb)) {
      return ContentService.createTextOutput('/**/' + cb + '(' + json + ');').setMimeType(ContentService.MimeType.JAVASCRIPT);
    }
    return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
  };
  const busy = { ok: false, error: 'BUSY', message: TMV3_SN_PAGE_MESSAGES.BUSY };
  try {
    if (p.api === 'ctx') {
      const ctx = tmv3_sn_responseContext_(String(p.sn || ''));
      if (ctx.error) return reply({ ok: false, error: ctx.error, message: TMV3_SN_PAGE_MESSAGES[ctx.error] || TMV3_SN_PAGE_MESSAGES.BUSY });
      const a = ctx.appt;
      return reply({ ok: true, test: !!ctx.tag, sample: !!ctx.sample, customerName: a.customerName, dateText: a.dateText,
        windowText: a.windowText, address: a.address, answered: ctx.response ? ctx.response.type : '',
        checklistRequired: TMV3_SN.CONFIRM_CHECKLIST_REQUIRED !== false, phoneText: TMV3_SN.PHONE_TEXT, phoneTel: TMV3_SN.PHONE_TEL });
    }
    if (p.api === 'submit') {
      const yes = function(v) { return v === '1' || v === 'true'; };
      return reply(tmv3_serviceResponseSubmit(String(p.sn || ''), { type: p.type === 'RESCHEDULE' ? 'RESCHEDULE' : 'CONFIRMED',
        home: yes(p.home), clear: yes(p.clear), off: yes(p.off), preferred: p.preferred || '', phone: p.phone || '', note: p.note || '' }));
    }
    return reply({ ok: false, error: 'INVALID', message: TMV3_SN_PAGE_MESSAGES.INVALID });
  } catch (err) {
    console.error('Service response API failed: ' + (err && err.stack || err));
    return reply(busy);
  }
}

function tmv3_serviceResponsePage_(p) {
  let ctx;
  try { ctx = tmv3_sn_responseContext_(String(p.sn)); } catch (err) { ctx = { error: 'BUSY' }; }
  return HtmlService.createHtmlOutput(tmv3_sn_pageHtml_(ctx, p.a === 'r' ? 'r' : 'c', String(p.sn)))
    .setTitle('Your service appointment - Classic Fireplace & BBQ Store')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * Called from the page (google.script.run). form: {type:'CONFIRMED'|'RESCHEDULE', home, clear, off, preferred, phone, note}.
 * Writes only the order's response record and the responses sheet, never the order state, so it
 * cannot collide with a running sweep.
 */
function tmv3_serviceResponseSubmit(token, form) {
  form = form || {};
  const type = form.type === 'RESCHEDULE' ? 'RESCHEDULE' : 'CONFIRMED';
  const fail = function(code) { return { ok: false, error: code, message: TMV3_SN_PAGE_MESSAGES[code] || TMV3_SN_PAGE_MESSAGES.BUSY }; };
  const clip = function(v, n) { return tmv3_sn_clean_(v).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n); };
  const checklist = { home: form.home === true, clear: form.clear === true, off: form.off === true };
  const preferred = clip(form.preferred, 500), phone = clip(form.phone, 40), note = clip(form.note, 1000);
  if (type === 'CONFIRMED' && TMV3_SN.CONFIRM_CHECKLIST_REQUIRED && !(checklist.home && checklist.clear && checklist.off)) return fail('CHECKLIST');
  if (type === 'RESCHEDULE' && !preferred && !note) return fail('PREFERRED');
  const ctx = tmv3_sn_responseContext_(String(token || ''));
  if (ctx.error) return fail(ctx.error);
  const done = function() {
    return { ok: true, type: type, message: type === 'CONFIRMED'
      ? 'Thank you! You are confirmed for ' + tmv3_sn_apptText_(ctx.appt) + '. We look forward to seeing you.'
      : 'Thank you. Our service team will contact you to arrange a new time. Until we do, your current appointment stays booked.' };
  };
  if (ctx.sample) return done();

  const props = PropertiesService.getScriptProperties();
  const key = tmv3_sn_responseKey_(ctx.orderId, ctx.tag), nowWall = tmv3_sn_nowWall_();
  const prev = ctx.previous;
  const count = prev && prev.countDate === nowWall.date ? Number(prev.count || 0) : 0;
  if (count >= 10) return fail('LIMIT');
  const rec = { type: type, apptKey: ctx.appt.key, at: new Date().toISOString(), checklist: checklist, preferred: preferred,
    phone: phone, note: note, count: count + 1, countDate: nowWall.date, replaces: ctx.response ? ctx.response.type : '' };
  props.setProperty(key, JSON.stringify(rec));

  const a = ctx.appt, mode = ctx.tag ? 'TEST' : 'LIVE';
  const yes = function(b) { return b ? 'Yes' : ''; };
  tmv3_sn_appendRow_(TMV3_SN.RESPONSE_SHEET, TMV3_SN_RESPONSE_HEADERS, [new Date(), mode, a.orderNumber || '', ctx.orderId, a.customerName,
    tmv3_sn_apptText_(a), a.address, type === 'CONFIRMED' ? 'Confirmed - home and ready' : 'Wants a different time',
    yes(checklist.home), yes(checklist.clear), yes(checklist.off), preferred, phone, note,
    type === 'RESCHEDULE' ? 'Call customer to rebook' : '', '']);
  tmv3_sn_appendRow_(TMV3_SN.LOG_SHEET, TMV3_SN_LOG_HEADERS, [new Date(), mode, a.orderNumber || '', ctx.orderId, a.customerName,
    'CUSTOMER_' + type, tmv3_sn_apptText_(a), a.email || '', '', 'RECEIVED', rec.replaces ? 'Replaces earlier answer: ' + rec.replaces : '']);
  try {
    tmv3_sn_audit_(ctx.orderId, a.taskIds || [], 'SERVICE_CUSTOMER_' + type, 'RECEIVED', { testMode: !!ctx.tag, appointment: a.key });
  } catch (err) { /* the answer is saved; the audit log is best effort here */ }
  if (type === 'RESCHEDULE') {
    try {
      tmv3_sn_alertOffice_('Reschedule request - ' + tmv3_sn_label_(a.orderNumber, ctx.orderId) + ' - ' + a.customerName,
        a.customerName + ' asked for a different time.\n\n' +
        'Booked: ' + tmv3_sn_apptText_(a) + '\nAddress: ' + a.address + '\nEmail: ' + (a.email || '') + '\n' +
        'Preferred times: ' + (preferred || '-') + '\nPhone: ' + (phone || '-') + '\nNote: ' + (note || '-') + '\n\n' +
        'Change the Service Task in Striven; the customer gets an Updated email automatically on the next run.');
    } catch (err) { /* listed in the digest regardless */ }
  }
  return done();
}

function tmv3_sn_pageHtml_(ctx, tab, token) {
  const e = tmv3_sn_esc_, S = TMV3_SN_STYLE;
  const phone = '<a href="tel:' + TMV3_SN.PHONE_TEL + '">' + e(TMV3_SN.PHONE_TEXT) + '</a>';
  const css = '<style>' +
    '*{box-sizing:border-box}body{margin:0;background:' + S.page + ';font-family:' + S.font + ';color:' + S.ink + ';font-size:16px;line-height:1.45}' +
    '.wrap{max-width:560px;margin:0 auto;padding:16px}.card{background:#fff;border:1px solid ' + S.line + ';border-radius:10px;overflow:hidden}' +
    '.top{padding:20px 22px 14px;border-bottom:3px solid ' + S.accent + ';text-align:center}.top img{max-width:200px;width:60%;height:auto}' +
    '.top .dept{font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:' + S.muted + ';margin-top:6px}' +
    '.in{padding:20px 22px}h1{font-size:21px;margin:0 0 6px}p{margin:0 0 12px}.muted{color:' + S.muted + ';font-size:14px}' +
    '.facts{background:' + S.card + ';border:1px solid ' + S.line + ';border-left:4px solid ' + S.accent + ';border-radius:8px;margin:14px 0}' +
    '.facts div{padding:10px 14px;border-bottom:1px solid ' + S.line + '}.facts div:last-child{border-bottom:0}' +
    '.facts small{display:block;font-size:11px;letter-spacing:1px;text-transform:uppercase;color:' + S.muted + ';font-weight:bold}' +
    '.facts b{font-size:17px}.tabs{display:flex;gap:8px;margin:18px 0 12px}.tabs button{flex:1;padding:12px 8px;border-radius:8px;border:2px solid ' + S.line + ';background:#fff;font:inherit;font-weight:bold;color:' + S.ink + ';cursor:pointer}' +
    '.tabs button.on{border-color:' + S.ok + ';background:' + S.okBg + ';color:' + S.ok + '}.tabs button.on.r{border-color:' + S.accent + ';background:#FCEBDD;color:' + S.accent + '}' +
    'label.ck{display:flex;gap:10px;align-items:flex-start;padding:10px 0;border-bottom:1px solid ' + S.line + ';cursor:pointer}label.ck input{width:22px;height:22px;margin-top:1px;flex:none}' +
    'label.f{display:block;font-weight:bold;font-size:14px;margin:12px 0 4px}textarea,input[type=tel]{width:100%;padding:10px;border:1px solid #CFC8BF;border-radius:6px;font:inherit}' +
    '.go{width:100%;margin-top:16px;padding:14px;border:0;border-radius:8px;font:inherit;font-weight:bold;color:#fff;background:' + S.ok + ';cursor:pointer}.go.r{background:' + S.accent + '}.go:disabled{opacity:.6}' +
    '.msg{padding:14px;border-radius:8px;margin-top:14px;display:none}.msg.ok{display:block;background:' + S.okBg + ';color:' + S.ok + ';font-weight:bold}.msg.bad{display:block;background:#FBE9E9;color:#A12C2C}' +
    '.note{background:#F3F8F5;border:1px solid #CFE5D8;border-radius:8px;padding:12px 14px;margin:12px 0;font-size:15px}' +
    '.test{background:#FFF4CE;border:1px solid #E0B000;padding:8px 12px;font-size:13px;border-radius:6px;margin-bottom:12px}' +
    '.foot{text-align:center;color:' + S.muted + ';font-size:13px;padding:16px}a{color:' + S.accent + '}[hidden]{display:none!important}' +
    '</style>';
  const head = '<div class="top">' + (TMV3_SN.LOGO_PAGE_URL ? '<img src="' + e(TMV3_SN.LOGO_PAGE_URL) + '" alt="Classic Fireplace &amp; BBQ Store">'
    : '<b>Classic Fireplace &amp; BBQ Store</b>') + '<div class="dept">Service Department</div></div>';
  const shell = function(inner) {
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><base target="_top">' + css + '</head><body><div class="wrap"><div class="card">' + head +
      '<div class="in">' + inner + '</div></div><div class="foot">Questions? Call our service department at ' + phone + '</div></div></body></html>';
  };
  if (ctx.error) {
    return shell('<h1>' + (ctx.error === 'CANCELLED' ? 'Appointment cancelled' : ctx.error === 'PAST' ? 'Appointment passed' : 'Appointment not found') + '</h1>' +
      '<p>' + e(TMV3_SN_PAGE_MESSAGES[ctx.error] || TMV3_SN_PAGE_MESSAGES.BUSY) + '</p><p>' + phone + '</p>');
  }
  const a = ctx.appt, r = ctx.response;
  const status = !r ? '' : r.type === 'CONFIRMED'
    ? '<div class="note">&#10003; You confirmed this appointment. Thank you! You can still ask for a different time below.</div>'
    : '<div class="note">You asked for a different time. Our service team will contact you. You can send another note below.</div>';
  const js = '<script>' +
    'var TOKEN=' + JSON.stringify(token).replace(/</g, '\\u003c') + ';' +
    'function tab(t){document.getElementById("pc").hidden=t!=="c";document.getElementById("pr").hidden=t!=="r";' +
    'document.getElementById("tc").className=t==="c"?"on":"";document.getElementById("tr").className=t==="r"?"on r":"";}' +
    'function v(id){return document.getElementById(id);}' +
    'function send(type){var b=v(type==="CONFIRMED"?"bc":"br");var m=v("msg");m.className="msg";b.disabled=true;' +
    'var f={type:type,home:v("home").checked,clear:v("clear").checked,off:v("off").checked,preferred:v("pref").value,phone:v("phone").value,note:v("note").value};' +
    'google.script.run.withSuccessHandler(function(res){b.disabled=false;m.textContent=res.message;m.className="msg "+(res.ok?"ok":"bad");' +
    'if(res.ok){v("forms").hidden=true;}}).withFailureHandler(function(){b.disabled=false;m.textContent=' + JSON.stringify(TMV3_SN_PAGE_MESSAGES.BUSY) + ';m.className="msg bad";})' +
    '.tmv3_serviceResponseSubmit(TOKEN,f);}' +
    'tab(' + JSON.stringify(tab) + ');' +
    '</script>';
  return shell(
    (ctx.tag ? '<div class="test">TEST - ' + (ctx.sample ? 'sample page, nothing is saved.' : 'answers are saved in test mode only and go to the test recipient.') + '</div>' : '') +
    '<h1>Hi ' + e(a.customerName) + ',</h1><p class="muted">Your fireplace service appointment:</p>' +
    '<div class="facts"><div><small>Date</small><b>' + e(a.dateText) + '</b></div><div><small>Arrival Window</small><b>' + e(a.windowText) + '</b></div>' +
    '<div><small>Service Address</small><b>' + e(a.address) + '</b></div></div>' + status +
    '<div id="forms"><div class="tabs"><button type="button" id="tc" onclick="tab(\'c\')">&#10003; I&#39;ll be home and ready</button>' +
    '<button type="button" id="tr" onclick="tab(\'r\')">I need a different time</button></div>' +
    '<div id="pc"><p>Please confirm:</p>' +
    '<label class="ck"><input type="checkbox" id="home"><span>Someone 18 or older will be home during the arrival window.</span></label>' +
    '<label class="ck"><input type="checkbox" id="clear"><span>The area around the fireplace will be clear of furniture and personal belongings.</span></label>' +
    '<label class="ck"><input type="checkbox" id="off"><span>The fireplace will be turned off at least 6 hours before the appointment.</span></label>' +
    '<button class="go" id="bc" type="button" onclick="send(\'CONFIRMED\')">Confirm my appointment</button></div>' +
    '<div id="pr" hidden><label class="f" for="pref">Which days and times work better for you?</label>' +
    '<textarea id="pref" rows="3" maxlength="500" placeholder="e.g. weekday mornings, or any time after Dec 15"></textarea>' +
    '<label class="f" for="phone">Best phone number (optional)</label><input type="tel" id="phone" maxlength="40">' +
    '<label class="f" for="note">Anything else we should know? (optional)</label><textarea id="note" rows="3" maxlength="1000"></textarea>' +
    '<button class="go r" id="br" type="button" onclick="send(\'RESCHEDULE\')">Send my request</button>' +
    '<p class="muted" style="margin-top:10px">Your current appointment stays booked until our team contacts you.</p></div></div>' +
    '<div id="msg" class="msg" role="status"></div>' + js);
}

// ---------- entry points ----------
/** Time-driven handler (every TRIGGER_MINUTES): the sweep, then any daily job that is due. */
function tmv3_runServiceNotifications() {
  const nowWall = tmv3_sn_nowWall_();
  const hour = Math.floor(nowWall.minutes / 60);
  if (hour < TMV3_SN.RUN_HOURS.from || hour >= TMV3_SN.RUN_HOURS.to) return { status: 'OUTSIDE_HOURS' };
  if (TMV3.MODE !== 'PRODUCTION_WRITE' || TMV3_SN.SEND_ENABLED !== true) return { status: 'SEND_DISABLED' };
  // Own lock so this never blocks the vertical production cycles' script lock.
  const lock = LockService.getUserLock();
  if (!lock.tryLock(5000)) return { status: 'LOCK_BUSY' };
  try {
    const r = { sweep: tmv3_sn_run_(true) };
    try { r.orderNotes = tmv3_sn_syncOrderNotes_(PropertiesService.getScriptProperties(), tmv3_sn_nowWall_()); }
    catch (err) { r.orderNotes = { error: String(err && err.message || err) }; }
    r.jobs = tmv3_sn_runJobs_(tmv3_sn_nowWall_());
    Logger.log(JSON.stringify(r));
    return r;
  } finally { lock.releaseLock(); }
}

/** Run once from the editor: creates the two sheet tabs and the link key, and lists what is still missing. */
function tmv3_setupServiceNotifications() {
  const sheets = {};
  [[TMV3_SN.LOG_SHEET, TMV3_SN_LOG_HEADERS], [TMV3_SN.RESPONSE_SHEET, TMV3_SN_RESPONSE_HEADERS]].forEach(function(x) {
    try { tmv3_sn_sheet_(x[0], x[1]); sheets[x[0]] = 'OK'; }
    catch (err) {
      sheets[x[0]] = 'FAILED: ' + String(err && err.message || err) + ' - run setup again; if it keeps timing out, set LOG_SPREADSHEET_ID to a small spreadsheet';
    }
  });
  tmv3_sn_secret_();
  // Keep the response page URL across pastes of this file.
  if (TMV3_SN_EXEC_URL.test(tmv3_sn_clean_(TMV3_SN.WEB_APP_URL))) {
    PropertiesService.getScriptProperties().setProperty(TMV3_SN.WEB_APP_URL_PROPERTY, tmv3_sn_clean_(TMV3_SN.WEB_APP_URL));
  }
  const pageSource = tmv3_sn_webAppUrlSource_();
  const trigger = ScriptApp.getProjectTriggers().some(function(t) { return t.getHandlerFunction() === TMV3_SN.HANDLER; });
  const webApp = tmv3_sn_webAppUrl_();
  const r = {
    mode: tmv3_sn_testing_() ? 'TEST (all emails to ' + tmv3_sn_testRecipient_() + ')' : 'LIVE',
    sendEnabled: TMV3_SN.SEND_ENABLED === true, projectMode: TMV3.MODE, trigger: trigger,
    spreadsheet: TMV3_SN.LOG_SPREADSHEET_ID || 'Task Mapping spreadsheet', sheets: sheets,
    responsePageFrom: pageSource.source,
    responsePage: webApp || 'NOT SET - deploy the web app and set WEB_APP_URL; until then buttons ' + (TMV3_SN.REPLY_TO ? 'open an email to ' + TMV3_SN.REPLY_TO : 'are left out'),
    replyTo: TMV3_SN.REPLY_TO || 'NOT SET (replies go to the account that installed the trigger)',
    officeEmail: TMV3_SN.OFFICE_EMAIL || 'NOT SET' + (tmv3_sn_testing_() ? ' (test recipient used while testing)' : ' - digest, call list and alerts are not sent'),
    goLiveDate: TMV3_SN.GO_LIVE_DATE || 'NOT SET (every upcoming appointment is eligible)',
    orderNotes: tmv3_sn_notesMode_() + (PropertiesService.getScriptProperties().getProperty(TMV3_SN.NOTES_WRITE_HALT_PROPERTY) ? ' - STOPPED, see tmv3_resumeServiceWorkOrderNoteWrites' : '') +
      (tmv3_sn_sharedFilesStale_().length ? ' - ' + tmv3_sn_sharedFilesStale_().join(' ') : ''),
    sender: 'Emails come from the account that installs the trigger; set REPLY_TO to the service mailbox'
  };
  Logger.log(JSON.stringify(r, null, 2));
  return r;
}

/** Run from the editor. Fresh-reads every candidate and lists what would be sent today; sends and stores nothing. */
function tmv3_previewServiceNotifications() {
  const props = PropertiesService.getScriptProperties(), nowWall = tmv3_sn_nowWall_();
  const r = { sweep: tmv3_sn_run_(false, { forceAll: true }), jobs: {} };
  ['CONFIRM_REMINDER', 'DAY_BEFORE', 'CALL_LIST', 'DIGEST'].forEach(function(j) { r.jobs[j] = tmv3_sn_job_(j, props, nowWall, false); });
  Logger.log(JSON.stringify(r, null, 2));
  return r;
}

function tmv3_sn_manualSendAllowed_() {
  if (!tmv3_sn_testing_() && TMV3_SN.SEND_ENABLED !== true) {
    throw new Error('Live mode with SEND_ENABLED false: nothing is sent by hand. Turn TEST_MODE on to try this.');
  }
}
/** Run from the editor: sends today's digest now (test recipient in test mode). */
function tmv3_sendServiceDigestNow() {
  tmv3_sn_manualSendAllowed_();
  const r = tmv3_sn_digest_(PropertiesService.getScriptProperties(), tmv3_sn_nowWall_(), true);
  Logger.log(JSON.stringify(r, null, 2)); return r;
}
/** Run from the editor: sends today's call list now, if anyone is unconfirmed. */
function tmv3_sendServiceCallListNow() {
  tmv3_sn_manualSendAllowed_();
  const r = tmv3_sn_callList_(PropertiesService.getScriptProperties(), tmv3_sn_nowWall_(), true);
  Logger.log(JSON.stringify(r, null, 2)); return r;
}
/** Run from the editor: sends the reminders that are due today, without waiting for their time of day. */
function tmv3_sendServiceRemindersNow() {
  tmv3_sn_manualSendAllowed_();
  const props = PropertiesService.getScriptProperties(), nowWall = tmv3_sn_nowWall_();
  const r = { CONFIRM_REMINDER: tmv3_sn_reminders_('CONFIRM_REMINDER', props, nowWall, true),
    DAY_BEFORE: tmv3_sn_reminders_('DAY_BEFORE', props, nowWall, true) };
  Logger.log(JSON.stringify(r, null, 2)); return r;
}

/** Run from the editor: one sample of every customer email (made-up details) to the test recipient. No Striven calls. */
function tmv3_sendServiceNotificationSamples() {
  const to = tmv3_sn_testRecipient_(), nowWall = tmv3_sn_nowWall_();
  const ymd = tmv3_sn_addDays_(nowWall.date, 1);
  const appt = { orderId: '0', orderNumber: '00000', customerName: 'Sample Customer', date: ymd, windowStart: 540, windowEnd: 660,
    dateText: tmv3_sn_formatDate_(ymd), windowText: '9:00 AM – 11:00 AM', address: '123 Sample St, Ajax, ON L1S 1A1',
    workOrderUrl: 'https://classicfireplace.striven.com/' };
  const url = tmv3_sn_webAppUrl_();
  const links = url ? { via: 'page', confirm: url + '?sn=SAMPLE&a=c', reschedule: url + '?sn=SAMPLE&a=r' } : tmv3_sn_responseLinks_('0', appt);
  const previous = Object.assign({}, appt, { dateText: tmv3_sn_formatDate_(nowWall.date), windowText: '1:00 PM – 3:00 PM' });
  const kinds = ['CONFIRMATION', 'UPDATED', 'CONFIRM_REMINDER', 'DAY_BEFORE', 'CANCELLED'];
  kinds.forEach(function(kind) {
    const email = tmv3_sn_renderNotice_(kind, appt, { links: kind === 'CANCELLED' ? null : links, previous: previous, today: nowWall.date });
    const note = 'SAMPLE - made-up details, layout check only. ' + kind + (links ? ' | Buttons open ' + (links.via === 'page' ? 'the response page (sample, nothing saved)' : 'an email to ' + TMV3_SN.REPLY_TO) : ' | No response page or REPLY_TO set: buttons left out');
    MailApp.sendEmail({ to: to, subject: '[TEST SAMPLE] ' + email.subject, body: note + '\n\n' + email.body,
      htmlBody: '<div style="background:#FFF4CE;border:1px solid #E0B000;padding:8px 12px;margin-bottom:16px;font-family:Arial,sans-serif;font-size:13px;">' + tmv3_sn_esc_(note) + '</div>' + email.htmlBody,
      name: TMV3_SN.SENDER_NAME });
  });
  return { status: 'SAMPLES_SENT', to: to, emails: kinds, responsePage: url ? url + '?sn=SAMPLE' : 'not deployed' };
}
/** Older name kept so existing notes still work. */
function tmv3_sendServiceNotificationSample() { return tmv3_sendServiceNotificationSamples(); }

/**
 * Run from the editor with a Striven Work Order ID (the number in the order's URL), or set TEST_WORK_ORDER_ID
 * and use the Run button. Does the full fresh check and emails the result to the test recipient only.
 * In TEST_MODE a ready order is also saved as "confirmation sent (test)", so its buttons, the response page,
 * the reminders and the digest can all be tried end to end. Live state is never touched.
 */
function tmv3_sendServiceNotificationTest(workOrderId) {
  const orderId = tmv3_sn_testOrderId_(workOrderId);
  const to = tmv3_sn_testRecipient_();
  const nowWall = tmv3_sn_nowWall_();
  const candidate = tmv3_sn_candidates_().filter(function(c) { return c.orderId === orderId; })[0];
  const taskIds = candidate ? candidate.taskIds : tmv3_sn_taskIdsForOrder_(orderId);
  const ev = tmv3_sn_evaluate_(orderId, taskIds, nowWall, { allowPast: true, ignoreGoLive: true, allowMissingEmail: tmv3_sn_testing_() });
  const label = tmv3_sn_label_(ev.orderNumber, orderId);
  let saved = false;
  if (ev.status === 'READY') {
    const appt = tmv3_sn_apptFromEv_(ev, orderId);
    appt.taskIds = taskIds;
    let links = null;
    if (tmv3_sn_testing_() && !ev.inPast) {
      const props = PropertiesService.getScriptProperties();
      const state = Object.assign(tmv3_sn_readState_(props, orderId) || {}, { status: 'ACTIVE', appt: appt, checkedAt: nowWall.ms,
        lastResult: 'READY', orderNumber: ev.orderNumber, workOrderNotes: ev.workOrderNotes || [] });
      state.notices = (state.notices || []).concat([{ kind: 'CONFIRMATION', apptKey: appt.key, at: new Date().toISOString(), to: appt.email, test: 'single' }]).slice(-12);
      delete state.attention;
      tmv3_sn_writeState_(props, orderId, state);
      saved = true;
      links = tmv3_sn_responseLinks_(orderId, appt);
    } else {
      const url = tmv3_sn_webAppUrl_();
      links = url ? { via: 'page', confirm: url + '?sn=SAMPLE&a=c', reschedule: url + '?sn=SAMPLE&a=r' } : null;
    }
    const email = tmv3_sn_renderNotice_('CONFIRMATION', appt, { links: links, today: nowWall.date });
    const note = 'TEST - single Work Order check. Live mode would send this to: ' +
      (ev.contactEmailMissing ? '(nobody: the Work Order contact has no email, so live mode would hold this order)' : ev.email) + ' | ' + label +
      ' | Tasks ' + taskIds.join(', ') + ' | Date/time from: ' + (ev.source === 'TASK' ? 'Service Task' : 'Task + Work Order') +
      (ev.inPast ? ' | NOTE: appointment time has passed; a scheduled run would not send this' : '') +
      (TMV3_SN.GO_LIVE_DATE && ev.date < TMV3_SN.GO_LIVE_DATE ? ' | NOTE: before GO_LIVE_DATE; a scheduled run would not send this' : '') +
      (ev.workOrderNotes && ev.workOrderNotes.length ? ' | Work Order: ' + ev.workOrderNotes.join('; ') : '') +
      (saved ? ' | Saved as test confirmation: reminders and the digest include it' : '') +
      (links ? (links.via === 'page' ? ' | Buttons open the response page' + (saved ? ' and record your answer' : ' (sample, nothing saved)') : ' | Buttons open an email to ' + TMV3_SN.REPLY_TO)
        : ' | NO BUTTONS: response page URL not found. Set WEB_APP_URL and run tmv3_setupServiceNotifications');
    MailApp.sendEmail({ to: to, subject: '[TEST] ' + email.subject, body: note + '\n\n' + email.body,
      htmlBody: '<div style="background:#FFF4CE;border:1px solid #E0B000;padding:8px 12px;margin-bottom:16px;font-family:Arial,sans-serif;font-size:13px;">' + tmv3_sn_esc_(note) + '</div>' + email.htmlBody,
      name: TMV3_SN.SENDER_NAME });
  } else {
    const order = tmv3_sn_getOrder_(orderId);
    const cf = function(spec) { const f = tmv3_sn_customField_(order, spec); return f.found && f.value ? f.value : '(empty)'; };
    const facts = [
      'Work Order: ' + label,
      'Customer: ' + (tmv3_sn_clean_(tmv3_sn_first_(order.customer || order.Customer || {}, ['name', 'Name'])) || '(none)'),
      'Type: ' + (tmv3_sn_clean_(tmv3_sn_first_(order.type || order.Type || {}, ['name', 'Name'])) || '(none)'),
      'Status: ' + (tmv3_sn_clean_(tmv3_sn_first_(order.status || order.Status || {}, ['name', 'Name'])) || '(none)'),
      'Scheduled?: ' + cf(TMV3_SN.WORK_ORDER.scheduledFlag),
      'Scheduled Date: ' + cf(TMV3_SN.WORK_ORDER.dateField),
      'Scheduled Time: ' + cf(TMV3_SN.WORK_ORDER.timeField),
      'In Service Work Orders report: ' + (candidate ? 'yes' : 'no'),
      'Open Service Tasks found: ' + (taskIds.length ? taskIds.join(', ') : 'none')
    ];
    MailApp.sendEmail({ to: to, subject: '[TEST] Held - ' + label + ' - ' + ev.status,
      body: 'This Work Order would NOT be emailed yet.\n\n' +
        'Why: ' + tmv3_sn_reasonText_(ev) + '\n\n' +
        'What was read from Striven:\n- ' + facts.join('\n- ') + '\n\n' +
        'Technical details: ' + JSON.stringify(ev), name: TMV3_SN.SENDER_NAME });
  }
  tmv3_sn_audit_(orderId, taskIds, 'SERVICE_NOTICE_TEST', ev.status, { to: to, intended: ev.email || '', savedTestState: saved });
  return { status: ev.status, to: to, intended: ev.email || '', workOrder: label, savedTestState: saved };
}

/**
 * Read-only. For TEST_WORK_ORDER_ID (or the given Work Order): the line the customer's current answer would add,
 * the Work Order's status and current Internal Notes, and whether the write would go ahead.
 */
function tmv3_previewServiceWorkOrderNote(workOrderId) {
  const orderId = tmv3_sn_testOrderId_(workOrderId), props = PropertiesService.getScriptProperties();
  const state = tmv3_sn_readState_(props, orderId);
  const response = state ? tmv3_sn_currentResponse_(props, orderId, state) : null;
  const order = tmv3_fetchJson_(TMV3.API_BASE + '/v1/sales-orders/' + encodeURIComponent(orderId), { method: 'get' }) || {};
  const notes = order.internalNotes || order.InternalNotes || {};
  const r = { workOrderId: orderId, mode: tmv3_sn_notesMode_(),
    stopped: props.getProperty(TMV3_SN.NOTES_WRITE_HALT_PROPERTY) || '',
    setupProblem: tmv3_sn_sharedFilesStale_().join(' '),
    orderStatus: tmv3_sn_first_(order.status || order.Status || {}, ['name', 'Name']),
    customerAnswer: response ? response.type + ' ' + response.at : '(no answer for the current appointment)',
    lineToAdd: tmv3_sn_noteLine_(state, response) || '(nothing to add)',
    alreadyWritten: !!(state && state.orderNote && state.orderNote.status === 'WRITTEN' && state.orderNote.key === tmv3_hash_(tmv3_sn_noteLine_(state, response))),
    currentInternalNotes: String(notes.notesText || notes.NotesText || '').slice(0, 2000),
    lineItems: (order.lineItems || order.LineItems || []).length };
  Logger.log(JSON.stringify(r, null, 2));
  return r;
}

/** Run from the editor: adds the customer's answer to the Work Order's Internal Notes now (ORDER_NOTES_MODE must not be OFF). */
function tmv3_syncServiceWorkOrderNotesNow() {
  if (tmv3_sn_notesMode_() === 'OFF') {
    throw new Error("ORDER_NOTES_MODE is 'OFF'. Set it to 'TEST_WORK_ORDER_ONLY' at the top of 61_Service_Notifications.gs to try it on TEST_WORK_ORDER_ID.");
  }
  const stale = tmv3_sn_sharedFilesStale_();
  if (stale.length) throw new Error(stale.join(' '));
  const lock = LockService.getUserLock();
  if (!lock.tryLock(10000)) throw new Error('The Service notifications run is busy; try again in a minute.');
  try {
    const r = tmv3_sn_syncOrderNotes_(PropertiesService.getScriptProperties(), tmv3_sn_nowWall_());
    Logger.log(JSON.stringify(r, null, 2));
    return r;
  } finally { lock.releaseLock(); }
}

/** Run from the editor after checking the Work Order in Striven: lets Internal Notes writes run again. */
function tmv3_resumeServiceWorkOrderNoteWrites() {
  const props = PropertiesService.getScriptProperties(), was = props.getProperty(TMV3_SN.NOTES_WRITE_HALT_PROPERTY);
  props.deleteProperty(TMV3_SN.NOTES_WRITE_HALT_PROPERTY);
  props.deleteProperty('TMV3_SN_TASK_WRITE_HALT');   // left over from the earlier Task-field attempt
  return { status: 'RESUMED', wasStoppedBecause: was || '(was not stopped)' };
}

/** Run from the editor: what this file has saved for one Work Order (current mode). */
function tmv3_showServiceNotificationState(workOrderId) {
  const orderId = tmv3_sn_testOrderId_(workOrderId), props = PropertiesService.getScriptProperties();
  const r = { mode: tmv3_sn_testing_() ? 'TEST' : 'LIVE', workOrderId: orderId,
    state: tmv3_sn_readState_(props, orderId), response: tmv3_sn_readJson_(props, tmv3_sn_responseKey_(orderId)) };
  Logger.log(JSON.stringify(r, null, 2));
  return r;
}

/** The Work Order ID passed in, or TEST_WORK_ORDER_ID when run from the Run button (which passes an event object). */
function tmv3_sn_testOrderId_(workOrderId) {
  const given = (workOrderId === undefined || workOrderId === null || typeof workOrderId === 'object') ? '' : tmv3_sn_clean_(workOrderId);
  const orderId = given || tmv3_sn_clean_(TMV3_SN.TEST_WORK_ORDER_ID);
  if (!/^\d+$/.test(orderId)) {
    throw new Error('Set TEST_WORK_ORDER_ID at the top of 61_Service_Notifications.gs to a Striven Work Order ID ' +
      '(the number in the order\'s URL), then run again.');
  }
  return orderId;
}

/** Plain-English reason for a held or changed appointment. */
function tmv3_sn_reasonText_(ev) {
  const t = {
    NO_OPEN_SERVICE_TASK: 'No open Service Task is linked to this Work Order in the Service Tasks report. The email needs the Task for the appointment date and time.',
    TASK_SCHEDULE_MISSING: 'The Service Task has no start/end date and time.',
    TASKS_SCHEDULED_DIFFERENTLY: 'This Work Order has more than one open Service Task, and they are scheduled at different times.',
    TASK_SCHEDULE_NOT_SAME_DAY: 'The Service Task starts and ends on different days.',
    NOT_MARKED_SCHEDULED: 'The Work Order field "Scheduled?" is not set to Yes.',
    SCHEDULED_DATE_EMPTY: 'The Work Order field "Scheduled Date" is empty.',
    SCHEDULED_DATE_UNREADABLE: 'The Work Order field "Scheduled Date" could not be read as a date.',
    SCHEDULED_TIME_EMPTY: 'The Work Order field "Scheduled Time" is empty.',
    SCHEDULED_TIME_UNREADABLE: 'The Work Order field "Scheduled Time" could not be read as a time.',
    DATE_FIELD_AMBIGUOUS: 'More than one Work Order field matches "Scheduled Date".',
    TIME_FIELD_AMBIGUOUS: 'More than one Work Order field matches "Scheduled Time".',
    MISMATCH: 'The Work Order date/time and the Service Task date/time do not agree' + (ev.task ? ' (Task: ' + ev.task + '; Work Order: ' + ev.workOrder + ')' : '') + '.',
    NOT_IN_PROGRESS: 'The Work Order status is not In Progress.',
    ORDER_TYPE_NOT_SERVICE: 'The order type is not Service Work Order.',
    OPTED_OUT: 'The Work Order is set to not send customer notifications.',
    APPOINTMENT_IN_PAST: 'The appointment time has already passed.',
    BEFORE_GO_LIVE: 'The appointment is before the go-live date, so the office confirms it by hand.',
    ORDER_CUSTOMER_MISSING: 'The Work Order has no customer.',
    ORDER_CONTACT_MISSING: 'The Work Order has no contact.',
    CONTACT_NOT_OWNED_BY_CUSTOMER: 'The Work Order contact does not belong to this customer.',
    CONTACT_EMAIL_MISSING: 'The Work Order contact has no email address.',
    CUSTOMER_NAME_MISSING: 'No customer or contact name was found.',
    SHIP_TO_LOCATION_MISSING: 'The Work Order has no ship-to location.',
    SHIP_TO_LOCATION_NOT_FOUND: 'The ship-to location address could not be found.',
    ORDER_READ_MISMATCH: 'Striven returned a different order than the one asked for.'
  };
  const s = String(ev.status || '');
  if (/^STATUS /.test(s)) return 'the Work Order status changed to ' + s.slice(7) + '.';
  return t[s] || s;
}

/** Column names of both reports, and every row that mentions this order's ID or number (max 10 each). */
function tmv3_sn_reportDiagnostics_(orderId, orderNumber) {
  const mentions = function(r) {
    return Object.keys(r).some(function(k) { const v = tmv3_sn_clean_(r[k]); return v === orderId || (orderNumber && v === orderNumber) ||
      (orderNumber && v.indexOf(orderNumber) >= 0 && v.length < 80); });
  };
  const describe = function(which) {
    try {
      const rows = tmv3_sn_reportRows_(which);
      return { totalRows: rows.length, columns: rows.length ? Object.keys(rows[0]) : [],
        rowsForThisOrder: rows.filter(mentions).slice(0, 10) };
    } catch (err) { return { error: String(err && err.message || err) }; }
  };
  return { serviceWorkOrders: describe('WORK_ORDERS'), serviceTasks: describe('TASKS') };
}

/**
 * Read-only. Logs what Striven returns for one Work Order: top-level fields, custom fields
 * (name, id, value) and every link-like value. Use it to confirm custom field names and
 * whether Striven exposes a printable Work Order link. Sends nothing.
 */
function tmv3_inspectServiceWorkOrder(workOrderId) {
  const orderId = tmv3_sn_testOrderId_(workOrderId);
  const order = tmv3_sn_getOrder_(orderId);
  const fields = order.customFields || order.CustomFields || order.infoCustomFields || order.InfoCustomFields || [];
  const links = [];
  (function walk(obj, path, depth) {
    if (!obj || typeof obj !== 'object' || depth > 3) return;
    Object.keys(obj).forEach(function(k) {
      const v = obj[k], here = path ? path + '.' + k : k;
      if (typeof v === 'string' && /^https?:\/\//i.test(v.trim())) links.push(here + ' = ' + v.trim());
      else if (v && typeof v === 'object') walk(v, here, depth + 1);
    });
  })(order, '', 0);
  const r = {
    workOrderId: orderId,
    topLevelFields: Object.keys(order),
    type: order.Type || order.type || null,
    status: order.Status || order.status || null,
    shipToLocation: order.ShipToLocation || order.shipToLocation || null,
    customFields: (Array.isArray(fields) ? fields : []).map(function(f) {
      return { id: tmv3_sn_first_(f, ['id', 'Id', 'customFieldId', 'CustomFieldId']),
        name: tmv3_sn_first_(f, ['name', 'Name', 'label', 'Label', 'fieldName', 'FieldName']),
        fieldType: tmv3_sn_first_(f.FieldType || f.fieldType || {}, ['Name', 'name']),
        value: f.Value !== undefined ? f.Value : f.value,
        valueText: f.ValueText !== undefined ? f.ValueText : f.valueText };
    }),
    linkValues: links,
    workOrderLinkUsed: tmv3_sn_orderDocumentLink_(order) || '(none found)',
    reports: tmv3_sn_reportDiagnostics_(orderId, tmv3_sn_clean_(tmv3_sn_first_(order, ['orderNumber', 'OrderNumber'])))
  };
  Logger.log(JSON.stringify(r, null, 2));
  return r;
}

/** Run once from the editor (from the service mailbox account). One trigger runs everything; read back. */
function tmv3_installServiceNotificationsTrigger() {
  const handler = TMV3_SN.HANDLER;
  const existing = ScriptApp.getProjectTriggers().filter(function(t) { return t.getHandlerFunction() === handler; });
  if (ScriptApp.getProjectTriggers().length - existing.length + 1 > 20) throw Error('SERVICE_NOTIFICATIONS_TRIGGER_CAPACITY');
  existing.forEach(function(t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger(handler).timeBased().everyMinutes(TMV3_SN.TRIGGER_MINUTES).create();
  const count = ScriptApp.getProjectTriggers().filter(function(t) { return t.getHandlerFunction() === handler; }).length;
  if (count !== 1) throw Error('SERVICE_NOTIFICATIONS_TRIGGER_READBACK_FAILED');
  return { status: 'SERVICE_NOTIFICATIONS_TRIGGER_VERIFIED', handler: handler, everyMinutes: TMV3_SN.TRIGGER_MINUTES };
}

function tmv3_removeServiceNotificationsTrigger() {
  let deleted = 0;
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === TMV3_SN.HANDLER) { ScriptApp.deleteTrigger(t); deleted++; }
  });
  return { status: 'REMOVED', deleted: deleted };
}

/** Clear saved state and the customer's answer for one Work Order (current mode), e.g. after an interrupted send. */
function tmv3_resetServiceNotificationState(orderId) {
  const id = tmv3_sn_testOrderId_(orderId), props = PropertiesService.getScriptProperties();
  props.deleteProperty(tmv3_sn_stateKey_(id));
  props.deleteProperty(tmv3_sn_responseKey_(id));
  return { status: 'RESET', orderId: id, mode: tmv3_sn_testing_() ? 'TEST' : 'LIVE' };
}

/** Clear every TEST-mode record (state, answers, job markers). Live records are never touched. */
function tmv3_clearServiceNotificationTestState() {
  const props = PropertiesService.getScriptProperties(), all = props.getProperties();
  const pres = [TMV3_SN.STATE_PREFIX + 'TEST_', TMV3_SN.RESPONSE_PREFIX + 'TEST_', TMV3_SN.JOB_PREFIX + 'TEST_', 'TMV3_SN_TEST_'];
  let removed = 0;
  Object.keys(all).forEach(function(k) {
    if (pres.some(function(p) { return k.indexOf(p) === 0; })) { props.deleteProperty(k); removed++; }
  });
  return { status: 'TEST_STATE_CLEARED', removed: removed };
}
