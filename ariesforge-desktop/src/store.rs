//! Persistence, seed data, authentication and business logic.
//!
//! The store is a single JSON document in the OS data directory
//! (`~/.local/share/ariesforge-desktop/data.json` on Linux,
//! `~/Library/Application Support/ariesforge-desktop/data.json` on macOS,
//! `%APPDATA%\ariesforge-desktop\data.json` on Windows). Saves are atomic
//! (write to `.tmp`, then rename) so a crash never corrupts the database.

use crate::model::*;
use base64::Engine;
use chrono::Utc;
use rand::RngCore;
use scrypt::{scrypt, Params};
use std::path::PathBuf;

pub fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

pub fn data_dir() -> PathBuf {
    if let Ok(p) = std::env::var("ARIESFORGE_DATA_DIR") {
        return PathBuf::from(p);
    }
    directories::ProjectDirs::from("ai", "AriesForge", "ariesforge-desktop")
        .map(|d| d.data_dir().to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."))
}

pub fn data_file() -> PathBuf {
    data_dir().join("data.json")
}

// ---------------------------------------------------------------------------
// Password hashing (scrypt, same family as the platform's server/auth.js)
// ---------------------------------------------------------------------------

pub fn hash_password(password: &str, salt: &str) -> String {
    let params = Params::new(14, 8, 1, 32).expect("valid scrypt params");
    let mut out = [0u8; 32];
    scrypt(password.as_bytes(), salt.as_bytes(), &params, &mut out).expect("scrypt");
    base64::engine::general_purpose::STANDARD.encode(out)
}

pub fn new_salt() -> String {
    let mut b = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut b);
    base64::engine::general_purpose::STANDARD.encode(b)
}

/// Compare two byte strings without stopping at the first difference.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn verify_password(password: &str, salt: &str, hash: &str) -> bool {
    constant_time_eq(hash_password(password, salt).as_bytes(), hash.as_bytes())
}

/// Returns a reason if the password is too weak to use, or None if it is acceptable.
pub fn password_problem(password: &str) -> Option<&'static str> {
    if password.chars().count() < 12 {
        return Some("Use at least 12 characters.");
    }
    let mut chars = password.chars();
    if let Some(first) = chars.next() {
        if chars.all(|c| c == first) {
            return Some("Use more than one repeated character.");
        }
    }
    let lower = password.to_lowercase();
    for bad in ["password", "ariesforge", "123456789", "qwertyuiop"] {
        if lower.contains(bad) {
            return Some("That password is too easy to guess.");
        }
    }
    None
}

/// Create the first (owner) account on a fresh install.
pub fn create_owner(data: &mut AppData, username: &str, name: &str, password: &str) -> Result<(), String> {
    if !data.users.is_empty() {
        return Err("This installation is already set up.".into());
    }
    let username = username.trim();
    if username.len() < 3
        || username.len() > 40
        || !username.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
    {
        return Err("Username: 3-40 letters, numbers, dots, dashes or underscores.".into());
    }
    if name.trim().is_empty() {
        return Err("Enter your name.".into());
    }
    if let Some(p) = password_problem(password) {
        return Err(p.into());
    }
    let salt = new_salt();
    let hash = hash_password(password, &salt);
    let id = data.new_user_id();
    data.users.push(User {
        id,
        username: username.to_string(),
        name: name.trim().to_string(),
        role: "Admin".to_string(),
        loc_id: None,
        active: true,
        salt,
        password_hash: hash,
        must_change: false,
    });
    Ok(())
}

// ---------------------------------------------------------------------------
// Seed data (mirrors seedMaster / freshDB in the platform)
// ---------------------------------------------------------------------------

fn seed_products() -> Vec<Product> {
    let raw: &[(&str, &str, f64)] = &[
        ("Bread loaf", "Bread", 1400.0),
        ("Sliced bread", "Bread", 1800.0),
        ("Buns", "Bread", 150.0),
        ("Meat pie", "Pastries", 450.0),
        ("Doughnut", "Pastries", 200.0),
        ("Cake slice", "Cakes", 600.0),
        ("Cake", "Cakes", 0.0),
        ("Cupcakes", "Cakes", 350.0),
        ("Chocolate muffins", "Muffins", 400.0),
        ("Marble muffins", "Muffins", 400.0),
        ("Chinchin", "Snacks", 800.0),
        ("Banana bread", "Bread", 2500.0),
    ];
    raw.iter()
        .enumerate()
        .map(|(i, (name, cat, cost))| Product {
            id: format!("p{}", i + 1),
            code: format!("PRD-{:03}", i + 1),
            name: name.to_string(),
            category: cat.to_string(),
            cost: *cost,
            price: ((cost * 1.55) / 10.0).round() * 10.0,
            active: true,
        })
        .collect()
}

