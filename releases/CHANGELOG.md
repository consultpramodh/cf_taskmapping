# Changelog

## Unreleased

### Service: automatic fireplace-link repair in every Service sweep (2026-12-16)

`tmv3_runFullVerticalSweep_('Service')` first runs `tmv3_serviceFpLinkRepairPass_` (60_Service). It finds
upcoming Service events (60 days) whose Work Order has a fireplace Task set but whose Calendar block lacks
one or more of those Task links, and fixes each through the canonical Step 7 cycle for that one Event ID
(fresh Striven reads, holds and reviews respected, read-back verified). Up to 4 events / 2 minutes a run;
an event that does not converge waits 6 hours unless its Calendar changes. Each attempt is written to
TM Audit as `FP_LINK_REPAIR`. Switch: `TMV3.OPERATIONS.serviceFpLinkRepairEnabled`. Editor functions:
`tmv3_findServiceEventsMissingFpLinks` (read-only), `tmv3_runServiceFpLinkRepair` (writes, now),
`tmv3_showServiceFpLinkRepairStatus` (read-only). Tests: `node tests/service-fp-link-repair.test.js`.

2026-12-16 manual fix: Fran Conway (WO 586157) Calendar event given its missing FP#1 Task link (19700).

### Service: every fireplace Task link on multi-fireplace events (2026-12-16)

Service events for a Work Order with several fireplace Tasks (FP#1, FP#2, ...) were left with one Task link.
Two causes:

- Each Step 7 execution carries one Task, and the Calendar link block is rewritten whole, so the block
  was rebuilt with only that Task. The 2026-12-14 Task renames changed every link label, which forced
  those rewrites and dropped the sibling FP# links.
- `tmv3_extractLinks_` reads only the first Task link, so once an event linked FP#1, Step 5 resolved
  FP#1 alone and never reconciled the other fireplace Tasks.

Fix: `tmv3_serviceFireplaceTaskSet_` (60_Service) finds the Work Order's valid FP# set (two or more OPEN
Service Tasks, each with a unique FP#n). Step 5 resolves the whole set when the linked Task belongs to it
(MATCHED_MULTI), and the Service link writer lists every Task in the set, ordered by FP#. Siblings come from
the Task cache and are links only. Test: `node tests/service-multi-fireplace-links.test.js`.

Imported 2026-11-10 live source capture as migration baseline. Not tested as a release; no Apps Script change or deployment.
