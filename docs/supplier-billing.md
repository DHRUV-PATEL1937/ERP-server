# Supplier documents — 3 December 2026

Purchase order → confirmation → one or more goods receipts → receiving complete → supplier bill → payment record.

`POST /api/v1/documents/:id/complete-receipt` accepts `{ "reason": "Supplier could not supply the remainder" }` for a partially received purchase. It marks receiving complete without changing inventory, records the reason and refuses further receipts. Repeating completion is safe. The operator must use this only when no further goods are expected.

`POST /api/v1/documents/:id/invoice` requires purchase receiving to be complete before creating a vendor invoice. The bill copies received quantities, frozen unit prices/currency/tax and recomputes its total. A repeat opens the existing bill. Existing issued bills are not retroactively rewritten; review old bills separately where a source had been invoiced before receipt.

New documents capture printable business/contact identity and line GST treatment. Products can specify GST-free or 10% inclusive. GST is extracted per rounded line, not added to the total. Older document lines without tax metadata remain explicitly unrecorded. This is not statutory accounting certification and does not configure an external payment provider.

The frontend provides dedicated purchase order, supplier bill and customer invoice previews with print CSS at `/documents/:id/print`. Supplier bills are internal payable records and do not replace an original vendor tax invoice. Reference customer invoice layout informed the shared heading/identity/date/table/totals/terms structure; exact supplier-desk summary and multi-delivery-day invoice grouping remain in the parity backlog.
