# Importing a company from the old web app (stages 1 to 3: master data, recipes, opening stock, open bills, opening journal)

The old web app keeps one JSON document per company. This tool reads it and creates the same master data in the backend, through the backend's own API, so every rule (numbering, audit, row security) applies exactly as it would for a person typing it in.

**What comes over:** locations, materials, products (with sizes), suppliers, customers, staff, recipes and opening stock.
**Still to come:** opening balances (what customers and suppliers owe, cash and bank), the chart of accounts, open documents, number series set after import.
**What does not come over, on purpose:** past history (old sales, journals, stock movements). Replaying years of history through today's rules would be refused for closed periods and would count the ledger twice. Keep the old JSON file as a read-only archive. Opening balances carry the position forward.

## Running it

1. Make a dry run first. It reads the file and lists what it would do, and needs no network or password:
   `node scripts/legacy-import/run.cjs --db old/db.json --dry-run --country ZA --currency ZAR --hourly-hours 173`
2. Sign in as an owner or admin of the new company in the backend, then run it for real. The password goes in the environment, never on the command line:
   `AF_IMPORT_PASSWORD=... node scripts/legacy-import/run.cjs --db old/db.json --api https://erp.example.com --email owner@example.com --tenant my-company --country ZA --currency ZAR --hourly-hours 173 --state import-state.json`
3. Read the report at the end. Rows that failed are listed with the reason; rows skipped on purpose are listed with the reason; warnings say what was adjusted (for example a start date in the future was replaced with today).

Options: `--opening-date YYYY-MM-DD` (date of the opening stock; default today), `--country` and `--currency` (needed for staff), `--hourly-hours` (hours in a month, to turn an hourly rate into the monthly pay the backend stores; hourly staff are skipped without it), `--state` (a file that remembers what was imported).

## Safe to repeat

- What was imported is remembered in the state file (private, mode 600).
- If the state file is lost, anything already in the backend is matched by its code (locations, items, staff) or its name (suppliers, customers) instead of being created again.
- A stock position whose lots were only partly entered (a later lot refused) is reported as failed with how many went in; check that position in the backend before running again, because it will now count as having stock.
- A refused row is reported and the run carries on. The exit code is 1 if anything failed, 2 if it could not start.

## How things are mapped

| Old app | Backend | Notes |
| --- | --- | --- |
| Location | Warehouse | Bakery, Outlet, Warehouse and Quality Control Warehouse keep their type; anything else becomes OTHER (with a warning). Only one central warehouse. Inactive locations are marked inactive after creation. |
| Material | Item, kind MATERIAL | Items with a shelf life are set to track lots (the old app used lots for materials). |
| Product | Item, kind PRODUCT | Cost, price, minimum level, category, sizes (a repeated or blank size name is left out with a warning). |
| Supplier | Supplier | The backend issues the supplier code; suppliers are matched by name. Payment terms outside 0 to 365 days are left out. |
| Customer | Customer | An invalid email is left out with a warning. |
| Recipe | Recipe (base recipe of a product) | Only if the product and every material were imported and active (the backend allows only active materials in a recipe), so a cost is never wrong. A line with no quantity is left out with a warning. A second recipe for the same product is skipped. Matched by product if one already exists. Needs an owner, admin or accountant sign-in. |
| Stock | Opening stock movement | One movement per position, dated the opening date, at the item's cost. Lot-tracked materials are split over their old lots, newest expiry first (the old app used earliest-expiry first, so what remains is the latest), with supplier lot and expiry carried over; a lot already expired at the opening date, or stock with no lot record, gets the shelf life from the opening date (with a warning). Negative stock is skipped and must be counted and corrected first. Entered only where the backend has no stock for that item, location and size, so running twice never doubles stock. |
| Unpaid supplier bill | Supplier bill (not approved) | Only bills with status unpaid and a supplier that came over. The old amount is the bill's subtotal, in the whole currency units the old app shows. Bills are matched by supplier and invoice number. They are left unapproved: the backend requires a second person to approve each one, and approving books what is owed. |
| Opening balances journal | One posted journal, reference "Opening balances (legacy import)" | The old "Opening balances" entries netted per account, dated the opening date, in the base currency. Inventory is entered at the opening stock value instead of the old amount; accounts payable and goods received not invoiced are left out because the open bills carry what is owed. The goods side of the bills is credited to goods received not invoiced (approving a bill debits it), and any difference goes to owner's equity, so the books show assets less what is owed. |
| Staff | Employee | Monthly pay is copied. Start dates in the future become today. The first branch the API returns as head office is used. |

## Stage 3 details

- Accounts are matched to the backend by role (cash, bank, receivables, tax and retained earnings), because the old numbering means something else in the standard chart (1100 is receivables in the old app, card payments in the backend). The standard chart is added first if a role has no account. Any other old account is found by name, or added under its old code with an L in front (L1500) so it can never clash.
- The journal is made only when every stock position and bill succeeded; fix the failures and run again. If it was made but could not be posted (a closed period, say), the next run posts the same journal and never makes a second.
- Customer balances are not imported: the old file has none, and the backend builds them from sales on account. An old receivables balance is copied as one amount and a warning says so.
- Not yet: number series, open purchase orders and other documents.

## Safety

- The password is read from `AF_IMPORT_PASSWORD` only, is never printed or saved, and is refused over plain http to anything but localhost.
- The importer uses only Node's built-in features: no dependencies.
- Run it against a trial company first. Rows it creates are audited like any other.

## Checks

`backend/test/legacy-import.test.cjs` covers the planner (including the bundled demo company), the runner against a stand-in API (order, repeat runs, lost state file, refused rows, dry run, bad password, plain http) and the command line. The end-to-end step "legacy import" runs the importer twice against the real API in CI.
