# Changelog

## Unreleased

Service: customer appointment confirmation email (`60_Service.gs`). It is sent once per Work Order and technician Calendar event, when the event has a Work Order link, the cached order is a WORK_ORDER, a fresh Striven GET shows In Progress (25), and the order Contact belongs to the Customer and has an email. Off by default (`serviceAppointmentEmailsEnabled: false`). Use `tmv3_previewServiceAppointmentConfirmations` to dry-run. A reschedule after sending is audited but does not trigger a resend. Not deployed.

Imported 2026-11-10 live source capture as migration baseline. Not tested as a release; no Apps Script change or deployment.
