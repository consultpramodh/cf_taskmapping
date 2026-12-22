# Tests

The baseline includes Apps Script regression functions in 90_Regression_Tests.gs. Standalone tests and CI are pending migration and must be validated before release. No tests have been run as part of this import.

## Local checks (Node, no Apps Script)

`tests/local/*.test.js` load every `apps-script/*.gs` file into a Node VM with a fake spreadsheet and stubbed Google services, then test individual functions. They prove logic only, not Apps Script behaviour or timing. Run with `node tests/local/<file>.test.js`; exit code 0 means every check passed.
