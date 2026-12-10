# Service appointment page on classicfireplace.ca

The buttons in the Service appointment emails (`apps-script/61_Service_Notifications.gs`, `PUBLIC_PAGE_URL`)
open `https://classicfireplace.ca/pages/appointment?sn=...&a=c|r` instead of the script's own
script.google.com page.

- `sections/service-appointment.liquid`: the page. It reads the appointment from the Task Mapping web app
  (`?api=ctx`) and sends the customer's answer to it (`?api=submit`) in the background as JSONP, so the
  customer never sees a script.google.com address. Nothing is recorded until the customer presses a button.
- `templates/page.appointment.json`: the page template that uses the section.
- The Shopify page itself: title "Your Service Appointment", handle `appointment`, template `appointment`,
  hidden from search engines and the sitemap (`seo.hidden`), not linked from any menu.

The section's "Task Mapping web app URL" setting must be the web app's `/exec` URL (the same as
`WEB_APP_URL` in file 61). After changing the Apps Script code, deploy a new version of the same web app
deployment so the URL stays the same.
