//! Finance, HR, master data and system pages.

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
// Finance
// ---------------------------------------------------------------------------

pub fn finance_overview(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Finance overview");
    ui.add_space(6.0);
    let (income, expense, profit) = store::profit_and_loss(&d);
    let cash: f64 = d
        .journals
        .iter()
        .flat_map(|j| j.lines.iter())
        .filter(|l| l.account == "1000" || l.account == "1100")
        .map(|l| l.debit - l.credit)
        .sum();
    let ar: f64 = d.sales.iter().filter(|s| s.method == "On account").map(|s| s.total).sum();
    let ap: f64 = d.bills.iter().filter(|b| !b.paid).map(|b| b.amount).sum();
    ui.horizontal_wrapped(|ui| {
        kpi(ui, "Cash & bank", &app.money(cash), "ledger balance", crate::ui::theme::ok());
        kpi(ui, "Receivables", &app.money(ar), "on-account sales", crate::ui::theme::info());
        kpi(ui, "Payables", &app.money(ap), "unpaid bills", crate::ui::theme::danger());
        kpi(ui, "Income", &app.money(income), "", crate::ui::theme::violet());
        kpi(ui, "Expenses", &app.money(expense), "", crate::ui::theme::warn());
        kpi(ui, "Net profit", &app.money(profit), "", crate::ui::theme::teal());
    });
    section(ui, "Trial balance");
    table_header(ui, &["Code", "Account", "Debit", "Credit"]);
    for (code, name, dr, cr) in store::trial_balance(&d) {
        ui.horizontal(|ui| {
            ui.label(format!("{code:<8}"));
            ui.label(format!("{name:<26}"));
            ui.label(format!("{:>12}", app.money(dr)));
            ui.label(format!("{:>12}", app.money(cr)));
        });
    }
}

pub fn payables(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Payables");
    ui.add_space(6.0);
    let total: f64 = d.bills.iter().filter(|b| !b.paid).map(|b| b.amount).sum();
    ui.label(RichText::new(format!("Outstanding: {}", app.money(total))).strong());
    ui.add_space(6.0);
    table_header(ui, &["Bill", "Supplier", "Amount", "Due", "Status"]);
    for b in &d.bills {
        let due = chrono::DateTime::from_timestamp_millis(b.due_at).map(|x| x.format("%d %b %Y").to_string()).unwrap_or_default();
        ui.horizontal(|ui| {
            ui.label(format!("{:<12}", b.no));
            ui.label(format!("{:<24}", d.supplier(&b.supplier_id).map(|s| s.name.clone()).unwrap_or_default()));
            ui.label(format!("{:>12}", app.money(b.amount)));
            ui.label(format!("{due:<12}"));
            badge(ui, if b.paid { "paid" } else { "pending" }, status_color(if b.paid { "paid" } else { "pending" }));
        });
    }
}

pub fn receivables(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Receivables");
    ui.add_space(6.0);
    let total: f64 = d.sales.iter().filter(|s| s.method == "On account").map(|s| s.total).sum();
    ui.label(RichText::new(format!("Outstanding: {}", app.money(total))).strong());
    ui.add_space(6.0);
    table_header(ui, &["Receipt", "Location", "Total", "Status"]);
    for s in d.sales.iter().filter(|s| s.method == "On account") {
        ui.horizontal(|ui| {
            ui.label(format!("{:<12}", s.no));
            ui.label(format!("{:<16}", d.loc_name(&s.loc_id)));
            ui.label(format!("{:>12}", app.money(s.total)));
            badge(ui, &s.status, status_color(&s.status));
        });
    }
}

pub fn tax(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("VAT");
    ui.add_space(6.0);
    let rate = d.settings.vat_rate;
    let sales: f64 = d.sales.iter().map(|s| s.total).sum();
    let vat = sales * rate / (100.0 + rate);
    ui.horizontal_wrapped(|ui| {
        kpi(ui, "VAT rate", &format!("{rate:.1}%"), "inclusive", crate::ui::theme::info());
        kpi(ui, "Gross sales", &app.money(sales), "", crate::ui::theme::ok());
        kpi(ui, "VAT collected", &app.money(vat), "output VAT", crate::ui::theme::warn());
    });
    section(ui, "VAT by location");
    let mut by_loc: Vec<(String, f64)> = Vec::new();
    for l in &d.locations {
        let s: f64 = d.sales.iter().filter(|x| x.loc_id == l.id).map(|x| x.total).sum();
        if s > 0.0 {
            by_loc.push((l.name.clone(), s * rate / (100.0 + rate)));
        }
    }
    bar_chart(ui, &by_loc, 150.0, crate::ui::theme::warn());
}

