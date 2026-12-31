//! Operations pages: stock, manufacturing, selling, supply chain, quality, distribution.

use crate::model::*;
use crate::store::{self, now_ms};
use crate::ui::{badge, bar_chart, kpi, section, status_color, App};
use eframe::egui;
use egui::RichText;

fn table_header(ui: &mut egui::Ui, cols: &[&str]) {
    ui.horizontal(|ui| {
        for c in cols {
            ui.label(RichText::new(*c).size(11.0).strong().color(ui.visuals().weak_text_color()));
            ui.add_space(10.0);
        }
    });
    ui.separator();
}

// ---------------------------------------------------------------------------
// Stock
// ---------------------------------------------------------------------------

pub fn stock(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Stock");
    ui.label("On-hand quantities by location. Use Stock Entry to move stock.");
    ui.add_space(6.0);
    let locs = d.locations.clone();
    let mut total_value = 0.0;
    for l in &locs {
        let mut rows: Vec<(String, String, f64, f64)> = Vec::new();
        for p in &d.products {
            let q = d.qty(&l.id, "p", &p.id);
            if q > 0.0 {
                rows.push((p.name.clone(), "Product".into(), q, q * p.cost));
            }
        }
        for m in &d.materials {
            let q = d.qty(&l.id, "m", &m.id);
            if q > 0.0 {
                rows.push((m.name.clone(), "Material".into(), q, q * m.cost));
            }
        }
        if rows.is_empty() {
            continue;
        }
        let value: f64 = rows.iter().map(|r| r.3).sum();
        total_value += value;
        section(ui, &format!("{} — {} ({})", l.name, l.kind, app.money(value)));
        table_header(ui, &["Item", "Type", "Qty", "Value"]);
        for (name, kind, q, v) in rows {
            ui.horizontal(|ui| {
                ui.label(format!("{name:<28}"));
                ui.label(format!("{kind:<10}"));
                ui.label(format!("{q:>8.1}"));
                ui.label(app.money(v));
            });
        }
    }
    ui.add_space(8.0);
    ui.label(RichText::new(format!("Total stock value at cost: {}", app.money(total_value))).strong());
}

pub fn lots(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Batch");
    ui.label("Stock batches are derived from the stock ledger (movements per item and location).");
    ui.add_space(6.0);
    let mut batches: std::collections::BTreeMap<String, (f64, i64)> = Default::default();
    for m in &d.stock_log {
        let key = format!("{}|{}|{}", m.loc_id, m.kind, m.item_id);
        let e = batches.entry(key).or_insert((0.0, m.t));
        e.0 += m.qty;
        if m.t > e.1 {
            e.1 = m.t;
        }
    }
    table_header(ui, &["Location", "Item", "Qty", "Last movement"]);
    for (k, (q, t)) in batches {
        let parts: Vec<&str> = k.split('|').collect();
        if parts.len() != 3 {
            continue;
        }
        let name = if parts[1] == "p" { d.product_name(parts[2]) } else { d.material_name(parts[2]) };
        let when = chrono::DateTime::from_timestamp_millis(t).map(|x| x.format("%d %b %H:%M").to_string()).unwrap_or_default();
        ui.horizontal(|ui| {
            ui.label(format!("{:<18}", d.loc_name(parts[0])));
            ui.label(format!("{:<24}", name));
            ui.label(format!("{:>8.1}", q));
            ui.label(when);
        });
    }
}

pub fn transfers(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Stock Entry");
    ui.label("Move stock between locations.");
    ui.add_space(6.0);
    let locs: Vec<(String, String)> = d.locations.iter().map(|l| (l.id.clone(), l.name.clone())).collect();
    let mut from = app.fval("tr_from");
    if from.is_empty() {
        from = locs.first().map(|x| x.0.clone()).unwrap_or_default();
        app.set("tr_from", &from);
    }
    let mut to = app.fval("tr_to");
    if to.is_empty() {
        to = locs.get(1).map(|x| x.0.clone()).unwrap_or_default();
        app.set("tr_to", &to);
    }
    ui.horizontal(|ui| {
        ui.label("From");
        egui::ComboBox::from_id_source("tr_from_cb").selected_text(d.loc_name(&from)).show_ui(ui, |ui| {
            for (id, name) in &locs {
                if ui.selectable_label(&from == id, name).clicked() {
                    app.set("tr_from", id);
                }
            }
        });
        ui.label("To");
        egui::ComboBox::from_id_source("tr_to_cb").selected_text(d.loc_name(&to)).show_ui(ui, |ui| {
            for (id, name) in &locs {
                if ui.selectable_label(&to == id, name).clicked() {
                    app.set("tr_to", id);
                }
            }
        });
    });
    let from = app.fval("tr_from");
    let to = app.fval("tr_to");
    let mut kind = app.fval("tr_kind");
    if kind.is_empty() {
        kind = "p".into();
        app.set("tr_kind", "p");
    }
    ui.horizontal(|ui| {
        ui.label("Item type");
        if ui.selectable_label(kind == "p", "Product").clicked() {
            app.set("tr_kind", "p");
        }
        if ui.selectable_label(kind == "m", "Material").clicked() {
            app.set("tr_kind", "m");
        }
    });
    let kind = app.fval("tr_kind");
    let items: Vec<(String, String)> = if kind == "p" {
        d.products.iter().map(|p| (p.id.clone(), p.name.clone())).collect()
    } else {
        d.materials.iter().map(|m| (m.id.clone(), m.name.clone())).collect()
    };
    let mut item = app.fval("tr_item");
    if item.is_empty() {
        item = items.first().map(|x| x.0.clone()).unwrap_or_default();
        app.set("tr_item", &item);
    }
    ui.horizontal(|ui| {
        ui.label("Item");
        egui::ComboBox::from_id_source("tr_item_cb").selected_text(if kind == "p" { d.product_name(&item) } else { d.material_name(&item) }).show_ui(ui, |ui| {
            for (id, name) in &items {
                if ui.selectable_label(&item == id, name).clicked() {
                    app.set("tr_item", id);
                }
            }
        });
        let qty = app.text(ui, "tr_qty", "Qty");
        if ui.button("Move stock").clicked() {
            let q = qty.trim().parse::<f64>().unwrap_or(0.0);
            if q <= 0.0 {
                app.toast("Enter a positive quantity");
            } else if from == to {
                app.toast("Source and destination must differ");
            } else if d.qty(&from, &kind, &item) + 1e-9 < q {
                app.toast("Not enough stock at the source location");
            } else {
                let no = format!("STE-{:05}", app.store.data.next_seq("transfer"));
                store::move_stock(&mut app.store.data, &from, &kind, &item, -q, "Transfer out", &no);
                store::move_stock(&mut app.store.data, &to, &kind, &item, q, "Transfer in", &no);
                app.audit("stock.transfer", &no);
                app.toast(format!("{no}: moved {q}"));
                app.set("tr_qty", "");
                app.save();
            }
        }
    });
    section(ui, "Recent stock movements");
    table_header(ui, &["When", "Location", "Item", "Qty", "Reason", "Ref"]);
    for m in d.stock_log.iter().rev().take(30) {
        let name = if m.kind == "p" { d.product_name(&m.item_id) } else { d.material_name(&m.item_id) };
        let when = chrono::DateTime::from_timestamp_millis(m.t).map(|x| x.format("%d %b %H:%M").to_string()).unwrap_or_default();
        ui.horizontal(|ui| {
            ui.label(format!("{when:<14}"));
            ui.label(format!("{:<16}", d.loc_name(&m.loc_id)));
            ui.label(format!("{:<22}", name));
            ui.label(format!("{:>8.1}", m.qty));
            ui.label(format!("{:<22}", m.reason));
            ui.label(&m.ref_no);
        });
    }
}

