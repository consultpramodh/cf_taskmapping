# Changelog

## Unreleased

### Service: restore the fireplace-link fix in 10_Shared_Core.gs on top of the Dec 16 Delivery update (2026-12-18)

Live capture 2026-12-16T19:55Z showed the new `60_Service.gs` deployed but a `10_Shared_Core.gs` that came
from the Delivery audit, built on the older file. It had none of the Service changes: Step 5 FP set resolution,
`tmv3_serviceFireplaceLinkRecords_` in `tmv3_operationWriteCalendarLinks_`, the multi-task time guard, and the
repair pass in the Service sweep. So every Service write kept rebuilding the link block with one Task, and the
repair chain could not succeed. Still FP#1-only on 2026-12-18: Kanga (587309), Thomas (586705), Claux (587404),
Gedalof (587188, rewritten 2026-12-18). This file is live `10_Shared_Core.gs` with the Service patch re-applied
cleanly; `50_Delivery.gs` and `95_PI_Operator_Tests.gs` are taken from live unchanged.

### Service: the fireplace-link repair attempts every eligible event (2026-12-16)

One Apps Script run stops at 6 minutes and one event takes ~1.5-3 minutes, so the repair now runs as a chain:
each run fixes the events that fit, then schedules `tmv3_serviceFpLinkRepairFollowOn` a minute later, until no
eligible event is left (one pending run at a time, 60 runs a day at most; lock busy -> retry in 1 minute, API
budget low -> 5 minutes). The Service sweep only detects missing links and starts the chain, so it keeps its own
time. `tmv3_runServiceFpLinkRepair` starts the chain by hand; `tmv3_stopServiceFpLinkRepair` stops it.

### Service: multi-fireplace events stay inside Apps Script's 6 minutes (2026-12-16)

First live repair run: Vella (2 fireplaces) took 5.5 minutes, ~2.5 minutes per Task execution (each re-plans
and reads back the whole event). A 5-fireplace event would be cut off mid-write and held as uncertain.

- `tmv3_verticalProductionCycle_`: a sibling fireplace Task whose fresh plan is NO_CHANGE and whose link is
  already in the Calendar is recorded as `NO_CHANGE_LINK_PRESENT` instead of being executed again (the first
  execution writes and verifies every FP# link). A sibling with changes still executes, but only while
  ~2.5 minutes remain; otherwise the event stops cleanly between Tasks as `MULTI_TASK_CONTINUATION` (no write
  hold) and the rest continues next run.
- Repair pass: success is every FP# link confirmed in the Calendar. Inside the sweep it does one event per run,
  at most every 10 minutes; a new event starts only while ~3 minutes of the run are left.
- Test: `node tests/service-multi-task-execution.test.js`.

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
