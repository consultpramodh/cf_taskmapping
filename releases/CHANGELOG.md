# Changelog

## Unreleased

Rewrote `61_Service_Notifications.gs` as the full Service appointment notification process, run from one 30-minute trigger (`tmv3_runServiceNotifications`).

Customer emails, all in one branded layout with the logo:
- **Confirmation:** the Work Order is In Progress and its Service Task is scheduled. The approved wording is kept.
- **Updated:** the date, window or address changes after the customer was told.
- **Cancelled:** the Work Order is Canceled (23) after the customer was told.
- **Please confirm:** 2 office days before the appointment, only if the customer hasn't answered.
- **Day before:** on the last office day before the appointment, including the fireplace-off time. Friday covers Saturday and Monday.

Customer response page:
- A new web app entry point, `doGet` (the project had none). Each email has signed links that open a page; only pressing the button records an answer, so link scanners can't answer for the customer.
- "I'll be home and ready" needs a 3-item checklist. "I need a different time" takes preferred times, a phone number and a note, and alerts the office immediately.
- A changed appointment makes old links stale, and the customer is asked again.
- With no web app the buttons become a pre-filled email to `REPLY_TO`.

Office emails:
- 7:30 AM digest: today's and the next service day's appointments with each customer's answer, open reschedule requests, orders needing attention (including the Work Order field soft check), held orders and the last 24 hours.
- Noon call list of unconfirmed appointments.

Records:
- New tabs "Service Notification Log" and "Service Customer Responses". Customer-typed text can't become a formula.

Safeguards:
- Per-order opt-out field ("Send Customer Notifications?" = No) and `GO_LIVE_DATE` cut-off.
- An interrupted send is never retried, and it's flagged in the digest.
- Old state is removed after 45 days.

How it runs:
- The Service Task is the source of truth (`APPOINTMENT_SOURCE: 'TASK'`).
- Striven is read-only from here, and no shared file is changed.
- Ships with `SEND_ENABLED: false` and `TEST_MODE: true`; in test mode every customer and office email goes to the test recipient.
- New editor functions: `tmv3_setupServiceNotifications`, `tmv3_sendServiceNotificationSamples`, `tmv3_sendServiceDigestNow`, `tmv3_sendServiceCallListNow`, `tmv3_sendServiceRemindersNow`, `tmv3_showServiceNotificationState`, `tmv3_clearServiceNotificationTestState`.

Test: `node tests/service-notifications.test.js`. Not deployed.

Imported 2026-11-10 live source capture as migration baseline. Not tested as a release; no Apps Script change or deployment.
