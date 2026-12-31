//! Application shell: login, sidebar navigation, top bar, theme and helpers.

pub mod pages;
pub mod theme;

use crate::model::*;
use crate::store::{self, Store};
use eframe::egui;
use egui::{Color32, RichText};
use std::collections::HashMap;

pub struct Session {
    pub user_id: String,
    pub name: String,
    pub role: String,
    pub loc_id: Option<String>,
}

pub struct App {
    pub store: Store,
    pub session: Option<Session>,
    pub page: String,
    pub login_user: String,
    pub login_pass: String,
    pub login_error: String,
    pub search: String,
    pub toast: Option<(String, f32)>,
    pub cart: Vec<(String, f64)>,
    pub pos_method: String,
    pub pos_discount: f64,
    pub f: HashMap<String, String>,
    pub confirm_restore: bool,
    pub show_accounts: bool,
    pub setup_name: String,
    pub setup_user: String,
    pub setup_pass: String,
    pub setup_pass2: String,
    pub setup_error: String,
    /// Failed sign-in attempts in a row, and when the next attempt is allowed.
    pub failed_logins: u32,
    pub locked_until: Option<std::time::Instant>,
    /// Sync screen: the password is typed per sync and never saved.
    pub sync_password: String,
    pub sync_status: String,
    pub sync_rx: Option<std::sync::mpsc::Receiver<Result<crate::sync::SyncOutcome, String>>>,
}

impl App {
    pub fn new(cc: &eframe::CreationContext<'_>) -> Self {
        let store = Store::load_or_seed();
        let dark = store.data.settings.theme == "dark";
        cc.egui_ctx.set_visuals(theme::visuals(dark));
        let mut style = (*cc.egui_ctx.style()).clone();
        style.spacing.item_spacing = egui::vec2(8.0, 6.0);
        style.spacing.button_padding = egui::vec2(10.0, 5.0);
        cc.egui_ctx.set_style(style);
        // Optional auto-login, ONLY for the built-in demo data: ARIESFORGE_AUTOLOGIN=<username>.
        let demo = store.data.demo;
        let session = std::env::var("ARIESFORGE_AUTOLOGIN").ok().filter(|_| demo).and_then(|username| {
            store.data.users.iter().find(|u| u.username == username && u.active).map(|u| Session {
                user_id: u.id.clone(),
                name: u.name.clone(),
                role: u.role.clone(),
                loc_id: u.loc_id.clone(),
            })
        });
        Self {
            store,
            session,
            page: "home".into(),
            login_user: String::new(),
            login_pass: String::new(),
            login_error: String::new(),
            search: String::new(),
            toast: None,
            cart: Vec::new(),
            pos_method: "Cash".into(),
            pos_discount: 0.0,
            f: HashMap::new(),
            confirm_restore: false,
            show_accounts: false,
            setup_name: String::new(),
            setup_user: String::new(),
            setup_pass: String::new(),
            setup_pass2: String::new(),
            setup_error: String::new(),
            failed_logins: 0,
            locked_until: None,
            sync_password: String::new(),
            sync_status: String::new(),
            sync_rx: None,
        }
    }

