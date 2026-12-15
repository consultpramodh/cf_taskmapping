# Changelog

## Unreleased

### 2026-12-15 — Service: duplicate Locations, faster re-runs, "unavailable" blocks
- Install, Delivery and Service pick one Location when a Customer has several copies of the same
  house (same street number and name, unit and postal code; city wording ignored). The copy this
  job's Task already uses wins, then the Order's Location, then the copy the Customer's other Tasks
  use, then the oldest record. Any difference keeps the review. Pre-Inspection is unchanged.
- "Skip unchanged events" stamps move from CacheService (6-hour cap) to Script Properties with a
  12-hour window (`OPERATIONS.verticalCleanTtlHours`); expired stamps are pruned at sweep start.
- Service treats titles containing "unavailable" (e.g. "MATT UNAVAILABLE") as non-jobs.
- Standalone test: `node tests/service-intake-locations-skip.test.js`.

Imported 2026-11-10 live source capture as migration baseline. Not tested as a release; no Apps Script change or deployment.