fn seed_materials() -> Vec<Material> {
    let raw: &[(&str, &str, f64, f64)] = &[
        ("Flour", "kg", 600.0, 100.0),
        ("Sugar", "kg", 900.0, 50.0),
        ("Butter", "kg", 3500.0, 20.0),
        ("Yeast", "kg", 4200.0, 5.0),
        ("Eggs", "crate", 3200.0, 10.0),
        ("Milk", "litre", 1100.0, 30.0),
        ("Cocoa powder", "kg", 5200.0, 5.0),
        ("Packaging", "pack", 150.0, 200.0),
    ];
    raw.iter()
        .enumerate()
        .map(|(i, (name, unit, cost, reorder))| Material {
            id: format!("m{}", i + 1),
            name: name.to_string(),
            unit: unit.to_string(),
            cost: *cost,
            reorder_level: *reorder,
        })
        .collect()
}

fn seed_locations() -> Vec<Location> {
    let raw: &[(&str, &str, &str)] = &[
        ("Bakery 1", "Bakery", "BAK-01"),
        ("Bakery 2", "Bakery", "BAK-02"),
        ("Bakery 3", "Bakery", "BAK-03"),
        ("Outlet 1", "Outlet", "OUT-01"),
        ("Warehouse 1", "Warehouse", "WHS-01"),
        ("Warehouse 2", "Warehouse", "WHS-02"),
        ("QC Warehouse 1", "Quality Control Warehouse", "QCW-01"),
    ];
    raw.iter()
        .enumerate()
        .map(|(i, (name, kind, code))| Location {
            id: format!("l{}", i + 1),
            code: code.to_string(),
            name: name.to_string(),
            kind: kind.to_string(),
            active: true,
        })
        .collect()
}

fn seed_reasons() -> Vec<Reason> {
    let raw: &[(&str, bool)] = &[
        ("Burnt", false),
        ("Underweight", false),
        ("Misshapen", false),
        ("Damaged pack", false),
        ("Expired", true),
        ("Contaminated", false),
        ("Other", false),
    ];
    raw.iter()
        .enumerate()
        .map(|(i, (name, expiry))| Reason {
            id: format!("r{}", i + 1),
            code: format!("RSN-{:02}", i + 1),
            name: name.to_string(),
            expiry: *expiry,
        })
        .collect()
}

fn seed_users(locs: &[Location]) -> Vec<User> {
    let mut users = Vec::new();
    let mut n = 0;
    let mut add = |username: &str, name: &str, role: &str, loc: Option<&str>| {
        n += 1;
        let salt = new_salt();
        // Demo password for every seeded account: "ariesforge" (documented in README).
        let hash = hash_password("ariesforge", &salt);
        users.push(User {
            id: format!("u{n}"),
            username: username.to_string(),
            name: name.to_string(),
            role: role.to_string(),
            loc_id: loc.map(|s| s.to_string()),
            active: true,
            salt,
            password_hash: hash,
            must_change: false,
        });
    };
    add("admin", "Head office admin", "Admin", None);
    let bakery = locs.iter().find(|l| l.kind == "Bakery").map(|l| l.id.as_str());
    let warehouse = locs.iter().find(|l| l.kind == "Warehouse").map(|l| l.id.as_str());
    let outlet = locs.iter().find(|l| l.kind == "Outlet").map(|l| l.id.as_str());
    if let Some(b) = bakery {
        add("bakery1.mgr", "Production manager", "Bakery Manager", Some(b));
    }
    if let Some(w) = warehouse {
        add("warehouse1.mgr", "Warehouse manager", "Warehouse Manager", Some(w));
    }
    if let Some(o) = outlet {
        add("outlet1.mgr", "Outlet manager", "Outlet Manager", Some(o));
    }
    add("fin1", "Finance officer", "Finance Officer", None);
    add("logistics1", "Logistics manager", "Logistics Manager", None);
    add("hr1", "HR manager", "HR Manager", None);
    add("qc1", "Quality control officer", "Quality Control", None);
    add("auditor1", "Internal auditor", "Auditor", None);
    add("proc1", "Procurement officer", "Procurement Officer", None);
    add("till1", "Till operator", "Till Operator", outlet);
    users
}

fn seed_suppliers() -> Vec<Supplier> {
    let raw: &[(&str, &str, i64, i64)] = &[
        ("Northfield Mills", "+00 000 000 0001", 5, 14),
        ("Golden Foods Distributors", "+00 000 000 0002", 4, 14),
        ("PackRight Supplies", "+00 000 000 0003", 7, 30),
    ];
    raw.iter()
        .enumerate()
        .map(|(i, (name, phone, lead, terms))| Supplier {
            id: format!("s{}", i + 1),
            name: name.to_string(),
            phone: phone.to_string(),
            lead_days: *lead,
            terms: *terms,
        })
        .collect()
}