pub fn counts(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    let role = app.session.as_ref().map(|u| u.role.clone()).unwrap_or_default();
    let blind = crate::sync::blind_counting(&d, &role);
    ui.heading("Stock Reconciliation");
    if blind {
        ui.label("Blind count: enter what you counted. The system quantity is hidden; a manager reviews the result.");
        if d.sync.server_url.trim().is_empty() {
            ui.colored_label(crate::ui::theme::warn_text(), "Sync is not set up, so counts cannot reach the reviewer. Open Sync in the System menu first.");
        }
    } else {
        ui.label("Enter the counted quantity; the difference is posted as an adjustment.");
    }
    let waiting = app.store.data.sync.outbox.len();
    if waiting > 0 {
        ui.label(format!("{waiting} change(s) waiting to sync (open Sync in the System menu)."));
    }
    for c in crate::sync::pending_recounts(&d.sync.my_counts) {
        let why = if c.note.is_empty() { String::new() } else { format!(": {}", c.note) };
        ui.colored_label(crate::ui::theme::warn_text(), format!("Count again: {} at {}{}", c.item_code, c.location_code, why));
    }
    ui.add_space(6.0);
    let loc = app.loc_id();
    let mut rows: Vec<(String, String, f64)> = Vec::new();
    for p in &d.products {
        let q = d.qty(&loc, "p", &p.id);
        // A blind list shows every item, so the list itself does not hint at what is in stock.
        if q > 0.0 || blind {
            rows.push((p.id.clone(), p.name.clone(), q));
        }
    }
    for m in &d.materials {
        let q = d.qty(&loc, "m", &m.id);
        if q > 0.0 || blind {
            rows.push((m.id.clone(), m.name.clone(), q));
        }
    }
    if blind {
        table_header(ui, &["Item", "Counted", ""]);
    } else {
        table_header(ui, &["Item", "System qty", "Counted", ""]);
    }
    for (id, name, q) in rows {
        ui.horizontal(|ui| {
            ui.label(format!("{name:<26}"));
            if !blind {
                ui.label(format!("{q:>8.1}"));
            }
            let key = format!("count_{id}");
            let counted = app.text(ui, &key, "counted");
            if ui.button(if blind { "Record" } else { "Post" }).clicked() {
                let parsed = counted.trim().parse::<f64>();
                let c = if blind { parsed.clone().unwrap_or(f64::NAN) } else { parsed.clone().unwrap_or(q) };
                let diff = c - q;
                if !c.is_finite() || c < 0.0 {
                    app.toast("Enter a count of zero or more");
                } else if blind {
                    // Recorded only: local stock is untouched and the counter is not shown any difference.
                    let kind = if id.starts_with('p') { "p" } else { "m" };
                    let no = format!("CNT-{:05}", app.store.data.next_seq("count"));
                    let by = app.session.as_ref().map(|s| s.name.clone()).unwrap_or_default();
                    let item_code = app.store.data.product(&id).map(|p| p.code.clone()).unwrap_or_else(|| id.clone());
                    let loc_code = app.store.data.locations.iter().find(|l| l.id == loc).map(|l| l.code.clone()).unwrap_or_else(|| loc.clone());
                    crate::sync::queue_stock_count(&mut app.store.data, &no, kind, &id, &item_code, &name, &loc, &loc_code, q, c, &by);
                    app.store.data.sync.blind_pending.push(crate::model::BlindCount { reference: no.clone(), kind: kind.into(), item_id: id.clone(), location_id: loc.clone(), system: q, counted: c });
                    app.audit("stock.count.blind", &format!("{no} {name}"));
                    app.toast(format!("{no}: count recorded for {name}"));
                    app.set(&key, "");
                    app.save();
                } else if diff.abs() < 1e-9 {
                    app.toast("No difference");
                } else {
                    let kind = if id.starts_with('p') { "p" } else { "m" };
                    let no = format!("ADJ-{:05}", app.store.data.next_seq("adjustment"));
                    store::move_stock(&mut app.store.data, &loc, kind, &id, diff, "Stock count adjustment", &no);
                    let by = app.session.as_ref().map(|s| s.name.clone()).unwrap_or_default();
                    let item_code = app.store.data.product(&id).map(|p| p.code.clone()).unwrap_or_else(|| id.clone());
                    let loc_code = app.store.data.locations.iter().find(|l| l.id == loc).map(|l| l.code.clone()).unwrap_or_else(|| loc.clone());
                    crate::sync::queue_stock_count(&mut app.store.data, &no, kind, &id, &item_code, &name, &loc, &loc_code, q, c, &by);
                    app.audit("stock.count", &format!("{no} {name} {diff:+.1}"));
                    app.toast(format!("{no}: {name} {diff:+.1}"));
                    app.set(&key, "");
                    app.save();
                }
            }
        });
    }
}

pub fn adjustments(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Stock Entry (Adjustment)");
    ui.label("Write off or add stock with a reason.");
    ui.add_space(6.0);
    let loc = app.loc_id();
    let mut kind = app.fval("adj_kind");
    if kind.is_empty() {
        kind = "p".into();
        app.set("adj_kind", "p");
    }
    ui.horizontal(|ui| {
        if ui.selectable_label(kind == "p", "Product").clicked() {
            app.set("adj_kind", "p");
        }
        if ui.selectable_label(kind == "m", "Material").clicked() {
            app.set("adj_kind", "m");
        }
    });
    let kind = app.fval("adj_kind");
    let items: Vec<(String, String)> = if kind == "p" {
        d.products.iter().map(|p| (p.id.clone(), p.name.clone())).collect()
    } else {
        d.materials.iter().map(|m| (m.id.clone(), m.name.clone())).collect()
    };
    let mut item = app.fval("adj_item");
    if item.is_empty() {
        item = items.first().map(|x| x.0.clone()).unwrap_or_default();
        app.set("adj_item", &item);
    }
    ui.horizontal(|ui| {
        egui::ComboBox::from_id_source("adj_item_cb").selected_text(if kind == "p" { d.product_name(&item) } else { d.material_name(&item) }).show_ui(ui, |ui| {
            for (id, name) in &items {
                if ui.selectable_label(&item == id, name).clicked() {
                    app.set("adj_item", id);
                }
            }
        });
        let qty = app.text(ui, "adj_qty", "Qty (+/-)");
        let reason = app.text(ui, "adj_reason", "Reason");
        if ui.button("Post adjustment").clicked() {
            let q = qty.trim().parse::<f64>().unwrap_or(0.0);
            if q == 0.0 {
                app.toast("Enter a non-zero quantity");
            } else {
                let no = format!("ADJ-{:05}", app.store.data.next_seq("adjustment"));
                store::move_stock(&mut app.store.data, &loc, &kind, &item, q, if reason.trim().is_empty() { "Adjustment" } else { reason.trim() }, &no);
                app.audit("stock.adjust", &no);
                app.toast(format!("{no} posted"));
                app.set("adj_qty", "");
                app.save();
            }
        }
    });
    section(ui, "Adjustment history");
    for m in d.stock_log.iter().rev().filter(|m| m.reason.contains("Adjustment") || m.reason.contains("adjustment")).take(20) {
        let name = if m.kind == "p" { d.product_name(&m.item_id) } else { d.material_name(&m.item_id) };
        ui.label(format!("{} · {} · {} {:+} · {}", m.ref_no, d.loc_name(&m.loc_id), name, m.qty, m.reason));
    }
}

