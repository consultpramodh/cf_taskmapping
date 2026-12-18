// Run every workflow's link sweep on demand: Pre-Inspection, Install, Delivery, Service.
//
// It calls the same slot functions the 8:00 / 13:00 / 17:00 triggers call, so it adds links
// exactly the way the scheduled runs do and respects their write gates and API budget.
//
// Apps Script stops a run at 6 minutes and one workflow's sweep can take up to 4, so this
// runs one workflow at a time and stops before the limit. A workflow whose sweep could not
// finish (events still pending) is run again next time, until it finishes or stops making
// progress; then the next workflow starts. It logs "ALL_DONE" when all four are through.
//
// To start over from Pre-Inspection, run tmv3_runAllVerticalsNow_reset().

const TMV3_RUN_ALL_ORDER = ['PreInspection', 'Install', 'Delivery', 'Service'];
const TMV3_RUN_ALL_KEY = 'TMV3_RUN_ALL_NEXT_INDEX';
const TMV3_RUN_ALL_PENDING_KEY = 'TMV3_RUN_ALL_LAST_PENDING';
// Start another workflow only if at least this much of the 6 minutes is left (ms).
const TMV3_RUN_ALL_MIN_REMAINING_MS = 250000;
const TMV3_RUN_ALL_LIMIT_MS = 360000;

function tmv3_runAllVerticalsNow() {
  const began = Date.now();
  const props = PropertiesService.getScriptProperties();
  let index = Number(props.getProperty(TMV3_RUN_ALL_KEY) || 0);
  if (!(index >= 0 && index < TMV3_RUN_ALL_ORDER.length)) index = 0;

  const ran = [];
  while (index < TMV3_RUN_ALL_ORDER.length) {
    const remaining = TMV3_RUN_ALL_LIMIT_MS - (Date.now() - began);
    if (ran.length && remaining < TMV3_RUN_ALL_MIN_REMAINING_MS) break;

    const vertical = TMV3_RUN_ALL_ORDER[index];
    let result;
    try {
      result = vertical === 'PreInspection'
        ? tmv3_runPreInspectionDailySlot_('MANUAL')
        : tmv3_standardVerticalSlot_(vertical, 'MANUAL');
    } catch (err) {
      result = { status: 'ERROR', error: String(err && err.message || err).slice(0, 400) };
    }
    const pending = Number(result && (result.pending !== undefined ? result.pending
      : (result.sweep && result.sweep.remaining)) || 0);
    const before = props.getProperty(TMV3_RUN_ALL_PENDING_KEY);
    // Stay on this workflow while its sweep has events left and the last run got further.
    const repeat = pending > 0 && (before === null || pending < Number(before));
    ran.push({
      vertical: vertical,
      status: result && result.status,
      writes: result && result.writes,
      pending: pending,
      error: result && result.error,
      seconds: Math.round((Date.now() - began) / 1000),
      next: repeat ? 'SAME_WORKFLOW_AGAIN' : 'NEXT_WORKFLOW',
    });
    if (repeat) {
      props.setProperty(TMV3_RUN_ALL_PENDING_KEY, String(pending));
    } else {
      props.deleteProperty(TMV3_RUN_ALL_PENDING_KEY);
      index += 1;
    }
    // Save progress after each workflow, so a timeout never repeats finished work.
    props.setProperty(TMV3_RUN_ALL_KEY, String(index));
  }

  const done = index >= TMV3_RUN_ALL_ORDER.length;
  if (done) props.deleteProperty(TMV3_RUN_ALL_KEY);
  const summary = {
    status: done ? 'ALL_DONE' : 'RUN_AGAIN',
    next: done ? null : TMV3_RUN_ALL_ORDER[index],
    ran: ran,
  };
  Logger.log(JSON.stringify(summary, null, 2));
  return summary;
}

function tmv3_runAllVerticalsNow_reset() {
  const props = PropertiesService.getScriptProperties();
  props.deleteProperty(TMV3_RUN_ALL_KEY);
  props.deleteProperty(TMV3_RUN_ALL_PENDING_KEY);
  Logger.log('Reset: the next run starts from PreInspection.');
}

// Point the next run at one workflow, e.g. to go back and finish Install.
function tmv3_runAllVerticalsNow_resumeInstall() {
  const props = PropertiesService.getScriptProperties();
  props.setProperty(TMV3_RUN_ALL_KEY, String(TMV3_RUN_ALL_ORDER.indexOf('Install')));
  props.deleteProperty(TMV3_RUN_ALL_PENDING_KEY);
  Logger.log('The next run starts from Install.');
}