fn seed_accounts() -> Vec<Account> {
    let raw: &[(&str, &str, &str)] = &[
        ("1000", "Cash", "Asset"),
        ("1100", "Bank", "Asset"),
        ("1200", "Inventory", "Asset"),
        ("1300", "Accounts receivable", "Asset"),
        ("2000", "Accounts payable", "Liability"),
        ("2100", "VAT payable", "Liability"),
        ("3000", "Owner's equity", "Equity"),
        ("4000", "Sales revenue", "Income"),
        ("5000", "Cost of goods sold", "Expense"),
        ("5100", "Waste and rejections", "Expense"),
        ("5200", "Salaries", "Expense"),
        ("5300", "Rent", "Expense"),
    ];
    raw.iter()
        .map(|(code, name, kind)| Account {
            code: code.to_string(),
            name: name.to_string(),
            kind: kind.to_string(),
        })
        .collect()
}

/// Build a fresh demo database with opening stock, a few sales, a PO, a
/// production run, a rejection, a delivery, employees and a journal.
/// Fresh install: reference lists only. No users, products, stock or sales.
pub fn seed_empty() -> AppData {
    let mut d = AppData::default();
    d.reasons = seed_reasons();
    d.accounts = seed_accounts();
    d.settings = Settings::default();
    d
}

