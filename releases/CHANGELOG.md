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

Customer's answer on the Service Task (owner-approved; the first Striven write from file 61):
- File 61 sets two Task custom fields: "Customer Confirmation" (Awaiting customer answer / Confirmed - home and ready / Wants a different time) and "Customer Confirmation Note". A Striven admin creates them as text fields on the Service task type.
- Updated each run. After an appointment change the fields go back to "Awaiting".
- The write goes through the new shared-core lane `tmv3_operationPatchServiceNotificationFields_`. It reads the Task's custom fields from `GET /v2/tasks/{id}/custom-fields`, sends only the changed field(s) as `[{ Id, Value }]` to `POST /v2/tasks/{id}/custom-fields`, and reads them back. A mismatch, including any other field changing, stops all such writes and alerts the office.
- Live test on 2026-12-10: Striven accepted custom fields sent with `PATCH /v2/tasks/{id}` but saved nothing. Striven's API description (`/swagger/v1/swagger.json`) shows the dedicated custom-fields endpoint, so the lane now uses it.
- Never touches fields 854/852/853/860.
- New shared config: `TMV3.OPERATIONS.serviceNotificationTaskFieldsEnabled` and `serviceNotificationTaskFieldNames`. New permission `serviceNotificationFields`, accepted only for this action.
- File 61's `TASK_FIELDS_MODE` is `OFF` by default. `TEST_WORK_ORDER_ONLY` writes only the test Work Order's Tasks, and TEST_MODE caps `ON` to that.
- New tools: `tmv3_inspectServiceTaskFields` (read-only), `tmv3_syncServiceTaskFieldsNow`, `tmv3_resumeServiceTaskFieldWrites`.

Tests: `node tests/service-notifications.test.js` and `node tests/service-task-fields.test.js`. The second runs the real shared-core lane against a simulated Striven Task. Not deployed.

Imported 2026-11-10 live source capture as migration baseline. Not tested as a release; no Apps Script change or deployment.
