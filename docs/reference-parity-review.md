# Live reference parity review — 3 December 2026

> Follow-up implementation: dedicated commercial print previews, configurable document identity/terms, saved line GST treatment, a visible Supplier bills entry and received-quantity supplier billing have now been added. Short receipts can be explicitly closed with a reason. The inventory below records the reconnaissance baseline; its broader desk/grade/driver/weekly-billing/permission gaps remain open. These fixes do not establish total parity.

## Finding

> **Status update — 4 December 2026:** The table below remains the recorded reference reconnaissance baseline; its gap column must not be read as the current source snapshot. Current source now includes the following implementation pass. The list is still not a total-clone claim.

Implemented after the baseline: customer-specific per-unit agreed pricing and unit-aware customer basket/saved-order lines; product selling-unit editor and supplier desk/range workflows; stock commitment-aware order worklists, order matrix, packing slips and driver delivery/pick-stock/recent-delivery pages; partial/extra/ad-hoc delivery runs with an audited reversal; supplier receipt actual-price correction and safe unused-receipt reversal; weekly delivery-run billing, client-week, invoice ageing, weekly delivery pricing, payment metadata/correction and invoice void; calendar-aware numbering and reporting; richer order notes, delivery details, line price provenance, and related-record navigation. The backend owns price, quantity, stock and money calculations; frontend inputs are not trusted as authoritative.

Verified on 4 December 2026: frontend lint, 13 frontend tests, and production build pass; backend lint and 48 backend tests pass, including partial delivery → weekly bill → void → delivery reversal and supplier price correction → receipt reversal. This proves those exercised cases only.

Meaningful remaining gaps: supplier SMS/email/Stripe connections and real payment callbacks need provider sandbox accounts; product family/grade hierarchy and spreadsheet preview/import are not complete; fine-grained permission bags/financial redaction are not complete; public trade application review/provisioning and several customer portal states remain partial; business settings and specialized vendor reliability/forecast analytics remain partial. These should remain marked incomplete until implemented and separately tested. Do not show a successful external send/payment when no provider confirms it.

Harvest is a partial implementation, not a total clone. Matching a module name or rendering its list does not establish workflow parity. The live reference has important nested pages and business rules that our frontend and backend do not implement. This review supersedes any earlier statement that no meaningful reference omissions were found.

Sources inspected through the browser in this pass:

- Staff reference: https://test.21afm.com.au (supplied Owner account).
- Ordering reference: https://orders.21afm.com.au (supplied working code, hidden-price customer).
- Public reference: https://21anantafarmersmarket.com.au.
- Our deployed application: https://erp-one-frontend.vercel.app (supplied administrator).
- Current independent frontend/backend source code, previous live inspection, and the extracted developer pack README. The pack contains specifications and exports, not runnable source code.

The test ERP and customer ordering domain show different catalogues and clients. A shared database between those two particular reference deployments is **not verified**. Implement their intended connected flow in our own tenant; do not import reference customer credentials or assume record IDs correspond.

## Verification levels

- **Observed** means page/control/text was inspected, not that its database mutation succeeded.
- **Exercised** means a UI interaction was performed and its result inspected.
- **Missing** means the relevant route/model/operation is absent from our current source, corroborated by browser inspection where noted.
- **Partial** means related behavior exists, but is materially different.
- No complete parity percentage is defensible from this inspection.

Staff sign-in, navigation and unit-editor dialog were exercised. Customer code sign-in, basket addition/removal, checkout date-dialog opening/closing, help, saved-list overlay and empty history were exercised. The temporary reference basket line was removed. No order, payment, email, SMS, card operation, stock adjustment, role change or settings save was submitted. The user subsequently authorized test orders; that authorization is not evidence that a submit was tested. Routine sign-ins/page requests can create access logs.

## Reference route and nested-action inventory

`:id` represents an observed record link. Paths in this table are reference paths, not claims that Harvest implements them.