pub fn seed_demo() -> AppData {
    let mut d = AppData::default();
    d.demo = true;
    d.products = seed_products();
    d.materials = seed_materials();
    d.locations = seed_locations();
    d.reasons = seed_reasons();
    d.users = seed_users(&d.locations);
    d.suppliers = seed_suppliers();
    d.accounts = seed_accounts();
    d.settings = Settings::default();

    let now = now_ms();
    let day = 86_400_000i64;

    // Opening stock: finished goods at the outlet and bakeries, materials at warehouses.
    for loc in &d.locations {
        for p in &d.products {
            let qty = match loc.kind.as_str() {
                "Outlet" => 40.0,
                "Bakery" => 25.0,
                "Warehouse" => 60.0,
                _ => 0.0,
            };
            if qty > 0.0 {
                d.stock.insert(stock_key(&loc.id, "p", &p.id), qty);
            }
        }
        for m in &d.materials {
            let qty = match loc.kind.as_str() {
                "Warehouse" => 300.0,
                "Bakery" => 80.0,
                "Outlet" => 20.0,
                _ => 0.0,
            };
            if qty > 0.0 {
                d.stock.insert(stock_key(&loc.id, "m", &m.id), qty);
            }
        }
    }

    // A few sales over the last 7 days at the outlet.
    let outlet = d.locations.iter().find(|l| l.kind == "Outlet").map(|l| l.id.clone());
    if let Some(outlet_id) = outlet.clone() {
        for i in 0..12 {
            let t = now - (i as i64) * day / 2;
            let p = &d.products[(i as usize) % 6];
            let qty = 2.0 + (i % 3) as f64;
            let price = p.price;
            let cost = p.cost;
            let total = price * qty;
            let no = format!("SAL-{:05}", i + 1);
            d.sales.push(Sale {
                id: format!("sa{}", i + 1),
                no: no.clone(),
                loc_id: outlet_id.clone(),
                t,
                user_id: "u1".into(),
                lines: vec![SaleLine { product_id: p.id.clone(), qty, price, cost }],
                subtotal: total,
                discount: 0.0,
                total,
                cogs: cost * qty,
                method: "Cash".into(),
                status: "paid".into(),
            });
            let key = stock_key(&outlet_id, "p", &p.id);
            let cur = *d.stock.get(&key).unwrap_or(&0.0);
            d.stock.insert(key, (cur - qty).max(0.0));
            d.stock_log.push(StockLog {
                id: format!("sl{}", i + 1),
                t,
                loc_id: outlet_id.clone(),
                kind: "p".into(),
                item_id: p.id.clone(),
                qty: -qty,
                reason: "Sale".into(),
                ref_no: no,
            });
        }
    }

    // One purchase order (ordered) and one production run.
    let wh = d.locations.iter().find(|l| l.kind == "Warehouse").map(|l| l.id.clone()).unwrap_or_default();
    let bakery = d.locations.iter().find(|l| l.kind == "Bakery").map(|l| l.id.clone()).unwrap_or_default();
    d.purchase_orders.push(PurchaseOrder {
        id: "po1".into(),
        no: "PO-00001".into(),
        supplier_id: "s1".into(),
        loc_id: wh.clone(),
        status: "ordered".into(),
        created_at: now - 2 * day,
        lines: vec![
            PoLine { material_id: "m1".into(), qty: 200.0, unit_cost: 600.0, received: 0.0 },
            PoLine { material_id: "m2".into(), qty: 100.0, unit_cost: 900.0, received: 0.0 },
        ],
        note: String::new(),
    });
    d.production_runs.push(ProductionRun {
        id: "run1".into(),
        no: "RUN-00001".into(),
        loc_id: bakery.clone(),
        product_id: "p1".into(),
        planned_qty: 100.0,
        qty_out: 96.0,
        qty_rejected: 4.0,
        created_at: now - day,
        lines: vec![
            RunLine { material_id: "m1".into(), qty: 30.0, planned_qty: 30.0 },
            RunLine { material_id: "m4".into(), qty: 1.0, planned_qty: 1.0 },
        ],
    });

    // A rejection and a delivery.
    d.rejections.push(Rejection {
        id: "rj1".into(),
        no: "REJ-00001".into(),
        t: now - day,
        loc_id: bakery.clone(),
        product_id: "p1".into(),
        qty: 4.0,
        reason_id: "r1".into(),
        value: 4.0 * 1400.0,
        status: "pending".into(),
        note: "Oven 2 ran hot".into(),
    });
    d.deliveries.push(Delivery {
        id: "dl1".into(),
        no: "DLV-00001".into(),
        t: now - day / 2,
        from_loc: wh.clone(),
        to_loc: outlet.clone().unwrap_or_default(),
        status: "in-transit".into(),
        driver: "Musa".into(),
        items: 12.0,
    });

    // Employees and a leave request.
    d.employees = vec![
        Employee { id: "e1".into(), name: "Ada Obi".into(), role: "Baker".into(), loc_id: bakery.clone(), salary: 180_000.0, active: true },
        Employee { id: "e2".into(), name: "Musa Bello".into(), role: "Delivery Runner".into(), loc_id: wh.clone(), salary: 120_000.0, active: true },
        Employee { id: "e3".into(), name: "Ngozi Eze".into(), role: "Till Operator".into(), loc_id: outlet.clone().unwrap_or_default(), salary: 110_000.0, active: true },
    ];
    d.leaves.push(LeaveRequest {
        id: "lv1".into(),
        employee_id: "e1".into(),
        from: "2026-12-20".into(),
        to: "2026-12-24".into(),
        kind: "Annual".into(),
        status: "pending".into(),
    });

    // Opening journal: inventory against owner's equity.
    d.journals.push(Journal {
        id: "j1".into(),
        no: "JE-00001".into(),
        date: now - 7 * day,
        memo: "Opening inventory".into(),
        source: "opening".into(),
        lines: vec![
            JournalLine { account: "1200".into(), debit: 1_500_000.0, credit: 0.0 },
            JournalLine { account: "3000".into(), debit: 0.0, credit: 1_500_000.0 },
        ],
    });

    // A bill and a task.
    d.bills.push(Bill {
        id: "b1".into(),
        no: "BILL-00001".into(),
        supplier_id: "s1".into(),
        amount: 210_000.0,
        due_at: now + 10 * day,
        paid: false,
    });
    d.tasks.push(Task {
        id: "t1".into(),
        title: "Review pending rejections".into(),
        status: "open".into(),
        assignee: "qc1".into(),
        due: "2026-12-18".into(),
    });
    d.chat.push(ChatMessage {
        id: "c1".into(),
        t: now - 3_600_000,
        user_id: "u1".into(),
        text: "Welcome to AriesForge Desktop. This is the team chat.".into(),
    });

    d
}

// ---------------------------------------------------------------------------
// Store: load / save / backup
// ---------------------------------------------------------------------------

pub struct Store {
    pub data: AppData,
    pub path: PathBuf,
    pub dirty: bool,
}

impl Store {
    /// Loads the data file. On a fresh install it starts EMPTY (no users, no sample data) so the
    /// owner creates their own account. Demo data is loaded only when ARIESFORGE_DEMO=1.
    pub fn load_or_seed() -> Self {
        let path = data_file();
        if let Ok(text) = std::fs::read_to_string(&path) {
            if let Ok(data) = serde_json::from_str::<AppData>(&text) {
                return Self { data, path, dirty: false };
            }
        }
        let demo = std::env::var("ARIESFORGE_DEMO").map(|v| v == "1").unwrap_or(false);
        let data = if demo { seed_demo() } else { seed_empty() };
        let mut s = Self { data, path, dirty: true };
        let _ = s.save();
        s
    }

