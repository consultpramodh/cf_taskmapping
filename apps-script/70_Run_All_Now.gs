// Run every workflow's link sweep on demand: Pre-Inspection, Install, Delivery, Service.
//
// It calls the same slot functions the 8:00 / 13:00 / 17:00 triggers call, so it adds links
// exactly the way the scheduled runs do and respects their write gates and API budget.
//
// Apps Script stops a run at 6 minutes and one workflow's sweep can take up to 4, so this
// runs one workflow at a time and stops before the limit. Run it again and it carries on
// from the next workflow. It logs "ALL_DONE" when all four have run since you started.
//
// To start over from Pre-Inspection, run tmv3_runAllVerticalsNow_reset().

const TMV3_RUN_ALL_ORDER = ['PreInspection', 'Install', 'Delivery', 'Service'];
const TMV3_RUN_ALL_KEY = 'TMV3_RUN_ALL_NEXT_INDEX';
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
    ran.push({
      vertical: vertical,
      status: result && result.status,
      writes: result && result.writes,
      pending: result && (result.pending !== undefined ? result.pending
        : (result.sweep && result.sweep.remaining)),
      error: result && result.error,
      seconds: Math.round((Date.now() - began) / 1000),
    });
    index += 1;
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
  PropertiesService.getScriptProperties().deleteProperty(TMV3_RUN_ALL_KEY);
  Logger.log('Reset: the next run starts from PreInspection.');
}