pub fn reorder(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Reorder Level");
    ui.label("Materials at or below their reorder level, per location.");
    ui.add_space(6.0);
    let loc = app.loc_id();
    table_header(ui, &["Material", "On hand", "Reorder level", "Status"]);
    for m in &d.materials {
        let q = d.qty(&loc, "m", &m.id);
        let low = q < m.reorder_level;
        ui.horizontal(|ui| {
            ui.label(format!("{:<20}", m.name));
            ui.label(format!("{:>8.1} {}", q, m.unit));
            ui.label(format!("{:>8.1}", m.reorder_level));
            if low {
                badge(ui, "Reorder", crate::ui::theme::danger());
            } else {
                badge(ui, "OK", crate::ui::theme::ok());
            }
        });
    }
}

pub fn trace(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Traceability");
    ui.label("Follow an item through every stock movement.");
    ui.add_space(6.0);
    let mut kind = app.fval("trace_kind");
    if kind.is_empty() {
        kind = "p".into();
        app.set("trace_kind", "p");
    }
    ui.horizontal(|ui| {
        if ui.selectable_label(kind == "p", "Product").clicked() {
            app.set("trace_kind", "p");
        }
        if ui.selectable_label(kind == "m", "Material").clicked() {
            app.set("trace_kind", "m");
        }
    });
    let kind = app.fval("trace_kind");
    let items: Vec<(String, String)> = if kind == "p" {
        d.products.iter().map(|p| (p.id.clone(), p.name.clone())).collect()
    } else {
        d.materials.iter().map(|m| (m.id.clone(), m.name.clone())).collect()
    };
    let mut item = app.fval("trace_item");
    if item.is_empty() {
        item = items.first().map(|x| x.0.clone()).unwrap_or_default();
        app.set("trace_item", &item);
    }
    egui::ComboBox::from_id_source("trace_item_cb").selected_text(if kind == "p" { d.product_name(&item) } else { d.material_name(&item) }).show_ui(ui, |ui| {
        for (id, name) in &items {
            if ui.selectable_label(&item == id, name).clicked() {
                app.set("trace_item", id);
            }
        }
    });
    section(ui, "Movements");
    table_header(ui, &["When", "Location", "Qty", "Reason", "Ref"]);
    for m in d.stock_log.iter().rev().filter(|m| m.kind == kind && m.item_id == item) {
        let when = chrono::DateTime::from_timestamp_millis(m.t).map(|x| x.format("%d %b %H:%M").to_string()).unwrap_or_default();
        ui.horizontal(|ui| {
            ui.label(format!("{when:<14}"));
            ui.label(format!("{:<16}", d.loc_name(&m.loc_id)));
            ui.label(format!("{:>8.1}", m.qty));
            ui.label(format!("{:<24}", m.reason));
            ui.label(&m.ref_no);
        });
    }
}

pub fn requests(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Material Request");
    ui.label("Requests for materials from a location. Approved requests become purchase orders.");
    ui.add_space(6.0);
    let loc = app.loc_id();
    let mut mat = app.fval("mr_mat");
    if mat.is_empty() {
        mat = d.materials.first().map(|m| m.id.clone()).unwrap_or_default();
        app.set("mr_mat", &mat);
    }
    ui.horizontal(|ui| {
        egui::ComboBox::from_id_source("mr_mat_cb").selected_text(d.material_name(&mat)).show_ui(ui, |ui| {
            for m in &d.materials {
                if ui.selectable_label(mat == m.id, &m.name).clicked() {
                    app.set("mr_mat", &m.id);
                }
            }
        });
        let qty = app.text(ui, "mr_qty", "Qty");
        if ui.button("Create request").clicked() {
            let q = qty.trim().parse::<f64>().unwrap_or(0.0);
            if q <= 0.0 {
                app.toast("Enter a quantity");
            } else {
                let n = app.store.data.next_seq("po");
                let no = format!("PO-{:05}", n);
                let supplier = d.suppliers.first().map(|s| s.id.clone()).unwrap_or_default();
                let cost = d.material(&mat).map(|m| m.cost).unwrap_or(0.0);
                app.store.data.purchase_orders.push(PurchaseOrder {
                    id: format!("po{n}"),
                    no: no.clone(),
                    supplier_id: supplier,
                    loc_id: loc.clone(),
                    status: "pending-approval".into(),
                    created_at: now_ms(),
                    lines: vec![PoLine { material_id: mat.clone(), qty: q, unit_cost: cost, received: 0.0 }],
                    note: "Material request".into(),
                });
                app.audit("material.request", &no);
                app.toast(format!("{no} created (pending approval)"));
                app.set("mr_qty", "");
                app.save();
            }
        }
    });
    section(ui, "Requests");
    for po in d.purchase_orders.iter().rev().filter(|p| p.note == "Material request") {
        ui.horizontal(|ui| {
            ui.label(format!("{} · {} · {}", po.no, d.loc_name(&po.loc_id), po.lines.iter().map(|l| format!("{} × {}", l.qty, d.material_name(&l.material_id))).collect::<Vec<_>>().join(", ")));
            badge(ui, &po.status, status_color(&po.status));
        });
    }
}

// ---------------------------------------------------------------------------
// Manufacturing
// ---------------------------------------------------------------------------

pub fn production(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Production runs");
    ui.label("Record a bake: materials are consumed and finished goods are added to stock.");
    ui.add_space(6.0);
    let loc = app.loc_id();
    let mut prod = app.fval("run_prod");
    if prod.is_empty() {
        prod = d.products.first().map(|p| p.id.clone()).unwrap_or_default();
        app.set("run_prod", &prod);
    }
    let mut mat = app.fval("run_mat");
    if mat.is_empty() {
        mat = d.materials.first().map(|m| m.id.clone()).unwrap_or_default();
        app.set("run_mat", &mat);
    }
    ui.horizontal_wrapped(|ui| {
        ui.label("Product");
        egui::ComboBox::from_id_source("run_prod_cb").selected_text(d.product_name(&prod)).show_ui(ui, |ui| {
            for p in &d.products {
                if ui.selectable_label(prod == p.id, &p.name).clicked() {
                    app.set("run_prod", &p.id);
                }
            }
        });
        let _planned = app.text(ui, "run_planned", "Planned qty");
        let _out = app.text(ui, "run_out", "Good qty");
        let _rej = app.text(ui, "run_rej", "Rejected qty");
    });
    ui.horizontal_wrapped(|ui| {
        ui.label("Material");
        egui::ComboBox::from_id_source("run_mat_cb").selected_text(d.material_name(&mat)).show_ui(ui, |ui| {
            for m in &d.materials {
                if ui.selectable_label(mat == m.id, &m.name).clicked() {
                    app.set("run_mat", &m.id);
                }
            }
        });
        let mqty = app.text(ui, "run_mqty", "Qty used");
        if ui.button("Record run").clicked() {
            let planned = app.fval("run_planned").trim().parse::<f64>().unwrap_or(0.0);
            let out = app.fval("run_out").trim().parse::<f64>().unwrap_or(0.0);
            let rej = app.fval("run_rej").trim().parse::<f64>().unwrap_or(0.0);
            let mqty = mqty.trim().parse::<f64>().unwrap_or(0.0);
            let mats: Vec<(String, f64)> = if mqty > 0.0 { vec![(mat.clone(), mqty)] } else { vec![] };
            match store::record_production(&mut app.store.data, &loc, &prod, planned, out, rej, &mats) {
                Ok(no) => {
                    app.audit("production.run", &no);
                    app.toast(format!("{no} recorded"));
                    app.set("run_out", "");
                    app.set("run_rej", "");
                    app.set("run_mqty", "");
                    app.save();
                }
                Err(e) => app.toast(e),
            }
        }
    });
    section(ui, "Runs");
    table_header(ui, &["Run", "Location", "Product", "Planned", "Good", "Rejected", "Yield %"]);
    for r in d.production_runs.iter().rev() {
        let yield_pct = if r.planned_qty > 0.0 { r.qty_out / r.planned_qty * 100.0 } else { 0.0 };
        ui.horizontal(|ui| {
            ui.label(format!("{:<12}", r.no));
            ui.label(format!("{:<14}", d.loc_name(&r.loc_id)));
            ui.label(format!("{:<20}", d.product_name(&r.product_id)));
            ui.label(format!("{:>7.0}", r.planned_qty));
            ui.label(format!("{:>7.0}", r.qty_out));
            ui.label(format!("{:>7.0}", r.qty_rejected));
            ui.label(format!("{yield_pct:>6.1}%"));
        });
    }
}