| Reference path/surface | Observed behavior | Our current equivalent and gap |
|---|---|---|
| `/login` | Staff sign-in | `/login` works; our requested persistent sessions intentionally differ from reference internals |
| `/dashboard` | Oversold lines first, on-hand/allocated/shortfall; buy/pickup/due-order links and best-plan spend | `/` is invoice-led dashboard; allocation hierarchy missing |
| Main menu | Today, Buy, Driver, Sell, Catalogue, Produce, Insight, Admin | Similar grouping, but Driver, Order grid and Backorders are absent |
| `/buying` | Confirmed demand less stock; orders-only, 3/7/14-day cover; extra-item search; vendor base-unit ranking | `/buying-windows` uses named periods and supplier offers; not equivalent planning/desk behavior |
| `/purchase-orders` | Open, received-to-price, priced-to-deliver, closed-delivered, cancelled; desk/date filters | Generic `/purchase-orders` with draft/confirmed/partial/received; pricing/delivery tabs missing |
| `/purchase-orders/summary` | Day picker, desk grouping, printable buyer run sheet | Missing |
| `/purchase-orders/:id` | Packs/base quantities, unknown price vs zero, expected total, pickup, driver, desk phone/email/bay, message-as-sent | `/documents/:id`; desk, dispatch and received-pricing workflow missing |
| PO → Edit quantities | Corrections after sending; warns vendor still has original message | Draft edit only; post-send correction missing |
| PO → dispatch | SMS message, delivery destination and sent timestamp shown | Missing external dispatch lifecycle; do not create pretend success |
| Received PO → Line pricing | Editor for actual agreed price per pack, unpriced count; save updates buy cost immediately | Missing; prices are required/frozen earlier in our current workflow |
| Received PO → Undo receipt | Removes landed stock with compensating movements and returns PO to collection | Missing receipt reversal; generic partial receiving does not cover it |
| `/driver/pick-stock` | Outstanding POs by desk; +/- packs, actual picked quantity, line ticks, Confirm desk | Missing; generic receive dialog is not this workbench |
| `/driver/deliver-orders` | Due and overdue client deliveries, item counts and order refs | Missing |
| `/driver/deliver-orders/:id` | Actual quantity owed/delivered; remove item; extra unplanned items; departure and optional location | Missing; current fulfillment deducts the whole order |
| `/driver/deliver-orders/new` | Client/item/quantity/note, add lines, direct handover with office pricing | Missing |
| `/driver/recent-deliveries` | Last seven days; undo restores stock and returns order to confirmed | Missing; no delivery-run or reversal model |
| `/orders` | Open, delivered-awaiting-payment, closed; delivery/line count/total/margin columns | `/orders` generic status filter; operational views missing |
| `/orders/summary` | Product × client matrix, total, unit, supplier; confirmed open orders; print | `/demand` only aggregates product totals and includes drafts separately; matrix missing |
| `/orders/packing-slips` | Batch A4 slips, new page per client/order, no prices, notes, signoff | Missing; Print document exposes commercial amounts |
| `/orders/backorders` | Outstanding partial deliveries oldest first; resolve/refuse/write-off stops buying demand and billing undelivered stock | Missing |
| `/orders/new` | Client-first, then item/quantity/Enter line capture | `/new/orders` single commercial form; flow differs |
| `/orders/:id` | Per-line price, provenance/date, today's price, agree price for future; timeline; next-state actions | `/documents/:id` frozen lines/basic actions; provenance/reprice/agreement/event timeline missing |
| `/orders/:id/edit` | Edit confirmed lines as well as draft workflow | `/edit/:id` draft-only |
| `/orders/:id/print` | Commercial order confirmation | Generic print partially related; not dedicated document template |
| `/orders/:id/packing-slip` | No-money packing document | Missing |
| `/orders/:id/delivery-slip` | No-money client/driver handover document | Missing |
| Order → Un-confirm | Releases allocation and preserves editable order | Missing state transition |
| Order → Cancel | Reason and explicit permanent cancellation | Cancellation exists; reason field/audited event incomplete |
| Order → Delivery | Date save, driver assignment, address/window, taken-by/intake key | Delivery date exists; other structured fields/actions missing |
| Order → Notes | Separate client note printed on slips and internal staff note excluded from client output | Single `notes` field; separation missing |
| `/clients` | Business records and codes | `/customers` basic contacts; structured parity partial |
| `/clients/:id` | Code, ABN, terms, credit limit, delivery details, contacts and recent orders | `/records/customers/:id`; most business/account fields missing |
| Client → contacts | Add person and contact roles/details | One email/phone only; contacts array missing |
| Client → portal | Separate ordering enabled and hidden-prices controls, code | Implemented; our code is only shown on generation, reference displays existing code |
| Client → agreed prices | Per-item **and unit** agreement | Effective customer pricing exists but lacks unit-level permanent agreements/provenance |
| Client → card on file | Stripe-hosted setup or email setup link | Missing integration; raw card details must never be stored locally |
| `/clients/:id/edit` | Structured business/account/delivery edit | Generic basic contact editor only |
| `/clients/:id/week` | Client-week navigation and delivered/promised activity | Missing |
| `/quotes`, `/quotes/new` | Expire past-date quotes; client, validity, absolute discount, item+unit, custom line price, notes | Quote creation/conversion exists; discount, GST and manual price parity missing |
| `/prices` | Week navigation; delivered lines; quantities/charged range, paid cost, last billed, suggested price, editable sell price, Auto/Manual and reach/agreed-line counts; Bill-week link | `/pricing` is date-bounded rule CRUD, not this weekly workbench |
| `/invoices` | Ageing summary/table, due/overdue figures, separate lifecycle, Bill week and New invoice | Generic invoice list/balances; ageing and bill-week missing |
| `/invoices/weekly` | Unbilled **delivery runs** grouped per client/week, draft creation, no duplicate billing | Missing; single-source invoice model cannot represent this safely |
| `/invoices/new` | Link observed; form not reopened in this pass | Generic standalone invoice exists; exact form parity unverified |
| `/invoices/:id` | Multiple source orders; GST/cost/margin per line, Friday due date, payments | Single `source` in our model; tax/multi-run billing missing |
| `/invoices/:id/print` | Tax invoice and configured identity/bank/terms | Generic print; tax/legal/payment block parity missing |
| Invoice → email | Email document link to client without requiring login | Missing email/public-token document workflow |
| Invoice → payments | Bank/cash/card/cheque/other, received date, reference, note; negative correction retained | Current payment positive-only, cash/credit only; correction/metadata missing |
| Invoice → Stripe | Create/email payment link, automatic paid update | Missing provider/webhook integration |
| Invoice → Void | Withdraws invoice and preserves history | Missing supported issued-invoice void workflow |
| `/products` | Group grades; inline loaded cost/sell price; competitor reference; selling switch; stock allocation | Single flat product list; major partial parity |
| `/products/new`, `/products/:id/edit` | Links observed | Basic generic CRUD exists; reference grade/unit fields not implemented |
| `/products/:id` | Grade-specific SKU, stock/allocated/available, unit table, buy vs loaded cost, margins | `/records/products/:id` lacks grade/unit/cost distinctions |
| Product → grade | Add/remove grade, independent stock and units | Missing product-parent/grade model |
| Product → unit editor | Base factor locked to one; per-unit GST-inclusive pinned or auto price; sellability | Missing editable unit model; imported `referenceCatalogue.options` is not a replacement |
| Product → competitor | Dated source and reference price | Missing |
| `/products/import` | Export editable price sheet; match SKU+unit; preview changes before save | Missing spreadsheet import/preview workflow |
| `/api/export/products`, `/api/export/prices` | Full spreadsheet export links | Current page CSV only; not equivalent |
| `/categories` | Optional categories, numeric order, counts, edit/delete | CRUD exists; order/count/navigation parity incomplete |
| `/suppliers` | Desk count, carried lines, missing SMS warning; export catalogue | Basic supplier list; desk model missing |
| `/suppliers/:id` | Multiple desks with independent contact, SMS/email/bay, notes and carried range | `/records/suppliers/:id` basic contact/offer relations only |
| Supplier desk → people | Named contacts, role, phone/email, call-first; separate from dispatch number | Missing |
| Supplier desk → range | Add/drop lines, edit packs/minimums, effective per-pack price and base-unit comparison | Offer has product/supplier/pack size but no desk or dated price history |
| `/api/export/suppliers` | Export supplier catalogue | Current-page CSV partial only |
| `/inventory` | On hand, allocated, available; shortfall worklist; counted correction | `/inventory` has on hand/reorder; commitment parity missing |
| `/inventory/in-stock` | Physical stock > 0 only, search and same ledger links | Missing dedicated worklist |
| `/inventory/:variantId` | Append-only movement ledger, change/balance-after/note/actor | Product history/movements exist; balance-after/actor/note parity incomplete |
| Inventory → wastage | Spoiled/expired/damaged/quality/internal-use; required justification | Stock loss exists; distinct internal-use accounting incomplete |
| Inventory → Adjust stock | Stocktake correction with required note | Missing general stocktake correction flow |
| `/inventory/freshness` | Perishable stock, urgent first, Friday clearance/internal use | `/freshness` uses batch expiry; not identical policy |
| `/produce` | Explicit coming-soon placeholder | `/produce` matches placeholder; do not invent a missing live harvest workflow |
| `/analytics` | Delivered revenue, unknown full costs, vendor fill/promise accuracy, client value, forecast confidence and transition throughput | `/reports` generic operational report; specialized analytics absent |
| `/reports/daily` | Trading, sent/received buying, short/rejected quantities, cash and price changes | `/daily-report` partial; metrics/event/date basis differs |
| `/reports/weekly` | Promise book vs actual handed over; sent vs received purchases; cash vs issued invoices; daily breakdown | `/weekly-report` partial; delivery-run/tax/timezone basis absent |
| `/settings` → identity | Trading/legal name, ABN/ACN, contacts, structured address, logo, bank block | Four-field organization settings only |
| Settings → pricing/buying | Default and wholesale markup, demand days, quote validity | Missing |
| Settings → market run | Pickup time, default driver, SMS footer, alert recipients | Missing |
| Settings → terms | Configurable quote/invoice terms printed on documents | Missing |
| Settings → timezone | Business calendar affects buying, due Friday and numbering | Ours mostly display preference; reports still UTC |
| Settings → units | Add/edit/retire, fractional permission and usage counts | Hard-coded unit enum; missing |
| `/users` → people | Phone, flexible role, money visibility and last signed-in | Three fixed roles, no money split/last-login/phone |
| Users → roles | Buyer/Driver/Manager/Owner/Packer/Sales permission bags, database-enforced each request | Missing role/permission entities and per-field API redaction |

