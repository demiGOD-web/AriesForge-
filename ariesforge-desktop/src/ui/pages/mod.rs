//! Page renderers. `render` dispatches on the current page id.

pub mod fin;
pub mod ops;
pub mod syncpage;

use crate::model::*;
use crate::store::{self, now_ms};
use crate::ui::{badge, bar_chart, kpi, section, status_color, App};
use eframe::egui;
use egui::RichText;

pub fn render(app: &mut App, ui: &mut egui::Ui) {
    // Global search results take over the page when the search box has text.
    if !app.search.trim().is_empty() {
        search_results(app, ui);
        return;
    }
    match app.page.as_str() {
        "home" => home(app, ui),
        "overview" => overview(app, ui),
        "executive" => executive(app, ui),
        "chat" => chat(app, ui),
        "projectboard" => projectboard(app, ui),
        "rejections" => ops::rejections(app, ui),
        "qaqc" => ops::qaqc(app, ui),
        "qintel" => ops::qintel(app, ui),
        "rework" => ops::rework(app, ui),
        "dashboard" => ops::waste_dashboard(app, ui),
        "reports" => ops::reports(app, ui),
        "stock" => ops::stock(app, ui),
        "lots" => ops::lots(app, ui),
        "transfers" => ops::transfers(app, ui),
        "counts" => ops::counts(app, ui),
        "adjustments" => ops::adjustments(app, ui),
        "reorder" => ops::reorder(app, ui),
        "trace" => ops::trace(app, ui),
        "requests" => ops::requests(app, ui),
        "production" => ops::production(app, ui),
        "recipes" => ops::recipes(app, ui),
        "planning" => ops::planning(app, ui),
        "yieldvariance" => ops::yield_variance(app, ui),
        "consumption" => ops::consumption(app, ui),
        "pos" => ops::pos(app, ui),
        "sales" => ops::sales(app, ui),
        "orders" => ops::sales_orders(app, ui),
        "pricing" => ops::pricing(app, ui),
        "crm" => ops::crm(app, ui),
        "procurement" => ops::procurement(app, ui),
        "grns" => ops::grns(app, ui),
        "invoices" => ops::supplier_invoices(app, ui),
        "returns" => ops::supplier_returns(app, ui),
        "supperf" => ops::supplier_performance(app, ui),
        "deliveries" => ops::deliveries(app, ui),
        "routes" => ops::routes(app, ui),
        "livefleet" => ops::live_fleet(app, ui),
        "fleetcosts" => ops::fleet_costs(app, ui),
        "distreports" => ops::dist_reports(app, ui),
        "people" => fin::people(app, ui),
        "roster" => fin::roster(app, ui),
        "payroll" => fin::payroll(app, ui),
        "hr" => fin::hr_overview(app, ui),
        "hremp" => fin::hr_employees(app, ui),
        "hrleave" => fin::hr_leave(app, ui),
        "hrrec" => fin::hr_recruitment(app, ui),
        "hrrev" => fin::hr_reviews(app, ui),
        "hrrcd" => fin::hr_records(app, ui),
        "finance" => fin::finance_overview(app, ui),
        "payables" => fin::payables(app, ui),
        "receivables" => fin::receivables(app, ui),
        "tax" => fin::tax(app, ui),
        "fx" => fin::fx(app, ui),
        "assets" => fin::assets(app, ui),
        "journals" => fin::journals(app, ui),
        "accounts" => fin::accounts(app, ui),
        "statements" => fin::statements(app, ui),
        "glreport" => fin::gl_report(app, ui),
        "cashplan" => fin::cash_plan(app, ui),
        "budget" => fin::budget(app, ui),
        "profit" => fin::profitability(app, ui),
        "waste" => fin::waste_cost(app, ui),
        "products" => fin::products(app, ui),
        "materials" => fin::materials(app, ui),
        "suppliers" => fin::suppliers(app, ui),
        "locations" => fin::locations(app, ui),
        "reasons" => fin::reasons(app, ui),
        "users" => fin::users(app, ui),
        "deptaccess" => fin::dept_access(app, ui),
        "packages" => fin::packages(app, ui),
        "audit" => fin::audit(app, ui),
        "settings" => fin::settings(app, ui),
        "sync" => syncpage::sync(app, ui),
        _ => {
            ui.label("Page not found");
        }
    }
}