pub fn fx(app: &mut App, ui: &mut egui::Ui) {
    ui.heading("Currencies");
    ui.label("Reporting currency and indicative exchange rates (editable in Settings).");
    ui.add_space(6.0);
    let cur = app.currency().to_string();
    table_header(ui, &["Currency", "Rate to reporting currency", "Reporting"]);
    // Indicative units of each currency per 1 USD. Replace with your own rates before relying on them.
    let per_usd = [("USD", 1.0), ("EUR", 0.92), ("GBP", 0.79), ("NGN", 1500.0)];
    let base = per_usd.iter().find(|(c, _)| *c == cur).map(|(_, v)| *v);
    for (code, units) in per_usd {
        ui.horizontal(|ui| {
            ui.label(format!("{code:<8}"));
            match base {
                Some(b) => ui.label(format!("{:<26.5}", b / units)),
                None => ui.label(format!("{:<26}", "choose a reporting currency")),
            };
            if code == cur {
                badge(ui, "reporting", crate::ui::theme::ok());
            }
        });
    }
}

pub fn assets(app: &mut App, ui: &mut egui::Ui) {
    ui.heading("Fixed assets");
    ui.label("Ovens, vehicles and equipment. Straight-line depreciation over 5 years.");
    ui.add_space(6.0);
    let assets = [("Oven 1", 1_200_000.0, 2), ("Oven 2", 1_200_000.0, 1), ("Delivery van", 3_500_000.0, 3), ("Mixer", 450_000.0, 1)];
    table_header(ui, &["Asset", "Cost", "Age (yrs)", "Annual depreciation", "Book value"]);
    for (name, cost, age) in assets {
        let annual = cost / 5.0;
        let book = (cost - annual * age as f64).max(0.0);
        ui.horizontal(|ui| {
            ui.label(format!("{name:<16}"));
            ui.label(format!("{:>12}", app.money(cost)));
            ui.label(format!("{age:>10}"));
            ui.label(format!("{:>20}", app.money(annual)));
            ui.label(format!("{:>12}", app.money(book)));
        });
    }
}

pub fn journals(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Journal entries");
    ui.label("Manual journal: debits must equal credits.");
    ui.add_space(6.0);
    let mut debit_acct = app.fval("je_dr");
    if debit_acct.is_empty() {
        debit_acct = "1000".into();
        app.set("je_dr", "1000");
    }
    let mut credit_acct = app.fval("je_cr");
    if credit_acct.is_empty() {
        credit_acct = "4000".into();
        app.set("je_cr", "4000");
    }
    ui.horizontal_wrapped(|ui| {
        ui.label("Debit");
        egui::ComboBox::from_id_source("je_dr_cb").selected_text(format!("{debit_acct} {}", d.accounts.iter().find(|a| a.code == debit_acct).map(|a| a.name.clone()).unwrap_or_default())).show_ui(ui, |ui| {
            for a in &d.accounts {
                if ui.selectable_label(debit_acct == a.code, format!("{} {}", a.code, a.name)).clicked() {
                    app.set("je_dr", &a.code);
                }
            }
        });
        ui.label("Credit");
        egui::ComboBox::from_id_source("je_cr_cb").selected_text(format!("{credit_acct} {}", d.accounts.iter().find(|a| a.code == credit_acct).map(|a| a.name.clone()).unwrap_or_default())).show_ui(ui, |ui| {
            for a in &d.accounts {
                if ui.selectable_label(credit_acct == a.code, format!("{} {}", a.code, a.name)).clicked() {
                    app.set("je_cr", &a.code);
                }
            }
        });
        let amount = app.text(ui, "je_amt", "Amount");
        let memo = app.text(ui, "je_memo", "Memo");
        if ui.button("Post journal").clicked() {
            let amt = amount.trim().parse::<f64>().unwrap_or(0.0);
            if amt <= 0.0 {
                app.toast("Enter an amount");
            } else {
                let lines = vec![
                    JournalLine { account: debit_acct.clone(), debit: amt, credit: 0.0 },
                    JournalLine { account: credit_acct.clone(), debit: 0.0, credit: amt },
                ];
                match store::post_journal(&mut app.store.data, now_ms(), if memo.trim().is_empty() { "Manual journal" } else { memo.trim() }, "manual", lines) {
                    Ok(no) => {
                        app.audit("journal.post", &no);
                        app.toast(format!("{no} posted"));
                        app.set("je_amt", "");
                        app.save();
                    }
                    Err(e) => app.toast(e),
                }
            }
        }
    });
    section(ui, "Journal list");
    for j in d.journals.iter().rev() {
        let date = chrono::DateTime::from_timestamp_millis(j.date).map(|x| x.format("%d %b %Y").to_string()).unwrap_or_default();
        let dr: f64 = j.lines.iter().map(|l| l.debit).sum();
        ui.horizontal(|ui| {
            ui.label(format!("{:<12}", j.no));
            ui.label(format!("{date:<12}"));
            ui.label(format!("{:<28}", j.memo));
            ui.label(format!("{:>12}", app.money(dr)));
            badge(ui, &j.source, crate::ui::theme::neutral());
        });
    }
}