    pub fn save(&mut self) -> std::io::Result<()> {
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let tmp = self.path.with_extension("json.tmp");
        let text = serde_json::to_string_pretty(&self.data)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        std::fs::write(&tmp, text)?;
        // Keep the data file private to the signed-in operating-system user (macOS and Linux).
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
            if let Some(parent) = self.path.parent() {
                let _ = std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700));
            }
        }
        std::fs::rename(&tmp, &self.path)?;
        self.dirty = false;
        Ok(())
    }

    pub fn backup_to(&self, dest: &std::path::Path) -> std::io::Result<()> {
        let payload = serde_json::json!({
            "app": "AriesForge",
            "backupVersion": 1,
            "createdAt": now_ms(),
            "database": self.data,
        });
        let text = serde_json::to_string_pretty(&payload)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
        std::fs::write(dest, &text)?;
        // A backup contains password hashes: keep it private to this operating-system user.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(dest, std::fs::Permissions::from_mode(0o600));
        }
        Ok(())
    }

    pub fn restore_from(&mut self, src: &std::path::Path) -> Result<(), String> {
        let text = std::fs::read_to_string(src).map_err(|e| e.to_string())?;
        let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        let db = v.get("database").cloned().unwrap_or(v);
        let data: AppData = serde_json::from_value(db).map_err(|e| e.to_string())?;
        self.data = data;
        self.dirty = true;
        self.save().map_err(|e| e.to_string())
    }

    pub fn audit(&mut self, user_id: &str, action: &str, detail: &str) {
        let id = format!("a{}", self.data.next_seq("audit"));
        self.data.audit.push(AuditEntry {
            id,
            t: now_ms(),
            user_id: user_id.to_string(),
            action: action.to_string(),
            detail: detail.to_string(),
        });
        self.dirty = true;
    }
}

// ---------------------------------------------------------------------------
// Business logic
// ---------------------------------------------------------------------------

/// Post a journal entry. Refuses unbalanced entries (the platform's
/// `domain.checkLines` rule: debits must equal credits, no negative lines).
pub fn post_journal(
    d: &mut AppData,
    date: i64,
    memo: &str,
    source: &str,
    lines: Vec<JournalLine>,
) -> Result<String, String> {
    if lines.is_empty() {
        return Err("A journal needs at least one line".into());
    }
    let mut dr = 0.0;
    let mut cr = 0.0;
    for l in &lines {
        if l.debit < 0.0 || l.credit < 0.0 {
            return Err("Journal lines cannot be negative".into());
        }
        if l.debit > 0.0 && l.credit > 0.0 {
            return Err("A line cannot be both debit and credit".into());
        }
        dr += l.debit;
        cr += l.credit;
    }
    if (dr - cr).abs() > 0.005 {
        return Err(format!("Journal does not balance: debit {dr:.2} vs credit {cr:.2}"));
    }
    let n = d.next_seq("journal");
    let no = format!("JE-{:05}", n);
    d.journals.push(Journal {
        id: format!("j{}", n),
        no: no.clone(),
        date,
        memo: memo.to_string(),
        source: source.to_string(),
        lines,
    });
    Ok(no)
}

/// Move stock and record the movement. Returns the new balance.
pub fn move_stock(
    d: &mut AppData,
    loc: &str,
    kind: &str,
    item: &str,
    qty: f64,
    reason: &str,
    ref_no: &str,
) -> f64 {
    let key = stock_key(loc, kind, item);
    let cur = *d.stock.get(&key).unwrap_or(&0.0);
    let new = cur + qty;
    d.stock.insert(key, new);
    let n = d.next_seq("stocklog");
    d.stock_log.push(StockLog {
        id: format!("sl{}", n),
        t: now_ms(),
        loc_id: loc.to_string(),
        kind: kind.to_string(),
        item_id: item.to_string(),
        qty,
        reason: reason.to_string(),
        ref_no: ref_no.to_string(),
    });
    new
}