    // ---- form helpers -----------------------------------------------------
    pub fn text(&mut self, ui: &mut egui::Ui, key: &str, hint: &str) -> String {
        let v = self.f.entry(key.to_string()).or_default();
        ui.add(egui::TextEdit::singleline(v).hint_text(hint).desired_width(140.0));
        v.clone()
    }
    pub fn fnum(&self, key: &str) -> f64 {
        self.f.get(key).and_then(|s| s.trim().parse::<f64>().ok()).unwrap_or(0.0)
    }
    pub fn fval(&self, key: &str) -> String {
        self.f.get(key).cloned().unwrap_or_default()
    }
    pub fn set(&mut self, key: &str, v: &str) {
        self.f.insert(key.to_string(), v.to_string());
    }
    /// Collect the result of a background sync, if one has finished.
    fn poll_sync(&mut self, ctx: &egui::Context) {
        use std::sync::mpsc::TryRecvError;
        let Some(rx) = self.sync_rx.as_ref() else { return };
        match rx.try_recv() {
            Ok(Ok(o)) => {
                crate::sync::acknowledge(&mut self.store.data, o.acknowledged_upto);
                self.sync_rx = None;
                let mut applied = 0;
                if let Some(list) = o.my_counts {
                    applied = crate::sync::apply_decisions(&mut self.store.data, &list);
                    self.store.data.sync.my_counts = list;
                }
                self.store.data.sync.last_sync = chrono::Local::now().format("%Y-%m-%d %H:%M").to_string();
                self.sync_status = match o.error {
                    None => format!("Done. {} change(s) sent.", o.accepted + o.duplicates),
                    Some(e) => format!("Sent {} change(s); the rest stays queued. {e}", o.accepted + o.duplicates),
                };
                if applied > 0 {
                    self.sync_status.push_str(&format!(" {applied} approved count(s) applied to stock."));
                }
                self.save();
            }
            Ok(Err(m)) => {
                self.sync_rx = None;
                self.sync_status = m;
            }
            Err(TryRecvError::Empty) => ctx.request_repaint_after(std::time::Duration::from_millis(200)),
            Err(TryRecvError::Disconnected) => {
                self.sync_rx = None;
                self.sync_status = "Sync stopped unexpectedly. Try again.".into();
            }
        }
    }
    pub fn toast(&mut self, msg: impl Into<String>) {
        self.toast = Some((msg.into(), 4.0f32));
    }
    pub fn currency(&self) -> &str {
        &self.store.data.settings.currency
    }
    pub fn money(&self, v: f64) -> String {
        let sym = match self.currency() {
            "NGN" => "₦",
            "USD" => "$",
            "EUR" => "€",
            "GBP" => "£",
            _ => "",
        };
        let n = format!("{:.0}", v.abs());
        let mut grouped = String::new();
        for (i, ch) in n.chars().rev().enumerate() {
            if i > 0 && i % 3 == 0 {
                grouped.push(',');
            }
            grouped.push(ch);
        }
        let grouped: String = grouped.chars().rev().collect();
        format!("{sym}{}{grouped}", if v < 0.0 { "-" } else { "" })
    }
    pub fn role(&self) -> &str {
        self.session.as_ref().map(|s| s.role.as_str()).unwrap_or("")
    }
    pub fn user_id(&self) -> &str {
        self.session.as_ref().map(|s| s.user_id.as_str()).unwrap_or("")
    }
    pub fn loc_id(&self) -> String {
        self.session
            .as_ref()
            .and_then(|s| s.loc_id.clone())
            .or_else(|| self.store.data.locations.first().map(|l| l.id.clone()))
            .unwrap_or_default()
    }
    pub fn can(&self, page: &str) -> bool {
        role_allows(self.role(), page)
    }
    pub fn save(&mut self) {
        if let Err(e) = self.store.save() {
            self.toast(format!("Could not save: {e}"));
        }
    }
    pub fn audit(&mut self, action: &str, detail: &str) {
        let uid = self.user_id().to_string();
        self.store.audit(&uid, action, detail);
    }
}

// ---------------------------------------------------------------------------
// Shared widgets
// ---------------------------------------------------------------------------

pub fn kpi(ui: &mut egui::Ui, label: &str, value: &str, sub: &str, accent: Color32) {
    egui::Frame::none()
        .fill(ui.visuals().extreme_bg_color)
        .rounding(egui::Rounding::same(10.0))
        .inner_margin(egui::Margin::same(14.0))
        .show(ui, |ui| {
            ui.set_min_width(170.0);
            ui.label(RichText::new(label).size(12.0).color(ui.visuals().weak_text_color()));
            ui.label(RichText::new(value).size(22.0).strong().color(accent));
            if !sub.is_empty() {
                ui.label(RichText::new(sub).size(11.0).color(ui.visuals().weak_text_color()));
            }
        });
}