pub fn recipes(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Recipes");
    ui.label("Standard material consumption per production run (from recorded runs).");
    ui.add_space(6.0);
    for r in d.production_runs.iter().rev().take(10) {
        section(ui, &format!("{} — {}", r.no, d.product_name(&r.product_id)));
        for l in &r.lines {
            ui.label(format!("{}: {:.2} {}", d.material_name(&l.material_id), l.qty, d.material(&l.material_id).map(|m| m.unit.clone()).unwrap_or_default()));
        }
    }
}

pub fn planning(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Manufacturing planning");
    ui.label("Suggested production based on recent sales velocity and current stock.");
    ui.add_space(6.0);
    let loc = app.loc_id();
    let week_ago = now_ms() - 7 * 86_400_000;
    table_header(ui, &["Product", "Sold (7d)", "On hand", "Suggested bake"]);
    for p in &d.products {
        let sold: f64 = d.sales.iter().filter(|s| s.t >= week_ago).flat_map(|s| s.lines.iter()).filter(|l| l.product_id == p.id).map(|l| l.qty).sum();
        let on_hand = d.qty(&loc, "p", &p.id);
        let suggested = (sold - on_hand).max(0.0).ceil();
        if sold > 0.0 || on_hand > 0.0 {
            ui.horizontal(|ui| {
                ui.label(format!("{:<22}", p.name));
                ui.label(format!("{sold:>10.0}"));
                ui.label(format!("{on_hand:>8.0}"));
                ui.label(format!("{suggested:>14.0}"));
            });
        }
    }
}

pub fn yield_variance(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Production Yield & Variance");
    ui.add_space(6.0);
    let mut data: Vec<(String, f64)> = Vec::new();
    for r in &d.production_runs {
        let pct = if r.planned_qty > 0.0 { r.qty_out / r.planned_qty * 100.0 } else { 0.0 };
        data.push((r.no.clone(), pct));
    }
    bar_chart(ui, &data, 160.0, crate::ui::theme::ok());
    section(ui, "Variance detail");
    table_header(ui, &["Run", "Planned", "Actual", "Variance", "Yield %"]);
    for r in &d.production_runs {
        let var = r.qty_out - r.planned_qty;
        let pct = if r.planned_qty > 0.0 { r.qty_out / r.planned_qty * 100.0 } else { 0.0 };
        ui.horizontal(|ui| {
            ui.label(format!("{:<12}", r.no));
            ui.label(format!("{:>8.0}", r.planned_qty));
            ui.label(format!("{:>8.0}", r.qty_out));
            ui.label(format!("{var:>+8.0}"));
            ui.label(format!("{pct:>6.1}%"));
        });
    }
}

pub fn consumption(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Materials consumption");
    ui.add_space(6.0);
    let mut totals: std::collections::BTreeMap<String, f64> = Default::default();
    for r in &d.production_runs {
        for l in &r.lines {
            *totals.entry(l.material_id.clone()).or_insert(0.0) += l.qty;
        }
    }
    table_header(ui, &["Material", "Consumed", "Unit", "Cost"]);
    for (mid, q) in totals {
        let m = d.material(&mid);
        ui.horizontal(|ui| {
            ui.label(format!("{:<20}", d.material_name(&mid)));
            ui.label(format!("{q:>10.2}"));
            ui.label(format!("{:<8}", m.map(|x| x.unit.clone()).unwrap_or_default()));
            ui.label(app.money(q * m.map(|x| x.cost).unwrap_or(0.0)));
        });
    }
}

// ---------------------------------------------------------------------------
// Selling
// ---------------------------------------------------------------------------

pub fn pos(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    let loc = app.loc_id();
    ui.heading("Point of Sale");
    ui.label(format!("Selling from {}", d.loc_name(&loc)));
    ui.add_space(6.0);
    ui.horizontal(|ui| {
        ui.label("Payment");
        for m in ["Cash", "Card", "Transfer", "On account"] {
            if ui.selectable_label(app.pos_method == m, m).clicked() {
                app.pos_method = m.into();
            }
        }
        ui.label("Discount");
        ui.add(egui::DragValue::new(&mut app.pos_discount).speed(10.0).range(0.0..=1_000_000.0));
    });
    ui.add_space(4.0);
    ui.horizontal_wrapped(|ui| {
        for p in &d.products {
            let have = d.qty(&loc, "p", &p.id);
            let label = format!("{}\n{} · {:.0} left", p.name, app.money(p.price), have);
            if ui.add_enabled(have > 0.0, egui::Button::new(label).min_size(egui::vec2(120.0, 48.0))).clicked() {
                if let Some(e) = app.cart.iter_mut().find(|(id, _)| id == &p.id) {
                    e.1 += 1.0;
                } else {
                    app.cart.push((p.id.clone(), 1.0));
                }
            }
        }
    });
    section(ui, "Cart");
    if app.cart.is_empty() {
        ui.label("Cart is empty — click a product to add it.");
    }
    let mut remove: Option<usize> = None;
    let mut subtotal = 0.0;
    let mut cart = app.cart.clone();
    for (i, (pid, qty)) in cart.iter_mut().enumerate() {
        let p = d.product(pid).cloned();
        let price = p.as_ref().map(|x| x.price).unwrap_or(0.0);
        subtotal += price * *qty;
        ui.horizontal(|ui| {
            ui.label(format!("{:<22}", p.as_ref().map(|x| x.name.clone()).unwrap_or_default()));
            ui.add(egui::DragValue::new(qty).speed(1.0).range(0.0..=100000.0));
            ui.label(format!("× {} = {}", app.money(price), app.money(price * *qty)));
            if ui.button("Remove").clicked() {
                remove = Some(i);
            }
        });
    }
    app.cart = cart;
    if let Some(i) = remove {
        app.cart.remove(i);
    }
    let total = (subtotal - app.pos_discount).max(0.0);
    ui.separator();
    ui.label(RichText::new(format!("Subtotal {}   Discount {}   Total {}", app.money(subtotal), app.money(app.pos_discount), app.money(total))).strong());
    ui.horizontal(|ui| {
        if ui.button("Complete sale").clicked() {
            let cart = app.cart.clone();
            let uid = app.user_id().to_string();
            let method = app.pos_method.clone();
            let disc = app.pos_discount;
            match store::complete_sale(&mut app.store.data, &loc, &uid, &cart, &method, disc) {
                Ok(no) => {
                    app.audit("sale.complete", &no);
                    app.toast(format!("{no} completed — {}", app.money(total)));
                    app.cart.clear();
                    app.pos_discount = 0.0;
                    app.save();
                }
                Err(e) => app.toast(e),
            }
        }
        if ui.button("Clear cart").clicked() {
            app.cart.clear();
        }
    });
}

