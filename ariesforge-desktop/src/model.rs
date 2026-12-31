//! Domain model for AriesForge Desktop.
//!
//! Mirrors the entities of the AriesForge platform (`frontend/js/app-main.js`
//! `freshDB()` and `backend/prisma/schema.prisma`): products, materials,
//! locations, reason codes, users/roles, stock, sales, purchase orders,
//! production runs, bills, journals, rejections, deliveries, employees, leave,
//! chat, tasks and the audit trail.

use serde::{Deserialize, Serialize};

pub const ROLES: &[&str] = &[
    "Admin",
    "Finance Officer",
    "Procurement Officer",
    "Bakery Manager",
    "Outlet Manager",
    "Warehouse Manager",
    "Supervisor",
    "Quality Control",
    "Quality Assurance",
    "Auditor",
    "Logistics Manager",
    "HR Manager",
    "Baker",
    "Till Operator",
    "Delivery Runner",
];

/// Department -> modules a role may open (the platform's `DEPT_MODULES`).
/// `None` means "everything" (Admin).
pub fn dept_modules(role: &str) -> Option<&'static [&'static str]> {
    match role {
        "Admin" => None,
        "Finance Officer" => Some(&["Finance", "Selling", "Supply chain", "Stock", "Quality control", "Maintenance", "People", "HR", "Master data"]),
        "Procurement Officer" => Some(&["Supply chain", "Stock", "Master data"]),
        "Bakery Manager" | "Supervisor" => Some(&["Manufacturing", "Stock", "Quality control", "Maintenance", "People", "HR", "Master data"]),
        "Outlet Manager" => Some(&["Selling", "Stock", "Quality control", "Distribution", "People", "HR", "Master data"]),
        "Warehouse Manager" => Some(&["Stock", "Supply chain", "Quality control", "Distribution", "People", "HR", "Master data"]),
        "Quality Control" | "Quality Assurance" => Some(&["Quality control", "Supply chain", "Stock", "Master data"]),
        "Auditor" => Some(&["Finance", "Stock", "Supply chain", "Quality control", "Master data"]),
        "Logistics Manager" => Some(&["Distribution", "Stock", "Supply chain", "People", "HR"]),
        "HR Manager" => Some(&["HR", "People", "Master data"]),
        "Baker" => Some(&["Manufacturing", "Stock", "Quality control"]),
        "Till Operator" => Some(&["Selling"]),
        "Delivery Runner" => Some(&["Distribution"]),
        _ => Some(&[]),
    }
}

/// A page in the app: (module group, title, page id).
pub struct PageDef {
    pub id: &'static str,
    pub group: &'static str,
    pub title: &'static str,
}

