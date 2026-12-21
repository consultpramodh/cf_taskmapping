# Changelog

## Unreleased

### Sweep speed (branch claude/nice-thompson-u6i4e9, based on live capture 2026-12-21T19:48Z, not deployed)

- Install/Delivery/Service enrichment no longer rewrites Source Orders and Source Locations rows that are already current. Unchanged rows are read without `tmv3_sheet_`, so the per-run saved copy of those tabs stays valid instead of being re-read for the rest of the appointment.
- When neither row changed, enrichment returns `EVIDENCE_UNCHANGED` and the sweep does not build the event's plans a second time.
- Each sweep result now carries `seconds` and `strivenCalls` per appointment, to measure the effect.
- Missing-links digest skips Install, Delivery and Service bookings that the automation ignores (`tmv3_nonCustomerBooking_`: TBC, cancelled, hold, special project). They never get a Task until retitled. Pre-Inspection listing is unchanged.
- Exact address match ignores city, province or postal code that Address 1 already holds. Locations entered as one line ("12 Example Rd, Toronto, ON A1A 1A1, CANADA" plus Postal Code) no longer fail the exact match and fall into an ambiguous strong match with a near-duplicate.
- Pre-Inspection no longer reads the SO# (operator rule 2026-12-21). No Sales Order lookup before CREATE and no SO ship-to Location repair. A Striven HTTP 500 on that search had blocked a Task create.
- Local checks: `node tests/local/preinspection-ignores-so.test.js`, `node tests/local/location-duplicate-parts.test.js`, `node tests/local/links-digest-skip.test.js`, `node tests/local/location-cache-skip.test.js` and `node tests/local/order-evidence-skip.test.js` (fake spreadsheet; Striven calls stubbed). Not run in Apps Script.

### Pre-Inspection safety fixes (on top of PR 6, not deployed)

- Auto-share holds a booking when the live order check fails, is past the 12-check limit, or finds an In Progress order or an installation return visit. Held bookings are not added to CF Preinspects; the booker still gets the email. Saved answers no longer use up the limit. Bookings with missing data are still shared, as before.
- Auto-share keeps guest names, comments and extra-guest counts, and never shares a repeating series.
- A repeating event on CF Preinspects is skipped with an operator alert instead of stopping every Pre-Inspection.
- Deleted events are dropped from the pending list instead of being retried forever.
- One `doGet` (61_Service_Notifications.gs) now serves both Service and Pre-Inspection links. Two had been defined, so only one worked. Web app links change only after a new web app version is deployed.
- Failure alerts are limited to one per event and error per day (was every 6 hours).
- Local check: `node tests/local/preinspection-safety.test.js`. Not run in Apps Script.

Imported 2026-11-10 live source capture as migration baseline. Not tested as a release; no Apps Script change or deployment.
