# Changelog

## Unreleased

Imported 2026-11-10 live source capture as migration baseline. Not tested as a release; no Apps Script change or deployment.

- Install Calendar link block now adds a "Preinspection Striven Task Link" section with the customer's Pre-Inspection Task (Type 105): latest non-cancelled task on or before the install, preferring the install Location. Lookup failures never block the Install Task link. Regression: `tmv3_installPreInspectionLinkRegression` (in `tmv3_liveHardeningRegression`). Not deployed.
