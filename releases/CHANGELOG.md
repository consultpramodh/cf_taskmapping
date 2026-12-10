# Changelog

## Unreleased

Added `61_Service_Notifications.gs`, the customer Service appointment confirmation email. It is sent once per Work Order when all of these hold:
- the order is In Progress (25), from a fresh Striven read;
- its open Service Task schedule (canonical v1) matches the Work Order date and arrival-window custom fields;
- the contact is ownership-verified and has an email address.

On a mismatch it holds the email and alerts the office once. It only reads from Striven, and it changes no shared file. The send switch (`TMV3_SN.SEND_ENABLED`) is off by default. `TMV3_SN.TEST_MODE` is on by default. In test mode every email (customer and office) goes to the test recipient, marked [TEST] and showing who would have received it, and test runs keep separate state. `tmv3_sendServiceNotificationSample` emails a made-up sample, and `tmv3_sendServiceNotificationTest(workOrderId)` checks one Work Order and emails the result to the test recipient. It has its own 30-minute trigger (`tmv3_installServiceNotificationsTrigger`) and a dry run (`tmv3_previewServiceNotifications`). It limits Striven reads to Work Orders whose report rows changed, plus timed re-checks. Test: `node tests/service-notifications.test.js`. Not deployed.

Imported 2026-11-10 live source capture as migration baseline. Not tested as a release; no Apps Script change or deployment.