pub fn sales(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Sales Register");
    ui.add_space(6.0);
    let total: f64 = d.sales.iter().map(|s| s.total).sum();
    let cogs: f64 = d.sales.iter().map(|s| s.cogs).sum();
    ui.horizontal_wrapped(|ui| {
        kpi(ui, "Sales", &app.money(total), &format!("{} receipts", d.sales.len()), crate::ui::theme::ok());
        kpi(ui, "Cost of goods sold", &app.money(cogs), "", crate::ui::theme::danger());
        kpi(ui, "Gross profit", &app.money(total - cogs), "", crate::ui::theme::info());
    });
    section(ui, "Receipts");
    table_header(ui, &["Receipt", "When", "Location", "Items", "Total", "Method", "Status"]);
    for s in d.sales.iter().rev() {
        let when = chrono::DateTime::from_timestamp_millis(s.t).map(|x| x.format("%d %b %H:%M").to_string()).unwrap_or_default();
        let items: String = s.lines.iter().map(|l| format!("{}×{}", d.product_name(&l.product_id), l.qty)).collect::<Vec<_>>().join(", ");
        ui.horizontal(|ui| {
            ui.label(format!("{:<12}", s.no));
            ui.label(format!("{when:<14}"));
            ui.label(format!("{:<14}", d.loc_name(&s.loc_id)));
            ui.label(format!("{:<28}", items));
            ui.label(format!("{:>10}", app.money(s.total)));
            ui.label(format!("{:<10}", s.method));
            badge(ui, &s.status, status_color(&s.status));
        });
    }
}

pub fn sales_orders(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Sales Order");
    ui.label("Customer orders on account are recorded as sales with method “On account”.");
    ui.add_space(6.0);
    let on_account: Vec<&Sale> = d.sales.iter().filter(|s| s.method == "On account").collect();
    if on_account.is_empty() {
        ui.label("No on-account sales yet. Use Point of Sale and choose “On account”.");
    }
    table_header(ui, &["Order", "When", "Location", "Total", "Status"]);
    for s in on_account {
        let when = chrono::DateTime::from_timestamp_millis(s.t).map(|x| x.format("%d %b %H:%M").to_string()).unwrap_or_default();
        ui.horizontal(|ui| {
            ui.label(format!("{:<12}", s.no));
            ui.label(format!("{when:<14}"));
            ui.label(format!("{:<14}", d.loc_name(&s.loc_id)));
            ui.label(format!("{:>10}", app.money(s.total)));
            badge(ui, &s.status, status_color(&s.status));
        });
    }
}

pub fn pricing(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Price List / Pricing Rule");
    ui.label("Edit the selling price of each product. Changes are saved immediately.");
    ui.add_space(6.0);
    table_header(ui, &["Product", "Category", "Cost", "Price", "Margin %"]);
    let mut changed = false;
    for p in &d.products {
        let mut price = p.price;
        ui.horizontal(|ui| {
            ui.label(format!("{:<22}", p.name));
            ui.label(format!("{:<10}", p.category));
            ui.label(format!("{:>10}", app.money(p.cost)));
            if ui.add(egui::DragValue::new(&mut price).speed(10.0).range(0.0..=10_000_000.0)).changed() {
                if let Some(x) = app.store.data.products.iter_mut().find(|x| x.id == p.id) {
                    x.price = price;
                }
                changed = true;
            }
            let margin = if price > 0.0 { (price - p.cost) / price * 100.0 } else { 0.0 };
            ui.label(format!("{margin:>6.1}%"));
        });
    }
    if changed {
        app.save();
    }
}

pub fn crm(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("CRM");
    ui.label("Customers are derived from on-account sales and walk-in receipts.");
    ui.add_space(6.0);
    let walkin: f64 = d.sales.iter().filter(|s| s.method != "On account").map(|s| s.total).sum();
    let account: f64 = d.sales.iter().filter(|s| s.method == "On account").map(|s| s.total).sum();
    ui.horizontal_wrapped(|ui| {
        kpi(ui, "Walk-in revenue", &app.money(walkin), "", crate::ui::theme::ok());
        kpi(ui, "On-account revenue", &app.money(account), "", crate::ui::theme::warn());
    });
    section(ui, "Recent customers / receipts");
    for s in d.sales.iter().rev().take(15) {
        ui.label(format!("{} · {} · {} · {}", s.no, d.loc_name(&s.loc_id), app.money(s.total), s.method));
    }
}

// ---------------------------------------------------------------------------
// Supply chain
// ---------------------------------------------------------------------------

pub fn procurement(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Procurement");
    ui.label("Create purchase orders, approve them, then receive goods.");
    ui.add_space(6.0);
    let loc = app.loc_id();
    let mut sup = app.fval("po_sup");
    if sup.is_empty() {
        sup = d.suppliers.first().map(|s| s.id.clone()).unwrap_or_default();
        app.set("po_sup", &sup);
    }
    let mut mat = app.fval("po_mat");
    if mat.is_empty() {
        mat = d.materials.first().map(|m| m.id.clone()).unwrap_or_default();
        app.set("po_mat", &mat);
    }
    ui.horizontal_wrapped(|ui| {
        ui.label("Supplier");
        egui::ComboBox::from_id_source("po_sup_cb").selected_text(d.supplier(&sup).map(|s| s.name.clone()).unwrap_or_default()).show_ui(ui, |ui| {
            for s in &d.suppliers {
                if ui.selectable_label(sup == s.id, &s.name).clicked() {
                    app.set("po_sup", &s.id);
                }
            }
        });
        ui.label("Material");
        egui::ComboBox::from_id_source("po_mat_cb").selected_text(d.material_name(&mat)).show_ui(ui, |ui| {
            for m in &d.materials {
                if ui.selectable_label(mat == m.id, &m.name).clicked() {
                    app.set("po_mat", &m.id);
                }
            }
        });
        let qty = app.text(ui, "po_qty", "Qty");
        let cost = app.text(ui, "po_cost", "Unit cost");
        if ui.button("Create PO").clicked() {
            let q = qty.trim().parse::<f64>().unwrap_or(0.0);
            let c = cost.trim().parse::<f64>().unwrap_or_else(|_| d.material(&mat).map(|m| m.cost).unwrap_or(0.0));
            if q <= 0.0 {
                app.toast("Enter a quantity");
            } else {
                let n = app.store.data.next_seq("po");
                let no = format!("PO-{:05}", n);
                app.store.data.purchase_orders.push(PurchaseOrder {
                    id: format!("po{n}"),
                    no: no.clone(),
                    supplier_id: sup.clone(),
                    loc_id: loc.clone(),
                    status: "pending-approval".into(),
                    created_at: now_ms(),
                    lines: vec![PoLine { material_id: mat.clone(), qty: q, unit_cost: c, received: 0.0 }],
                    note: String::new(),
                });
                app.audit("po.create", &no);
                app.toast(format!("{no} created — awaiting approval"));
                app.set("po_qty", "");
                app.save();
            }
        }
    });
    section(ui, "Purchase orders");
    table_header(ui, &["PO", "Supplier", "Location", "Lines", "Status", ""]);
    for po in d.purchase_orders.iter().rev() {
        let lines: String = po.lines.iter().map(|l| format!("{}×{}", l.qty, d.material_name(&l.material_id))).collect::<Vec<_>>().join(", ");
        ui.horizontal(|ui| {
            ui.label(format!("{:<12}", po.no));
            ui.label(format!("{:<24}", d.supplier(&po.supplier_id).map(|s| s.name.clone()).unwrap_or_default()));
            ui.label(format!("{:<14}", d.loc_name(&po.loc_id)));
            ui.label(format!("{:<26}", lines));
            badge(ui, &po.status, status_color(&po.status));
            if po.status == "pending-approval" || po.status == "pending-verify" {
                if ui.button("Approve").clicked() {
                    if let Some(p) = app.store.data.purchase_orders.iter_mut().find(|p| p.id == po.id) {
                        p.status = "ordered".into();
                    }
                    app.audit("po.approve", &po.no);
                    app.save();
                }
            }
            if po.status == "ordered" || po.status == "partial" {
                if ui.button("Receive").clicked() {
                    let uid = app.user_id().to_string();
                    match store::receive_po(&mut app.store.data, &po.id, &uid) {
                        Ok(bno) => {
                            app.audit("po.receive", &format!("{} → {}", po.no, bno));
                            app.toast(format!("{} received — bill {bno}", po.no));
                            app.save();
                        }
                        Err(e) => app.toast(e),
                    }
                }
            }
        });
    }
}

