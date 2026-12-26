# Carswell-OEI Inventory (LWH) - customer app v3

PIN-protected inventory PWA for Carswell-OEI (zero-turn mowers), WMS customer code **CARGR**, at Logistics Warehouse.
Same template as the CFMoto / Nissan apps (`LWH_CFMoto_Inventory`), in Carswell's colors (blue `#0054A5`, navy `#0B2B57`,
red hatched stripe `#FF949D`), set in the `:root` block of `styles.css`. Carswell users only ever see CARGR data. Went live 2026-12-18.

Live at `https://carswell.logisticswarehouse.net` once the DNS record is in (GitHub Pages URL works too; both are allowed
by the backend).

## Tabs
| Tab | What it does |
|---|---|
| Dashboard | Find-anything search, pallets on hand, latest day in / out, last 14 days, top items |
| Inventory | Smart search, click a row for every field and its tag. Excel / PDF download |
| Transactions | Loads and pallets in / out by shipper / consignee, up to 92 days, Excel download |
| Serial History | A mower's whole life: arrived, inbound Bill-To Ref, every move, shipped back to Carswell. Includes mowers that already shipped (kept forever, not just 90 days). Data: `cust_unit_events`, filled hourly by `powershell/Sync-UnitHistory.ps1` (CFMOTO + CARGR) |
| Cycle Counts | Same as the Nissan / Trane / Franklin / CFMoto apps (LWH and admin run them; customers see results). **Scan with camera** keeps the camera open and saves each pallet as it is read |
| 4x6 Tags | One 4x6 label per pallet, Serial Number as the large barcode (falls back to Control #) |
| Warehouse Tools | **Daily Forklift Inspection** first (`tools/forklift.js`): fill out on the device, print one letter page; operator name, lift numbers / fuel / last hour meter remembered on the device only, nothing saved to the database. Then the LWH Warehouse Toolkit's tools minus messaging: calculator, converter, pallet footprint, notepad, trailer cube, date / loan / cost-per-foot / square footage / rack capacity / standards / case-pallet / axle weight / margin / freight class calculators, timer, tip, random picker, password generator, health, distance, translate, plus a **Cube Calculator** (`tools/cube.js`: L x W x H x Qty per line in inches / feet / cm, total cu ft, optional $ per cu ft and round-up, copy / print / CSV). Storage Revenue removed. Source `tools/` (from the Toolkit's `js/utilities.js` + `js/distance.js`). Turned on with `features.tools` |
| Alerts | Banner under the tabs + count on Transactions for mowers received / shipped since that person last looked (checked every 2 min while open). **Alerts** in the header signs a phone up for notifications (Android Chrome; iPhone only from the Home Screen icon). Server: `cust_push_tick` every 5 min -> `lwh-push` (`supabase/sql/cust_push_alerts.sql`). Turned on with `features.alerts` |
| Users | Admins only: add users, change PINs, roles, turn users off |

## Fields
Labels, always-shown columns, the tag layout and tabs live in Supabase `cust_app_customers.v3` for `CARGR`.
Starting labels (change them there once real Carswell receipts are in the WMS; no redeploy needed):

| App label | WMS field |
|---|---|
| Item # / Description / Qty | ItemNm / ItemDesc / Qty |
| Serial Number | Comments (`customer_id`); the column hides itself until serials are entered at receiving |
| Lot # | LotNum (`lot_number`) |
| Date Received / Age | as in every LWH app |
| Bay / Warehouse / Control # / INV Receipt / Bill-To Ref | as in every LWH app |

## Daily email
`gas/Code.gs` is the Google Apps Script that emails the daily inventory + transactions report (HTML summary + Excel
with On Hand, Received, Shipped tabs). It calls the Supabase function `cust_email_report('CARGR', key, date)`.
The key is NOT in this repo: it lives in the script's Script Properties (`CARGR_KEY`). Its hash is in `cust_email_keys`.

## How it fits together
| Piece | Where |
|---|---|
| PWA (this repo) | GitHub Pages, `carswell.logisticswarehouse.net` |
| `customer-app-v3` edge function | Supabase LWH Companion (shared with Nissan / CFMoto). Source: `supabase/functions/customer-app-v3` |
| Inventory / transactions | hourly `RunInventoryPipeline.ps1` (same as every customer) |
| Daily email | Apps Script (`gas/Code.gs`), time trigger |

## Roles
Customer (inventory, transactions, tags, count results), LWH (also runs cycle counts), Admin (also the Users tab).
PINs are exactly 6 digits and unique within the app; there is always at least one admin.

