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

/**
 * Open Service Tasks on one Work Order that form a valid multi-fireplace set:
 * two or more applicable OPEN Tasks, each carrying its own unique FP#n.
 * Same rule as Step 5's MATCHED_MULTI. Returns [{task, fireplaceNumber}]
 * sorted by FP#, or [] when the Order has no such set. Reads the cache only.
 */
function tmv3_serviceFireplaceTaskSet_(refs, orderId) {
  const id = tmv3_clean_(orderId);
  if (!id || !refs || !refs.tasksByOrder) return [];

  const cfg = TMV3.VERTICALS.Service;
  const items = (refs.tasksByOrder[id] || [])
    .filter(function(task) {
      return (
        tmv3_taskFitsVertical_(task, 'Service', cfg) &&
        tmv3_taskIsOpen_(task['Status'])
      );
    })
    .map(function(task) {
      return {
        task: task,
        fireplaceNumber: tmv3_extractServiceFireplaceNumber_(task['Name'])
      };
    });

  if (items.length < 2) return [];
  if (items.some(function(item) { return !(item.fireplaceNumber > 0); })) return [];

  const numbers = tmv3_unique_(items.map(function(item) {
    return String(item.fireplaceNumber);
  }));
  if (numbers.length !== items.length) return [];

  return items.sort(function(a, b) {
    return a.fireplaceNumber - b.fireplaceNumber;
  });
}

/**
 * Calendar link records for one Service Step 7 execution.
 *
 * Each Step 7 execution carries exactly one Task. On a multi-fireplace Work
 * Order (FP#1, FP#2, ...) the Calendar link block must still list every
 * fireplace Task: the block is rewritten whole, so a one-Task plan erased the
 * sibling FP# links whenever the block was rebuilt (for example after the
 * 2026-12-14 Task renames changed every link label).
 *
 * The executing Task keeps its fresh record; siblings come from the Task
 * cache and are links only (no Task writes). Anything other than a valid
 * FP# set that contains the executing Task leaves the records unchanged.
 */