pub fn grns(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Goods received");
    ui.add_space(6.0);
    table_header(ui, &["When", "Location", "Item", "Qty", "Ref"]);
    for m in d.stock_log.iter().rev().filter(|m| m.reason == "Goods received") {
        let when = chrono::DateTime::from_timestamp_millis(m.t).map(|x| x.format("%d %b %H:%M").to_string()).unwrap_or_default();
        ui.horizontal(|ui| {
            ui.label(format!("{when:<14}"));
            ui.label(format!("{:<16}", d.loc_name(&m.loc_id)));
            ui.label(format!("{:<20}", d.material_name(&m.item_id)));
            ui.label(format!("{:>8.1}", m.qty));
            ui.label(&m.ref_no);
        });
    }
}

pub fn supplier_invoices(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Supplier invoices");
    ui.add_space(6.0);
    table_header(ui, &["Bill", "Supplier", "Amount", "Due", "Status", ""]);
    for b in d.bills.iter().rev() {
        let due = chrono::DateTime::from_timestamp_millis(b.due_at).map(|x| x.format("%d %b %Y").to_string()).unwrap_or_default();
        ui.horizontal(|ui| {
            ui.label(format!("{:<12}", b.no));
            ui.label(format!("{:<24}", d.supplier(&b.supplier_id).map(|s| s.name.clone()).unwrap_or_default()));
            ui.label(format!("{:>12}", app.money(b.amount)));
            ui.label(format!("{due:<12}"));
            badge(ui, if b.paid { "paid" } else { "pending" }, status_color(if b.paid { "paid" } else { "pending" }));
            if !b.paid && ui.button("Mark paid").clicked() {
                if let Some(x) = app.store.data.bills.iter_mut().find(|x| x.id == b.id) {
                    x.paid = true;
                }
                let _ = store::post_journal(
                    &mut app.store.data,
                    now_ms(),
                    &format!("Pay bill {}", b.no),
                    "payment",
                    vec![
                        JournalLine { account: "2000".into(), debit: b.amount, credit: 0.0 },
                        JournalLine { account: "1100".into(), debit: 0.0, credit: b.amount },
                    ],
                );
                app.audit("bill.pay", &b.no);
                app.save();
            }
        });
    }
}

pub fn supplier_returns(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Supplier returns");
    ui.label("Return materials to a supplier: stock is reduced and a credit is recorded.");
    ui.add_space(6.0);
    let loc = app.loc_id();
    let mut mat = app.fval("ret_mat");
    if mat.is_empty() {
        mat = d.materials.first().map(|m| m.id.clone()).unwrap_or_default();
        app.set("ret_mat", &mat);
    }
    ui.horizontal(|ui| {
        egui::ComboBox::from_id_source("ret_mat_cb").selected_text(d.material_name(&mat)).show_ui(ui, |ui| {
            for m in &d.materials {
                if ui.selectable_label(mat == m.id, &m.name).clicked() {
                    app.set("ret_mat", &m.id);
                }
            }
        });
        let qty = app.text(ui, "ret_qty", "Qty");
        if ui.button("Return to supplier").clicked() {
            let q = qty.trim().parse::<f64>().unwrap_or(0.0);
            if q <= 0.0 {
                app.toast("Enter a quantity");
            } else if d.qty(&loc, "m", &mat) + 1e-9 < q {
                app.toast("Not enough stock at this location");
            } else {
                let no = format!("RET-{:05}", app.store.data.next_seq("return"));
                store::move_stock(&mut app.store.data, &loc, "m", &mat, -q, "Supplier return", &no);
                app.audit("supplier.return", &no);
                app.toast(format!("{no} recorded"));
                app.set("ret_qty", "");
                app.save();
            }
        }
    });
    section(ui, "Returns");
    for m in d.stock_log.iter().rev().filter(|m| m.reason == "Supplier return") {
        ui.label(format!("{} · {} · {} {:.1}", m.ref_no, d.loc_name(&m.loc_id), d.material_name(&m.item_id), -m.qty));
    }
}

pub fn supplier_performance(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Supplier performance");
    ui.add_space(6.0);
    table_header(ui, &["Supplier", "Lead days", "Terms (days)", "Orders", "Received", "On-time %"]);
    for s in &d.suppliers {
        let orders: Vec<&PurchaseOrder> = d.purchase_orders.iter().filter(|p| p.supplier_id == s.id).collect();
        let received = orders.iter().filter(|p| p.status == "received").count();
        let pct = if orders.is_empty() { 0.0 } else { received as f64 / orders.len() as f64 * 100.0 };
        ui.horizontal(|ui| {
            ui.label(format!("{:<26}", s.name));
            ui.label(format!("{:>10}", s.lead_days));
            ui.label(format!("{:>14}", s.terms));
            ui.label(format!("{:>8}", orders.len()));
            ui.label(format!("{:>10}", received));
            ui.label(format!("{pct:>8.0}%"));
        });
    }
}

// ---------------------------------------------------------------------------
// Quality control
// ---------------------------------------------------------------------------

