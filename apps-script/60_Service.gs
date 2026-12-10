// MIGRATION STAGING ONLY. Source: reconstructed V3 3.12.21. NOT APPROVED FOR DEPLOYMENT.

// Original: 30_Calendar; Function: tmv3_serviceStep1LegacyAllowed_
function tmv3_serviceStep1LegacyAllowed_(title, isAllDay, creator) {
  const cleanTitle = tmv3_clean_(title);
  const normalizedTitle = tmv3_norm_(cleanTitle);
  const creatorText = String(creator || '').toLowerCase();

  // Original Service calendar intake rule:
  // only events actually created by @classicfireplace.ca.
  if (creatorText.indexOf('@classicfireplace.ca') === -1) return false;

  if (!cleanTitle) return false;
  if (isAllDay) return false;

  if (
    normalizedTitle === 'chris' ||
    normalizedTitle === 'travis' ||
    normalizedTitle === 'matt' ||
    normalizedTitle === 'matthew' ||
    normalizedTitle === 'matthew thompson'
  ) {
    return false;
  }

  if (
    normalizedTitle === 'classic fireplace' ||
    normalizedTitle === 'classic fireplace bbq' ||
    normalizedTitle === 'classic fireplace and bbq'
  ) {
    return false;
  }

  if (
    normalizedTitle.indexOf('take van home') !== -1 ||
    normalizedTitle.indexOf('van home') !== -1 ||
    normalizedTitle.indexOf('day off') !== -1 ||
    normalizedTitle.indexOf('vacation') !== -1 ||
    normalizedTitle.indexOf('sick') !== -1 ||
    normalizedTitle.indexOf('off') === normalizedTitle.length - 3
  ) {
    return false;
  }

  return true;
}

// Original: 30_Calendar; Function: tmv3_serviceExternalCreatorRecoveryAllowed_
function tmv3_serviceExternalCreatorRecoveryAllowed_(evidence) {
  evidence = evidence || {};

  if (evidence.isAllDay) return false;

  const title = tmv3_norm_(evidence.title || '');

  if (
    !title ||
    title === 'chris' ||
    title === 'travis' ||
    title === 'matt' ||
    title === 'matthew' ||
    title === 'matthew thompson' ||
    title === 'classic fireplace' ||
    title === 'classic fireplace bbq' ||
    title === 'classic fireplace and bbq' ||
    /\b(day off|vacation|sick|take van home|van home|do not book|meeting|lunch|training|warehouse|pickup|pick up)\b/i.test(title)
  ) {
    return false;
  }

  // A managed Striven link or labelled Task number is strong Calendar-carried
  // evidence. Otherwise require SO/WO + phone + physical location together.
  if (evidence.existingTaskId || evidence.existingOrderId || evidence.taskNumber) {
    return true;
  }

  return !!(
    evidence.orderNumber &&
    evidence.phone &&
    tmv3_clean_(evidence.location)
  );
}

// Original: 30_Calendar; Function: tmv3_extractLegacyServiceOrderNumber_
function tmv3_extractLegacyServiceOrderNumber_(text) {
  const clean = tmv3_clean_(text);
  if (!clean) return '';

  const patterns = [
    /\bSO\s*#?\s*(\d{5,8})\b/i,
    /\bS\/O\s*#?\s*(\d{5,8})\b/i,
    /\bSales\s*Order\s*#?\s*(\d{5,8})\b/i,
    /\bOrder\s*#?\s*(\d{5,8})\b/i,
    /\b(\d{6})\b/
  ];

  for (let i = 0; i < patterns.length; i++) {
    const match = clean.match(patterns[i]);
    if (match && match[1]) return match[1];
  }

  return '';
}

