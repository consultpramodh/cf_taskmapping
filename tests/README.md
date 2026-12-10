# Tests

The baseline includes Apps Script regression functions in 90_Regression_Tests.gs. Standalone tests and CI are pending migration and must be validated before release. No tests have been run as part of this import.

## Service notifications (Node, no network)

```
node tests/service-notifications.test.js   # 61_Service_Notifications.gs with stubbed shared core
node tests/service-order-notes.test.js     # shared-core Work Order Internal Notes lane (real code) against a simulated Striven Sales Order, and file 61's sync
```
Both print `ALL PASS` and exit 0.
