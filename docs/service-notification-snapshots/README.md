# Service notification snapshots

Every message and page the Service appointment notifications produce, rendered from `apps-script/61_Service_Notifications.gs` and `shopify/sections/service-appointment.liquid` with sample data (no real customers). The logo shows as text because the preview machine could not reach cdn.shopify.com; real emails show the logo.

| File | Who sees it | When |
|---|---|---|
| 01-confirmation | Customer | The Service Work Order is In Progress and its Service Task is scheduled |
| 02-updated | Customer | The date, window or address changes |
| 03-please-confirm | Customer | No answer yet, a set time before the visit |
| 04-day-before | Customer | The day before the visit |
| 05-cancelled | Customer | The Work Order leaves In Progress or the Task is unscheduled |
| 06-office-reschedule-alert | Office | A customer asks for a different time |
| 07-office-digest | Office | Every morning |
| 08-office-call-list | Office | The day before, for customers who have not confirmed |
| 09-office-notes-stopped | Office | Writing answers to Internal Notes stopped for safety |
| 10 to 20 page-* | Customer | classicfireplace.ca/pages/appointment, opened from an email button: confirm, boxes missing, confirmed, reschedule, reschedule sent, already answered, changed, cancelled, passed, bad link, error |