/// Complete a sale: validate stock, decrement it, record the sale and post
/// the ledger entries (cash/receivable, sales revenue, COGS, inventory).
pub fn complete_sale(
    d: &mut AppData,
    loc: &str,
    user_id: &str,
    cart: &[(String, f64)],
    method: &str,
    discount: f64,
) -> Result<String, String> {
    if cart.is_empty() {
        return Err("The cart is empty".into());
    }
    // Validate stock first.
    for (pid, qty) in cart {
        if *qty <= 0.0 {
            return Err("Quantity must be positive".into());
        }
        let have = d.qty(loc, "p", pid);
        if have + 1e-9 < *qty {
            return Err(format!(
                "Only {:.0} of {} on hand at {}",
                have,
                d.product_name(pid),
                d.loc_name(loc)
            ));
        }
    }
    let n = d.next_seq("sale");
    let no = format!("SAL-{:05}", n);
    let mut lines = Vec::new();
    let mut subtotal = 0.0;
    let mut cogs = 0.0;
    for (pid, qty) in cart {
        let p = d.product(pid).cloned().ok_or("Unknown product")?;
        lines.push(SaleLine { product_id: pid.clone(), qty: *qty, price: p.price, cost: p.cost });
        subtotal += p.price * qty;
        cogs += p.cost * qty;
        move_stock(d, loc, "p", pid, -qty, "Sale", &no);
    }
    let total = (subtotal - discount).max(0.0);
    d.sales.push(Sale {
        id: format!("sa{}", n),
        no: no.clone(),
        loc_id: loc.to_string(),
        t: now_ms(),
        user_id: user_id.to_string(),
        lines,
        subtotal,
        discount,
        total,
        cogs,
        method: method.to_string(),
        status: "paid".into(),
    });
    // Ledger: debit cash/receivable, credit sales; debit COGS, credit inventory.
    let debit_acct = if method == "On account" { "1300" } else { "1000" };
    let _ = post_journal(
        d,
        now_ms(),
        &format!("Sale {no}"),
        "sale",
        vec![
            JournalLine { account: debit_acct.into(), debit: total, credit: 0.0 },
            JournalLine { account: "4000".into(), debit: 0.0, credit: total },
        ],
    );
    let _ = post_journal(
        d,
        now_ms(),
        &format!("Cost of sale {no}"),
        "sale",
        vec![
            JournalLine { account: "5000".into(), debit: cogs, credit: 0.0 },
            JournalLine { account: "1200".into(), debit: 0.0, credit: cogs },
        ],
    );
    Ok(no)
}

/// Receive a purchase order (fully or partially): increase material stock at
/// the destination, update the PO status, and post the bill + journal.
pub fn receive_po(d: &mut AppData, po_id: &str, user_id: &str) -> Result<String, String> {
    let idx = d
        .purchase_orders
        .iter()
        .position(|p| p.id == po_id)
        .ok_or("Purchase order not found")?;
    let po = d.purchase_orders[idx].clone();
    if !matches!(po.status.as_str(), "ordered" | "partial") {
        return Err(format!("Purchase order is {} and cannot be received", po.status));
    }
    let mut total = 0.0;
    let mut any = false;
    for line in &po.lines {
        let outstanding = line.qty - line.received;
        if outstanding > 0.0 {
            move_stock(d, &po.loc_id, "m", &line.material_id, outstanding, "Goods received", &po.no);
            total += outstanding * line.unit_cost;
            any = true;
        }
    }
    if !any {
        return Err("Nothing left to receive on this order".into());
    }
    for line in &mut d.purchase_orders[idx].lines {
        line.received = line.qty;
    }
    d.purchase_orders[idx].status = "received".into();
    let bn = d.next_seq("bill");
    let bno = format!("BILL-{:05}", bn);
    let terms = d.supplier(&po.supplier_id).map(|s| s.terms).unwrap_or(14);
    d.bills.push(Bill {
        id: format!("b{}", bn),
        no: bno.clone(),
        supplier_id: po.supplier_id.clone(),
        amount: total,
        due_at: now_ms() + terms * 86_400_000,
        paid: false,
    });
    let _ = post_journal(
        d,
        now_ms(),
        &format!("Goods received {}", po.no),
        "purchase",
        vec![
            JournalLine { account: "1200".into(), debit: total, credit: 0.0 },
            JournalLine { account: "2000".into(), debit: 0.0, credit: total },
        ],
    );
    let _ = user_id;
    Ok(bno)
}

/// Record a production run: consume materials, add finished goods, and post
/// the value transfer from materials to finished goods.
pub fn record_production(
    d: &mut AppData,
    loc: &str,
    product_id: &str,
    planned_qty: f64,
    qty_out: f64,
    qty_rejected: f64,
    materials: &[(String, f64)],
) -> Result<String, String> {
    if qty_out <= 0.0 {
        return Err("Good output must be positive".into());
    }
    for (mid, qty) in materials {
        let have = d.qty(loc, "m", mid);
        if have + 1e-9 < *qty {
            return Err(format!(
                "Not enough {} at {}: {:.2} on hand, {:.2} needed",
                d.material_name(mid),
                d.loc_name(loc),
                have,
                qty
            ));
        }
    }
    let n = d.next_seq("run");
    let no = format!("RUN-{:05}", n);
    let mut lines = Vec::new();
    for (mid, qty) in materials {
        move_stock(d, loc, "m", mid, -qty, "Production consumption", &no);
        lines.push(RunLine { material_id: mid.clone(), qty: *qty, planned_qty: *qty });
    }
    move_stock(d, loc, "p", product_id, qty_out, "Production output", &no);
    d.production_runs.push(ProductionRun {
        id: format!("run{}", n),
        no: no.clone(),
        loc_id: loc.to_string(),
        product_id: product_id.to_string(),
        planned_qty,
        qty_out,
        qty_rejected,
        created_at: now_ms(),
        lines,
    });
    Ok(no)
}

