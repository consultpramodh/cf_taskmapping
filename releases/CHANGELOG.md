# Changelog

## Unreleased

### Sweep speed (branch claude/nice-thompson-u6i4e9, based on live capture 2026-12-21T19:48Z, not deployed)

- Install/Delivery/Service enrichment no longer rewrites Source Orders and Source Locations rows that are already current. Unchanged rows are read without `tmv3_sheet_`, so the per-run saved copy of those tabs stays valid instead of being re-read for the rest of the appointment.
- When neither row changed, enrichment returns `EVIDENCE_UNCHANGED` and the sweep does not build the event's plans a second time.
- Each sweep result now carries `seconds` and `strivenCalls` per appointment, to measure the effect.
- Missing-links digest skips Install, Delivery and Service bookings that the automation ignores (`tmv3_nonCustomerBooking_`: TBC, cancelled, hold, special project). They never get a Task until retitled. Pre-Inspection listing is unchanged.
- Exact address match ignores city, province or postal code that Address 1 already holds. Locations entered as one line ("12 Example Rd, Toronto, ON A1A 1A1, CANADA" plus Postal Code) no longer fail the exact match and fall into an ambiguous strong match with a near-duplicate.
- Pre-Inspection optional SO ship-to lookup: a Striven error on the Sales Order search now returns ORDER_LOOKUP_FAILED and leaves the event in normal Location review instead of failing the whole event.
- Local checks: `node tests/local/location-duplicate-parts.test.js`, `node tests/local/links-digest-skip.test.js`, `node tests/local/location-cache-skip.test.js` and `node tests/local/order-evidence-skip.test.js` (fake spreadsheet; Striven calls stubbed). Not run in Apps Script.

Imported 2026-11-10 live source capture as migration baseline. Not tested as a release; no Apps Script change or deployment.