pub fn section(ui: &mut egui::Ui, title: &str) {
    ui.add_space(10.0);
    ui.label(RichText::new(title).size(15.0).strong());
    ui.add_space(2.0);
}

/// Simple horizontal bar chart drawn with the painter.
pub fn bar_chart(ui: &mut egui::Ui, data: &[(String, f64)], height: f32, color: Color32) {
    if data.is_empty() {
        ui.label("No data yet");
        return;
    }
    let max = data.iter().map(|d| d.1).fold(0.0f64, f64::max).max(1.0);
    let width = ui.available_width().min(720.0);
    let (rect, _) = ui.allocate_exact_size(egui::vec2(width, height), egui::Sense::hover());
    let painter = ui.painter_at(rect);
    let n = data.len() as f32;
    let gap = 8.0;
    let bw = ((width - gap * (n + 1.0)) / n).max(6.0);
    let label_h = 18.0;
    for (i, (label, v)) in data.iter().enumerate() {
        let x = rect.left() + gap + i as f32 * (bw + gap);
        let h = ((v / max) as f32) * (height - label_h - 4.0);
        let bar = egui::Rect::from_min_size(
            egui::pos2(x, rect.bottom() - label_h - h),
            egui::vec2(bw, h),
        );
        painter.rect_filled(bar, egui::Rounding::same(3.0), color);
        painter.text(
            egui::pos2(x + bw / 2.0, rect.bottom() - label_h + 2.0),
            egui::Align2::CENTER_TOP,
            label,
            egui::FontId::proportional(10.0),
            ui.visuals().weak_text_color(),
        );
    }
}

pub fn badge(ui: &mut egui::Ui, text: &str, color: Color32) {
    egui::Frame::none()
        .fill(color.gamma_multiply(0.18))
        .rounding(egui::Rounding::same(6.0))
        .inner_margin(egui::Margin::symmetric(6.0, 2.0))
        .show(ui, |ui| {
            ui.label(RichText::new(text).size(11.0).color(color));
        });
}

pub fn status_color(s: &str) -> Color32 {
    match s {
        "paid" | "received" | "delivered" | "approved" | "done" | "active" => crate::ui::theme::ok(),
        "pending" | "pending-verify" | "pending-approval" | "scheduled" | "open" => crate::ui::theme::warn(),
        "in-transit" | "partial" | "ordered" => crate::ui::theme::info(),
        "rejected" | "cancelled" => crate::ui::theme::danger(),
        _ => crate::ui::theme::neutral(),
    }
}

// ---------------------------------------------------------------------------
// eframe::App
// ---------------------------------------------------------------------------

impl eframe::App for App {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        // Toast expiry
        if let Some((_, ttl)) = &mut self.toast {
            *ttl -= ctx.input(|i| i.stable_dt);
            if *ttl <= 0.0 {
                self.toast = None;
            }
            ctx.request_repaint_after(std::time::Duration::from_millis(200));
        }

        if self.session.is_none() {
            if self.store.data.needs_setup() {
                self.setup_screen(ctx);
                return;
            }
            self.login_screen(ctx);
            return;
        }

        self.poll_sync(ctx);
        self.top_bar(ctx);
        self.sidebar(ctx);
        egui::CentralPanel::default().show(ctx, |ui| {
            egui::ScrollArea::vertical().auto_shrink([false; 2]).show(ui, |ui| {
                pages::render(self, ui);
            });
        });

        // Toast overlay
        if let Some((msg, _)) = self.toast.clone() {
            egui::Area::new(egui::Id::new("toast"))
                .anchor(egui::Align2::CENTER_BOTTOM, egui::vec2(0.0, -24.0))
                .show(ctx, |ui| {
                    egui::Frame::none()
                        .fill(crate::ui::theme::toast())
                        .rounding(egui::Rounding::same(8.0))
                        .inner_margin(egui::Margin::symmetric(16.0, 10.0))
                        .show(ui, |ui| {
                            ui.label(RichText::new(msg).color(Color32::WHITE));
                        });
                });
        }
    }
}

