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

Customer's answer in the Work Order's Internal Notes (owner-approved; the only Striven write from file 61):
- Each answer ("confirmed - home and ready", or "wants a different time" with preferred times, phone and note) becomes one new line at the top of the Service Work Order's Internal Notes. The existing notes stay below it, and each answer is written once.
- Striven has no partial Sales Order update, so file 61's own `tmv3_sn_prependOrderNote_` (under the project's `PRODUCTION_WRITE` gate; nothing added to 00 or 10) reads the order fresh and writes only to In Progress orders. It keeps the whole order in the audit log before writing, sends it back to `POST /v1/sales-orders` exactly as read except Internal Notes, then compares the whole order afterwards. Any other difference stops all such writes and alerts the office.
- Striven won't take two kinds of order custom field back as it gives them out (live test, Work Order 28790). Attachment fields can't be saved through the API, and dates are read as `2026-12-18 00:00:00.0000000` but must be sent as `2026-12-18`. The copy sent leaves attachment fields out and shortens dates; the readback still compares every field.
- File 61's `ORDER_NOTES_MODE` is `OFF` by default. `TEST_WORK_ORDER_ONLY` writes only the test Work Order, and TEST_MODE caps `ON` to that.
- New tools: `tmv3_previewServiceWorkOrderNote` (read-only), `tmv3_syncServiceWorkOrderNotesNow`, `tmv3_resumeServiceWorkOrderNoteWrites`.
- Replaces the earlier Task custom-field approach. Live tests showed Striven ignores Task custom fields sent with a Task update, and refuses a custom-field save while the technician's required fields are empty. That lane and its tools are removed.

Customer page on our own website: the email buttons open `https://classicfireplace.ca/pages/appointment` (`PUBLIC_PAGE_URL`), a Shopify page (`shopify/`) that talks to the web app's new JSONP API (`?api=ctx`, `?api=submit`). Customers never see a script.google.com address.

Everything is in `61_Service_Notifications.gs`; 00 and 10 are unchanged from main.

Tests: `node tests/service-notifications.test.js` and `node tests/service-order-notes.test.js`. The second runs file 61's Internal Notes write, with the real 00 and 10, against a simulated Striven Sales Order. Not deployed.

Imported 2026-11-10 live source capture as migration baseline. Not tested as a release; no Apps Script change or deployment.
