# Architecture

One Apps Script project with configuration, shared core and master triggers plus four vertical files and regression tests. Each branch contains the complete project. Shared changes require cross-vertical review and tests. The imported source is a captured baseline, not a verified release.

`61_Service_Notifications.gs` is a self-contained Service add-on: the customer appointment confirmation email. It uses only shared-core read helpers (`tmv3_reportRows_`, `tmv3_fetchJson_`, `tmv3_getContactById_`, `tmv3_getCanonicalV1TaskSchedule_`, `tmv3_audit_`). It keeps its own settings (`TMV3_SN`), its own trigger and its own state (Script Properties prefixed `TMV3_SN_`).
