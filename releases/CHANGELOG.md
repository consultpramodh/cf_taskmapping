# Changelog

## Unreleased

Imported 2026-11-10 live source capture as migration baseline. Not tested as a release; no Apps Script change or deployment.

- Install Calendar link block now adds a "Preinspection Striven Task Link" section with the customer's Pre-Inspection Task (Type 105). Only a COMPLETED task with notes (Task description, or text in inspector fields 852/853/854/860, read-only) is linked: latest on or before the install, preferring the install Location. Lookup failures never block the Install Task link. Regression: `tmv3_installPreInspectionLinkRegression` (in `tmv3_liveHardeningRegression`). Not deployed.
- Install Calendar Pre-Inspection section now copies the inspector's notes word for word under the link: the Task's "Inspector Notes" custom field (found by field name, read-only) and the Task Description ("Task Details"), with the inspector's line breaks kept and nothing reworded or removed (prices included). Inspector Notes alone qualify a completed task as having notes. An existing link-only block, or one whose notes have since changed in Striven, is rewritten on the next run. 6 new checks in `tmv3_installPreInspectionLinkRegression`. Not deployed.