## Customer ordering inventory

| Reference surface | Confirmed behavior | Harvest status |
|---|---|---|
| `/` and `/login` | Full wholesale landing, code entry, account application and code-change links | `/ordering` reuses public home; `/order` code login. Full landing/route parity missing |
| `/signup` | Business/trade name, ABN/ACN, name/email/phone, requested 6–12-character code, structured address, delivery-day preferences and notes | Our one-page public application omits requested code, structured delivery/day preferences and several identity fields |
| `/change-code` | Current code, new code, repeat new code; 6–12 alphanumeric with both letters/numbers, not business name; lost-code phone fallback | Missing; form inspected without changing credentials |
| `/order` | 116 visible catalogue entries in nine sections; photos, unit options, search and category counts | Imported 116 entries exist; not sufficient to prove unit/pricing parity |
| Start from → Your usual | Advertised in reference help/landing | Local `/usual` exists; populated reference behavior not exercised |
| Start from → Saved orders | Named reusable lists; loading replaces basket; empty overlay observed | Local saved-list API/UI exists; populated reference rename/remove/reorder states unverified |
| Catalogue → quantity | Base/pack options; direct numbers and +/-; weighed fractions | Local conversion metadata exists, but some choices remain disabled because factors were not verified |
| Basket | Editable line quantities, remove, clear, note; hides money for this account | Local basket lacks inline +/- quantity controls; edits require returning to catalogue |
| Place order | Opens date dialog with seven day buttons, suggested day and custom date; then Send order | Local date field in basket → review modal → submit; flow differs |
| Success | Help promises reference number | Final remote submit not exercised; local order creation previously tested, not rerun in this pass |
| `/orders` | Past orders, repeat action advertised; supplied account is empty | Local history mixes orders/invoices in one component; lacks separate URL/deep-link/state parity |
| Help | Six-step modal explaining desktop/phone navigation and ordering | Local short help panel; not equivalent |
| Mobile | Reference help describes menu + fixed bottom basket bar | Local mobile button scrolls to basket; modal/drawer parity remains to verify at a reliable phone viewport |
| Hidden prices | This account receives no visible catalogue/order prices; final amounts on invoice | Server-side local redaction exists; paid/hidden variants need populated acceptance tests |

