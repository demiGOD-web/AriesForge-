# AriesForge Desktop

A native desktop application for the **AriesForge** bakery ERP platform, written in **Rust**.
It runs on **macOS (MacBook, Apple Silicon and Intel)**, **Linux** and **Windows** from one codebase,
and stores all data locally — no server or internet connection is required.

The app covers the platform's functionality from the attached project (`AriesForge-main`):
the same modules, roles, department-to-module access rules, data model and business rules
(stock movements, POS sales, purchase-order receipt, production runs, rejections, journals,
payroll, deliveries, HR, master data and system administration).

---

## 1. Quick start

```bash
# 1. Install Rust (once)
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh

# 2. Run the app (debug)
cd ariesforge-desktop
cargo run

# 3. Or build an optimised release binary
cargo build --release
./target/release/ariesforge-desktop
```

On first launch the app creates a local database seeded with demo data
(products, materials, locations, users, stock, sales, a purchase order, a production run,
a rejection, a delivery, employees and a journal).

### First launch

A fresh install starts **empty**: no users, no products, no stock. The first screen asks the owner to
create their own account (name, username, password of at least 12 characters). There are no default
passwords. The password cannot be recovered, so keep it safe. After five wrong sign-in attempts in a row
the sign-in is paused for 30 seconds.

### Demo mode (for trying the app only)

```bash
ARIESFORGE_DEMO=1 cargo run
```

This loads sample data and demo accounts (`admin`, `bakery1.mgr`, `warehouse1.mgr`, `outlet1.mgr`, `fin1`,
`proc1`, `qc1`, `logistics1`, `hr1`, `auditor1`, `till1`), all with the password **`ariesforge`**. Use a
separate data folder (`ARIESFORGE_DATA_DIR`) so demo data never mixes with real data. The demo hints and
`ARIESFORGE_AUTOLOGIN` work only on this demo data set; they are ignored on a real install.

Roles and what each sees:

| Role | Sees |
|---|---|
| Admin | everything |
| Bakery Manager | Manufacturing, Stock, Quality control, People, HR, Master data |
| Warehouse Manager | Stock, Supply chain, Quality control, Distribution, People, HR, Master data |
| Outlet Manager | Selling, Stock, Quality control, Distribution, People, HR, Master data |
| Finance Officer | Finance, Selling, Supply chain, Stock, Quality control, People, HR, Master data |
| Procurement Officer | Supply chain, Stock, Master data |
| Quality Control | Quality control, Supply chain, Stock, Master data |
| Logistics Manager | Distribution, Stock, Supply chain, People, HR |
| HR Manager | HR, People, Master data |
| Auditor | Finance, Stock, Supply chain, Quality control, Master data |
| Till Operator | Selling (Point of Sale) |

### Data safety

The data file and backups are readable only by your operating-system user on macOS and Linux (mode 600).
The data is **not encrypted inside the file**, so turn on disk encryption (FileVault, BitLocker or LUKS) on
any device that holds real business data.

The sidebar is filtered by role using the platform's `DEPT_MODULES` map
(`src/model.rs::dept_modules` / `role_allows`).

---

## 2. Building for macOS (MacBook)

### Option A — run from source

```bash
# Apple Silicon (M1/M2/M3/M4)
rustup target add aarch64-apple-darwin
cargo build --release --target aarch64-apple-darwin
./target/aarch64-apple-darwin/release/ariesforge-desktop

# Intel Mac
rustup target add x86_64-apple-darwin
cargo build --release --target x86_64-apple-darwin
./target/x86_64-apple-darwin/release/ariesforge-desktop
```

### Option B — build a real `.app` bundle

The bundle metadata is already in `Cargo.toml` (`[package.metadata.bundle]`).

```bash
cargo install cargo-bundle
cargo bundle --release
open "target/release/bundle/osx/AriesForge Desktop.app"
```

To ship a universal binary:

```bash
rustup target add aarch64-apple-darwin x86_64-apple-darwin
cargo build --release --target aarch64-apple-darwin
cargo build --release --target x86_64-apple-darwin
lipo -create \
  target/aarch64-apple-darwin/release/ariesforge-desktop \
  target/x86_64-apple-darwin/release/ariesforge-desktop \
  -output ariesforge-desktop-universal
```

### Option C — CI builds all platforms

`.github/workflows/release.yml` builds macOS (arm64 + x64 `.app` zip), Linux and Windows
artifacts on every `v*` tag or manual dispatch. Push a tag to get downloadable builds:

```bash
git tag v1.0.0 && git push origin v1.0.0
```

> Note: macOS binaries are produced by that workflow (or by the commands above on a Mac).
> This repository was developed and tested on Linux; the macOS bundle config and CI are included
> but the `.app` itself was not built in this environment.

### Linux build dependencies

```bash
sudo apt-get install -y build-essential pkg-config libssl-dev libgtk-3-dev \
  libxcb-render0-dev libxcb-shape0-dev libxcb-xfixes0-dev libxkbcommon-dev libgl1-mesa-dev
```

Windows needs only the MSVC build tools (no extra system libraries).

---

## 3. Where data is stored

A single JSON database, written atomically (temp file + rename):

| OS | Path |
|---|---|
| macOS | `~/Library/Application Support/ai.ariesforge.ariesforge-desktop/data.json` |
| Linux | `~/.local/share/ariesforge-desktop/data.json` |
| Windows | `%APPDATA%\ariesforge-desktop\data.json` |

Override with `ARIESFORGE_DATA_DIR=/some/dir`.
Backup and restore are in **Settings → Data** (writes/reads `backup.json` in the data folder).
CSV exports go to `<data dir>/exports/`.

Optional demo auto-login (demo data only): `ARIESFORGE_DEMO=1 ARIESFORGE_AUTOLOGIN=admin cargo run`.

---

## 4. Feature map (platform → desktop)

| Platform module | Desktop pages |
|---|---|
| Home / dashboards | Home (role-aware KPIs, 7-day sales chart, needs-attention, quick actions) |
| Action center | Action center (PO approvals, rejections, leave, overdue bills) |
| Executive intelligence | Executive intelligence (revenue, margin, profit, waste, receivables/payables, charts) |
| Team chat | Team chat |
| Projects & Tasks | Projects & Tasks |
| **Quality control** | Rejections, QA/QC incidents, Quality intelligence, Rework, Waste dashboard, Reports |
| **Stock** | Stock, Batch, Stock Entry (transfer), Stock Reconciliation, Stock Entry (adjustment), Reorder Level, Traceability, Material Request |
| **Manufacturing** | Production runs, Recipes, Manufacturing planning, Production Yield & Variance, Materials consumption |
| **Selling** | Point of Sale, Sales Register, Sales Order, Price List / Pricing Rule, CRM |
| **Supply chain** | Procurement (PO + approval + receive), Goods received, Supplier invoices, Supplier returns, Supplier performance |
| **Distribution** | Deliveries, Routes and fleet, Live Fleet, Fleet and costs, Distribution reports |
| **People / HR** | Staff, Roster and attendance, Payroll, HR overview, Employees, Leave, Recruitment, Performance reviews, Records and training |
| **Finance** | Finance overview, Payables, Receivables, VAT, Currencies, Fixed assets, Journal entries, Chart of accounts, Statements, General ledger, Cash plan, Budget vs actual, Profitability, Cost of waste |
| **Master data** | Products, Materials, Suppliers, Locations, Reason codes |
| **System** | Users, Department access, Packages, Audit trail, Settings |

### Business rules implemented (and unit-tested)

- **POS sale** — validates stock, decrements finished goods, records the receipt, posts a balanced
  sales journal and a COGS/inventory journal.
- **Purchase order** — create → approve → receive; receiving increases material stock, creates a
  supplier bill and posts inventory/AP.