function tmv3_serviceFireplaceLinkRecords_(records, refs) {
  const list = Array.isArray(records) ? records : [records];
  const current = list[0] || {};
  const currentId = tmv3_clean_(current.taskId);

  if (list.length !== 1 || !currentId) return list;

  const set = tmv3_serviceFireplaceTaskSet_(refs, current.orderId);
  const includesCurrent = set.some(function(item) {
    return tmv3_clean_(item.task['Task ID']) === currentId;
  });

  if (!includesCurrent) return list;

  return set.map(function(item) {
    const taskId = tmv3_clean_(item.task['Task ID']);
    if (taskId === currentId) return current;

    return {
      taskId: Number(taskId),
      task: tmv3_clean_(item.task['Name']),
      order: current.order,
      orderId: current.orderId,
      customerId: current.customerId,
      locationId: current.locationId,
      status: 'READY'
    };
  });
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

/************************************************************
 * SERVICE MULTI-FIREPLACE LINK REPAIR (standard automation, 2026-12-16)
 *
 * A Service event whose Work Order has a fireplace Task set (FP#1, FP#2, ...)
 * must link every fireplace Task in its "Striven Links" block. Every Service
 * sweep (tmv3_runFullVerticalSweep_) first runs tmv3_serviceFpLinkRepairPass_:
 *
 *  1. FIND (read-only): upcoming Service Calendar events whose Work Order has a
 *     valid FP# set (tmv3_serviceFireplaceTaskSet_) in the Task cache and whose
 *     Calendar description lacks one or more of those Task links.
 *  2. FIX: each event goes through the canonical Step 7 path
 *     (tmv3_verticalProductionCycle_ with that one Event ID). That path re-reads
 *     Striven, refuses anything held or in review, writes the full link block
 *     and reads it back. The repair never writes the Calendar by itself.
 *
 * Every eligible event is attempted. An Apps Script run stops at 6 minutes and
 * one event takes ~1.5-3 minutes, so the repair works as a chain: each run fixes
 * the events that fit (a new event starts only while ~3 minutes are left, so no
 * write is cut off), then schedules the next run a minute later, until no
 * eligible event is left (cap: 60 runs a day). The Service sweep only detects
 * missing links and starts the chain, at most every 10 minutes. An event whose
 * links could not be added is not retried for TMV3_SERVICE_FP_REPAIR_RETRY_HOURS
 * unless its Calendar changes. Success = every FP# link confirmed in the Calendar.
 * Turn it off with TMV3.OPERATIONS.serviceFpLinkRepairEnabled = false.
 ************************************************************/
const TMV3_SERVICE_FP_REPAIR_DAYS = 60;
const TMV3_SERVICE_FP_REPAIR_MAX_EVENTS = 4;
const TMV3_SERVICE_FP_REPAIR_MS = 330000;
const TMV3_SERVICE_FP_REPAIR_RETRY_HOURS = 6;
// Inside the Service sweep the repair only detects and starts the follow-on chain (no event work, so the
// sweep keeps its time); it looks at most once every 10 minutes.
const TMV3_SERVICE_FP_REPAIR_SWEEP_EVERY_MS = 10 * 60000;
// Follow-on chain: one run a minute later, again and again, until every eligible event was attempted.
const TMV3_SERVICE_FP_REPAIR_FOLLOW_ON = 'tmv3_serviceFpLinkRepairFollowOn';
const TMV3_SERVICE_FP_REPAIR_FOLLOW_ON_DAILY_MAX = 60;

/** Fireplace Task IDs still missing from one event's Calendar description (fresh Calendar read). */
function tmv3_serviceFpLinksStillMissing_(eventId, taskIds) {
  const description = String(tmv3_findFreshEventRecord_('Service', eventId).rawDescription || '');
  return (taskIds || []).filter(function(id) { return description.indexOf('TaskID=' + id) < 0; });
}

/** READ-ONLY. Upcoming Service events missing fireplace Task links (Calendars + Task cache only). */
function tmv3_serviceEventsMissingFpLinks_(days) {
  const cfg = TMV3.VERTICALS.Service;
  const refs = tmv3_referenceIndex_();
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const end = new Date(start.getTime() + Number(days || TMV3_SERVICE_FP_REPAIR_DAYS) * 24 * 3600000);
  const seen = {}, out = [];

  tmv3_verticalCalendars_('Service', cfg).forEach(function(calCfg) {
    const calendar = CalendarApp.getCalendarById(calCfg.calendarId);
    if (!calendar) return;
    calendar.getEvents(start, end).forEach(function(event) {
      const id = tmv3_clean_(event.getId());
      if (!id || seen[id]) return;
      seen[id] = true;
      if (event.isAllDayEvent()) return;

      const description = String(event.getDescription() || '');
      const links = tmv3_extractLinks_(description);
      const orderNumber = tmv3_extractLegacyServiceOrderNumber_(event.getTitle() + ' ' + description);
      const byNumber = refs.ordersByNumber[orderNumber] || [];
      const order = links.orderId && refs.orderById[links.orderId]
        ? refs.orderById[links.orderId]
        : (byNumber.length === 1 ? byNumber[0] : null);
      if (!order) return;

      const set = tmv3_serviceFireplaceTaskSet_(refs, order['Order ID']);
      if (!set.length) return;

      const label = function(item) { return 'FP#' + item.fireplaceNumber + ' Task ' + item.task['Task ID']; };
      const missing = set.filter(function(item) {
        return description.indexOf('TaskID=' + tmv3_clean_(item.task['Task ID'])) < 0;
      });
      if (!missing.length) return;

      out.push({
        eventId: id,
        start: event.getStartTime().toISOString(),
        title: event.getTitle(),
        calendar: calCfg.technician,
        workOrder: tmv3_clean_(order['Order Number'] || orderNumber),
        fingerprint: tmv3_hash_(description),
        fireplaceTasks: set.map(label),
        fireplaceTaskIds: set.map(function(item) { return tmv3_clean_(item.task['Task ID']); }),
        missingLinks: missing.map(label)
      });
    });
  });

  return out.sort(function(a, b) { return a.start < b.start ? -1 : 1; });
}

function tmv3_serviceFpRepairRetryKey_(eventId) {
  return 'TMV3_SERVICE_FP_REPAIR_' + tmv3_hash_(eventId);
}

/**
 * Runs inside every Service sweep. Finds events missing fireplace Task links and
 * fixes each through the canonical Step 7 executor. Returns a summary; never throws
 * for a single event.
 */
function tmv3_serviceFpLinkRepairPass_(options) {
  options = options || {};
  const policy = TMV3.OPERATIONS || {};
  if (policy.serviceFpLinkRepairEnabled === false) return {status: 'DISABLED', writes: 0};

  const cache = CacheService.getScriptCache();
  if (options.fromSweep) {
    let last = null;
    try { last = cache.get('TMV3_SERVICE_FP_REPAIR_SWEEP_AT'); } catch (ignored) {}
    if (last && Date.now() - Number(last) < TMV3_SERVICE_FP_REPAIR_SWEEP_EVERY_MS) return {status: 'RAN_RECENTLY', writes: 0};
    try { cache.put('TMV3_SERVICE_FP_REPAIR_SWEEP_AT', String(Date.now()), 3600); } catch (ignored) {}
  }

  const began = Date.now();
  const deadline = Number(options.deadline || began + TMV3_SERVICE_FP_REPAIR_MS);
  // One event can take ~3 minutes (fresh plan + execution + read-back): start a new one only while
  // that much of the run is left, so no execution is cut off by Apps Script's 6-minute limit.
  const startBy = Number(options.startBy || deadline - 180000);
  const maxEvents = options.fromSweep ? 0 : Number(options.maxEvents || TMV3_SERVICE_FP_REPAIR_MAX_EVENTS);
  const props = PropertiesService.getScriptProperties();
  const found = tmv3_serviceEventsMissingFpLinks_();
  const result = {status: found.length ? 'ACTIVE' : 'NONE_MISSING', found: found.length,
    attempted: 0, fixed: 0, deferred: 0, pending: 0, writes: 0, results: []};
  let stoppedAt = found.length;

  for (let i = 0; i < found.length; i++) {
    const row = found[i];
    const retryKey = tmv3_serviceFpRepairRetryKey_(row.eventId);
    let retry = null;
    try { retry = cache.get(retryKey); } catch (ignored) {}
    // Skip an event that recently failed to converge, unless its Calendar changed since.
    if (retry && retry === row.fingerprint) {
      result.deferred++;
      result.results.push({eventId: row.eventId, status: 'RETRY_LATER', missing: row.missingLinks});
      continue;
    }
    if (result.attempted >= maxEvents || Date.now() > startBy) {
      result.deferred++;
      result.pending++;
      result.results.push({eventId: row.eventId, status: 'NEXT_RUN', missing: row.missingLinks});
      continue;
    }

    result.attempted++;
    let cycle = null, status = 'ATTENTION', error = '';
    try {
      cycle = tmv3_verticalProductionCycle_('Service', {eventIds: [row.eventId], deadline: deadline});
      const outcome = (cycle.results || []).filter(function(r) { return r.eventId === row.eventId; })[0];
      status = outcome ? outcome.status : cycle.status;
      error = outcome && outcome.error ? String(outcome.error).slice(0, 300) : '';
      result.writes += Number(cycle.writes || 0);
    } catch (err) {
      error = String(err && err.message || err).slice(0, 300);
    } finally {
      tmv3_serviceFpRepairClearTargetState_([row.eventId]);
    }

    // The goal is the links: confirm them in the Calendar itself. A multi-fireplace event can stop
    // between Tasks (MULTI_TASK_CONTINUATION) after its links are written; the rest continues next run.
    let stillMissing = row.fireplaceTaskIds;
    try { stillMissing = tmv3_serviceFpLinksStillMissing_(row.eventId, row.fireplaceTaskIds); } catch (ignored) {}
    const fixed = stillMissing.length === 0;
    if (fixed) result.fixed++;
    else { try { cache.put(retryKey, row.fingerprint, TMV3_SERVICE_FP_REPAIR_RETRY_HOURS * 3600); } catch (ignored) {} }

    const entry = {eventId: row.eventId, start: row.start, title: row.title, workOrder: row.workOrder,
      added: row.missingLinks.filter(function(l) { return stillMissing.indexOf(l.replace(/^.*Task /, '')) < 0; }),
      missing: row.missingLinks.filter(function(l) { return stillMissing.indexOf(l.replace(/^.*Task /, '')) >= 0; }),
      status: fixed ? (status === 'VERIFIED_CONVERGENCE' ? status : 'LINKS_ADDED_' + status) : status, error: error};
    result.results.push(entry);
    tmv3_audit_('Service', row.eventId, '', 'FP_LINK_REPAIR', fixed ? 'PASS' : 'ATTENTION', JSON.stringify(entry));

    // Nothing else can run right now: leave the rest for the next run.
    if (cycle && ['LOCK_BUSY', 'API_BUDGET_WAIT', 'VERTICAL_DISABLED'].indexOf(cycle.status) >= 0) {
      result.status = cycle.status;
      stoppedAt = i + 1;
      break;
    }
  }

  // Events not reached because the lock was busy or the API budget ran low are still pending.
  for (let k = stoppedAt; k < found.length; k++) {
    result.pending++; result.deferred++;
    result.results.push({eventId: found[k].eventId, status: 'NEXT_RUN', missing: found[k].missingLinks});
  }
  if (result.status === 'ACTIVE') result.status = result.pending ? 'PARTIAL_NEXT_RUN' : 'COMPLETE';
  // Keep going until every eligible event was attempted: schedule the next run of the chain.
  result.followOn = result.pending && ['DISABLED', 'VERTICAL_DISABLED'].indexOf(result.status) < 0
    ? tmv3_serviceFpRepairScheduleFollowOn_(result.status === 'API_BUDGET_WAIT' ? 5 : 1)
    : (result.pending ? 'NOT_SCHEDULED' : 'NOT_NEEDED');
  try { props.setProperty('TMV3_SERVICE_FP_REPAIR_LAST', JSON.stringify(Object.assign({at: new Date().toISOString()}, result, {results: result.results.slice(0, 12)}))); } catch (ignored) {}
  return result;
}

/** A one-event targeted cycle keeps a sweep snapshot in Script Properties; remove it once done. */
function tmv3_serviceFpRepairClearTargetState_(eventIds) {
  try {
    const props = PropertiesService.getScriptProperties();
    const stateKey = 'TMV3_VERTICAL_SWEEP_Service_TARGET_' + tmv3_hash_(eventIds.slice().sort().join('|'));
    const state = JSON.parse(props.getProperty(stateKey) || 'null');
    if (!state || !state.complete) return;
    for (let n = 0; n < Number(state.chunks || 0); n++) props.deleteProperty(stateKey + '_IDS_' + n);
    props.deleteProperty(stateKey);
  } catch (ignored) {}
}

/** READ-ONLY. Run from the editor: lists events missing fireplace Task links. */
function tmv3_findServiceEventsMissingFpLinks() {
  const out = tmv3_serviceEventsMissingFpLinks_();
  Logger.log(out.length + ' Service event(s) missing fireplace Task links.');
  out.forEach(function(row) { Logger.log(JSON.stringify(row)); });
  return out;
}

/** One pending follow-on run of the repair chain, in `minutes` (never more than one; daily cap). */
function tmv3_serviceFpRepairScheduleFollowOn_(minutes) {
  try {
    const props = PropertiesService.getScriptProperties();
    const day = Utilities.formatDate(new Date(), TMV3_TIMEZONE, 'yyyy-MM-dd');
    const countKey = 'TMV3_SERVICE_FP_REPAIR_CHAIN_' + day;
    const count = Number(props.getProperty(countKey) || 0);
    if (count >= TMV3_SERVICE_FP_REPAIR_FOLLOW_ON_DAILY_MAX) return 'DAILY_LIMIT_REACHED_NEXT_SWEEP_RESTARTS';
    tmv3_serviceFpRepairClearFollowOn_();
    ScriptApp.newTrigger(TMV3_SERVICE_FP_REPAIR_FOLLOW_ON).timeBased().after(Number(minutes || 1) * 60000).create();
    props.setProperty(countKey, String(count + 1));
    return 'NEXT_RUN_IN_' + Number(minutes || 1) + '_MIN';
  } catch (err) {
    return 'FOLLOW_ON_SCHEDULING_FAILED: ' + String(err && err.message || err).slice(0, 160);
  }
}

function tmv3_serviceFpRepairClearFollowOn_() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === TMV3_SERVICE_FP_REPAIR_FOLLOW_ON) ScriptApp.deleteTrigger(t);
  });
}

/** Trigger handler: one run of the repair chain. Schedules the next run itself while events remain. */
function tmv3_serviceFpLinkRepairFollowOn() {
  try { tmv3_serviceFpRepairClearFollowOn_(); } catch (ignored) {}
  const r = tmv3_serviceFpLinkRepairPass_({maxEvents: 50, deadline: Date.now() + 330000});
  Logger.log(JSON.stringify(r));
  return r;
}

/** WRITES. Run from the editor: starts the repair now; it keeps running a minute apart until done. */
function tmv3_runServiceFpLinkRepair() {
  return tmv3_serviceFpLinkRepairFollowOn();
}

/** Run from the editor: stops a running repair chain (the next Service sweep starts it again if needed). */
function tmv3_stopServiceFpLinkRepair() {
  tmv3_serviceFpRepairClearFollowOn_();
  Logger.log('Repair chain stopped.');
}

/** READ-ONLY. Run from the editor: what the last automatic repair did. */
function tmv3_showServiceFpLinkRepairStatus() {
  const last = PropertiesService.getScriptProperties().getProperty('TMV3_SERVICE_FP_REPAIR_LAST') || '{}';
  Logger.log(last);
  return JSON.parse(last);
}