// ---------------------------------------------------------------------------
// Global search
// ---------------------------------------------------------------------------

fn search_results(app: &mut App, ui: &mut egui::Ui) {
    let q = app.search.trim().to_lowercase();
    ui.heading(format!("Search: “{}”", app.search.trim()));
    ui.add_space(6.0);
    let d = app.store.data.clone();
    section(ui, "Pages");
    let mut any = false;
    let allowed: Vec<&PageDef> = PAGES.iter().filter(|p| app.can(p.id)).collect();
    for p in allowed {
        if p.title.to_lowercase().contains(&q) || p.group.to_lowercase().contains(&q) {
            any = true;
            if ui.link(format!("{}  ·  {}", p.title, p.group)).clicked() {
                app.page = p.id.to_string();
                app.search.clear();
            }
        }
    }
    if !any {
        ui.label("No matching pages");
    }
    section(ui, "Products");
    for p in d.products.iter().filter(|p| p.name.to_lowercase().contains(&q) || p.code.to_lowercase().contains(&q)) {
        ui.label(format!("{} — {} ({})", p.name, p.code, p.category));
    }
    section(ui, "Materials");
    for m in d.materials.iter().filter(|m| m.name.to_lowercase().contains(&q)) {
        ui.label(format!("{} — {} {}", m.name, m.unit, m.cost));
    }
    section(ui, "Locations");
    for l in d.locations.iter().filter(|l| l.name.to_lowercase().contains(&q) || l.code.to_lowercase().contains(&q)) {
        ui.label(format!("{} — {} ({})", l.name, l.kind, l.code));
    }
}

// ---------------------------------------------------------------------------
// Home — role-aware dashboard
// ---------------------------------------------------------------------------

fn home(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    let role = app.role().to_string();
    let loc = app.loc_id();
    let today = now_ms() - 86_400_000;
    let sales_today: f64 = d.sales.iter().filter(|s| s.t >= today).map(|s| s.total).sum();
    let sales_week: f64 = d.sales.iter().filter(|s| s.t >= now_ms() - 7 * 86_400_000).map(|s| s.total).sum();
    let stock_value: f64 = d
        .stock
        .iter()
        .map(|(k, q)| {
            let parts: Vec<&str> = k.split('|').collect();
            if parts.len() != 3 {
                return 0.0;
            }
            let unit = if parts[1] == "p" {
                d.product(parts[2]).map(|p| p.cost).unwrap_or(0.0)
            } else {
                d.material(parts[2]).map(|m| m.cost).unwrap_or(0.0)
            };
            q * unit
        })
        .sum();
    let pending_rej = d.rejections.iter().filter(|r| r.status == "pending").count();
    let open_pos = d.purchase_orders.iter().filter(|p| matches!(p.status.as_str(), "ordered" | "partial" | "pending-approval" | "pending-verify")).count();
    let low_stock: Vec<String> = d
        .materials
        .iter()
        .filter(|m| d.qty(&loc, "m", &m.id) < m.reorder_level)
        .map(|m| m.name.clone())
        .collect();

    ui.heading(format!("Welcome, {}", app.session.as_ref().map(|s| s.name.clone()).unwrap_or_default()));
    ui.label(RichText::new(format!("{} · {} · {}", role, d.loc_name(&loc), d.settings.company)).color(ui.visuals().weak_text_color()));
    ui.add_space(10.0);

    ui.horizontal_wrapped(|ui| {
        kpi(ui, "Sales today", &app.money(sales_today), "all locations", crate::ui::theme::ok());
        kpi(ui, "Sales last 7 days", &app.money(sales_week), "all locations", crate::ui::theme::info());
        kpi(ui, "Stock value", &app.money(stock_value), "at cost", crate::ui::theme::violet());
        kpi(ui, "Pending rejections", &pending_rej.to_string(), "awaiting decision", crate::ui::theme::warn());
        kpi(ui, "Open purchase orders", &open_pos.to_string(), "ordered / awaiting approval", crate::ui::theme::teal());
    });

    section(ui, "Sales — last 7 days");
    let mut by_day: Vec<(String, f64)> = Vec::new();
    for i in (0..7).rev() {
        let start = now_ms() - (i + 1) * 86_400_000;
        let end = now_ms() - i * 86_400_000;
        let total: f64 = d.sales.iter().filter(|s| s.t >= start && s.t < end).map(|s| s.total).sum();
        let label = chrono::DateTime::from_timestamp_millis(start)
            .map(|dt| dt.format("%a").to_string())
            .unwrap_or_default();
        by_day.push((label, total));
    }
    bar_chart(ui, &by_day, 150.0, crate::ui::theme::info());

    section(ui, "Needs attention");
    if low_stock.is_empty() {
        ui.label("No materials below reorder level at your location.");
    } else {
        ui.label(format!("Below reorder level at {}: {}", d.loc_name(&loc), low_stock.join(", ")));
    }
    if pending_rej > 0 {
        ui.label(format!("{pending_rej} rejection(s) waiting for approval."));
    }
    let overdue: Vec<&Bill> = d.bills.iter().filter(|b| !b.paid && b.due_at < now_ms()).collect();
    if !overdue.is_empty() {
        ui.label(format!("{} supplier bill(s) overdue.", overdue.len()));
    }

    section(ui, "Quick actions");
    ui.horizontal_wrapped(|ui| {
        if app.can("pos") && ui.button("Open Point of Sale").clicked() {
            app.page = "pos".into();
        }
        if app.can("stock") && ui.button("Stock").clicked() {
            app.page = "stock".into();
        }
        if app.can("production") && ui.button("Production runs").clicked() {
            app.page = "production".into();
        }
        if app.can("procurement") && ui.button("Procurement").clicked() {
            app.page = "procurement".into();
        }
        if app.can("finance") && ui.button("Finance").clicked() {
            app.page = "finance".into();
        }
    });
}