The ordering page's images finished loading during inspection. Initial text snapshots showed emoji fallbacks; that is not evidence that reference photos are absent. Existing source-only image provenance is in `assets.json` and `catalogue-images.json`.

## Public site inventory

All these public pages were opened in this pass: `/`, `/our-farm`, `/our-team`, `/sustainability`, `/wholesale-supply`, `/delivery-and-faq`, `/contact`, `/wholesale/apply`, `/privacy-policy`, `/cookie-policy`, `/terms-of-sale`, `/returns-and-refunds`, `/shipping-and-delivery`, `/food-safety`.

Our `/market/*` routes and captured content cover their names, but not all structure and interactions:

| Area | Reference | Gap |
|---|---|---|
| Home | Distinct public/trade calls to action, promise and sustainability sections, range, photos, four steps | Our home is reduced; ordering landing incorrectly shares much of it |
| Farm | Values, seasonal story, 13-photo gallery and lightbox | Source image content exists; gallery/lightbox keyboard/caption/next/previous parity not fully verified |
| Team/sustainability/wholesale | Structured sections/cards, links and FAQ | Our generic content-block rendering loses some semantic layout/links |
| Delivery FAQ | Grouped accordion questions and delivery summary | Content exists; interaction/layout parity requires comparison |
| Contact | Name/email/optional phone/topic/message; contact methods/address/photo sidebar | Basic form exists; sidebar/link/layout omissions |
| Trade application | Three steps: business → contact/delivery → review; registered/trading name, ABN, ACN, business type | Our one-page form lacks these fields/stages; later reference steps not completed this pass |
| Newsletter | Footer opt-in, confirmation | Ours stores a submission; email delivery/unsubscribe not implemented |
| Policies | Shared policy navigation and cookie-management link | Flattened content loses some table/link structure; ours correctly says no analytics rather than pretending GA is configured |
| Onboarding connection | Application review/ABN verification/access email advertised | Our submissions review is not account approval/provisioning or ABN verification |