- **Production run** — consumes materials (with stock check), adds finished goods, records yield.
- **Rejections** — record, approve/reject, rework back to stock, waste value.
- **Journals** — refuse unbalanced or negative entries; trial balance always balances.
- **Payroll** — pension 8%, PAYE 7% of taxable pay, net pay.
- **RBAC** — role → module gating mirrors the platform's `DEPT_MODULES`.
- **Passwords** — scrypt hashing with per-user salt (same family as the platform's server auth).

---

## 5. Project layout

```
ariesforge-desktop/
├── Cargo.toml                 # dependencies + macOS bundle metadata
├── src/
│   ├── main.rs                # eframe entry point, window config
│   ├── model.rs               # domain structs, PAGES, DEPT_MODULES, role gating
│   ├── store.rs               # JSON persistence, seed data, auth, business logic, tests
│   └── ui/
│       ├── mod.rs             # app shell: login, sidebar, top bar, theme, widgets
│       └── pages/
│           ├── mod.rs         # dispatch, search, home, action center, executive, chat, tasks
│           ├── ops.rs         # stock, manufacturing, selling, supply chain, quality, distribution
│           └── fin.rs         # finance, HR, master data, system
├── assets/icon.png            # app icon
└── .github/workflows/release.yml
```

## 6. Tests

```bash
cargo test
```

9 unit tests cover: sale stock decrement + balanced journals, insufficient-stock refusal,
PO receipt + bill, production consumption/output, journal balance rule, payroll maths,
role gating, password hashing, trial balance.

## 7. Tech stack

- **Rust** (edition 2021) — single native binary, no runtime
- **eframe / egui 0.29** — immediate-mode GPU-accelerated GUI (glow backend)
- **serde / serde_json** — local JSON database
- **scrypt + rand + base64** — password hashing
- **chrono / uuid / directories** — time, ids, OS data paths

## Sync with the AriesForge server (stock counts)

Stock counts are saved on this computer first and also placed in a local outbox. Open **System → Sync**, enter the server address (`https://…`), your company code, email and password, and press **Sync now**. The password is used for that one sync and is never saved; tokens are kept in memory only and revoked at the end. Plain `http://` is refused except for a server on this computer. The server stores and relays the counts (`POST /api/sync/push`); it does not change stock levels itself yet. Nothing is lost if you are offline: entries stay queued and are retried, and a repeated send is ignored by the server.

Dependency added for this: [`ureq`](https://crates.io/crates/ureq) 3 (small blocking HTTP client, rustls TLS, MIT/Apache-2.0, no async runtime).

After a sync, counts wait on the server for a manager to approve them (they are matched by product code and location code, so keep those codes the same as in the server). Approved counts become a stock adjustment on the server; rejected ones change nothing.

### Blind counting

An Admin can switch on **Settings → Blind counting**. People in any other role then see a count list with no system quantities. Pressing **Record** only saves the count (reference `CNT-…`) and queues it for sync; it does not change stock on this computer and does not show any difference. Stock changes on this computer only after the server approves the count: the next Sync reads the decision and, if approved, applies the same difference you counted (counted minus what this computer held at the time). Rejected or sent-back counts change nothing. Sync must be set up for the count to reach a reviewer. This hides numbers on the count screen only; other screens such as inventory still show stock, so use the server's job and place permissions as the real access control.

An **Auditor** always counts blind, whatever the setting. Their count is a spot check: the server never posts it to stock. It is compared with what the server held and with the latest regular count, and shown on the web page under Spot checks. The server decides this from the person's job, not from anything the app sends.

### My counts

Each sync also asks the server what became of **your own** recent counts (up to 50). **System → Sync → My counts** lists them as Waiting for review, Approved, Rejected or Count again, with the reviewer's note. Counts sent back for recount also show as an orange line at the top of Stock Reconciliation until you count that item again. This list never shows system quantities. If the server cannot be asked, the last list is kept.

## Look and feel

Colours and corner sizes come from `ariesforge-theme.json` at the root of the repository, the same list the web app keeps as CSS variables. The file is compiled into the program (`src/ui/theme.rs`). To change a colour, edit the JSON and `frontend/styles/app.css`; the web test `server/theme-tokens.test.js` fails if the two disagree. Screens should ask `theme::ok()`, `theme::danger()` and so on, not write colour numbers.