impl App {
    fn login_screen(&mut self, ctx: &egui::Context) {
        egui::CentralPanel::default().show(ctx, |ui| {
            ui.vertical_centered(|ui| {
                ui.add_space(60.0);
                ui.label(RichText::new("AriesForge").size(34.0).strong());
                ui.label(RichText::new("Bakery ERP — Desktop").size(15.0).color(ui.visuals().weak_text_color()));
                ui.add_space(24.0);
            });
            egui::Frame::none()
                .fill(ui.visuals().extreme_bg_color)
                .rounding(egui::Rounding::same(12.0))
                .inner_margin(egui::Margin::same(20.0))
                .show(ui, |ui| {
                    ui.set_max_width(420.0);
                    ui.label("Username");
                    ui.text_edit_singleline(&mut self.login_user);
                    ui.label("Password");
                    ui.add(egui::TextEdit::singleline(&mut self.login_pass).password(true));
                    if !self.login_error.is_empty() {
                        ui.label(RichText::new(&self.login_error).color(crate::ui::theme::danger()));
                    }
                    ui.add_space(8.0);
                    if ui.button("Sign in").clicked() {
                        self.try_login();
                    }
                    ui.add_space(6.0);
                    if self.store.data.demo && ui.link("Show demo accounts").clicked() {
                        self.show_accounts = !self.show_accounts;
                    }
                    if self.store.data.demo && self.show_accounts {
                        ui.add_space(4.0);
                        ui.label(RichText::new("Demo password for every account: ariesforge").size(11.0));
                        let users: Vec<(String, String, String)> = self
                            .store
                            .data
                            .users
                            .iter()
                            .map(|u| (u.username.clone(), u.name.clone(), u.role.clone()))
                            .collect();
                        for (username, name, role) in users {
                            if ui
                                .button(format!("{username}  —  {name} ({role})"))
                                .clicked()
                            {
                                self.login_user = username;
                                self.login_pass = "ariesforge".into();
                            }
                        }
                    }
                });
        });
    }

    /// First launch on a fresh install: the owner creates their own account.
    fn setup_screen(&mut self, ctx: &egui::Context) {
        egui::CentralPanel::default().show(ctx, |ui| {
            ui.vertical_centered(|ui| {
                ui.add_space(60.0);
                ui.label(RichText::new("Welcome to AriesForge").size(30.0).strong());
                ui.label(RichText::new("Create the owner account for this device").size(15.0).color(ui.visuals().weak_text_color()));
                ui.add_space(24.0);
            });
            egui::Frame::none()
                .fill(ui.visuals().extreme_bg_color)
                .rounding(egui::Rounding::same(12.0))
                .inner_margin(egui::Margin::same(20.0))
                .show(ui, |ui| {
                    ui.set_max_width(420.0);
                    ui.label("Your full name");
                    ui.text_edit_singleline(&mut self.setup_name);
                    ui.label("Username");
                    ui.text_edit_singleline(&mut self.setup_user);
                    ui.label("Password (at least 12 characters)");
                    ui.add(egui::TextEdit::singleline(&mut self.setup_pass).password(true));
                    ui.label("Repeat password");
                    ui.add(egui::TextEdit::singleline(&mut self.setup_pass2).password(true));
                    if !self.setup_error.is_empty() {
                        ui.label(RichText::new(&self.setup_error).color(crate::ui::theme::danger()));
                    }
                    ui.add_space(8.0);
                    if ui.button("Create owner account").clicked() {
                        self.try_setup();
                    }
                    ui.add_space(6.0);
                    ui.label(
                        RichText::new("Your data stays on this device. This password cannot be recovered, so keep it safe.")
                            .size(11.0)
                            .color(ui.visuals().weak_text_color()),
                    );
                });
        });
    }