## Transfer requests (3.1)
Carswell picks a ship date on a calendar and the mowers they want back. Picking an item fills in the vendor and description,
and shows on hand, what other open requests already ask for, and mowers per 53' trailer. A trailer bar shows how full the truck is
(e.g. 18 Husqvarna + 12 World Lawn = 85%), with room left and loading notes.
- Flow: Requested -> Logistics Warehouse confirms, or asks for another date -> Carswell accepts it or picks another day -> Confirmed
  -> Part shipped / Shipped, found by itself when the outbound load syncs (closest open request with those items, within a week).
- Carswell can reschedule or change items while it is open, and can cancel.
- LWH side: users with the LWH or Admin role in the app, or anyone with the link in the LWH email (`respond.html?t=...`, no PIN).
- Load sizes (LWH / admin): mowers per trailer, stack high, crate size, loading note; "Figure from size" uses the Load Planner math.
  Seeded: 970797501 = 36 (3 high), WYK60FX921V5S = 34 (3 high, last two stacks 2 high at the door).
- Emails: GAS `transferMail()` every 5 minutes sends what the app queued (`cust_outbox`) to `TRANSFER_TO_CARSWELL` and
  `TRANSFER_TO_LWH`, plus a "Shipped" email for every outbound load (items, serials, carrier / trailer / seal).
- Phone alerts: Alerts > "Transfer requests" (on by default).
- Backend: `supabase/sql/07_transfer_requests.sql`, edge function actions `tr_*`, cron `cust-transfer-tick` (5 min).

## Version
3.1.1 (2026-12-25): Transactions looked empty when the browser filled a saved sign-in name into the search box. Search boxes
  now refuse autofill, the PIN has its own sign-in form, and Transactions has a Clear search button.
3.1.0 (2026-12-25): Transfer requests tab, LWH response page, transfer + shipped emails, transfer phone alerts.
3.0.1 (2026-12-25): 4x6 tag: bay removed; Item # and Vendor get their own scannable Code 128 barcodes (`v3.tag.codes`).
3.0.0 (2026-12-25): Carswell's own design language (`carswell.css` + `carswell.js`): navy sidebar with icon tabs (icon rail on
  tablets, bottom bar on phones), white top bar with page title and live sync dot, rounded cards, pill buttons, two-panel sign-in.
  Vendors (`features.brands`): brand cards on the Dashboard, Top Items moved up under the totals with a Vendor column,
  Vendor column on transactions / loads / mowers / items, Transactions "By vendor" view and vendor chips (click to filter),
  "By Vendor" sheet in Excel exports, vendor in search (`vendor:`). Daily email has a By Vendor table and Vendor columns.
  New Mower Load Planner tool (vans, flatbeds, step deck, box trucks; mixed floor layout, stacking, weight, trucks needed).
  Backend: `cust_item_vendor` map (cron every 15 min), vendor added to `cust_app_transactions`, `cust3_dashboard`, `cust_email_report`.
2.3.0 (2026-12-21): Alerts: in-app "new since you last looked" banner and phone notifications for mowers received / shipped.
2.2.0 (2026-12-21): Daily Forklift Inspection form in Warehouse Tools (device only, one-page print, blank form).
2.1.0 (2026-12-18): Serial History tab (`features.unit_history`); `powershell/Add-Carswell-To-Unit-History.cmd` adds CARGR to the
  hourly unit history sync on the server and backfills.
2.0.0 (2026-12-18): mower look: lawn-stripe header and turf sign-in, slanted Barlow Condensed headings (OFL, vendored),
  spec-plate totals with an original mower graphic, green for inbound / good, safety orange for aging. Wording says
  Mowers instead of Pallets (`v3.terms`), daily email too. (Replaced by the 3.0 look.)
1.3.2 (2026-12-18): dock photos removed (not used for Carswell; `photos.js` dropped, `features.dock_photos` off).
1.3.1 (2026-12-18): Cube Calculator added (Carswell pays freight by cube); Storage Revenue removed.
1.3.0 (2026-12-18): Warehouse Tools tab (Toolkit tools minus messaging); summaries print through #printArea.
1.2.0 (2026-12-18): camera barcode scanning (Android built-in reader, ZXing-C++ WebAssembly on iPhone, same engine as
  Offline Receiving) on Find anything, Inventory, Transactions, History, 4x6 Tags and Cycle Counts. Counts stay open and save
  each pallet as it is read; a label held in view is read once; a scanned bay label switches bays. `assets/js/scanner.js`.
1.1.0 (2026-12-18): Carswell colors (blue, navy, red hatched stripe), new icons; daily email to match.
1.0.0 (2026-12-18): first release, from the CFMoto 3.6.0 template. Bump `CACHE` in `sw.js` on every release.