Public policy text mentions delivery minimums, fee thresholds, pickup/windows and Stripe. These are **content claims**, not proof those runtime features exist in the wholesale checkout. Do not implement a retail checkout merely from policy copy: the public site explicitly says its home shop is opening soon.

## Source evidence behind the gaps

- `frontend/src/app/router.jsx`: no Driver/backorders/slip/weekly-billing/price-import/role-editor routes; history is component state, not a customer route.
- `frontend/src/components/layout/navigation.js`: no Driver group or Order grid/Backorders links.
- `frontend/src/features/orders/DemandPage.jsx`: aggregate confirmed/draft quantities, not product-by-client matrix.
- `frontend/src/features/orders/DocumentPage.jsx`: generic print and full fulfillment; no delivery/packing templates, driver assignment or line provenance.
- `backend/src/models/index.js`: one Product record per stock item, single Contact record, one document `source`; no DeliveryRun, SupplierDesk, ProductGrade, Unit, Role/Permission models; Payment only positive cash/credit.
- `backend/src/models/operations.js`: offer unique by product+supplier, not desk; fixed-date PricingRule and no per-unit agreement.
- `backend/src/modules/documents/service.js`: duplicate product lines prohibited, commercial selling prices always resolver-derived, all-or-nothing fulfillment, only draft→confirmed/cancelled and confirmed→fulfilled/cancelled. Reference packing sheet visibly has repeat grade rows, so duplicate-line policy also differs.
- `backend/src/modules/operations/pricing.js`: customer-period rule → general-period rule → product price. No custom-line/agreed/unit provenance ladder.
- `backend/src/middleware/auth.js`: session revocation is checked each request, but write access depends on three fixed role strings; separate money visibility absent.
- `backend/src/modules/customer/public.js`: trade form accepts only basic business/contact/address fields and stores requests, not approvals or external verification.
- `frontend/src/features/customer/CustomerPortalPage.jsx`: imported unit choices, component-state history, basket date field and generic review step; not the exact reference checkout.

## Implementation order and acceptance gates

These are planned fixes, **not completed features**. Preserve separate MERN applications and existing data; use additive schema migration/backfill and isolated tests before hosting.