// Original: 30_Calendar; Function: tmv3_serviceLegacyCustomerName_
function tmv3_serviceLegacyCustomerName_(title) {
  const clean = tmv3_clean_(title);
  if (!clean) return '';

  const value = clean
    .replace(/\bSO\s*#?\s*\d{5,8}\b/gi, '')
    .replace(/\bSales\s*Order\s*#?\s*\d{5,8}\b/gi, '')
    .replace(/\bOrder\s*#?\s*\d{5,8}\b/gi, '')
    .replace(/\bTask\s*#?\s*\d{4,8}\b/gi, '')
    .replace(/\bService\b/gi, '')
    .replace(/\bChris\b/gi, '')
    .replace(/\bTravis\b/gi, '')
    .replace(/\bMatt\b/gi, '')
    .replace(/\bMatthew\b/gi, '')
    .replace(/[|:;,#\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return value.length >= 3 ? value : '';
}

// Original: 34_Step2_Eligibility; Function: tmv3_step2ClassifyService_
function tmv3_step2ClassifyService_(record) {
  if (record.serviceLegacyAllowed === true) {
    return tmv3_step2Decision_(
      'ELIGIBLE',
      'SERVICE_LEGACY_ELIGIBLE',
      'Service event passed the original creator and blocker rules.',
      false
    );
  }

  if (record.serviceExternalRecovery === true) {
    return tmv3_step2Decision_(
      'ELIGIBLE',
      'SERVICE_EXTERNAL_CREATOR_RECOVERY',
      'External creator recovered because Calendar already carries strong Striven task/order evidence.',
      false,
      ['External creator — verify against Striven in the business-anchor stage.']
    );
  }

  return tmv3_step2Decision_(
    'SKIP',
    'SERVICE_CREATOR_OR_BLOCKER_REJECTED',
    'Service event did not pass the legacy creator/blocker rules and had no strong recovery evidence.',
    false
  );
}

// Original: 38_Step4_Identity; Function: tmv3_step4ResolveServiceIdentity_
function tmv3_step4ResolveServiceIdentity_(record, refs, anchor) {
  const evidence = [];
  const warnings = [];

  let customer = null;
  let location = null;

  const anchorCustomerId = tmv3_clean_(anchor.customerId);

  if (anchorCustomerId && refs.customerById[anchorCustomerId]) {
    customer = refs.customerById[anchorCustomerId];
    evidence.push('SERVICE_CUSTOMER_FROM_WORK_ORDER');
  }

  const orderLocationId = tmv3_clean_(anchor.orderLocationIdEvidence);

  if (!customer && orderLocationId && refs.locationById[orderLocationId]) {
    const candidateLocation = refs.locationById[orderLocationId];
    const ownerId = tmv3_clean_(candidateLocation['Customer ID']);

    if (ownerId && refs.customerById[ownerId]) {
      customer = refs.customerById[ownerId];
      location = candidateLocation;
      evidence.push('SERVICE_CUSTOMER_FROM_WORK_ORDER_LOCATION');
      evidence.push('CUSTOMER_LOCATION_FROM_WORK_ORDER');
    }
  }

  if (!customer) {
    const recovery = tmv3_step4ResolveCustomerFromCalendarEvidence_(
      record,
      refs
    );

    if (recovery.status !== 'MATCHED') {
      return tmv3_step4Decision_(
        recovery.status === 'BLOCKED' ? 'BLOCKED' : 'REVIEW',
        recovery.errorCode,
        recovery.reason,
        recovery.customer || null,
        recovery.location || null,
        null,
        'NOT_RESOLVED',
        evidence.concat(recovery.evidence || []),
        warnings
      );
    }

    customer = recovery.customer;
    location = recovery.location || null;
    Array.prototype.push.apply(evidence, recovery.evidence || []);
  }

  if (!location) {
    const locationResult = tmv3_step4ResolveLocation_(
      record,
      refs,
      customer,
      orderLocationId
    );

    if (
      locationResult.status !== 'MATCHED' &&
      locationResult.status !== 'CREATE_REQUIRED'
    ) {
      return tmv3_step4Decision_(
        locationResult.status === 'BLOCKED' ? 'BLOCKED' : 'REVIEW',
        locationResult.errorCode,
        locationResult.reason,
        customer,
        null,
        null,
        'NOT_RESOLVED',
        evidence.concat(locationResult.evidence || []),
        warnings
      );
    }

    if (locationResult.status === 'CREATE_REQUIRED') {
      warnings.push('Location will need to be created on the verified Customer before any Task write.');
    }

    location = locationResult.location || null;
    Array.prototype.push.apply(evidence, locationResult.evidence || []);
  }

  const contactResult = tmv3_step4ResolveContact_(record, customer, '');

  if (contactResult.status === 'REVIEW') {
    return tmv3_step4Decision_(
      'REVIEW',
      contactResult.errorCode,
      contactResult.reason,
      customer,
      location,
      null,
      'REVIEW',
      evidence.concat(contactResult.evidence || []),
      warnings
    );
  }

  if (contactResult.status === 'NO_MATCH') {
    warnings.push('No deterministic Contact match; Customer and Location remain verified.');
  }

  return tmv3_step4Decision_(
    'VERIFIED',
    'SERVICE_IDENTITY_VERIFIED',
    'Service Customer and Customer-owned Location are verified from Work Order + Calendar evidence.',
    customer,
    location,
    contactResult.contact || null,
    contactResult.status,
    evidence.concat(contactResult.evidence || []),
    warnings
  );
}

// Original: 40_Engine; Function: tmv3_extractServiceFireplaceNumber_
function tmv3_extractServiceFireplaceNumber_(taskName) {
  const clean = tmv3_clean_(taskName);
  if (!clean) return 0;

  const patterns = [
    /\bFP\s*#?\s*(\d+)\b/i,
    /\bF\.?P\.?\s*#?\s*(\d+)\b/i,
    /\bFireplace\s*#?\s*(\d+)\b/i
  ];

  for (let i = 0; i < patterns.length; i++) {
    const match = clean.match(patterns[i]);
    if (match && match[1]) {
      const value = Number(match[1]);
      if (!isNaN(value) && value > 0) return value;
    }
  }

  return 0;
}

// Original: 50_Verticals; Function: tmv3_servicePolicy
function tmv3_servicePolicy() {
  return {
    orderRequired: true,
    operationalName: 'Work Order',
    sameUnderlyingRecordAsSalesOrder: true,
    calendarLinks: [
      'WORK_ORDER',
      'TASK'
    ]
  };
}

// Original: 58_Operations; Function: tmv3_serviceTaskTypeForOrder_
function tmv3_serviceTaskTypeForOrder_(orderId) {
  const rows = tmv3_reportRows_(TMV3.PROPERTIES.SERVICE_WORK_ORDERS);
  const target = String(orderId || '');

  for (let i = 0; i < rows.length; i++) {
    const id = tmv3_clean_(tmv3_first_(rows[i], [
      'WorkOrderId','Work Order ID','WorkOrder ID','SalesOrderId','OrderId','Id'
    ]));
    if (id !== target) continue;
    return tmv3_clean_(tmv3_first_(rows[i], [
      'CategoryName','Category Name','Category'
    ]));
  }

  return '';
}

// Original: 60_Automation; Function: tmv3_runServiceAutomation
function tmv3_runServiceAutomation() {const r=tmv3_runFullVerticalSweep_('Service');Logger.log(JSON.stringify(r));return r;}

// Original: 60_Automation; Function: tmv3_serviceCheck0800
function tmv3_serviceCheck0800() { return tmv3_standardVerticalSlot_('Service','08:00'); }

// Original: 60_Automation; Function: tmv3_serviceCheck1300
function tmv3_serviceCheck1300() { return tmv3_standardVerticalSlot_('Service','13:00'); }

// Original: 60_Automation; Function: tmv3_serviceCheck1700
function tmv3_serviceCheck1700() { return tmv3_standardVerticalSlot_('Service','17:00'); }

// Original: 60_Automation; Function: tmv3_serviceSweepContinue
function tmv3_serviceSweepContinue(){return {status:'RETIRED_OUTSIDE_STANDARD_SLOTS',writes:0};}
// ---------------------------------------------------------------------------
// Service appointment confirmation (customer email)
// ---------------------------------------------------------------------------
// Striven's Sales Order notification is one generic option for every order
// type, so Service confirmations are sent from here instead. A confirmation is
// sent once per Work Order + technician Calendar event when ALL of these hold:
//   1. the event is on a technician calendar, in the future and not all-day;
//   2. the event carries a Striven Work Order link (written by the link block);
//   3. the cached order is classified WORK_ORDER (In Progress alone is not proof);
//   4. a fresh GET of the order returns status In Progress (id 25);
//   5. the order Contact belongs to the order Customer and has an email.
// Anything missing is held and audited; nothing is guessed. A send that may
// have failed part-way is never retried automatically.

const TMV3_SERVICE_CONFIRMATION_SUBJECT =
  'Appointment Confirmation - Classic Fireplace & BBQ Store';
const TMV3_SERVICE_CONFIRMATION_PHONE_TEXT = '289-624-2929 Ext 1';
const TMV3_SERVICE_CONFIRMATION_PHONE_TEL = '+12896242929,1';

function tmv3_serviceHtmlEscape_(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Pure renderer: no Striven, Calendar or Mail calls. */
function tmv3_serviceConfirmationEmail_(input) {
  const esc = tmv3_serviceHtmlEscape_;
  const name = tmv3_clean_(input.customerName);
  const dateText = tmv3_clean_(input.dateText);
  const windowText = tmv3_clean_(input.windowText);
  const address = tmv3_clean_(input.address);
  if (!name || !dateText || !windowText || !address) {
    throw new Error('SERVICE_CONFIRMATION_INCOMPLETE_DATA');
  }
  const body =
    'Hi ' + name + ',\n\n' +
    'Your fireplace service appointment has been confirmed.  Please find the appointment details below:\n\n' +
    'Date: ' + dateText + '\n' +
    'Arrival Window: ' + windowText + '\n' +
    'Service Address: ' + address + '\n\n' +
    'Before Our Visit:\n\n' +
    '* Please ensure the area around the fireplace is accessible and clear of furniture or personal belongings.\n' +
    '* The fireplace should be turned off at least 6 hours before the appointment to allow it to cool.\n\n' +
    'Payment Options:\n' +
    'Our technicians carry mobile payment terminals and can accept all major credit cards (Visa, Mastercard and American Express), debit and cash.  E-transfer payments can also be arranged through our office.\n\n' +
    'If you have any questions or need to make changes to your appointment, please contact our service department at ' +
    TMV3_SERVICE_CONFIRMATION_PHONE_TEXT + '.\n\n' +
    'Thank you for choosing Classic Fireplace & BBQ Store!';
  const htmlBody =
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222;">' +
    '<p>Hi ' + esc(name) + ',</p>' +
    '<p>Your fireplace service appointment has been confirmed.&nbsp; Please find the appointment details below:</p>' +
    '<p><strong>Date:</strong> ' + esc(dateText) + '<br>' +
    '<strong>Arrival Window:</strong> ' + esc(windowText) + '<br>' +
    '<strong>Service Address:</strong> ' + esc(address) + '</p>' +
    '<p><strong>Before Our Visit:</strong></p><ul>' +
    '<li>Please ensure the area around the fireplace is accessible and clear of furniture or personal belongings.</li>' +
    '<li>The fireplace should be turned off at least 6 hours before the appointment to allow it to cool.</li></ul>' +
    '<p><strong>Payment Options:</strong><br>' +
    'Our technicians carry mobile payment terminals and can accept all major credit cards (Visa, Mastercard and American Express), debit and cash.&nbsp; E-transfer payments can also be arranged through our office.</p>' +
    '<p>If you have any questions or need to make changes to your appointment, please contact our service department at ' +
    '<a href="tel:' + TMV3_SERVICE_CONFIRMATION_PHONE_TEL + '">' + esc(TMV3_SERVICE_CONFIRMATION_PHONE_TEXT) + '</a>.</p>' +
    '<p>Thank you for choosing Classic Fireplace &amp; BBQ Store!</p></div>';
  return {subject: TMV3_SERVICE_CONFIRMATION_SUBJECT, body: body, htmlBody: htmlBody};
}

/** "Thursday, December 10, 2026" and "9:00 AM – 11:00 AM" in Toronto time. */
function tmv3_serviceConfirmationWhen_(start, end) {
  const tz = TMV3_TIMEZONE;
  const s = new Date(start), e = new Date(end);
  if (!isFinite(s.getTime()) || !isFinite(e.getTime()) || e <= s) {
    throw new Error('SERVICE_CONFIRMATION_INVALID_TIMES');
  }
  if (Utilities.formatDate(s, tz, 'yyyy-MM-dd') !== Utilities.formatDate(e, tz, 'yyyy-MM-dd')) {
    throw new Error('SERVICE_CONFIRMATION_MULTI_DAY_EVENT');
  }
  return {
    dateText: Utilities.formatDate(s, tz, 'EEEE, MMMM d, yyyy'),
    windowText: Utilities.formatDate(s, tz, 'h:mm a') + ' – ' + Utilities.formatDate(e, tz, 'h:mm a')
  };
}

/** Striven ShipToLocation → one-line address. Tolerates flat or nested shapes. */
function tmv3_serviceConfirmationOrderAddress_(order) {
  const loc = order.ShipToLocation || order.shipToLocation || {};
  const addr = loc.Address || loc.address || loc;
  const pick = function(obj, keys) { return tmv3_clean_(tmv3_first_(obj || {}, keys)); };
  const stateRaw = addr.State !== undefined ? addr.State : addr.state;
  const state = stateRaw && typeof stateRaw === 'object'
    ? pick(stateRaw, ['abbreviation','Abbreviation','code','Code','name','Name'])
    : tmv3_clean_(stateRaw || pick(addr, ['Province','province']));
  const street = [pick(addr, ['Address1','address1','AddressLine1','addressLine1']),
    pick(addr, ['Address2','address2','AddressLine2','addressLine2'])].filter(Boolean).join(' ');
  const city = pick(addr, ['City','city']);
  const postal = pick(addr, ['PostalCode','postalCode','Zip','zip','ZipCode','zipCode']);
  if (!street || !city) return '';
  return [street, city, [state, postal].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

function tmv3_serviceConfirmationKey_(orderId, eventId) {
  return 'TMV3_SVC_CONFIRM_' + tmv3_hash_(String(orderId) + '|' + String(eventId));
}

function tmv3_serviceConfirmationCachedOrderType_(orderId) {
  const values = tmv3_sheet_(TMV3.SHEETS.ORDERS).getDataRange().getValues();
  if (!values.length || values[0][0] !== 'Order ID' || values[0][7] !== 'Order Type') {
    throw new Error('ORDER_CACHE_SCHEMA_DRIFT');
  }
  const rows = values.slice(1).filter(function(r) { return String(r[0]) === String(orderId); });
  return rows.length === 1 ? String(rows[0][7]) : (rows.length ? 'AMBIGUOUS' : '');
}

/** Fresh Striven evidence for one candidate. Returns {status, ...}; never throws for business holds. */
function tmv3_serviceConfirmationEvidence_(record) {
  const orderId = tmv3_clean_(record.existingOrderId);
  if (!/^[1-9]\d*$/.test(orderId)) return {status:'NO_WORK_ORDER_LINK'};
  const type = tmv3_serviceConfirmationCachedOrderType_(orderId);
  if (type.split('|').indexOf('WORK_ORDER') < 0) return {status:'NOT_A_WORK_ORDER', orderType:type};

  const order = tmv3_fetchJson_(TMV3.API_BASE + '/v1/sales-orders/' + encodeURIComponent(orderId), {method:'get'}) || {};
  if (tmv3_clean_(tmv3_first_(order, ['id','Id'])) !== orderId) return {status:'ORDER_READ_MISMATCH'};
  const rawStatus = order.status !== undefined ? order.status : order.Status;
  const statusObj = rawStatus && typeof rawStatus === 'object' ? rawStatus : {};
  const statusId = tmv3_clean_(tmv3_first_(statusObj, ['id','Id']) || tmv3_first_(order, ['statusId','StatusId']) ||
    (/^\d+$/.test(String(rawStatus)) ? rawStatus : ''));
  const statusName = tmv3_norm_(tmv3_first_(statusObj, ['name','Name']) ||
    (typeof rawStatus === 'string' && !/^\d+$/.test(rawStatus) ? rawStatus : ''));
  const inProgress = statusId ? (statusId === '25' && (!statusName || statusName === 'in progress'))
    : statusName === 'in progress';
  if (!inProgress) return {status:'NOT_IN_PROGRESS', orderStatus:statusName || statusId};

  const customer = order.customer || order.Customer || {};
  const customerId = tmv3_clean_(tmv3_first_(customer, ['id','Id']));
  const contactObj = order.contact || order.Contact || {};
  const contactId = tmv3_clean_(tmv3_first_(contactObj, ['id','Id']));
  if (!/^[1-9]\d*$/.test(customerId)) return {status:'ORDER_CUSTOMER_MISSING'};
  if (!/^[1-9]\d*$/.test(contactId)) return {status:'ORDER_CONTACT_MISSING', customerId:customerId};
  const contact = tmv3_getContactById_(contactId, customerId);
  if (!contact || contact.__ownershipVerified !== true) return {status:'CONTACT_OWNERSHIP_UNPROVEN', customerId:customerId};
  const email = tmv3_normEmail_(contact.Email);
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) return {status:'CONTACT_EMAIL_MISSING', customerId:customerId, contactId:contactId};

  const customerName = tmv3_clean_(contact.Name) || tmv3_clean_(tmv3_first_(customer, ['name','Name']));
  const address = tmv3_serviceConfirmationOrderAddress_(order) || tmv3_clean_(record.location);
  if (!customerName) return {status:'CUSTOMER_NAME_MISSING'};
  if (!address) return {status:'SERVICE_ADDRESS_MISSING'};
  return {status:'READY', orderId:orderId,
    orderNumber:tmv3_clean_(tmv3_first_(order, ['orderNumber','OrderNumber','number','Number'])),
    customerId:customerId, contactId:contactId, email:email, customerName:customerName, address:address};
}

/** mode: 'PREVIEW' (no email, no state) or 'SEND'. */
function tmv3_serviceAppointmentConfirmations_(mode) {
  const send = mode === 'SEND';
  const ops = TMV3.OPERATIONS;
  if (send && (TMV3.MODE !== 'PRODUCTION_WRITE' || ops.serviceAppointmentEmailsEnabled !== true)) {
    return {status:'CONFIRMATIONS_GATED', sent:0};
  }
  const cfg = TMV3.VERTICALS.Service;
  const props = PropertiesService.getScriptProperties();
  const now = new Date();
  const until = new Date(now.getTime() + Number(ops.serviceAppointmentEmailLookaheadDays || 60) * 86400000);
  const maxSends = Number(ops.serviceAppointmentEmailMaxPerRun || 25);
  const out = {status:'COMPLETE', mode:send ? 'SEND' : 'PREVIEW', checked:0, sent:0, held:0, already:0, errors:0, items:[]};

  cfg.calendars.forEach(function(calCfg) {
    const cal = CalendarApp.getCalendarById(calCfg.calendarId);
    if (!cal) { out.errors++; out.items.push({technician:calCfg.technician, status:'CALENDAR_UNAVAILABLE'}); return; }
    cal.getEvents(now, until).forEach(function(event) {
      if (send && out.sent >= maxSends) return;
      let record;
      try { record = tmv3_calendarEvent_('Service', cfg, calCfg, event); } catch (err) { record = null; }
      if (!record || record.isAllDay || !record.existingOrderId) return;
      if (new Date(record.start) <= now) return;
      out.checked++;

      const key = tmv3_serviceConfirmationKey_(record.existingOrderId, record.eventId);
      const prior = props.getProperty(key);
      if (prior) {
        out.already++;
        let state = null; try { state = JSON.parse(prior); } catch (e) {}
        if (state && state.status === 'SENT' && state.start !== tmv3_iso_(record.start) && !state.rescheduleAudited) {
          // Appointment moved after the confirmation went out: flag, do not resend.
          tmv3_audit_('Service', record.eventId, '', 'APPOINTMENT_CONFIRMATION_RESCHEDULED', 'ATTENTION',
            JSON.stringify({orderId:record.existingOrderId, sentFor:state.start, nowAt:tmv3_iso_(record.start)}));
          if (send) { state.rescheduleAudited = true; props.setProperty(key, JSON.stringify(state)); }
        }
        return;
      }

      let item = {technician:calCfg.technician, eventId:record.eventId, title:record.title, start:tmv3_iso_(record.start)};
      try {
        const ev = tmv3_serviceConfirmationEvidence_(record);
        item.status = ev.status; item.orderId = record.existingOrderId;
        if (ev.status !== 'READY') {
          out.held++; out.items.push(Object.assign(item, ev));
          if (send) tmv3_audit_('Service', record.eventId, '', 'APPOINTMENT_CONFIRMATION_HELD', 'INFO', JSON.stringify(Object.assign({orderId:record.existingOrderId}, ev)));
          return;
        }
        const when = tmv3_serviceConfirmationWhen_(record.start, record.end);
        const email = tmv3_serviceConfirmationEmail_({customerName:ev.customerName, dateText:when.dateText,
          windowText:when.windowText, address:ev.address});
        Object.assign(item, {to:ev.email, customerName:ev.customerName, date:when.dateText,
          window:when.windowText, address:ev.address, orderNumber:ev.orderNumber});
        if (!send) { item.status = 'WOULD_SEND'; out.items.push(item); return; }

        if (MailApp.getRemainingDailyQuota() < 2) { out.status = 'EMAIL_QUOTA_DEFERRED'; out.items.push(Object.assign(item, {status:'QUOTA_DEFERRED'})); return; }
        // Durable intent before sending: an interrupted send is never replayed.
        const state = {status:'SENDING', orderId:ev.orderId, eventId:record.eventId, to:ev.email,
          start:tmv3_iso_(record.start), end:tmv3_iso_(record.end), at:new Date().toISOString()};
        props.setProperty(key, JSON.stringify(state));
        const message = {to:ev.email, subject:email.subject, body:email.body, htmlBody:email.htmlBody,
          name:'Classic Fireplace & BBQ Store'};
        if (tmv3_clean_(ops.serviceAppointmentEmailReplyTo)) message.replyTo = ops.serviceAppointmentEmailReplyTo;
        if (tmv3_clean_(ops.serviceAppointmentEmailBcc)) message.bcc = ops.serviceAppointmentEmailBcc;
        MailApp.sendEmail(message);
        state.status = 'SENT'; props.setProperty(key, JSON.stringify(state));
        out.sent++; item.status = 'SENT'; out.items.push(item);
        tmv3_audit_('Service', record.eventId, '', 'APPOINTMENT_CONFIRMATION_EMAIL', 'SENT',
          JSON.stringify({orderId:ev.orderId, orderNumber:ev.orderNumber, to:ev.email, start:state.start, end:state.end}));
      } catch (err) {
        out.errors++; item.status = 'ERROR'; item.error = String(err && err.message || err); out.items.push(item);
        if (send) tmv3_audit_('Service', record.eventId, '', 'APPOINTMENT_CONFIRMATION_EMAIL', 'ATTENTION', item.error);
      }
    });
  });
  if (out.errors && out.status === 'COMPLETE') out.status = 'COMPLETE_WITH_ERRORS';
  return out;
}

/** Run manually from the editor: shows who would be emailed. Sends nothing, stores nothing. */
function tmv3_previewServiceAppointmentConfirmations() {
  const r = tmv3_serviceAppointmentConfirmations_('PREVIEW');
  Logger.log(JSON.stringify(r, null, 2));
  return r;
}

/** Called from the Service 08:00 / 13:00 / 17:00 slots. Gated by serviceAppointmentEmailsEnabled. */
function tmv3_serviceAppointmentConfirmationCheck() {
  return tmv3_serviceAppointmentConfirmations_('SEND');
}