// ---------------------------------------------------------------------------
// Action center
// ---------------------------------------------------------------------------

fn overview(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Action center");
    ui.label("Everything that needs a decision, across the business.");
    ui.add_space(8.0);

    section(ui, "Purchase orders awaiting approval");
    let pending: Vec<&PurchaseOrder> = d.purchase_orders.iter().filter(|p| p.status == "pending-approval" || p.status == "pending-verify").collect();
    if pending.is_empty() {
        ui.label("Nothing pending.");
    }
    for po in pending {
        ui.horizontal(|ui| {
            ui.label(format!("{} · {} · {}", po.no, d.supplier(&po.supplier_id).map(|s| s.name.clone()).unwrap_or_default(), d.loc_name(&po.loc_id)));
            if ui.button("Approve").clicked() {
                if let Some(p) = app.store.data.purchase_orders.iter_mut().find(|p| p.id == po.id) {
                    p.status = "ordered".into();
                }
                app.audit("po.approve", &po.no);
                app.toast(format!("{} approved", po.no));
                app.save();
            }
            if ui.button("Reject").clicked() {
                if let Some(p) = app.store.data.purchase_orders.iter_mut().find(|p| p.id == po.id) {
                    p.status = "rejected".into();
                }
                app.audit("po.reject", &po.no);
                app.save();
            }
        });
    }

    section(ui, "Rejections awaiting decision");
    let rej: Vec<&Rejection> = d.rejections.iter().filter(|r| r.status == "pending").collect();
    if rej.is_empty() {
        ui.label("Nothing pending.");
    }
    for r in rej {
        ui.horizontal(|ui| {
            ui.label(format!("{} · {} × {} · {}", r.no, r.qty, d.product_name(&r.product_id), d.reason(&r.reason_id).map(|x| x.name.clone()).unwrap_or_default()));
            if ui.button("Approve").clicked() {
                let _ = store::decide_rejection(&mut app.store.data, &r.id, true);
                app.audit("rejection.approve", &r.no);
                app.save();
            }
            if ui.button("Reject").clicked() {
                let _ = store::decide_rejection(&mut app.store.data, &r.id, false);
                app.audit("rejection.reject", &r.no);
                app.save();
            }
        });
    }

    section(ui, "Leave requests");
    let leaves: Vec<&LeaveRequest> = d.leaves.iter().filter(|l| l.status == "pending").collect();
    if leaves.is_empty() {
        ui.label("Nothing pending.");
    }
    for l in leaves {
        let name = d.employees.iter().find(|e| e.id == l.employee_id).map(|e| e.name.clone()).unwrap_or_default();
        ui.horizontal(|ui| {
            ui.label(format!("{name} · {} → {} · {}", l.from, l.to, l.kind));
            if ui.button("Approve").clicked() {
                if let Some(x) = app.store.data.leaves.iter_mut().find(|x| x.id == l.id) {
                    x.status = "approved".into();
                }
                app.save();
            }
            if ui.button("Decline").clicked() {
                if let Some(x) = app.store.data.leaves.iter_mut().find(|x| x.id == l.id) {
                    x.status = "rejected".into();
                }
                app.save();
            }
        });
    }

    section(ui, "Overdue supplier bills");
    let overdue: Vec<&Bill> = d.bills.iter().filter(|b| !b.paid && b.due_at < now_ms()).collect();
    if overdue.is_empty() {
        ui.label("No overdue bills.");
    }
    for b in overdue {
        ui.label(format!("{} · {} · {}", b.no, d.supplier(&b.supplier_id).map(|s| s.name.clone()).unwrap_or_default(), app.money(b.amount)));
    }
}