/// Every page the desktop app implements, grouped like the platform sidebar.
pub const PAGES: &[PageDef] = &[
    PageDef { id: "home", group: "AriesForge", title: "Home" },
    PageDef { id: "overview", group: "AriesForge", title: "Action center" },
    PageDef { id: "executive", group: "AriesForge", title: "Executive intelligence" },
    PageDef { id: "chat", group: "Team", title: "Team chat" },
    PageDef { id: "projectboard", group: "Projects", title: "Projects & Tasks" },
    // Quality control
    PageDef { id: "rejections", group: "Quality control", title: "Rejections" },
    PageDef { id: "qaqc", group: "Quality control", title: "QA/QC incidents" },
    PageDef { id: "qintel", group: "Quality control", title: "Quality intelligence" },
    PageDef { id: "rework", group: "Quality control", title: "Rework" },
    PageDef { id: "dashboard", group: "Quality control", title: "Waste dashboard" },
    PageDef { id: "reports", group: "Quality control", title: "Reports" },
    // Stock
    PageDef { id: "stock", group: "Stock", title: "Stock" },
    PageDef { id: "lots", group: "Stock", title: "Batch" },
    PageDef { id: "transfers", group: "Stock", title: "Stock Entry" },
    PageDef { id: "counts", group: "Stock", title: "Stock Reconciliation" },
    PageDef { id: "adjustments", group: "Stock", title: "Stock Entry (Adjustment)" },
    PageDef { id: "reorder", group: "Stock", title: "Reorder Level" },
    PageDef { id: "trace", group: "Stock", title: "Traceability" },
    PageDef { id: "requests", group: "Stock", title: "Material Request" },
    // Manufacturing
    PageDef { id: "production", group: "Manufacturing", title: "Production runs" },
    PageDef { id: "recipes", group: "Manufacturing", title: "Recipes" },
    PageDef { id: "planning", group: "Manufacturing", title: "Manufacturing planning" },
    PageDef { id: "yieldvariance", group: "Manufacturing", title: "Production Yield & Variance" },
    PageDef { id: "consumption", group: "Manufacturing", title: "Materials consumption" },
    // Selling
    PageDef { id: "pos", group: "Selling", title: "Point of Sale" },
    PageDef { id: "sales", group: "Selling", title: "Sales Register" },
    PageDef { id: "orders", group: "Selling", title: "Sales Order" },
    PageDef { id: "pricing", group: "Selling", title: "Price List / Pricing Rule" },
    PageDef { id: "crm", group: "Selling", title: "CRM" },
    // Supply chain
    PageDef { id: "procurement", group: "Supply chain", title: "Procurement" },
    PageDef { id: "grns", group: "Supply chain", title: "Goods received" },
    PageDef { id: "invoices", group: "Supply chain", title: "Supplier invoices" },
    PageDef { id: "returns", group: "Supply chain", title: "Supplier returns" },
    PageDef { id: "supperf", group: "Supply chain", title: "Supplier performance" },
    // Distribution
    PageDef { id: "deliveries", group: "Distribution", title: "Deliveries" },
    PageDef { id: "routes", group: "Distribution", title: "Routes and fleet" },
    PageDef { id: "livefleet", group: "Distribution", title: "Live Fleet" },
    PageDef { id: "fleetcosts", group: "Distribution", title: "Fleet and costs" },
    PageDef { id: "distreports", group: "Distribution", title: "Distribution reports" },
    // People / HR
    PageDef { id: "people", group: "People", title: "Staff" },
    PageDef { id: "roster", group: "People", title: "Roster and attendance" },
    PageDef { id: "payroll", group: "People", title: "Payroll" },
    PageDef { id: "hr", group: "HR", title: "HR overview" },
    PageDef { id: "hremp", group: "HR", title: "Employees" },
    PageDef { id: "hrleave", group: "HR", title: "Leave" },
    PageDef { id: "hrrec", group: "HR", title: "Recruitment" },
    PageDef { id: "hrrev", group: "HR", title: "Performance reviews" },
    PageDef { id: "hrrcd", group: "HR", title: "Records and training" },
    // Finance
    PageDef { id: "finance", group: "Finance", title: "Finance overview" },
    PageDef { id: "payables", group: "Finance", title: "Payables" },
    PageDef { id: "receivables", group: "Finance", title: "Receivables" },
    PageDef { id: "tax", group: "Finance", title: "VAT" },
    PageDef { id: "fx", group: "Finance", title: "Currencies" },
    PageDef { id: "assets", group: "Finance", title: "Fixed assets" },
    PageDef { id: "journals", group: "Finance", title: "Journal entries" },
    PageDef { id: "accounts", group: "Finance", title: "Chart of accounts" },
    PageDef { id: "statements", group: "Finance", title: "Statements" },
    PageDef { id: "glreport", group: "Finance", title: "General ledger" },
    PageDef { id: "cashplan", group: "Finance", title: "Cash plan" },
    PageDef { id: "budget", group: "Finance", title: "Budget vs actual" },
    PageDef { id: "profit", group: "Finance", title: "Profitability" },
    PageDef { id: "waste", group: "Finance", title: "Cost of waste" },
    // Master data
    PageDef { id: "products", group: "Master data", title: "Products" },
    PageDef { id: "materials", group: "Master data", title: "Materials" },
    PageDef { id: "suppliers", group: "Master data", title: "Suppliers" },
    PageDef { id: "locations", group: "Master data", title: "Locations" },
    PageDef { id: "reasons", group: "Master data", title: "Reason codes" },
    // System
    PageDef { id: "users", group: "System", title: "Users" },
    PageDef { id: "deptaccess", group: "System", title: "Department access" },
    PageDef { id: "packages", group: "System", title: "Packages" },
    PageDef { id: "audit", group: "System", title: "Audit trail" },
    PageDef { id: "settings", group: "System", title: "Settings" },
    PageDef { id: "sync", group: "System", title: "Sync" },
];

pub fn page_def(id: &str) -> Option<&'static PageDef> {
    PAGES.iter().find(|p| p.id == id)
}