pub fn rejections(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Rejections");
    ui.label("Record rejected output and approve or reject the write-off.");
    ui.add_space(6.0);
    let loc = app.loc_id();
    let mut prod = app.fval("rej_prod");
    if prod.is_empty() {
        prod = d.products.first().map(|p| p.id.clone()).unwrap_or_default();
        app.set("rej_prod", &prod);
    }
    let mut reason = app.fval("rej_reason");
    if reason.is_empty() {
        reason = d.reasons.first().map(|r| r.id.clone()).unwrap_or_default();
        app.set("rej_reason", &reason);
    }
    ui.horizontal_wrapped(|ui| {
        egui::ComboBox::from_id_source("rej_prod_cb").selected_text(d.product_name(&prod)).show_ui(ui, |ui| {
            for p in &d.products {
                if ui.selectable_label(prod == p.id, &p.name).clicked() {
                    app.set("rej_prod", &p.id);
                }
            }
        });
        egui::ComboBox::from_id_source("rej_reason_cb").selected_text(d.reason(&reason).map(|r| r.name.clone()).unwrap_or_default()).show_ui(ui, |ui| {
            for r in &d.reasons {
                if ui.selectable_label(reason == r.id, &r.name).clicked() {
                    app.set("rej_reason", &r.id);
                }
            }
        });
        let qty = app.text(ui, "rej_qty", "Qty");
        let note = app.text(ui, "rej_note", "Note");
        if ui.button("Record rejection").clicked() {
            let q = qty.trim().parse::<f64>().unwrap_or(0.0);
            if q <= 0.0 {
                app.toast("Enter a quantity");
            } else {
                let n = app.store.data.next_seq("rejection");
                let no = format!("REJ-{:05}", n);
                let value = q * d.product(&prod).map(|p| p.cost).unwrap_or(0.0);
                app.store.data.rejections.push(Rejection {
                    id: format!("rj{n}"),
                    no: no.clone(),
                    t: now_ms(),
                    loc_id: loc.clone(),
                    product_id: prod.clone(),
                    qty: q,
                    reason_id: reason.clone(),
                    value,
                    status: "pending".into(),
                    note: note.trim().to_string(),
                });
                app.audit("rejection.create", &no);
                app.toast(format!("{no} recorded"));
                app.set("rej_qty", "");
                app.set("rej_note", "");
                app.save();
            }
        }
    });
    section(ui, "Rejections");
    table_header(ui, &["No", "Location", "Product", "Qty", "Reason", "Value", "Status", ""]);
    for r in d.rejections.iter().rev() {
        ui.horizontal(|ui| {
            ui.label(format!("{:<12}", r.no));
            ui.label(format!("{:<14}", d.loc_name(&r.loc_id)));
            ui.label(format!("{:<18}", d.product_name(&r.product_id)));
            ui.label(format!("{:>6.0}", r.qty));
            ui.label(format!("{:<12}", d.reason(&r.reason_id).map(|x| x.name.clone()).unwrap_or_default()));
            ui.label(format!("{:>10}", app.money(r.value)));
            badge(ui, &r.status, status_color(&r.status));
            if r.status == "pending" {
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
            }
        });
    }
}

pub fn qaqc(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("QA/QC incidents");
    ui.label("Quality incidents are the rejection records with a note, grouped by reason.");
    ui.add_space(6.0);
    let mut by_reason: std::collections::BTreeMap<String, (usize, f64)> = Default::default();
    for r in &d.rejections {
        let e = by_reason.entry(d.reason(&r.reason_id).map(|x| x.name.clone()).unwrap_or_default()).or_insert((0, 0.0));
        e.0 += 1;
        e.1 += r.value;
    }
    table_header(ui, &["Reason", "Incidents", "Value"]);
    for (name, (n, v)) in by_reason {
        ui.horizontal(|ui| {
            ui.label(format!("{name:<20}"));
            ui.label(format!("{n:>10}"));
            ui.label(format!("{:>12}", app.money(v)));
        });
    }
    section(ui, "Incident notes");
    for r in d.rejections.iter().filter(|r| !r.note.is_empty()) {
        ui.label(format!("{} · {} · {}", r.no, d.product_name(&r.product_id), r.note));
    }
}

pub fn qintel(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Quality intelligence");
    ui.add_space(6.0);
    let total_qty: f64 = d.rejections.iter().map(|r| r.qty).sum();
    let total_val: f64 = d.rejections.iter().map(|r| r.value).sum();
    let approved: f64 = d.rejections.iter().filter(|r| r.status == "approved").map(|r| r.value).sum();
    ui.horizontal_wrapped(|ui| {
        kpi(ui, "Rejected units", &format!("{total_qty:.0}"), "", crate::ui::theme::danger());
        kpi(ui, "Rejection value", &app.money(total_val), "", crate::ui::theme::warn());
        kpi(ui, "Approved write-off", &app.money(approved), "", crate::ui::theme::violet());
    });
    section(ui, "Rejections by product");
    let mut by_prod: Vec<(String, f64)> = Vec::new();
    for p in &d.products {
        let v: f64 = d.rejections.iter().filter(|r| r.product_id == p.id).map(|r| r.value).sum();
        if v > 0.0 {
            by_prod.push((p.name.clone(), v));
        }
    }
    bar_chart(ui, &by_prod, 150.0, crate::ui::theme::danger());
}

pub fn rework(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Rework");
    ui.label("Rejected items that can be reworked are returned to production.");
    ui.add_space(6.0);
    let reworkable: Vec<&Rejection> = d.rejections.iter().filter(|r| r.status == "approved" && !d.reason(&r.reason_id).map(|x| x.expiry).unwrap_or(false)).collect();
    if reworkable.is_empty() {
        ui.label("No approved reworkable rejections.");
    }
    for r in reworkable {
        ui.horizontal(|ui| {
            ui.label(format!("{} · {} × {} · {}", r.no, r.qty, d.product_name(&r.product_id), d.reason(&r.reason_id).map(|x| x.name.clone()).unwrap_or_default()));
            if ui.button("Return to stock").clicked() {
                let no = format!("RWK-{:05}", app.store.data.next_seq("rework"));
                store::move_stock(&mut app.store.data, &r.loc_id, "p", &r.product_id, r.qty, "Rework returned", &no);
                app.audit("rework.return", &no);
                app.toast(format!("{no}: {} returned to stock", r.qty));
                app.save();
            }
        });
    }
}

pub fn waste_dashboard(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Waste dashboard");
    ui.add_space(6.0);
    let mut by_loc: Vec<(String, f64)> = Vec::new();
    for l in &d.locations {
        let v: f64 = d.rejections.iter().filter(|r| r.loc_id == l.id).map(|r| r.value).sum();
        if v > 0.0 {
            by_loc.push((l.name.clone(), v));
        }
    }
    bar_chart(ui, &by_loc, 150.0, crate::ui::theme::danger());
    section(ui, "Waste by reason");
    let mut by_reason: Vec<(String, f64)> = Vec::new();
    for r in &d.reasons {
        let v: f64 = d.rejections.iter().filter(|x| x.reason_id == r.id).map(|x| x.value).sum();
        if v > 0.0 {
            by_reason.push((r.name.clone(), v));
        }
    }
    bar_chart(ui, &by_reason, 150.0, crate::ui::theme::warn());
}

pub fn reports(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Reports");
    ui.label("Export the main registers as CSV files into the app data folder.");
    ui.add_space(6.0);
    let dir = store::data_dir().join("exports");
    ui.label(format!("Export folder: {}", dir.display()));
    ui.add_space(6.0);
    ui.horizontal_wrapped(|ui| {
        if ui.button("Export sales CSV").clicked() {
            let mut s = String::from("receipt,date,location,total,cogs,method,status\n");
            for x in &d.sales {
                s.push_str(&format!("{},{},{},{:.2},{:.2},{},{}\n", x.no, x.t, d.loc_name(&x.loc_id), x.total, x.cogs, x.method, x.status));
            }
            app.toast(write_export(&dir, "sales.csv", &s));
        }
        if ui.button("Export stock CSV").clicked() {
            let mut s = String::from("location,type,item,qty\n");
            for (k, q) in &d.stock {
                let p: Vec<&str> = k.split('|').collect();
                if p.len() == 3 {
                    let name = if p[1] == "p" { d.product_name(p[2]) } else { d.material_name(p[2]) };
                    s.push_str(&format!("{},{},{},{:.2}\n", d.loc_name(p[0]), p[1], name, q));
                }
            }
            app.toast(write_export(&dir, "stock.csv", &s));
        }
        if ui.button("Export rejections CSV").clicked() {
            let mut s = String::from("no,location,product,qty,reason,value,status\n");
            for r in &d.rejections {
                s.push_str(&format!("{},{},{},{:.2},{},{:.2},{}\n", r.no, d.loc_name(&r.loc_id), d.product_name(&r.product_id), r.qty, d.reason(&r.reason_id).map(|x| x.name.clone()).unwrap_or_default(), r.value, r.status));
            }
            app.toast(write_export(&dir, "rejections.csv", &s));
        }
        if ui.button("Export trial balance CSV").clicked() {
            let mut s = String::from("code,account,debit,credit\n");
            for (code, name, dr, cr) in store::trial_balance(&d) {
                s.push_str(&format!("{code},{name},{dr:.2},{cr:.2}\n"));
            }
            app.toast(write_export(&dir, "trial_balance.csv", &s));
        }
    });
}