// ---------------------------------------------------------------------------
// Executive intelligence
// ---------------------------------------------------------------------------

fn executive(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Executive intelligence");
    ui.add_space(6.0);
    let (income, _expense, profit) = store::profit_and_loss(&d);
    let sales: f64 = d.sales.iter().map(|s| s.total).sum();
    let cogs: f64 = d.sales.iter().map(|s| s.cogs).sum();
    let gross = sales - cogs;
    let waste: f64 = d.rejections.iter().filter(|r| r.status == "approved").map(|r| r.value).sum();
    let receivables: f64 = d.sales.iter().filter(|s| s.method == "On account").map(|s| s.total).sum();
    let payables: f64 = d.bills.iter().filter(|b| !b.paid).map(|b| b.amount).sum();

    ui.horizontal_wrapped(|ui| {
        kpi(ui, "Revenue (ledger)", &app.money(income), "all time", crate::ui::theme::ok());
        kpi(ui, "Gross margin", &app.money(gross), &format!("{:.1}% of sales", if sales > 0.0 { gross / sales * 100.0 } else { 0.0 }), crate::ui::theme::info());
        kpi(ui, "Net profit", &app.money(profit), "income − expenses", crate::ui::theme::violet());
        kpi(ui, "Approved waste", &app.money(waste), "rejections", crate::ui::theme::danger());
        kpi(ui, "Receivables", &app.money(receivables), "on-account sales", crate::ui::theme::warn());
        kpi(ui, "Payables", &app.money(payables), "unpaid bills", crate::ui::theme::teal());
    });

    section(ui, "Sales by location");
    let mut by_loc: Vec<(String, f64)> = Vec::new();
    for l in &d.locations {
        let total: f64 = d.sales.iter().filter(|s| s.loc_id == l.id).map(|s| s.total).sum();
        if total > 0.0 {
            by_loc.push((l.name.clone(), total));
        }
    }
    bar_chart(ui, &by_loc, 160.0, crate::ui::theme::ok());

    section(ui, "Top products by revenue");
    let mut by_prod: Vec<(String, f64)> = Vec::new();
    for p in &d.products {
        let total: f64 = d
            .sales
            .iter()
            .flat_map(|s| s.lines.iter())
            .filter(|l| l.product_id == p.id)
            .map(|l| l.qty * l.price)
            .sum();
        if total > 0.0 {
            by_prod.push((p.name.clone(), total));
        }
    }
    by_prod.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    by_prod.truncate(8);
    bar_chart(ui, &by_prod, 160.0, crate::ui::theme::violet());

    section(ui, "Stock value by location");
    let mut by_stock: Vec<(String, f64)> = Vec::new();
    for l in &d.locations {
        let mut v = 0.0;
        for (k, q) in &d.stock {
            let parts: Vec<&str> = k.split('|').collect();
            if parts.len() == 3 && parts[0] == l.id {
                let unit = if parts[1] == "p" {
                    d.product(parts[2]).map(|p| p.cost).unwrap_or(0.0)
                } else {
                    d.material(parts[2]).map(|m| m.cost).unwrap_or(0.0)
                };
                v += q * unit;
            }
        }
        if v > 0.0 {
            by_stock.push((l.name.clone(), v));
        }
    }
    bar_chart(ui, &by_stock, 160.0, crate::ui::theme::teal());
}

