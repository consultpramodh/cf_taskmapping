# Decision register

- 2026-11-10: Four permanent vertical branches plus main. Baseline is the November 10 live capture; no release approval implied.
- 2026-11-10: Pre-Inspection standard 2026-11-10-r1 is the documented reference. Reconcile Requested By and all other conflicting rules with authoritative evidence before changes.
- 2026-11-10: Inspector-owned fields 854, 852, 853 and 860 are unmanaged. Preserve the approved notification template.
- 2026-12-08: If the CF Preinspects shared calendar holds the appointment or is added to it as a guest, the appointment is a PreInspection. An Approved or In Progress Sales Order no longer blocks Task creation for these appointments (`tmv3_piHasSharedPreinspectCalendar_`). Appointments without the shared calendar keep the Installation/visit-type review.
- 2026-12-08: A PreInspection title starting with "#<Customer number>" (e.g. "#47109 SO#587268 Ann Scheuermann") is read as the Customer number even without a dash after it.
- 2026-12-09: The four Striven source tabs (Customers, Locations, Orders, Tasks) are read once per run and reused across appointments, instead of up to seven times per appointment. Any direct use of a source tab (every write) switches that tab to fresh reads until the next appointment; saved copies expire after 5 minutes.