/// Whether a role may open a page (mirrors `deptAllows` in the platform).
pub fn role_allows(role: &str, page_id: &str) -> bool {
    let Some(p) = page_def(page_id) else { return false };
    if role == "Admin" {
        return true;
    }
    // Shared pages are open to every signed-in user.
    if matches!(p.group, "AriesForge" | "Team" | "Projects") {
        return true;
    }
    if page_id == "settings" || page_id == "sync" {
        return true;
    }
    match dept_modules(role) {
        None => true,
        Some(mods) => mods.contains(&p.group),
    }
}

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Product {
    pub id: String,
    pub code: String,
    pub name: String,
    pub category: String,
    pub cost: f64,
    pub price: f64,
    pub active: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Material {
    pub id: String,
    pub name: String,
    pub unit: String,
    pub cost: f64,
    pub reorder_level: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Location {
    pub id: String,
    pub code: String,
    pub name: String,
    pub kind: String, // Bakery | Outlet | Warehouse | Quality Control Warehouse
    pub active: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Reason {
    pub id: String,
    pub code: String,
    pub name: String,
    pub expiry: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct User {
    pub id: String,
    pub username: String,
    pub name: String,
    pub role: String,
    pub loc_id: Option<String>,
    pub active: bool,
    pub salt: String,
    pub password_hash: String,
    pub must_change: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct StockLog {
    pub id: String,
    pub t: i64,
    pub loc_id: String,
    pub kind: String, // "p" product | "m" material
    pub item_id: String,
    pub qty: f64,
    pub reason: String,
    pub ref_no: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SaleLine {
    pub product_id: String,
    pub qty: f64,
    pub price: f64,
    pub cost: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Sale {
    pub id: String,
    pub no: String,
    pub loc_id: String,
    pub t: i64,
    pub user_id: String,
    pub lines: Vec<SaleLine>,
    pub subtotal: f64,
    pub discount: f64,
    pub total: f64,
    pub cogs: f64,
    pub method: String,
    pub status: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Supplier {
    pub id: String,
    pub name: String,
    pub phone: String,
    pub lead_days: i64,
    pub terms: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PoLine {
    pub material_id: String,
    pub qty: f64,
    pub unit_cost: f64,
    pub received: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PurchaseOrder {
    pub id: String,
    pub no: String,
    pub supplier_id: String,
    pub loc_id: String,
    pub status: String, // pending-verify | pending-approval | ordered | partial | received | rejected | cancelled
    pub created_at: i64,
    pub lines: Vec<PoLine>,
    pub note: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RunLine {
    pub material_id: String,
    pub qty: f64,
    pub planned_qty: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ProductionRun {
    pub id: String,
    pub no: String,
    pub loc_id: String,
    pub product_id: String,
    pub planned_qty: f64,
    pub qty_out: f64,
    pub qty_rejected: f64,
    pub created_at: i64,
    pub lines: Vec<RunLine>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Bill {
    pub id: String,
    pub no: String,
    pub supplier_id: String,
    pub amount: f64,
    pub due_at: i64,
    pub paid: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct JournalLine {
    pub account: String,
    pub debit: f64,
    pub credit: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Journal {
    pub id: String,
    pub no: String,
    pub date: i64,
    pub memo: String,
    pub source: String,
    pub lines: Vec<JournalLine>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Account {
    pub code: String,
    pub name: String,
    pub kind: String, // Asset | Liability | Equity | Income | Expense
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Rejection {
    pub id: String,
    pub no: String,
    pub t: i64,
    pub loc_id: String,
    pub product_id: String,
    pub qty: f64,
    pub reason_id: String,
    pub value: f64,
    pub status: String, // pending | approved | rejected
    pub note: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Delivery {
    pub id: String,
    pub no: String,
    pub t: i64,
    pub from_loc: String,
    pub to_loc: String,
    pub status: String, // scheduled | in-transit | delivered
    pub driver: String,
    pub items: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Employee {
    pub id: String,
    pub name: String,
    pub role: String,
    pub loc_id: String,
    pub salary: f64,
    pub active: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LeaveRequest {
    pub id: String,
    pub employee_id: String,
    pub from: String,
    pub to: String,
    pub kind: String,
    pub status: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChatMessage {
    pub id: String,
    pub t: i64,
    pub user_id: String,
    pub text: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Task {
    pub id: String,
    pub title: String,
    pub status: String, // open | done
    pub assignee: String,
    pub due: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AuditEntry {
    pub id: String,
    pub t: i64,
    pub user_id: String,
    pub action: String,
    pub detail: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Settings {
    pub company: String,
    pub currency: String,
    pub vat_rate: f64,
    pub theme: String, // light | dark
    pub api_base: String,
    pub api_token: String,
    pub edition: String, // lite | standard | full
    /// Counters do not see system quantities; counts wait for server approval.
    #[serde(default)]
    pub blind_counts: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            company: "AriesForge Bakery".into(),
            // No currency until the company chooses one in Settings, so the demo amounts are not tied to any country.
            currency: String::new(),
            vat_rate: 7.5,
            theme: "light".into(),
            api_base: String::new(),
            api_token: String::new(),
            edition: "full".into(),
            blind_counts: false,
        }
    }
}

/// The whole local database, serialised as one JSON document.
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct AppData {
    pub products: Vec<Product>,
    pub materials: Vec<Material>,
    pub locations: Vec<Location>,
    pub reasons: Vec<Reason>,
    pub users: Vec<User>,
    /// key = `loc|kind|item` -> quantity on hand
    pub stock: std::collections::BTreeMap<String, f64>,
    pub stock_log: Vec<StockLog>,
    pub sales: Vec<Sale>,
    pub suppliers: Vec<Supplier>,
    pub purchase_orders: Vec<PurchaseOrder>,
    pub production_runs: Vec<ProductionRun>,
    pub bills: Vec<Bill>,
    pub journals: Vec<Journal>,
    pub accounts: Vec<Account>,
    pub rejections: Vec<Rejection>,
    pub deliveries: Vec<Delivery>,
    pub employees: Vec<Employee>,
    pub leaves: Vec<LeaveRequest>,
    pub chat: Vec<ChatMessage>,
    pub tasks: Vec<Task>,
    pub audit: Vec<AuditEntry>,
    pub settings: Settings,
    pub seq: std::collections::BTreeMap<String, u64>,
    /// True only for the built-in demo data set (shows demo hints on the sign-in screen).
    #[serde(default)]
    pub demo: bool,
    /// Changes waiting to be sent to the server, and this device's sync identity.
    #[serde(default)]
    pub sync: SyncState,
}

/// One change waiting in the outbox (see `sync.rs`).
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct OutboxEntry {
    pub device_seq: u64,
    pub entity_type: String,
    pub entity_id: String,
    pub op: String,
    pub payload: serde_json::Value,
    pub client_time: String,
}

/// Sync identity and queue. Holds no password and no token.
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub struct SyncState {
    pub device_id: String,
    pub next_seq: u64,
    pub outbox: Vec<OutboxEntry>,
    pub server_url: String,
    pub tenant_slug: String,
    pub email: String,
    /// When the last successful sync finished (local time text), empty if never.
    pub last_sync: String,
    /// The person's own counts and what the server decided (refreshed by each sync).
    #[serde(default)]
    pub my_counts: Vec<MyCount>,
    /// Blind counts waiting for the server's decision. Stock changes here only if it is approved.
    #[serde(default)]
    pub blind_pending: Vec<BlindCount>,
}

/// A blind count that has been sent but not decided yet.
#[derive(Clone, Debug, Serialize, Deserialize, Default, PartialEq)]
pub struct BlindCount {
    pub reference: String,
    pub kind: String,
    pub item_id: String,
    pub location_id: String,
    /// What this computer held when the count was taken.
    pub system: f64,
    pub counted: f64,
}

/// One of the person's counts as the server reports it.
#[derive(Clone, Debug, Serialize, Deserialize, Default, PartialEq)]
pub struct MyCount {
    pub server_seq: u64,
    pub reference: String,
    pub item_code: String,
    pub location_code: String,
    pub counted: Option<f64>,
    /// WAITING | APPROVED | REJECTED | RECOUNT
    pub status: String,
    pub note: String,
}

pub fn stock_key(loc: &str, kind: &str, item: &str) -> String {
    format!("{loc}|{kind}|{item}")
}

impl AppData {
    /// A fresh install has no users yet: the first screen creates the owner account.
    pub fn needs_setup(&self) -> bool {
        self.users.is_empty()
    }

    /// Next free user id (never reuses an existing id).
    pub fn new_user_id(&mut self) -> String {
        loop {
            let n = self.next_seq("user");
            let id = format!("u{n}");
            if !self.users.iter().any(|u| u.id == id) {
                return id;
            }
        }
    }

    pub fn next_seq(&mut self, name: &str) -> u64 {
        let e = self.seq.entry(name.to_string()).or_insert(0);
        *e += 1;
        *e
    }

    pub fn product(&self, id: &str) -> Option<&Product> {
        self.products.iter().find(|p| p.id == id)
    }
    pub fn material(&self, id: &str) -> Option<&Material> {
        self.materials.iter().find(|m| m.id == id)
    }
    pub fn location(&self, id: &str) -> Option<&Location> {
        self.locations.iter().find(|l| l.id == id)
    }
    pub fn user(&self, id: &str) -> Option<&User> {
        self.users.iter().find(|u| u.id == id)
    }
    pub fn supplier(&self, id: &str) -> Option<&Supplier> {
        self.suppliers.iter().find(|s| s.id == id)
    }
    pub fn reason(&self, id: &str) -> Option<&Reason> {
        self.reasons.iter().find(|r| r.id == id)
    }
    pub fn loc_name(&self, id: &str) -> String {
        self.location(id).map(|l| l.name.clone()).unwrap_or_else(|| id.to_string())
    }
    pub fn product_name(&self, id: &str) -> String {
        self.product(id).map(|p| p.name.clone()).unwrap_or_else(|| id.to_string())
    }
    pub fn material_name(&self, id: &str) -> String {
        self.material(id).map(|m| m.name.clone()).unwrap_or_else(|| id.to_string())
    }
    pub fn qty(&self, loc: &str, kind: &str, item: &str) -> f64 {
        *self.stock.get(&stock_key(loc, kind, item)).unwrap_or(&0.0)
    }
}
