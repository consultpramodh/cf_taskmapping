# Decision register

- 2026-11-10: Four permanent vertical branches plus main. Baseline is the November 10 live capture; no release approval implied.
- 2026-11-10: Pre-Inspection standard 2026-11-10-r1 is the documented reference. Reconcile Requested By and all other conflicting rules with authoritative evidence before changes.
- 2026-11-10: Inspector-owned fields 854, 852, 853 and 860 are unmanaged. Preserve the approved notification template.
- 2026-12-15: Duplicate Locations of one house may be resolved automatically outside Pre-Inspection (operator approved). Same house = street number and name, unit and valid postal code; any difference stays in review. The earlier "never pick a Location by its ID" rule still governs every case where addresses differ.
- 2026-12-15: Unchanged events skip re-checks for 12 hours (was 6, limited by CacheService). Events in the next 36 hours, held writes and review items are always checked in full.
- 2026-12-15: Service intake treats "unavailable" titles as non-jobs.