1. **Catalogue foundation.** Product parent/grade, configurable units/fractions, per-grade stock unit, per-unit conversions/sellability/pinned vs auto pricing, buy vs loaded cost, dated competitor references. Gate: 8 kg carton and loose kg deduct from one stock balance; whole-unit fractions rejected; base factor cannot change; historic prices remain frozen.
2. **Supplier desks and pricing.** Desk contacts/bays/dispatch address, per-desk assortment/packs/minimums/effective prices. Gate: one supplier/two desks yields two POs; cheaper headline pack is not automatically cheapest per base unit; missing vendor price remains unknown.
3. **Commitments and delivery runs.** Allocated/available stock, unconfirm, confirmed-line corrections with events, partial/extra/ad-hoc handovers, backorder resolution, recent reversal. Gate: 10 ordered/6 delivered leaves 4 owed; cancellation/write-off releases exactly the remainder; reverse once restores exactly the delivered quantity; concurrent/retry requests cannot double-post.
4. **Office/driver pages and printouts.** Grid, daily desk summary, pick-stock, due/overdue delivery workbench, packing/delivery slips with client vs internal notes. Gate: driver's response contains no cost/margin without permissions; printed no-money slips never expose commercial totals or staff notes.
5. **Billing and price commitment.** Week/client views, delivery-run invoice allocation, GST-inclusive snapshots, discount/delivery, Friday due date, ageing, payment metadata/corrections and voiding. Gate: split delivery across two weeks bills each actual handover once; undelivered/written-off quantity never billed; a committed price cannot change during weekly repricing; reversal/void does not erase history.
6. **Roles/settings/business calendar.** Persisted permission bags, server enforcement/redaction, business identity/bank/terms/logo, timezone-aware periods and numbering. Gate: Driver/Packer cannot obtain prices/costs through APIs/exports; revoked user fails on next request; last Owner/admin remains protected; DST/week boundaries tested.
7. **Customer/public exact flow.** Separate ordering landing, anonymous signup/code-change, actual phone drawer/basket, date dialog, deep-link history, saved/normal/usual order behavior, multi-step trade application/review/provisioning. Gate: enabled vs disabled code, visible vs hidden prices, fractional vs whole units, repeat/saved orders and idempotent submission all verified against isolated data.
8. **External integrations and insight.** Genuine email/SMS/Stripe adapters/webhooks and delivery/error logs; forecast/vendor reliability/throughput from actual events; spreadsheet preview/import. Gate: sandbox providers only in automated tests; no fake sent/paid labels; webhook/retry signatures and duplicate protection tested; unknown costs/low-confidence forecasts stay unknown.

## Populated historical-state checks

Empty current-week views were followed by the week beginning 3 August 2026, selected from dates on existing reference orders. This is read-only historical inspection, not synthetic records.

- Weekly pricing displayed seven delivered item/unit rows with charged-price ranges, actual paid cost, markup suggestions, Auto/Manual controls and affected-vs-agreed line counts. This confirms the gap is a different pricing workbench, not an absent label on our existing rule editor.
- Bill the week displayed an unbilled client with delivery count, line count and fixed-price indicator, a selection checkbox, per-client Raise draft and batch Raise 1 draft. Neither action was submitted.
- Client week displayed nine orders grouped by actual day, ordered totals, actual short-delivery quantities and both draft/issued invoice links. Ordered value and billed value differ, which our acceptance tests must preserve.
- The received-to-price purchase tab had ten records. A received PO showed 110 packs ordered, 50 received and an unknown price. Its Line pricing editor and Undo receipt control were inspected; no rate was saved and no stock changed.
- After signing out of ordering, `/signup` and `/change-code` forms were inspected. These are separate experiences from the public three-step trade application; they should not be collapsed into one generic form.

## Remaining evidence needed before claiming exact reproduction

- Populated customer history, saved-list edits, success/duplicate submit, disabled-code error and visible-price account on the ordering deployment.
- Received PO pricing save/quality rejection/vendor response mutations, partial deliveries/backorders and reversal on explicitly disposable reference records. The post-receipt pricing form itself is now observed.
- Historical weekly billing/client-week/weekly-pricing populated pages were observed; draft-raise, catalogue repricing and duplicate billing mutations still need isolated acceptance tests.
- Quote saved/detail/discount/conversion states (reference quote list is empty).
- Public trade application steps 2/3 and approval/provisioning workflow; anonymous ordering signup was inspected, but submission/code-change success remains untested.
- Separate role logins, denied UI/API behavior and financial redaction; inspecting Owner controls is not a permission test.
- External email/SMS/Stripe results require sandbox credentials/configuration; inspecting buttons is not integration verification.
- Reliable desktop/phone viewport comparison. A viewport capability attempt did not produce a phone-sized ordering screenshot; no new mobile-pass claim is made.
- Full print/PDF output, keyboard/accessibility behavior, load/concurrency and timezone tests after implementation.

No production-ready or total-clone claim is made. Existing tests were read as historical evidence; this reconnaissance did not rerun them, change application code, deploy, or create business records.