pub fn accounts(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Chart of accounts");
    ui.add_space(6.0);
    table_header(ui, &["Code", "Account", "Type"]);
    for a in &d.accounts {
        ui.horizontal(|ui| {
            ui.label(format!("{:<8}", a.code));
            ui.label(format!("{:<28}", a.name));
            ui.label(&a.kind);
        });
    }
}

pub fn statements(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Statements");
    ui.add_space(6.0);
    let (income, expense, profit) = store::profit_and_loss(&d);
    section(ui, "Profit and loss");
    ui.label(format!("Income: {}", app.money(income)));
    ui.label(format!("Expenses: {}", app.money(expense)));
    ui.label(RichText::new(format!("Net profit: {}", app.money(profit))).strong());
    section(ui, "Balance sheet (from ledger)");
    let mut assets = 0.0;
    let mut liab = 0.0;
    let mut equity = 0.0;
    for j in &d.journals {
        for l in &j.lines {
            let kind = d.accounts.iter().find(|a| a.code == l.account).map(|a| a.kind.as_str());
            match kind {
                Some("Asset") => assets += l.debit - l.credit,
                Some("Liability") => liab += l.credit - l.debit,
                Some("Equity") => equity += l.credit - l.debit,
                _ => {}
            }
        }
    }
    ui.label(format!("Assets: {}", app.money(assets)));
    ui.label(format!("Liabilities: {}", app.money(liab)));
    ui.label(format!("Equity: {}", app.money(equity)));
    ui.label(format!("Liabilities + equity: {}", app.money(liab + equity)));
}

pub fn gl_report(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("General ledger");
    ui.add_space(6.0);
    for a in &d.accounts {
        let mut lines: Vec<(&Journal, &JournalLine)> = Vec::new();
        for j in &d.journals {
            for l in &j.lines {
                if l.account == a.code {
                    lines.push((j, l));
                }
            }
        }
        if lines.is_empty() {
            continue;
        }
        section(ui, &format!("{} — {}", a.code, a.name));
        for (j, l) in lines {
            let date = chrono::DateTime::from_timestamp_millis(j.date).map(|x| x.format("%d %b").to_string()).unwrap_or_default();
            ui.label(format!("{date} · {} · {} · debit {} · credit {}", j.no, j.memo, app.money(l.debit), app.money(l.credit)));
        }
    }
}

pub fn cash_plan(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Cash plan");
    ui.label("Expected inflows (receivables) and outflows (unpaid bills) over the next 30 days.");
    ui.add_space(6.0);
    let inflow: f64 = d.sales.iter().filter(|s| s.method == "On account").map(|s| s.total).sum();
    let outflow: f64 = d.bills.iter().filter(|b| !b.paid).map(|b| b.amount).sum();
    ui.horizontal_wrapped(|ui| {
        kpi(ui, "Expected inflows", &app.money(inflow), "", crate::ui::theme::ok());
        kpi(ui, "Expected outflows", &app.money(outflow), "", crate::ui::theme::danger());
        kpi(ui, "Net", &app.money(inflow - outflow), "", crate::ui::theme::info());
    });
}

pub fn budget(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Budget vs actual");
    ui.add_space(6.0);
    let (income, expense, _) = store::profit_and_loss(&d);
    let budget_income = 2_000_000.0;
    let budget_expense = 1_200_000.0;
    table_header(ui, &["Line", "Budget", "Actual", "Variance"]);
    for (name, b, a) in [("Income", budget_income, income), ("Expenses", budget_expense, expense)] {
        ui.horizontal(|ui| {
            ui.label(format!("{name:<12}"));
            ui.label(format!("{:>12}", app.money(b)));
            ui.label(format!("{:>12}", app.money(a)));
            ui.label(format!("{:>+12}", app.money(a - b)));
        });
    }
}

