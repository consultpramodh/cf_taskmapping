# Changelog

## Unreleased: Delivery audit fixes (2026-12-16)

Built on the 2026-12-15 live capture. Not deployed.

- Delivery Sales Order parsing: ambiguous titles (two Sales Orders, or a Sales Order and a different Order #) go to REVIEW; Back/Change/Special Order, Job, Ref, Ticket, Serial/SN, Model, Acct, Permit numbers are ignored; lowercase "so" with no marker needs 5+ digits; bare 6-digit dates are ignored.
- Delivery customer name: same reference removal as the Sales Order parser; staff names removed only as the assignee part of the title, from config.
- Step 3 (Delivery only): REVIEW when the title's Sales Order disagrees with the linked order, or when a parsed Sales Order's Customer shares no name with the title. Property TMV3_DELIVERY_SO_NAME_CHECK=OFF turns off the name check.
- Delivery tab rebuild: checks before writing, reads back, restores the old rows on failure; operator email after two failed rebuilds in a row.
- Removed unused tmv3_deliverySweepIntake_ / tmv3_deliveryIntakeAttention_; follow-on handler documented as retired and made safe.
- Delivery Task names: a name with several SO numbers is renamed to keep only the verified Approved Sales Order when no other SO in it is still Approved (otherwise REVIEW, as before); empty " - " parts and "SO#n:" colons are tidied. Clean names are never renamed. Install and Service naming unchanged.
- Delivery never changes the Calendar title; only the Task Name is renamed.
- Delivery Calendar "Striven Links" block uses the shared Service layout: heading, Sales Order #n link, Delivery Task link(s), dashes. The old "Sales Order" / "Delivery Task" sub-headings are removed. Events still in the old layout are rewritten once, and the rewrite leaves no duplicate block. Heading unchanged. Install, Service and PreInspection links unchanged.
- tmv3_deliveryExplainEvents: read-only diagnostic for events the last Delivery run did not verify.
- tests/delivery.test.js: Node harness (node --test tests/delivery.test.js).

## Unreleased

Imported 2026-11-10 live source capture as migration baseline. Not tested as a release; no Apps Script change or deployment.
