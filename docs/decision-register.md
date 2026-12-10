# Decision register

- 2026-11-10: Four permanent vertical branches plus main. Baseline is the November 10 live capture; no release approval implied.
- 2026-11-10: Pre-Inspection standard 2026-11-10-r1 is the documented reference. Reconcile Requested By and all other conflicting rules with authoritative evidence before changes.
- 2026-11-10: Inspector-owned fields 854, 852, 853 and 860 are unmanaged. Preserve the approved notification template.
- 2026-12-10: Service notifications (file 61) may write exactly two Service Task custom fields, "Customer Confirmation" and "Customer Confirmation Note" (text fields a Striven admin creates), to show the customer's answer. Approved by the owner. Dedicated shared-core lane with fresh read, echo of all other fields, readback verification and stop-on-mismatch; no dates, assignments, relationships, title or description. Off until `TASK_FIELDS_MODE` is set; TEST_MODE limits it to TEST_WORK_ORDER_ID.