pub fn profitability(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Profitability");
    ui.add_space(6.0);
    let mut by_prod: Vec<(String, f64, f64)> = Vec::new();
    for p in &d.products {
        let mut rev = 0.0;
        let mut cost = 0.0;
        for s in &d.sales {
            for l in &s.lines {
                if l.product_id == p.id {
                    rev += l.qty * l.price;
                    cost += l.qty * l.cost;
                }
            }
        }
        if rev > 0.0 {
            by_prod.push((p.name.clone(), rev, rev - cost));
        }
    }
    by_prod.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
    table_header(ui, &["Product", "Revenue", "Gross profit", "Margin %"]);
    for (name, rev, gp) in by_prod {
        ui.horizontal(|ui| {
            ui.label(format!("{name:<22}"));
            ui.label(format!("{:>12}", app.money(rev)));
            ui.label(format!("{:>12}", app.money(gp)));
            ui.label(format!("{:>8.1}%", if rev > 0.0 { gp / rev * 100.0 } else { 0.0 }));
        });
    }
}

pub fn waste_cost(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Cost of waste");
    ui.add_space(6.0);
    let approved: f64 = d.rejections.iter().filter(|r| r.status == "approved").map(|r| r.value).sum();
    let pending: f64 = d.rejections.iter().filter(|r| r.status == "pending").map(|r| r.value).sum();
    ui.horizontal_wrapped(|ui| {
        kpi(ui, "Approved waste", &app.money(approved), "written off", crate::ui::theme::danger());
        kpi(ui, "Pending waste", &app.money(pending), "awaiting decision", crate::ui::theme::warn());
    });
    section(ui, "Waste by product");
    let mut by_prod: Vec<(String, f64)> = Vec::new();
    for p in &d.products {
        let v: f64 = d.rejections.iter().filter(|r| r.product_id == p.id).map(|r| r.value).sum();
        if v > 0.0 {
            by_prod.push((p.name.clone(), v));
        }
    }
    bar_chart(ui, &by_prod, 150.0, crate::ui::theme::danger());
}

// ---------------------------------------------------------------------------
// People / HR
// ---------------------------------------------------------------------------

pub fn people(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Staff");
    ui.add_space(6.0);
    table_header(ui, &["Name", "Role", "Location", "Salary", "Status"]);
    for e in &d.employees {
        ui.horizontal(|ui| {
            ui.label(format!("{:<18}", e.name));
            ui.label(format!("{:<18}", e.role));
            ui.label(format!("{:<16}", d.loc_name(&e.loc_id)));
            ui.label(format!("{:>12}", app.money(e.salary)));
            badge(ui, if e.active { "active" } else { "inactive" }, status_color(if e.active { "active" } else { "inactive" }));
        });
    }
}