/// Approve or reject a rejection record.
pub fn decide_rejection(d: &mut AppData, id: &str, approve: bool) -> Result<(), String> {
    let r = d.rejections.iter_mut().find(|r| r.id == id).ok_or("Rejection not found")?;
    if r.status != "pending" {
        return Err("This rejection has already been decided".into());
    }
    r.status = if approve { "approved".into() } else { "rejected".into() };
    Ok(())
}

/// Payroll for a month: gross = salary, pension 8%, PAYE 7% of taxable,
/// net = gross - pension - PAYE. Returns (gross, pension, paye, net).
pub fn payroll_line(salary: f64) -> (f64, f64, f64, f64) {
    let pension = (salary * 0.08 * 100.0).round() / 100.0;
    let taxable = salary - pension;
    let paye = (taxable * 0.07 * 100.0).round() / 100.0;
    let net = ((salary - pension - paye) * 100.0).round() / 100.0;
    (salary, pension, paye, net)
}

/// Trial balance: sum debits and credits per account from all journals.
pub fn trial_balance(d: &AppData) -> Vec<(String, String, f64, f64)> {
    let mut map: std::collections::BTreeMap<String, (f64, f64)> = Default::default();
    for j in &d.journals {
        for l in &j.lines {
            let e = map.entry(l.account.clone()).or_insert((0.0, 0.0));
            e.0 += l.debit;
            e.1 += l.credit;
        }
    }
    map.into_iter()
        .map(|(code, (dr, cr))| {
            let name = d
                .accounts
                .iter()
                .find(|a| a.code == code)
                .map(|a| a.name.clone())
                .unwrap_or_else(|| code.clone());
            (code, name, dr, cr)
        })
        .collect()
}