// ---------------------------------------------------------------------------
// Team chat
// ---------------------------------------------------------------------------

fn chat(app: &mut App, ui: &mut egui::Ui) {
    ui.heading("Team chat");
    ui.label("Messages are stored locally in the desktop database.");
    ui.add_space(6.0);
    let d = app.store.data.clone();
    egui::Frame::none()
        .fill(ui.visuals().extreme_bg_color)
        .rounding(egui::Rounding::same(8.0))
        .inner_margin(egui::Margin::same(10.0))
        .show(ui, |ui| {
            ui.set_min_height(260.0);
            for m in d.chat.iter().rev().take(50).rev() {
                let who = d.user(&m.user_id).map(|u| u.name.clone()).unwrap_or_else(|| m.user_id.clone());
                let when = chrono::DateTime::from_timestamp_millis(m.t)
                    .map(|dt| dt.format("%d %b %H:%M").to_string())
                    .unwrap_or_default();
                ui.horizontal_wrapped(|ui| {
                    ui.label(RichText::new(who).strong());
                    ui.label(RichText::new(when).size(11.0).color(ui.visuals().weak_text_color()));
                });
                ui.label(&m.text);
                ui.add_space(6.0);
            }
        });
    ui.add_space(6.0);
    ui.horizontal(|ui| {
        let msg = app.text(ui, "chat_msg", "Write a message…");
        if ui.button("Send").clicked() && !msg.trim().is_empty() {
            let n = app.store.data.next_seq("chat");
            let uid = app.user_id().to_string();
            app.store.data.chat.push(ChatMessage {
                id: format!("c{n}"),
                t: now_ms(),
                user_id: uid,
                text: msg.trim().to_string(),
            });
            app.set("chat_msg", "");
            app.save();
        }
    });
}

// ---------------------------------------------------------------------------
// Projects & tasks
// ---------------------------------------------------------------------------

fn projectboard(app: &mut App, ui: &mut egui::Ui) {
    ui.heading("Projects & Tasks");
    ui.add_space(6.0);
    let d = app.store.data.clone();
    ui.horizontal(|ui| {
        let title = app.text(ui, "task_title", "New task…");
        let assignee = app.text(ui, "task_assignee", "Assignee username");
        let due = app.text(ui, "task_due", "Due (YYYY-MM-DD)");
        if ui.button("Add task").clicked() && !title.trim().is_empty() {
            let n = app.store.data.next_seq("task");
            app.store.data.tasks.push(Task {
                id: format!("t{n}"),
                title: title.trim().to_string(),
                status: "open".into(),
                assignee: if assignee.trim().is_empty() { "unassigned".into() } else { assignee.trim().to_string() },
                due: due.trim().to_string(),
            });
            app.set("task_title", "");
            app.save();
        }
    });
    ui.add_space(8.0);
    for t in &d.tasks {
        ui.horizontal(|ui| {
            let done = t.status == "done";
            if ui.checkbox(&mut done.clone(), "").clicked() {
                if let Some(x) = app.store.data.tasks.iter_mut().find(|x| x.id == t.id) {
                    x.status = if done { "open".into() } else { "done".into() };
                }
                app.save();
            }
            let mut rt = RichText::new(&t.title);
            if done {
                rt = rt.strikethrough();
            }
            ui.label(rt);
            badge(ui, &t.status, status_color(&t.status));
            ui.label(RichText::new(format!("@{} · due {}", t.assignee, t.due)).size(11.0).color(ui.visuals().weak_text_color()));
        });
    }
}