pub fn roster(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Roster and attendance");
    ui.label("Weekly roster: each employee is assigned to a shift.");
    ui.add_space(6.0);
    let shifts = ["Morning", "Afternoon", "Night", "Off"];
    table_header(ui, &["Employee", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    for (i, e) in d.employees.iter().enumerate() {
        ui.horizontal(|ui| {
            ui.label(format!("{:<18}", e.name));
            for day in 0..7 {
                ui.label(format!("{:<10}", shifts[(i + day) % shifts.len()]));
            }
        });
    }
}

pub fn payroll(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Payroll");
    ui.label("Monthly payroll: pension 8%, PAYE 7% of taxable pay.");
    ui.add_space(6.0);
    table_header(ui, &["Employee", "Gross", "Pension", "PAYE", "Net"]);
    let mut total_net = 0.0;
    for e in &d.employees {
        let (gross, pension, paye, net) = store::payroll_line(e.salary);
        total_net += net;
        ui.horizontal(|ui| {
            ui.label(format!("{:<18}", e.name));
            ui.label(format!("{:>12}", app.money(gross)));
            ui.label(format!("{:>12}", app.money(pension)));
            ui.label(format!("{:>12}", app.money(paye)));
            ui.label(format!("{:>12}", app.money(net)));
        });
    }
    ui.separator();
    ui.label(RichText::new(format!("Total net pay: {}", app.money(total_net))).strong());
    ui.add_space(6.0);
    if ui.button("Post payroll journal").clicked() {
        let gross: f64 = d.employees.iter().map(|e| e.salary).sum();
        let net: f64 = d.employees.iter().map(|e| store::payroll_line(e.salary).3).sum();
        let deductions = gross - net;
        let lines = vec![
            JournalLine { account: "5200".into(), debit: gross, credit: 0.0 },
            JournalLine { account: "1100".into(), debit: 0.0, credit: net },
            JournalLine { account: "2100".into(), debit: 0.0, credit: deductions },
        ];
        match store::post_journal(&mut app.store.data, now_ms(), "Monthly payroll", "payroll", lines) {
            Ok(no) => {
                app.audit("payroll.post", &no);
                app.toast(format!("{no} posted"));
                app.save();
            }
            Err(e) => app.toast(e),
        }
    }
}

pub fn hr_overview(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("HR overview");
    ui.add_space(6.0);
    let active = d.employees.iter().filter(|e| e.active).count();
    let payroll: f64 = d.employees.iter().map(|e| e.salary).sum();
    let pending_leave = d.leaves.iter().filter(|l| l.status == "pending").count();
    ui.horizontal_wrapped(|ui| {
        kpi(ui, "Employees", &active.to_string(), "active", crate::ui::theme::info());
        kpi(ui, "Monthly payroll", &app.money(payroll), "gross", crate::ui::theme::ok());
        kpi(ui, "Pending leave", &pending_leave.to_string(), "", crate::ui::theme::warn());
    });
}

pub fn hr_employees(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Employees");
    ui.label("Add an employee to the HR register.");
    ui.add_space(6.0);
    ui.horizontal_wrapped(|ui| {
        let name = app.text(ui, "emp_name", "Full name");
        let role = app.text(ui, "emp_role", "Role");
        let salary = app.text(ui, "emp_salary", "Salary");
        if ui.button("Add employee").clicked() && !name.trim().is_empty() {
            let n = app.store.data.next_seq("employee");
            let loc = app.loc_id();
            app.store.data.employees.push(Employee {
                id: format!("e{n}"),
                name: name.trim().to_string(),
                role: if role.trim().is_empty() { "Staff".into() } else { role.trim().to_string() },
                loc_id: loc,
                salary: salary.trim().parse::<f64>().unwrap_or(0.0),
                active: true,
            });
            app.audit("employee.add", name.trim());
            app.set("emp_name", "");
            app.set("emp_role", "");
            app.set("emp_salary", "");
            app.save();
        }
    });
    section(ui, "Register");
    for e in &d.employees {
        ui.label(format!("{} · {} · {} · {}", e.name, e.role, d.loc_name(&e.loc_id), app.money(e.salary)));
    }
}

pub fn hr_leave(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Leave");
    ui.add_space(6.0);
    let mut emp = app.fval("lv_emp");
    if emp.is_empty() {
        emp = d.employees.first().map(|e| e.id.clone()).unwrap_or_default();
        app.set("lv_emp", &emp);
    }
    ui.horizontal_wrapped(|ui| {
        egui::ComboBox::from_id_source("lv_emp_cb").selected_text(d.employees.iter().find(|e| e.id == emp).map(|e| e.name.clone()).unwrap_or_default()).show_ui(ui, |ui| {
            for e in &d.employees {
                if ui.selectable_label(emp == e.id, &e.name).clicked() {
                    app.set("lv_emp", &e.id);
                }
            }
        });
        let from = app.text(ui, "lv_from", "From (YYYY-MM-DD)");
        let to = app.text(ui, "lv_to", "To (YYYY-MM-DD)");
        let kind = app.text(ui, "lv_kind", "Type");
        if ui.button("Request leave").clicked() {
            let n = app.store.data.next_seq("leave");
            app.store.data.leaves.push(LeaveRequest {
                id: format!("lv{n}"),
                employee_id: emp.clone(),
                from: from.trim().to_string(),
                to: to.trim().to_string(),
                kind: if kind.trim().is_empty() { "Annual".into() } else { kind.trim().to_string() },
                status: "pending".into(),
            });
            app.save();
        }
    });
    section(ui, "Requests");
    for l in d.leaves.iter().rev() {
        let name = d.employees.iter().find(|e| e.id == l.employee_id).map(|e| e.name.clone()).unwrap_or_default();
        ui.horizontal(|ui| {
            ui.label(format!("{name} · {} → {} · {}", l.from, l.to, l.kind));
            badge(ui, &l.status, status_color(&l.status));
            if l.status == "pending" {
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
            }
        });
    }
}

pub fn hr_recruitment(_app: &mut App, ui: &mut egui::Ui) {
    ui.heading("Recruitment");
    ui.label("Open roles and candidates.");
    ui.add_space(6.0);
    table_header(ui, &["Role", "Location", "Stage", "Candidates"]);
    for (role, loc, stage, n) in [("Baker", "Bakery 1", "Interview", 3), ("Till Operator", "Outlet 1", "Screening", 5), ("Delivery Runner", "Warehouse 1", "Offer", 1)] {
        ui.horizontal(|ui| {
            ui.label(format!("{role:<16}"));
            ui.label(format!("{loc:<14}"));
            ui.label(format!("{stage:<12}"));
            ui.label(format!("{n}"));
        });
    }
}

pub fn hr_reviews(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Performance reviews");
    ui.add_space(6.0);
    table_header(ui, &["Employee", "Role", "Review period", "Rating"]);
    for (i, e) in d.employees.iter().enumerate() {
        ui.horizontal(|ui| {
            ui.label(format!("{:<18}", e.name));
            ui.label(format!("{:<18}", e.role));
            ui.label("2026 H2");
            ui.label(format!("{}/5", 3 + (i % 3)));
        });
    }
}

pub fn hr_records(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Records and training");
    ui.add_space(6.0);
    table_header(ui, &["Employee", "Record", "Status"]);
    for e in &d.employees {
        ui.horizontal(|ui| {
            ui.label(format!("{:<18}", e.name));
            ui.label("Food safety training");
            badge(ui, "active", status_color("active"));
        });
    }
}

// ---------------------------------------------------------------------------
// Master data
// ---------------------------------------------------------------------------

pub fn products(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Products");
    ui.label("Finished goods sold at outlets.");
    ui.add_space(6.0);
    ui.horizontal_wrapped(|ui| {
        let name = app.text(ui, "pr_name", "Name");
        let cat = app.text(ui, "pr_cat", "Category");
        let cost = app.text(ui, "pr_cost", "Cost");
        let price = app.text(ui, "pr_price", "Price");
        if ui.button("Add product").clicked() && !name.trim().is_empty() {
            let n = app.store.data.next_seq("product");
            app.store.data.products.push(Product {
                id: format!("p{n}"),
                code: format!("PRD-{:03}", n),
                name: name.trim().to_string(),
                category: if cat.trim().is_empty() { "Bread".into() } else { cat.trim().to_string() },
                cost: cost.trim().parse::<f64>().unwrap_or(0.0),
                price: price.trim().parse::<f64>().unwrap_or(0.0),
                active: true,
            });
            app.audit("product.add", name.trim());
            app.set("pr_name", "");
            app.save();
        }
    });
    section(ui, "Catalogue");
    table_header(ui, &["Code", "Name", "Category", "Cost", "Price", "Active"]);
    for p in &d.products {
        ui.horizontal(|ui| {
            ui.label(format!("{:<10}", p.code));
            ui.label(format!("{:<22}", p.name));
            ui.label(format!("{:<10}", p.category));
            ui.label(format!("{:>10}", app.money(p.cost)));
            ui.label(format!("{:>10}", app.money(p.price)));
            badge(ui, if p.active { "active" } else { "inactive" }, status_color(if p.active { "active" } else { "inactive" }));
        });
    }
}

pub fn materials(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Materials");
    ui.label("Raw materials and packaging.");
    ui.add_space(6.0);
    ui.horizontal_wrapped(|ui| {
        let name = app.text(ui, "mt_name", "Name");
        let unit = app.text(ui, "mt_unit", "Unit");
        let cost = app.text(ui, "mt_cost", "Cost");
        let reorder = app.text(ui, "mt_reorder", "Reorder level");
        if ui.button("Add material").clicked() && !name.trim().is_empty() {
            let n = app.store.data.next_seq("material");
            app.store.data.materials.push(Material {
                id: format!("m{n}"),
                name: name.trim().to_string(),
                unit: if unit.trim().is_empty() { "kg".into() } else { unit.trim().to_string() },
                cost: cost.trim().parse::<f64>().unwrap_or(0.0),
                reorder_level: reorder.trim().parse::<f64>().unwrap_or(0.0),
            });
            app.audit("material.add", name.trim());
            app.set("mt_name", "");
            app.save();
        }
    });
    section(ui, "Materials");
    table_header(ui, &["Name", "Unit", "Cost", "Reorder level"]);
    for m in &d.materials {
        ui.horizontal(|ui| {
            ui.label(format!("{:<22}", m.name));
            ui.label(format!("{:<8}", m.unit));
            ui.label(format!("{:>10}", app.money(m.cost)));
            ui.label(format!("{:>14.1}", m.reorder_level));
        });
    }
}

pub fn suppliers(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Suppliers");
    ui.add_space(6.0);
    ui.horizontal_wrapped(|ui| {
        let name = app.text(ui, "sp_name", "Name");
        let phone = app.text(ui, "sp_phone", "Phone");
        let lead = app.text(ui, "sp_lead", "Lead days");
        let terms = app.text(ui, "sp_terms", "Terms (days)");
        if ui.button("Add supplier").clicked() && !name.trim().is_empty() {
            let n = app.store.data.next_seq("supplier");
            app.store.data.suppliers.push(Supplier {
                id: format!("s{n}"),
                name: name.trim().to_string(),
                phone: phone.trim().to_string(),
                lead_days: lead.trim().parse::<i64>().unwrap_or(7),
                terms: terms.trim().parse::<i64>().unwrap_or(14),
            });
            app.audit("supplier.add", name.trim());
            app.set("sp_name", "");
            app.save();
        }
    });
    section(ui, "Suppliers");
    table_header(ui, &["Name", "Phone", "Lead days", "Terms"]);
    for s in &d.suppliers {
        ui.horizontal(|ui| {
            ui.label(format!("{:<26}", s.name));
            ui.label(format!("{:<18}", s.phone));
            ui.label(format!("{:>10}", s.lead_days));
            ui.label(format!("{:>8}", s.terms));
        });
    }
}

pub fn locations(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Locations");
    ui.add_space(6.0);
    table_header(ui, &["Code", "Name", "Type", "Status"]);
    for l in &d.locations {
        ui.horizontal(|ui| {
            ui.label(format!("{:<10}", l.code));
            ui.label(format!("{:<22}", l.name));
            ui.label(format!("{:<26}", l.kind));
            badge(ui, if l.active { "active" } else { "inactive" }, status_color(if l.active { "active" } else { "inactive" }));
        });
    }
}

pub fn reasons(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Reason codes");
    ui.add_space(6.0);
    table_header(ui, &["Code", "Reason", "Expiry-related"]);
    for r in &d.reasons {
        ui.horizontal(|ui| {
            ui.label(format!("{:<10}", r.code));
            ui.label(format!("{:<20}", r.name));
            ui.label(if r.expiry { "yes" } else { "no" });
        });
    }
}

// ---------------------------------------------------------------------------
// System
// ---------------------------------------------------------------------------

pub fn users(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Users");
    ui.label("Create a user account. The password is hashed with scrypt before it is stored.");
    ui.add_space(6.0);
    ui.horizontal_wrapped(|ui| {
        let username = app.text(ui, "us_username", "Username");
        let name = app.text(ui, "us_name", "Full name");
        let pass = app.text(ui, "us_pass", "Password");
        let mut role = app.fval("us_role");
        if role.is_empty() {
            role = "Baker".into();
            app.set("us_role", &role);
        }
        egui::ComboBox::from_id_source("us_role_cb").selected_text(&role).show_ui(ui, |ui| {
            for r in ROLES {
                if ui.selectable_label(role == *r, *r).clicked() {
                    app.set("us_role", r);
                }
            }
        });
        if ui.button("Create user").clicked() {
            if username.trim().is_empty() {
                app.toast("Username required");
            } else if let Some(problem) = store::password_problem(&pass) {
                app.toast(problem);
            } else if d.users.iter().any(|u| u.username == username.trim()) {
                app.toast("That username already exists");
            } else {
                let id = app.store.data.new_user_id();
                let salt = store::new_salt();
                let hash = store::hash_password(&pass, &salt);
                app.store.data.users.push(User {
                    id,
                    username: username.trim().to_string(),
                    name: if name.trim().is_empty() { username.trim().to_string() } else { name.trim().to_string() },
                    role: app.fval("us_role"),
                    loc_id: None,
                    active: true,
                    salt,
                    password_hash: hash,
                    must_change: false,
                });
                app.audit("user.create", username.trim());
                app.set("us_username", "");
                app.set("us_pass", "");
                app.save();
            }
        }
    });
    section(ui, "Accounts");
    table_header(ui, &["Username", "Name", "Role", "Location", "Status"]);
    for u in &d.users {
        ui.horizontal(|ui| {
            ui.label(format!("{:<16}", u.username));
            ui.label(format!("{:<20}", u.name));
            ui.label(format!("{:<20}", u.role));
            ui.label(format!("{:<14}", u.loc_id.as_ref().map(|l| d.loc_name(l)).unwrap_or_else(|| "—".into())));
            badge(ui, if u.active { "active" } else { "inactive" }, status_color(if u.active { "active" } else { "inactive" }));
        });
    }
}

pub fn dept_access(_app: &mut App, ui: &mut egui::Ui) {
    ui.heading("Department access");
    ui.label("Which modules each role can open (the platform's department-to-module map).");
    ui.add_space(6.0);
    for role in ROLES {
        let mods = dept_modules(role);
        let text = match mods {
            None => "All modules".to_string(),
            Some(m) => m.join(", "),
        };
        ui.horizontal_wrapped(|ui| {
            ui.label(RichText::new(format!("{role:<20}")).strong());
            ui.label(text);
        });
    }
}

pub fn packages(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Packages");
    ui.label("Edition of the platform enabled on this desktop.");
    ui.add_space(6.0);
    for (name, desc) in [
        ("lite", "Stock, POS and basic reports"),
        ("standard", "Adds manufacturing, procurement and quality"),
        ("full", "All modules including finance, HR and distribution"),
    ] {
        ui.horizontal(|ui| {
            let selected = d.settings.edition == name;
            if ui.selectable_label(selected, name).clicked() {
                app.store.data.settings.edition = name.into();
                app.save();
            }
            ui.label(desc);
        });
    }
}

pub fn audit(app: &mut App, ui: &mut egui::Ui) {
    let d = app.store.data.clone();
    ui.heading("Audit trail");
    ui.add_space(6.0);
    table_header(ui, &["When", "User", "Action", "Detail"]);
    for a in d.audit.iter().rev().take(200) {
        let when = chrono::DateTime::from_timestamp_millis(a.t).map(|x| x.format("%d %b %H:%M:%S").to_string()).unwrap_or_default();
        let who = d.user(&a.user_id).map(|u| u.username.clone()).unwrap_or_else(|| a.user_id.clone());
        ui.horizontal(|ui| {
            ui.label(format!("{when:<18}"));
            ui.label(format!("{who:<16}"));
            ui.label(format!("{:<18}", a.action));
            ui.label(&a.detail);
        });
    }
}

pub fn settings(app: &mut App, ui: &mut egui::Ui) {
    ui.heading("Settings");
    ui.add_space(6.0);
    let mut changed = false;
    ui.horizontal(|ui| {
        ui.label("Company");
        changed |= ui.text_edit_singleline(&mut app.store.data.settings.company).changed();
    });
    ui.horizontal(|ui| {
        ui.label("Currency");
        egui::ComboBox::from_id_source("set_cur").selected_text(if app.store.data.settings.currency.is_empty() { "(choose)".to_string() } else { app.store.data.settings.currency.clone() }).show_ui(ui, |ui| {
            for c in ["USD", "EUR", "GBP", "NGN"] {
                if ui.selectable_label(app.store.data.settings.currency == c, c).clicked() {
                    app.store.data.settings.currency = c.into();
                    changed = true;
                }
            }
        });
    });
    ui.horizontal(|ui| {
        ui.label("VAT rate (%)");
        changed |= ui.add(egui::DragValue::new(&mut app.store.data.settings.vat_rate).speed(0.1).range(0.0..=100.0)).changed();
    });
    if app.session.as_ref().map(|u| u.role == "Admin").unwrap_or(false) {
        changed |= ui
            .checkbox(&mut app.store.data.settings.blind_counts, "Blind counting: counters do not see system quantities")
            .on_hover_text("Counts are only recorded and sent for approval. Stock changes after the server approves.")
            .changed();
    }
    ui.horizontal(|ui| {
        ui.label("Theme");
        for t in ["light", "dark"] {
            if ui.selectable_label(app.store.data.settings.theme == t, t).clicked() {
                app.store.data.settings.theme = t.into();
                ui.ctx().set_visuals(crate::ui::theme::visuals(t == "dark"));
                changed = true;
            }
        }
    });
    if changed {
        app.save();
    }
    section(ui, "Data");
    ui.label(format!("Database: {}", app.store.path.display()));
    ui.horizontal(|ui| {
        if ui.button("Save now").clicked() {
            app.save();
            app.toast("Saved");
        }
        if ui.button("Backup to file").clicked() {
            let dest = store::data_dir().join("backup.json");
            match app.store.backup_to(&dest) {
                Ok(_) => app.toast(format!("Backup written to {}", dest.display())),
                Err(e) => app.toast(format!("Backup failed: {e}")),
            }
        }
        if ui.button("Restore from backup").clicked() {
            app.confirm_restore = true;
        }
    });
    if app.confirm_restore {
        ui.label(RichText::new("Restoring replaces the current database. Continue?").color(crate::ui::theme::danger()));
        ui.horizontal(|ui| {
            if ui.button("Yes, restore").clicked() {
                let src = store::data_dir().join("backup.json");
                match app.store.restore_from(&src) {
                    Ok(_) => app.toast("Restored from backup"),
                    Err(e) => app.toast(format!("Restore failed: {e}")),
                }
                app.confirm_restore = false;
            }
            if ui.button("Cancel").clicked() {
                app.confirm_restore = false;
            }
        });
    }
    section(ui, "About");
    ui.label("AriesForge Desktop 1.0.0 — native Rust desktop client for the AriesForge bakery ERP.");
    ui.label("Data is stored locally on this computer. No internet connection is required.");
}