fn write_export(dir: &std::path::Path, name: &str, content: &str) -> String {
    let _ = std::fs::create_dir_all(dir);
    match std::fs::write(dir.join(name), content) {
        Ok(_) => format!("Exported {name}"),
        Err(e) => format!("Export failed: {e}"),
    }
}

// ---------------------------------------------------------------------------
// Distribution
// ---------------------------------------------------------------------------

pub fn deliveries(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Deliveries");
    ui.add_space(6.0);
    let locs: Vec<(String, String)> = d.locations.iter().map(|l| (l.id.clone(), l.name.clone())).collect();
    let mut from = app.fval("dlv_from");
    if from.is_empty() {
        from = locs.first().map(|x| x.0.clone()).unwrap_or_default();
        app.set("dlv_from", &from);
    }
    let mut to = app.fval("dlv_to");
    if to.is_empty() {
        to = locs.get(3).map(|x| x.0.clone()).unwrap_or_default();
        app.set("dlv_to", &to);
    }
    ui.horizontal_wrapped(|ui| {
        egui::ComboBox::from_id_source("dlv_from_cb").selected_text(d.loc_name(&from)).show_ui(ui, |ui| {
            for (id, name) in &locs {
                if ui.selectable_label(from == *id, name).clicked() {
                    app.set("dlv_from", id);
                }
            }
        });
        egui::ComboBox::from_id_source("dlv_to_cb").selected_text(d.loc_name(&to)).show_ui(ui, |ui| {
            for (id, name) in &locs {
                if ui.selectable_label(to == *id, name).clicked() {
                    app.set("dlv_to", id);
                }
            }
        });
        let driver = app.text(ui, "dlv_driver", "Driver");
        let items = app.text(ui, "dlv_items", "Items");
        if ui.button("Schedule delivery").clicked() {
            let n = app.store.data.next_seq("delivery");
            let no = format!("DLV-{:05}", n);
            app.store.data.deliveries.push(Delivery {
                id: format!("dl{n}"),
                no: no.clone(),
                t: now_ms(),
                from_loc: from.clone(),
                to_loc: to.clone(),
                status: "scheduled".into(),
                driver: if driver.trim().is_empty() { "Unassigned".into() } else { driver.trim().to_string() },
                items: items.trim().parse::<f64>().unwrap_or(0.0),
            });
            app.audit("delivery.schedule", &no);
            app.toast(format!("{no} scheduled"));
            app.save();
        }
    });
    section(ui, "Deliveries");
    table_header(ui, &["No", "From", "To", "Driver", "Items", "Status", ""]);
    for x in d.deliveries.iter().rev() {
        ui.horizontal(|ui| {
            ui.label(format!("{:<12}", x.no));
            ui.label(format!("{:<14}", d.loc_name(&x.from_loc)));
            ui.label(format!("{:<14}", d.loc_name(&x.to_loc)));
            ui.label(format!("{:<12}", x.driver));
            ui.label(format!("{:>6.0}", x.items));
            badge(ui, &x.status, status_color(&x.status));
            if x.status == "scheduled" && ui.button("Dispatch").clicked() {
                if let Some(y) = app.store.data.deliveries.iter_mut().find(|y| y.id == x.id) {
                    y.status = "in-transit".into();
                }
                app.save();
            }
            if x.status == "in-transit" && ui.button("Mark delivered").clicked() {
                if let Some(y) = app.store.data.deliveries.iter_mut().find(|y| y.id == x.id) {
                    y.status = "delivered".into();
                }
                app.save();
            }
        });
    }
}

pub fn routes(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Routes and fleet");
    ui.label("Fleet vehicles and the routes they serve.");
    ui.add_space(6.0);
    let vehicles = [("Van 1", "Route A: city centre"), ("Van 2", "Route B: north side"), ("Truck 1", "Route C: industrial park")];
    table_header(ui, &["Vehicle", "Route", "Driver", "Status"]);
    for (i, (v, r)) in vehicles.iter().enumerate() {
        let driver = d.employees.get(i).map(|e| e.name.clone()).unwrap_or_else(|| "Unassigned".into());
        ui.horizontal(|ui| {
            ui.label(format!("{v:<12}"));
            ui.label(format!("{r:<16}"));
            ui.label(format!("{driver:<16}"));
            badge(ui, if i == 0 { "in-transit" } else { "active" }, status_color(if i == 0 { "in-transit" } else { "active" }));
        });
    }
}

pub fn live_fleet(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Live Fleet");
    ui.label("Deliveries currently in transit.");
    ui.add_space(6.0);
    let active: Vec<&Delivery> = d.deliveries.iter().filter(|x| x.status == "in-transit").collect();
    if active.is_empty() {
        ui.label("No deliveries in transit.");
    }
    for x in active {
        ui.horizontal(|ui| {
            ui.label(format!("{} · {} → {} · driver {}", x.no, d.loc_name(&x.from_loc), d.loc_name(&x.to_loc), x.driver));
            badge(ui, "in-transit", status_color("in-transit"));
        });
    }
}

pub fn fleet_costs(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Fleet and costs");
    ui.add_space(6.0);
    let delivered = d.deliveries.iter().filter(|x| x.status == "delivered").count();
    let transit = d.deliveries.iter().filter(|x| x.status == "in-transit").count();
    ui.horizontal_wrapped(|ui| {
        kpi(ui, "Deliveries", &d.deliveries.len().to_string(), "", crate::ui::theme::info());
        kpi(ui, "In transit", &transit.to_string(), "", crate::ui::theme::warn());
        kpi(ui, "Delivered", &delivered.to_string(), "", crate::ui::theme::ok());
    });
    section(ui, "Estimated cost per delivery");
    ui.label("Fuel and driver cost are estimated at a flat rate per delivery for planning.");
    for x in &d.deliveries {
        ui.label(format!("{} · {} → {} · est. {}", x.no, d.loc_name(&x.from_loc), d.loc_name(&x.to_loc), app.money(15_000.0)));
    }
}

pub fn dist_reports(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Distribution reports");
    ui.add_space(6.0);
    let mut by_status: std::collections::BTreeMap<String, usize> = Default::default();
    for x in &d.deliveries {
        *by_status.entry(x.status.clone()).or_insert(0) += 1;
    }
    table_header(ui, &["Status", "Deliveries"]);
    for (s, n) in by_status {
        ui.horizontal(|ui| {
            ui.label(format!("{s:<14}"));
            ui.label(format!("{n:>10}"));
        });
    }
}
