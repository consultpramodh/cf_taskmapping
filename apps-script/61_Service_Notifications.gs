// Service appointment confirmation email (customer-facing).
//
// Striven's Sales Order email is one generic template for every order type and
// has no merge fields for appointment date, arrival window or service address,
// so the Service confirmation is sent from here.
//
// A Work Order gets one confirmation when ALL of these hold:
//   1. it is in the Service Work Orders report and a fresh Striven read says In Progress (25);
//   2. its open Service Task(s) have exactly one schedule (FP #1/#2 tasks on the same
//      visit count as one), read from canonical v1 DesiredStartDate/DesiredEndDate;
//   3. the Work Order date custom field equals the Task date, and the arrival-window
//      custom field starts at the Task start time;
//   4. the appointment is in the future;
//   5. the order Contact is ownership-verified for the order Customer and has an email.
// Anything else is held and audited. A date/time disagreement alerts the office once.
// Read-only against Striven. Never touches Calendar, Tasks or other verticals.
// An interrupted send is never retried automatically.

const TMV3_SN = Object.freeze({
  SEND_ENABLED: false,              // master switch for the trigger; preview and test functions work while false
  // TEST MODE: every email (customer and office alerts) goes to TEST_RECIPIENT instead,
  // marked [TEST] and showing the intended recipient. Test runs keep their own state,
  // so switching to live later still confirms every customer. Set false only to go live.
  TEST_MODE: true,
  TEST_RECIPIENT: '',               // blank = TMV3.OPERATIONS.verticalFailureAlertEmail
  // Work Order used when tmv3_sendServiceNotificationTest / tmv3_inspectServiceWorkOrder are run
  // from the editor's Run button (which cannot pass a value). Striven ID = number in the order's URL.
  TEST_WORK_ORDER_ID: '29095',

  WORK_ORDER: Object.freeze({
    statusId: '25',                 // Striven Order Status: In Progress
    statusName: 'in progress',
    // Work Order custom fields (confirmed from Striven Work Order 29095), matched by ID or name.
    dateField: Object.freeze({ names: ['Scheduled Date'], ids: [661] }),         // Date Field
    timeField: Object.freeze({ names: ['Scheduled Time'], ids: [662] }),         // Time Field: appointment start
    scheduledFlag: Object.freeze({ names: ['Scheduled?'], ids: [164] }),         // Yes/No Field, must be True
    dateFormat: 'MDY',              // only used if a date ever arrives as 12/03/2026
    typeNames: ['Service Work Order'] // order Type.Name must be one of these; [] = not checked
  }),

  // Where the appointment date and time come from:
  //   'TASK'                 Service Task start/end only (TESTING). Work Order fields are reported, not required.
  //   'TASK_AND_WORK_ORDER'  Task must match Scheduled? = Yes, Scheduled Date and Scheduled Time (intended live rule).
  APPOINTMENT_SOURCE: 'TASK',

  // Arrival Window shown to the customer:
  //   0  = the Service Task's booked start to end time
  //   N  = Scheduled Time plus N minutes (e.g. 120 for a 2-hour window)
  ARRIVAL_WINDOW_MINUTES: 0,

  REPORT_COLUMNS: Object.freeze({
    // Live Service Work Orders report columns: SOId, SONumber, SOStatus (checked 2026-12-10).
    orderId: ['SOId', 'WorkOrderId', 'Work Order ID', 'WorkOrder ID', 'SalesOrderId', 'Sales Order ID', 'OrderId', 'Order ID', 'Id'],
    orderStatus: ['Status', 'SOStatus', 'SalesOrderStatus', 'Order Status'],
    orderNumber: ['SONumber', 'OrderNumber', 'Order Number', 'SONumber', 'SO Number', 'SalesOrderNumber', 'Sales Order Number', 'WorkOrderNumber', 'Work Order Number', 'SO #'],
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
  TRIGGER_MINUTES: 30,
  RUN_HOURS: Object.freeze({ from: 7, to: 20 }),     // Toronto, start inclusive, end exclusive
  MAX_FRESH_ORDERS_PER_RUN: 15,
  HELD_RECHECK_MINUTES: 120,        // held orders whose report rows did not change
  SENT_RECHECK_MINUTES: 360,        // confirmed orders, to notice a reschedule
  MAX_SENDS_PER_RUN: 25,

  //   'ALERT_OFFICE'  appointment changed after confirming: alert office, no customer email
  //   'SEND_UPDATED'  email the customer an "Updated Appointment Confirmation"
  RESCHEDULE_POLICY: 'ALERT_OFFICE',

  SENDER_NAME: 'Classic Fireplace & BBQ Store',
  REPLY_TO: '',
  BCC: '',
  OFFICE_ALERT_EMAIL: '',           // mismatch / reschedule alerts; blank = audit only

  // Optional extras in the HTML email. The wording itself is the service department's approved text.
  // Striven's Sales Order API has no print/PDF/portal link field, so this stays off.
  // The button only ever appears if an allowed https print/PDF link is found on the order.
  SHOW_WORK_ORDER_LINK: false,
  SHOW_MAP_LINK: false,             // "View on map" under the address
  SHOW_CALENDAR_LINK: false,        // "Add to calendar" for the arrival window
  SHOW_ORDER_REFERENCE: false,      // "Reference: Work Order #"
  // Hosts a Work Order link may point to; anything else is ignored.
  WORK_ORDER_LINK_HOSTS: ['classicfireplace.striven.com', 'striven.com'],

  SUBJECT: 'Appointment Confirmation - Classic Fireplace & BBQ Store',
  UPDATED_SUBJECT: 'Updated Appointment Confirmation - Classic Fireplace & BBQ Store',
  PHONE_TEXT: '289-624-2929 Ext 1',
  PHONE_TEL: '+12896242929,1',
  HANDLER: 'tmv3_runServiceNotifications',
  STATE_PREFIX: 'TMV3_SN_'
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

// ---------- email ----------
function tmv3_sn_renderEmail_(input, updated) {
  const name = tmv3_sn_clean_(input.customerName), dateText = tmv3_sn_clean_(input.dateText);
  const windowText = tmv3_sn_clean_(input.windowText), address = tmv3_sn_clean_(input.address);
  if (!name || !dateText || !windowText || !address) throw new Error('EMAIL_INCOMPLETE_DATA');
  const intro = updated
    ? 'Your fireplace service appointment has been updated.  Please find the new appointment details below:'
    : 'Your fireplace service appointment has been confirmed.  Please find the appointment details below:';
  const body =
    'Hi ' + name + ',\n\n' + intro + '\n\n' +
    'Date: ' + dateText + '\nArrival Window: ' + windowText + '\nService Address: ' + address + '\n\n' +
    (TMV3_SN.SHOW_WORK_ORDER_LINK && tmv3_sn_clean_(input.workOrderUrl) ? 'View your Work Order: ' + tmv3_sn_clean_(input.workOrderUrl) + '\n\n' : '') +
    'Before Our Visit:\n\n' +
    '* Please ensure the area around the fireplace is accessible and clear of furniture or personal belongings.\n' +
    '* The fireplace should be turned off at least 6 hours before the appointment to allow it to cool.\n\n' +
    'Payment Options:\n' +
    'Our technicians carry mobile payment terminals and can accept all major credit cards (Visa, Mastercard and American Express), debit and cash.  E-transfer payments can also be arranged through our office.\n\n' +
    'If you have any questions or need to make changes to your appointment, please contact our service department at ' + TMV3_SN.PHONE_TEXT + '.\n\n' +
    'Thank you for choosing Classic Fireplace & BBQ Store!';
  const htmlBody = tmv3_sn_renderHtml_({ name: name, dateText: dateText, windowText: windowText, address: address,
    orderNumber: tmv3_sn_clean_(input.orderNumber), date: input.date, windowStart: input.windowStart,
    windowEnd: input.windowEnd, workOrderUrl: tmv3_sn_clean_(input.workOrderUrl) }, updated);
  return { subject: updated ? TMV3_SN.UPDATED_SUBJECT : TMV3_SN.SUBJECT, body: body, htmlBody: htmlBody };
}

// ---------- HTML email (table layout + inline styles: Gmail, Outlook and phone mail apps) ----------
const TMV3_SN_STYLE = Object.freeze({
  font: "Arial,'Helvetica Neue',Helvetica,sans-serif",
  ink: '#1F2933', muted: '#5F6B76', line: '#E6E1DA', page: '#F4F1EC',
  brand: '#231F1C', accent: '#B4531A', card: '#FFF8F1', ok: '#1E7B4F', okBg: '#E7F4EC'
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

function tmv3_sn_renderHtml_(v, updated) {
  const S = TMV3_SN_STYLE, e = tmv3_sn_esc_;
  const badge = updated ? 'APPOINTMENT UPDATED' : 'APPOINTMENT CONFIRMED';
  const lead = updated
    ? 'Your fireplace service appointment has been updated.&nbsp; Please find the new appointment details below:'
    : 'Your fireplace service appointment has been confirmed.&nbsp; Please find the appointment details below:';
  const mapUrl = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(v.address);
  const label = function(text) {
    return '<div style="font-family:' + S.font + ';font-size:11px;letter-spacing:1px;text-transform:uppercase;color:' + S.muted + ';font-weight:bold;padding-bottom:4px;">' + text + '</div>';
  };
  const fact = function(lbl, value, extra) {
    return '<tr><td style="padding:14px 20px;border-bottom:1px solid ' + S.line + ';">' + label(lbl) +
      '<div style="font-family:' + S.font + ';font-size:18px;line-height:24px;color:' + S.ink + ';font-weight:bold;">' + value + '</div>' +
      (extra || '') + '</td></tr>';
  };
  const smallLink = function(url, text) {
    return '<a href="' + e(url) + '" style="font-family:' + S.font + ';font-size:13px;color:' + S.accent + ';text-decoration:underline;">' + text + '</a>';
  };
  const calUrl = TMV3_SN.SHOW_CALENDAR_LINK ? tmv3_sn_calendarLink_(v) : '';
  const addressLinks = [TMV3_SN.SHOW_MAP_LINK ? 'map' : '', calUrl ? 'cal' : ''].filter(Boolean).map(function(k) {
    return k === 'map' ? smallLink(mapUrl, 'View on map') : smallLink(calUrl, 'Add to calendar');
  }).join('&nbsp;&nbsp;&middot;&nbsp;&nbsp;');
  const check = function(text) {
    return '<tr><td valign="top" style="width:28px;padding:6px 0;"><div style="width:20px;height:20px;line-height:20px;border-radius:10px;background:' + S.okBg +
      ';color:' + S.ok + ';font-family:' + S.font + ';font-size:13px;font-weight:bold;text-align:center;">&#10003;</div></td>' +
      '<td style="padding:6px 0;font-family:' + S.font + ';font-size:15px;line-height:22px;color:' + S.ink + ';">' + text + '</td></tr>';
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

  return '' +
    // inbox preview text (hidden)
    '<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:' + S.page + ';">' +
      e((updated ? 'Updated: ' : 'Confirmed: ') + v.dateText + ', ' + v.windowText + '.') + '</div>' +
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:' + S.page + ';">' +
    '<tr><td align="center" style="padding:24px 12px;">' +
    '<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#FFFFFF;border:1px solid ' + S.line + ';border-radius:8px;overflow:hidden;">' +

    // header
    '<tr><td style="background:' + S.brand + ';padding:22px 32px;border-top:4px solid ' + S.accent + ';">' +
      '<div style="font-family:' + S.font + ';font-size:20px;font-weight:bold;color:#FFFFFF;">Classic Fireplace &amp; BBQ Store</div>' +
      '<div style="font-family:' + S.font + ';font-size:13px;color:#D9CFC4;padding-top:2px;">Service Department</div></td></tr>' +

    // badge + greeting
    '<tr><td style="padding:28px 32px 0 32px;">' +
      '<span style="display:inline-block;padding:6px 12px;border-radius:14px;background:' + S.okBg + ';color:' + S.ok +
        ';font-family:' + S.font + ';font-size:12px;font-weight:bold;letter-spacing:1px;">&#10003;&nbsp; ' + badge + '</span>' +
      '<div style="font-family:' + S.font + ';font-size:22px;line-height:30px;font-weight:bold;color:' + S.ink + ';padding-top:16px;">Hi ' + e(v.name) + ',</div>' +
      '<div style="font-family:' + S.font + ';font-size:15px;line-height:23px;color:' + S.ink + ';padding-top:6px;">' + lead + '</div></td></tr>' +

    // key facts card
    '<tr><td style="padding:20px 32px 0 32px;">' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:' + S.card + ';border:1px solid ' + S.line + ';border-left:4px solid ' + S.accent + ';border-radius:6px;">' +
      fact('Date', e(v.dateText)) +
      fact('Arrival Window', e(v.windowText)) +
      fact('Service Address', e(v.address), addressLinks ? '<div style="padding-top:6px;">' + addressLinks + '</div>' : '') +
      (TMV3_SN.SHOW_ORDER_REFERENCE && v.orderNumber ? '<tr><td style="padding:10px 20px;font-family:' + S.font + ';font-size:13px;color:' + S.muted + ';">Reference: Work Order #' + e(v.orderNumber) + '</td></tr>' : '') +
      '</table></td></tr>' +

    // work order document (only when Striven provides a link)
    (TMV3_SN.SHOW_WORK_ORDER_LINK && v.workOrderUrl ?
      '<tr><td style="padding:16px 32px 0 32px;">' +
        '<a href="' + e(v.workOrderUrl) + '" style="display:inline-block;border:2px solid ' + S.accent + ';color:' + S.accent +
          ';font-family:' + S.font + ';font-size:14px;font-weight:bold;text-decoration:none;padding:10px 18px;border-radius:6px;">View Work Order (PDF)</a>' +
      '</td></tr>' : '') +

    // before our visit
    section('Before Our Visit',
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:10px;">' +
      check('Please ensure the area around the fireplace is accessible and clear of furniture or personal belongings.') +
      check('The fireplace should be turned off at least 6 hours before the appointment to allow it to cool.') +
      '</table>') +

    // payment
    section('Payment Options',
      '<div style="font-family:' + S.font + ';font-size:15px;line-height:22px;color:' + S.ink + ';padding:12px 0 8px 0;">Our technicians carry mobile payment terminals and accept:</div>' +
      '<div>' + chip('Visa') + chip('Mastercard') + chip('American Express') + chip('Debit') + chip('Cash') + '</div>' +
      '<div style="font-family:' + S.font + ';font-size:14px;line-height:21px;color:' + S.muted + ';padding-top:4px;">E-transfer payments can also be arranged through our office.</div>') +

    // questions + call button
    '<tr><td style="padding:28px 32px 0 32px;">' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#F8F6F3;border-radius:6px;">' +
      '<tr><td style="padding:20px;">' +
        '<div style="font-family:' + S.font + ';font-size:15px;line-height:22px;color:' + S.ink + ';padding-bottom:14px;">If you have any questions or need to make changes to your appointment, please contact our service department at ' +
          '<a href="tel:' + TMV3_SN.PHONE_TEL + '" style="color:' + S.accent + ';font-weight:bold;text-decoration:none;white-space:nowrap;">' + e(TMV3_SN.PHONE_TEXT) + '</a>.</div>' +
        '<a href="tel:' + TMV3_SN.PHONE_TEL + '" style="display:inline-block;background:' + S.accent + ';color:#FFFFFF;font-family:' + S.font +
          ';font-size:15px;font-weight:bold;text-decoration:none;padding:12px 22px;border-radius:6px;">Call ' + e(TMV3_SN.PHONE_TEXT) + '</a>' +
      '</td></tr></table></td></tr>' +

    // sign-off
    '<tr><td style="padding:28px 32px 28px 32px;font-family:' + S.font + ';font-size:15px;line-height:22px;color:' + S.ink + ';">' +
      'Thank you for choosing Classic Fireplace &amp; BBQ Store!</td></tr>' +

    // footer
    '<tr><td style="background:#F8F6F3;border-top:1px solid ' + S.line + ';padding:16px 32px;font-family:' + S.font + ';font-size:12px;line-height:18px;color:' + S.muted + ';">' +
      'Classic Fireplace &amp; BBQ Store &middot; Service Department &middot; ' + e(TMV3_SN.PHONE_TEXT) + '</td></tr>' +

    '</table></td></tr></table>';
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
/** One pass over both reports: candidate Work Orders with their open Service Task IDs and a row fingerprint. */
function tmv3_sn_candidates_() {
  const C = TMV3_SN.REPORT_COLUMNS, byId = {}, byNumber = {}, rowsById = {}, rowsByNumber = {}, out = [];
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
    if (status && status !== TMV3_SN.WORK_ORDER.statusName) return;
    seen[id] = true;
    const number = tmv3_sn_clean_(tmv3_sn_first_(r, C.orderNumber));
    const taskIds = (byId[id] || []).slice();
    (number ? byNumber[number] || [] : []).forEach(function(t) { if (taskIds.indexOf(t) < 0) taskIds.push(t); });
    const rows = (rowsById[id] || []).concat(number ? rowsByNumber[number] || [] : []);
    out.push({ orderId: id, orderNumber: number, taskIds: taskIds.sort(),
      fingerprint: tmv3_hash_(JSON.stringify(r) + '|' + rows.sort().join('|')) });
  });
  return out;
}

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

/** Fresh Striven evidence for one Work Order. */
function tmv3_sn_evaluate_(orderId, taskIds, nowWall, options) {
  options = options || {};
  const order = tmv3_sn_getOrder_(orderId);
  if (tmv3_sn_id_(order) !== String(orderId)) return { status: 'ORDER_READ_MISMATCH' };
  if (!tmv3_sn_orderStatusOk_(order)) return { status: 'NOT_IN_PROGRESS' };
  const allowedTypes = TMV3_SN.WORK_ORDER.typeNames.map(tmv3_sn_norm_);
  if (allowedTypes.length) {
    const typeName = tmv3_sn_norm_(tmv3_sn_first_(order.Type || order.type || {}, ['Name', 'name']));
    if (allowedTypes.indexOf(typeName) < 0) return { status: 'ORDER_TYPE_NOT_SERVICE', orderType: typeName };
  }
  const base = { orderNumber: tmv3_sn_clean_(tmv3_sn_first_(order, ['orderNumber', 'OrderNumber', 'number', 'Number'])) };
  const appt = tmv3_sn_matchAppointment_(order, (taskIds || []).map(tmv3_sn_getTaskSchedule_));
  if (appt.status !== 'MATCHED') return Object.assign(base, appt);
  const past = appt.date < nowWall.date || (appt.date === nowWall.date && appt.windowStart <= nowWall.minutes);
  if (past && !options.allowPast) return Object.assign(base, { status: 'APPOINTMENT_IN_PAST' });
  if (past) appt.inPast = true;
  const customer = order.customer || order.Customer || {}, customerId = tmv3_sn_id_(customer);
  const contactId = tmv3_sn_id_(order.contact || order.Contact || {});
  if (!/^\d+$/.test(customerId)) return Object.assign(base, { status: 'ORDER_CUSTOMER_MISSING' });
  if (!/^\d+$/.test(contactId)) return Object.assign(base, { status: 'ORDER_CONTACT_MISSING' });
  const contact = tmv3_sn_getContact_(contactId, customerId);
  if (!contact.verified) return Object.assign(base, { status: 'CONTACT_NOT_OWNED_BY_CUSTOMER' });
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(contact.email)) return Object.assign(base, { status: 'CONTACT_EMAIL_MISSING' });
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
  return Object.assign(base, appt, { status: 'READY', email: contact.email, customerName: customerName, address: address,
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

/** Every email from this file goes through here. In TEST_MODE it is redirected and labelled. */
function tmv3_sn_deliver_(msg, context) {
  const out = Object.assign({}, msg);
  if (TMV3_SN.TEST_MODE !== false) {
    const intended = msg.to + (msg.bcc ? ' (bcc ' + msg.bcc + ')' : '');
    const note = 'TEST EMAIL - not sent to the customer. Live mode would send this to: ' + intended +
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

// ---------- state ----------
function tmv3_sn_stateKey_(orderId) {
  return TMV3_SN.STATE_PREFIX + (TMV3_SN.TEST_MODE !== false ? 'TEST_' : '') + orderId;
}
function tmv3_sn_readState_(props, orderId) {
  const raw = props.getProperty(tmv3_sn_stateKey_(orderId));
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return { status: 'UNREADABLE' }; }
}
function tmv3_sn_writeState_(props, orderId, state) { props.setProperty(tmv3_sn_stateKey_(orderId), JSON.stringify(state)); }

/** Is a fresh Striven read worth spending on this candidate now? */
function tmv3_sn_due_(state, fingerprint, nowMs) {
  if (!state) return true;
  if (state.status === 'SENDING' || state.status === 'UNREADABLE') return false;
  if (state.fingerprint !== fingerprint) return true;
  const age = (nowMs - Number(state.checkedAt || 0)) / 60000;
  return age >= (state.status === 'SENT' ? TMV3_SN.SENT_RECHECK_MINUTES : TMV3_SN.HELD_RECHECK_MINUTES);
}

function tmv3_sn_alertOffice_(subject, text) {
  if (!TMV3_SN.OFFICE_ALERT_EMAIL || MailApp.getRemainingDailyQuota() < 2) return false;
  tmv3_sn_deliver_({ to: TMV3_SN.OFFICE_ALERT_EMAIL, subject: subject, body: text, name: TMV3_SN.SENDER_NAME }, 'office alert');
  return true;
}

// ---------- run ----------
function tmv3_sn_run_(send, options) {
  options = options || {};
  const props = PropertiesService.getScriptProperties();
  const now = new Date(), nowMs = now.getTime();
  const nowWall = { date: Utilities.formatDate(now, TMV3_TIMEZONE, 'yyyy-MM-dd'),
    minutes: +Utilities.formatDate(now, TMV3_TIMEZONE, 'H') * 60 + +Utilities.formatDate(now, TMV3_TIMEZONE, 'm') };
  const out = { mode: send ? (TMV3_SN.TEST_MODE !== false ? 'SEND_TEST' : 'SEND_LIVE') : 'PREVIEW', candidates: 0, evaluated: 0, deferred: 0, sent: 0, held: 0,
    unchanged: 0, errors: 0, items: [] };
  const candidates = tmv3_sn_candidates_();
  out.candidates = candidates.length;

  candidates.forEach(function(c) {
    const orderId = c.orderId, state = tmv3_sn_readState_(props, orderId);
    const item = { orderId: orderId, taskIds: c.taskIds };
    if (state && (state.status === 'SENDING' || state.status === 'UNREADABLE')) {
      item.status = 'UNCERTAIN_PREVIOUS_SEND_NO_RETRY'; out.held++; out.items.push(item); return;
    }
    if (!options.forceAll && !tmv3_sn_due_(state, c.fingerprint, nowMs)) {
      out.unchanged++; item.status = state.status === 'SENT' ? 'CONFIRMED_NO_CHANGE' : 'HELD_NO_CHANGE';
      item.lastResult = state.lastResult; out.items.push(item); return;
    }
    if (out.evaluated >= TMV3_SN.MAX_FRESH_ORDERS_PER_RUN || (send && out.sent >= TMV3_SN.MAX_SENDS_PER_RUN)) {
      out.deferred++; item.status = 'DEFERRED_NEXT_RUN'; out.items.push(item); return;
    }
    out.evaluated++;
    try {
      const ev = tmv3_sn_evaluate_(orderId, c.taskIds, nowWall);
      Object.assign(item, ev);
      const next = Object.assign({}, state || {}, { fingerprint: c.fingerprint, checkedAt: nowMs, lastResult: ev.status });
      if (!state || state.status !== 'SENT') next.status = 'HELD';
      const apptKey = ev.status === 'READY' ? ev.date + ' ' + ev.windowText : '';

      if (ev.status !== 'READY') {
        out.held++;
        if (send && ev.mismatch) {
          const fp = 'MISMATCH|' + ev.task + '|' + ev.workOrder;
          if (next.lastAlert !== fp) {
            tmv3_sn_alertOffice_('Service appointment mismatch - Work Order ' + (ev.orderNumber || orderId),
              'The appointment confirmation for Work Order ' + (ev.orderNumber || orderId) + ' is on hold because Striven disagrees with itself.\n\n' +
              'Service Task: ' + ev.task + '\nWork Order fields: ' + ev.workOrder + '\n\nCorrect one of them; the confirmation goes out on the next run.');
            next.lastAlert = fp;
            tmv3_sn_audit_(orderId, c.taskIds, 'APPOINTMENT_CONFIRMATION_MISMATCH', 'ATTENTION', { task: ev.task, workOrder: ev.workOrder });
          }
        } else if (send && (!state || state.lastResult !== ev.status)) {
          tmv3_sn_audit_(orderId, c.taskIds, 'APPOINTMENT_CONFIRMATION_HELD', 'INFO', ev);
        }
        if (send) tmv3_sn_writeState_(props, orderId, next);
        out.items.push(item); return;
      }

      let updated = false;
      if (state && state.status === 'SENT') {
        if (state.appointment === apptKey) {
          out.unchanged++; item.status = 'ALREADY_CONFIRMED';
          if (send) tmv3_sn_writeState_(props, orderId, next);
          out.items.push(item); return;
        }
        if (TMV3_SN.RESCHEDULE_POLICY !== 'SEND_UPDATED') {
          item.status = 'RESCHEDULED_OFFICE_ALERT'; out.held++;
          if (send && state.lastAlert !== 'RESCHEDULE|' + apptKey) {
            tmv3_sn_alertOffice_('Service appointment changed after confirmation - Work Order ' + (ev.orderNumber || orderId),
              'Confirmed with the customer: ' + state.appointment + '\nNow in Striven: ' + apptKey + '\n\nThe customer has not been emailed again.');
            next.lastAlert = 'RESCHEDULE|' + apptKey;
            tmv3_sn_audit_(orderId, c.taskIds, 'APPOINTMENT_CONFIRMATION_RESCHEDULED', 'ATTENTION', { was: state.appointment, now: apptKey });
          }
          if (send) tmv3_sn_writeState_(props, orderId, next);
          out.items.push(item); return;
        }
        updated = true;
      }

      const email = tmv3_sn_renderEmail_(ev, updated);
      item.status = updated ? 'WOULD_SEND_UPDATE' : 'WOULD_SEND';
      if (!send) { out.items.push(item); return; }
      if (MailApp.getRemainingDailyQuota() < 3) { item.status = 'EMAIL_QUOTA_DEFERRED'; out.items.push(item); return; }

      // Durable intent first: an interrupted send is never replayed automatically.
      Object.assign(next, { status: 'SENDING', appointment: apptKey, to: ev.email, sentAt: new Date().toISOString(),
        sends: Number(state && state.sends || 0) + 1 });
      tmv3_sn_writeState_(props, orderId, next);
      const msg = { to: ev.email, subject: email.subject, body: email.body, htmlBody: email.htmlBody, name: TMV3_SN.SENDER_NAME };
      if (TMV3_SN.REPLY_TO) msg.replyTo = TMV3_SN.REPLY_TO;
      if (TMV3_SN.BCC) msg.bcc = TMV3_SN.BCC;
      const deliveredTo = tmv3_sn_deliver_(msg, tmv3_sn_label_(ev.orderNumber, orderId));
      next.status = 'SENT'; next.lastResult = 'SENT';
      tmv3_sn_writeState_(props, orderId, next);
      out.sent++; item.status = updated ? 'SENT_UPDATE' : 'SENT'; out.items.push(item);
      tmv3_sn_audit_(orderId, c.taskIds, 'APPOINTMENT_CONFIRMATION_EMAIL', item.status,
        { orderNumber: ev.orderNumber, to: ev.email, deliveredTo: deliveredTo, testMode: TMV3_SN.TEST_MODE !== false, appointment: apptKey });
    } catch (err) {
      out.errors++; item.status = 'ERROR'; item.error = String(err && err.message || err); out.items.push(item);
      if (send) tmv3_sn_audit_(orderId, c.taskIds, 'APPOINTMENT_CONFIRMATION_EMAIL', 'ATTENTION', { error: item.error });
    }
  });
  return out;
}

// ---------- entry points ----------
/** Run from the editor. Fresh-reads every candidate and lists what would be sent; sends and stores nothing. */
function tmv3_previewServiceNotifications() {
  const r = tmv3_sn_run_(false, { forceAll: true });
  Logger.log(JSON.stringify(r, null, 2));
  return r;
}

/** Time-driven handler. */
function tmv3_runServiceNotifications() {
  const hour = +Utilities.formatDate(new Date(), TMV3_TIMEZONE, 'H');
  if (hour < TMV3_SN.RUN_HOURS.from || hour >= TMV3_SN.RUN_HOURS.to) return { status: 'OUTSIDE_HOURS' };
  if (TMV3.MODE !== 'PRODUCTION_WRITE' || TMV3_SN.SEND_ENABLED !== true) return { status: 'SEND_DISABLED' };
  // Own lock so this never blocks the vertical production cycles' script lock.
  const lock = LockService.getUserLock();
  if (!lock.tryLock(5000)) return { status: 'LOCK_BUSY' };
  try { const r = tmv3_sn_run_(true); Logger.log(JSON.stringify(r)); return r; } finally { lock.releaseLock(); }
}

/** Run from the editor: emails a sample confirmation (made-up details) to the test recipient. No Striven calls. */
function tmv3_sendServiceNotificationSample() {
  const tomorrow = new Date(Date.now() + 86400000);
  const email = tmv3_sn_renderEmail_({ customerName: 'Sample Customer',
    dateText: tmv3_sn_formatDate_(Utilities.formatDate(tomorrow, TMV3_TIMEZONE, 'yyyy-MM-dd')),
    windowText: '9:00 AM – 11:00 AM', address: '123 Sample St, Ajax, ON L1S 1A1', orderNumber: '00000',
    date: Utilities.formatDate(tomorrow, TMV3_TIMEZONE, 'yyyy-MM-dd'), windowStart: 540, windowEnd: 660,
    workOrderUrl: 'https://classicfireplace.striven.com/' }, false);
  const to = tmv3_sn_testRecipient_();
  MailApp.sendEmail({ to: to, subject: '[TEST SAMPLE] ' + email.subject,
    body: 'SAMPLE - made-up details, layout check only.\n\n' + email.body,
    htmlBody: '<div style="background:#FFF4CE;border:1px solid #E0B000;padding:8px 12px;margin-bottom:16px;font-family:Arial,sans-serif;font-size:13px;">SAMPLE - made-up details, layout check only.</div>' + email.htmlBody,
    name: TMV3_SN.SENDER_NAME });
  return { status: 'SAMPLE_SENT', to: to };
}

/**
 * Run from the editor with a Striven Work Order ID (the number in the order's URL),
 * e.g. tmv3_sendServiceNotificationTest(30123). Does the full fresh check and emails the
 * result to the test recipient only, whether it would send or be held. Saves no state.
 */
function tmv3_sendServiceNotificationTest(workOrderId) {
  const orderId = tmv3_sn_testOrderId_(workOrderId);
  const to = tmv3_sn_testRecipient_();
  const now = new Date();
  const nowWall = { date: Utilities.formatDate(now, TMV3_TIMEZONE, 'yyyy-MM-dd'),
    minutes: +Utilities.formatDate(now, TMV3_TIMEZONE, 'H') * 60 + +Utilities.formatDate(now, TMV3_TIMEZONE, 'm') };
  const candidate = tmv3_sn_candidates_().filter(function(c) { return c.orderId === orderId; })[0];
  const taskIds = candidate ? candidate.taskIds : tmv3_sn_taskIdsForOrder_(orderId);
  const ev = tmv3_sn_evaluate_(orderId, taskIds, nowWall, { allowPast: true });
  const label = tmv3_sn_label_(ev.orderNumber, orderId);
  if (ev.status === 'READY') {
    const email = tmv3_sn_renderEmail_(ev, false);
    const note = 'TEST - single Work Order check. Live mode would send this to: ' + ev.email + ' | ' + label +
      ' | Tasks ' + taskIds.join(', ') + ' | Date/time from: ' + (ev.source === 'TASK' ? 'Service Task' : 'Task + Work Order') +
      (ev.inPast ? ' | NOTE: appointment time has passed; a scheduled run would not send this' : '') +
      (ev.workOrderNotes && ev.workOrderNotes.length ? ' | Work Order: ' + ev.workOrderNotes.join('; ') : '');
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
      body: 'This Work Order would NOT be confirmed yet.\n\n' +
        'Why: ' + tmv3_sn_reasonText_(ev) + '\n\n' +
        'What was read from Striven:\n- ' + facts.join('\n- ') + '\n\n' +
        'Technical details: ' + JSON.stringify(ev), name: TMV3_SN.SENDER_NAME });
  }
  tmv3_sn_audit_(orderId, taskIds, 'APPOINTMENT_CONFIRMATION_TEST', ev.status, { to: to, intended: ev.email || '' });
  return { status: ev.status, to: to, intended: ev.email || '', workOrder: label };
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

/** Plain-English reason for a held confirmation. */
function tmv3_sn_reasonText_(ev) {
  const t = {
    NO_OPEN_SERVICE_TASK: 'No open Service Task is linked to this Work Order in the Service Tasks report. The confirmation needs the Task to check the appointment date and time.',
    TASK_SCHEDULE_MISSING: 'The Service Task has no start/end date and time.',
    TASKS_SCHEDULED_DIFFERENTLY: 'This Work Order has more than one open Service Task, and they are scheduled at different times.',
    TASK_SCHEDULE_NOT_SAME_DAY: 'The Service Task starts and ends on different days.',
    NOT_MARKED_SCHEDULED: 'The Work Order field "Scheduled?" is not set to Yes.',
    SCHEDULED_DATE_EMPTY: 'The Work Order field "Scheduled Date" is empty.',
    SCHEDULED_DATE_UNREADABLE: 'The Work Order field "Scheduled Date" could not be read as a date.',
    SCHEDULED_TIME_EMPTY: 'The Work Order field "Scheduled Time" is empty.',
    SCHEDULED_TIME_UNREADABLE: 'The Work Order field "Scheduled Time" could not be read as a time.',
    MISMATCH: 'The Work Order date/time and the Service Task date/time do not agree' + (ev.task ? ' (Task: ' + ev.task + '; Work Order: ' + ev.workOrder + ')' : '') + '.',
    NOT_IN_PROGRESS: 'The Work Order status is not In Progress.',
    ORDER_TYPE_NOT_SERVICE: 'The order type is not Service Work Order.',
    APPOINTMENT_IN_PAST: 'The appointment time has already passed.',
    ORDER_CUSTOMER_MISSING: 'The Work Order has no customer.',
    ORDER_CONTACT_MISSING: 'The Work Order has no contact.',
    CONTACT_NOT_OWNED_BY_CUSTOMER: 'The Work Order contact does not belong to this customer.',
    CONTACT_EMAIL_MISSING: 'The Work Order contact has no email address.',
    CUSTOMER_NAME_MISSING: 'No customer or contact name was found.',
    SHIP_TO_LOCATION_MISSING: 'The Work Order has no ship-to location.',
    SHIP_TO_LOCATION_NOT_FOUND: 'The ship-to location address could not be found.'
  };
  return t[ev.status] || ev.status;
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

/** Run once from the editor. Installs one trigger for this file only and reads it back. */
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

/** Clear saved state for one Work Order (e.g. after resolving an interrupted send by hand). */
function tmv3_resetServiceNotificationState(orderId) {
  PropertiesService.getScriptProperties().deleteProperty(tmv3_sn_stateKey_(String(orderId)));
  return { status: 'RESET', orderId: String(orderId) };
}