    fn try_setup(&mut self) {
        if self.setup_pass != self.setup_pass2 {
            self.setup_error = "The two passwords do not match.".into();
            return;
        }
        let (name, user, pass) = (self.setup_name.clone(), self.setup_user.clone(), self.setup_pass.clone());
        match store::create_owner(&mut self.store.data, &user, &name, &pass) {
            Ok(()) => {
                self.store.dirty = true;
                self.save();
                self.login_user = user.trim().to_string();
                self.setup_name.clear();
                self.setup_user.clear();
                self.setup_pass.clear();
                self.setup_pass2.clear();
                self.setup_error.clear();
                self.toast("Owner account created. Please sign in.");
            }
            Err(e) => self.setup_error = e,
        }
    }

    fn try_login(&mut self) {
        if let Some(t) = self.locked_until {
            let now = std::time::Instant::now();
            if now < t {
                let secs = (t - now).as_secs() + 1;
                self.login_error = format!("Too many attempts. Try again in {secs} seconds.");
                return;
            }
            self.locked_until = None;
        }
        let username = self.login_user.trim().to_string();
        let pass = self.login_pass.clone();
        let user = self.store.data.users.iter().find(|u| u.username == username).cloned();
        match user {
            Some(u) if u.active && store::verify_password(&pass, &u.salt, &u.password_hash) => {
                self.session = Some(Session {
                    user_id: u.id.clone(),
                    name: u.name.clone(),
                    role: u.role.clone(),
                    loc_id: u.loc_id.clone(),
                });
                self.login_error.clear();
                self.failed_logins = 0;
                self.login_pass.clear();
                self.page = "home".into();
                self.audit("login", &format!("{} signed in", u.username));
                self.save();
            }
            other => {
                if other.is_none() {
                    // Same work as a real check, so timing does not reveal which usernames exist.
                    let _ = store::verify_password(&pass, "AAAAAAAAAAAAAAAAAAAAAA==", "");
                }
                self.failed_logins += 1;
                if self.failed_logins >= 5 {
                    self.locked_until = Some(std::time::Instant::now() + std::time::Duration::from_secs(30));
                    self.failed_logins = 0;
                }
                self.login_pass.clear();
                self.login_error = "Wrong username or password, or the account is disabled.".into();
            }
        }
    }

    fn top_bar(&mut self, ctx: &egui::Context) {
        egui::TopBottomPanel::top("topbar").exact_height(46.0).show(ctx, |ui| {
            ui.horizontal_centered(|ui| {
                ui.label(RichText::new("AriesForge").size(17.0).strong());
                ui.separator();
                let title = page_def(&self.page).map(|p| p.title).unwrap_or("Home");
                ui.label(RichText::new(title).size(14.0));
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    if ui.button("Sign out").clicked() {
                        self.session = None;
                        self.login_pass.clear();
                    }
                    let dark = self.store.data.settings.theme == "dark";
                    if ui.button(if dark { "☀ Light" } else { "☾ Dark" }).clicked() {
                        self.store.data.settings.theme = if dark { "light".into() } else { "dark".into() };
                        ctx.set_visuals(theme::visuals(!dark));
                        self.save();
                    }
                    ui.add(
                        egui::TextEdit::singleline(&mut self.search)
                            .hint_text("Search products, materials, pages…")
                            .desired_width(220.0),
                    );
                    if let Some(s) = &self.session {
                        ui.label(RichText::new(format!("{} · {}", s.name, s.role)).size(12.0));
                    }
                });
            });
        });
    }

    fn sidebar(&mut self, ctx: &egui::Context) {
        egui::SidePanel::left("nav").resizable(false).default_width(210.0).show(ctx, |ui| {
            egui::ScrollArea::vertical().auto_shrink([false; 2]).show(ui, |ui| {
                let mut last_group = "";
                let pages: Vec<&PageDef> = PAGES.iter().filter(|p| self.can(p.id)).collect();
                for p in pages {
                    if p.group != last_group {
                        last_group = p.group;
                        ui.add_space(8.0);
                        ui.label(
                            RichText::new(p.group.to_uppercase())
                                .size(10.0)
                                .strong()
                                .color(ui.visuals().weak_text_color()),
                        );
                    }
                    let selected = self.page == p.id;
                    if ui.selectable_label(selected, p.title).clicked() {
                        self.page = p.id.to_string();
                    }
                }
            });
        });
    }
}
