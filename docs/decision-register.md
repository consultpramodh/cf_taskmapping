# Decision register

- 2026-11-10: Four permanent vertical branches plus main. Baseline is the November 10 live capture; no release approval implied.
- 2026-11-10: Pre-Inspection standard 2026-11-10-r1 is the documented reference. Reconcile Requested By and all other conflicting rules with authoritative evidence before changes.
- 2026-11-10: Inspector-owned fields 854, 852, 853 and 860 are unmanaged. Preserve the approved notification template.
- 2026-12-08: If the CF Preinspects shared calendar holds the appointment or is added to it as a guest, the appointment is a PreInspection. An Approved or In Progress Sales Order no longer blocks Task creation for these appointments (`tmv3_piHasSharedPreinspectCalendar_`). Appointments without the shared calendar keep the Installation/visit-type review.
- 2026-12-08: Morning Ops and the operator tabs refresh after every workflow in a slot run (PreInspection, Install, Delivery, Service), not only at the end. Slot runs take hours, so the 08:00 and 13:00 runs were superseded before their single final refresh.