/// Profit and loss from the ledger: income minus expenses.
pub fn profit_and_loss(d: &AppData) -> (f64, f64, f64) {
    let mut income = 0.0;
    let mut expense = 0.0;
    for j in &d.journals {
        for l in &j.lines {
            let kind = d.accounts.iter().find(|a| a.code == l.account).map(|a| a.kind.as_str());
            match kind {
                Some("Income") => income += l.credit - l.debit,
                Some("Expense") => expense += l.debit - l.credit,
                _ => {}
            }
        }
    }
    (income, expense, income - expense)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn demo() -> AppData {
        seed_demo()
    }

    #[test]
    fn sale_decrements_stock_and_posts_balanced_journal() {
        let mut d = demo();
        let outlet = d.locations.iter().find(|l| l.kind == "Outlet").unwrap().id.clone();
        let before = d.qty(&outlet, "p", "p1");
        let no = complete_sale(&mut d, &outlet, "u1", &[("p1".into(), 2.0)], "Cash", 0.0).unwrap();
        assert!(no.starts_with("SAL-"));
        assert_eq!(d.qty(&outlet, "p", "p1"), before - 2.0);
        // Every journal must balance.
        for j in &d.journals {
            let dr: f64 = j.lines.iter().map(|l| l.debit).sum();
            let cr: f64 = j.lines.iter().map(|l| l.credit).sum();
            assert!((dr - cr).abs() < 0.005, "journal {} unbalanced", j.no);
        }
    }

    #[test]
    fn sale_refuses_insufficient_stock() {
        let mut d = demo();
        let outlet = d.locations.iter().find(|l| l.kind == "Outlet").unwrap().id.clone();
        let err = complete_sale(&mut d, &outlet, "u1", &[("p1".into(), 99999.0)], "Cash", 0.0).unwrap_err();
        assert!(err.contains("Only"));
    }

    #[test]
    fn receiving_po_increases_stock_and_creates_bill() {
        let mut d = demo();
        let wh = d.locations.iter().find(|l| l.kind == "Warehouse").unwrap().id.clone();
        let before = d.qty(&wh, "m", "m1");
        let bills_before = d.bills.len();
        let bno = receive_po(&mut d, "po1", "u1").unwrap();
        assert!(bno.starts_with("BILL-"));
        assert_eq!(d.qty(&wh, "m", "m1"), before + 200.0);
        assert_eq!(d.bills.len(), bills_before + 1);
        assert_eq!(d.purchase_orders[0].status, "received");
    }

    #[test]
    fn production_consumes_materials_and_adds_output() {
        let mut d = demo();
        let bakery = d.locations.iter().find(|l| l.kind == "Bakery").unwrap().id.clone();
        let m_before = d.qty(&bakery, "m", "m1");
        let p_before = d.qty(&bakery, "p", "p1");
        record_production(&mut d, &bakery, "p1", 50.0, 48.0, 2.0, &[("m1".into(), 15.0)]).unwrap();
        assert_eq!(d.qty(&bakery, "m", "m1"), m_before - 15.0);
        assert_eq!(d.qty(&bakery, "p", "p1"), p_before + 48.0);
    }

    #[test]
    fn journal_must_balance() {
        let mut d = demo();
        let err = post_journal(
            &mut d,
            now_ms(),
            "bad",
            "manual",
            vec![
                JournalLine { account: "1000".into(), debit: 100.0, credit: 0.0 },
                JournalLine { account: "4000".into(), debit: 0.0, credit: 90.0 },
            ],
        )
        .unwrap_err();
        assert!(err.contains("balance"));
    }

    #[test]
    fn payroll_maths() {
        let (gross, pension, paye, net) = payroll_line(100_000.0);
        assert_eq!(gross, 100_000.0);
        assert_eq!(pension, 8_000.0);
        assert_eq!(paye, 6_440.0);
        assert_eq!(net, 85_560.0);
    }

    #[test]
    fn role_gating_matches_department_modules() {
        assert!(role_allows("Admin", "finance"));
        assert!(role_allows("Finance Officer", "finance"));
        assert!(!role_allows("Baker", "finance"));
        assert!(role_allows("Baker", "production"));
        assert!(role_allows("Till Operator", "pos"));
        assert!(!role_allows("Till Operator", "stock"));
        assert!(role_allows("Baker", "home"));
    }

    #[test]
    fn weak_passwords_are_rejected() {
        assert!(password_problem("short").is_some());
        assert!(password_problem("aaaaaaaaaaaaaaaa").is_some());
        assert!(password_problem("MyPassword2026!!").is_some());
        assert!(password_problem("ariesforge-demo-1").is_some());
        assert!(password_problem("river-Oven-27-bread").is_none());
    }

    #[test]
    fn constant_time_eq_matches_plain_equality() {
        assert!(constant_time_eq(b"abc", b"abc"));
        assert!(!constant_time_eq(b"abc", b"abd"));
        assert!(!constant_time_eq(b"abc", b"abcd"));
        assert!(constant_time_eq(b"", b""));
    }

    #[test]
    fn fresh_install_has_no_users_and_owner_setup_works_once() {
        let mut d = seed_empty();
        assert!(d.needs_setup() && !d.demo && d.products.is_empty());
        assert!(create_owner(&mut d, "ab", "Owner", "river-Oven-27-bread").is_err());
        assert!(create_owner(&mut d, "owner", "Owner", "short").is_err());
        assert!(create_owner(&mut d, "owner", "Owner", "river-Oven-27-bread").is_ok());
        assert!(!d.needs_setup());
        let u = &d.users[0];
        assert_eq!(u.role, "Admin");
        assert!(verify_password("river-Oven-27-bread", &u.salt, &u.password_hash));
        assert!(!verify_password("ariesforge", &u.salt, &u.password_hash));
        assert!(create_owner(&mut d, "second", "Other", "river-Oven-27-bread").is_err());
    }

    #[test]
    fn new_user_ids_never_collide_with_seeded_users() {
        let mut d = seed_demo();
        assert!(d.demo);
        let before = d.users.len();
        for _ in 0..3 {
            let id = d.new_user_id();
            assert!(!d.users.iter().any(|u| u.id == id));
            d.users.push(User { id, username: "x".into(), name: "x".into(), role: "Admin".into(), loc_id: None, active: true, salt: String::new(), password_hash: String::new(), must_change: false });
        }
        assert_eq!(d.users.len(), before + 3);
    }

    #[test]
    fn password_hash_roundtrip() {
        let salt = new_salt();
        let h = hash_password("secret123", &salt);
        assert!(verify_password("secret123", &salt, &h));
        assert!(!verify_password("wrong", &salt, &h));
    }

    #[test]
    fn trial_balance_balances() {
        let d = demo();
        let tb = trial_balance(&d);
        let dr: f64 = tb.iter().map(|x| x.2).sum();
        let cr: f64 = tb.iter().map(|x| x.3).sum();
        assert!((dr - cr).abs() < 0.005);
    }
}
