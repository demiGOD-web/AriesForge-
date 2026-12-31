//! Sync screen: send the changes saved on this device to the AriesForge server.

use crate::sync;
use crate::ui::App;
use eframe::egui;

pub fn sync(app: &mut App, ui: &mut egui::Ui) {
    ui.heading("Sync");
    ui.label("Changes are saved on this computer first. Sync sends them to your AriesForge server when you are online.");
    ui.add_space(8.0);

    let waiting = app.store.data.sync.outbox.len();
    let busy = app.sync_rx.is_some();
    let last = app.store.data.sync.last_sync.clone();
    ui.label(format!("Waiting to send: {waiting}"));
    ui.label(if last.is_empty() { "Last sync: never".to_string() } else { format!("Last sync: {last}") });
    ui.add_space(8.0);

    let mut changed = false;
    ui.horizontal(|ui| {
        ui.label("Server address");
        changed |= ui.add(egui::TextEdit::singleline(&mut app.store.data.sync.server_url).hint_text("https://erp.yourcompany.com").desired_width(300.0)).changed();
    });
    ui.horizontal(|ui| {
        ui.label("Company code");
        changed |= ui.add(egui::TextEdit::singleline(&mut app.store.data.sync.tenant_slug).desired_width(200.0)).changed();
    });
    ui.horizontal(|ui| {
        ui.label("Email");
        changed |= ui.add(egui::TextEdit::singleline(&mut app.store.data.sync.email).desired_width(260.0)).changed();
    });
    ui.horizontal(|ui| {
        ui.label("Password");
        ui.add(egui::TextEdit::singleline(&mut app.sync_password).password(true).desired_width(200.0));
    });
    ui.label("The password is used for this sync only. It is not saved.");
    if changed {
        app.save();
    }
    ui.add_space(8.0);

    ui.add_enabled_ui(!busy, |ui| {
        if ui.button(if busy { "Syncing…" } else { "Sync now" }).clicked() {
            start(app);
        }
    });
    if !app.sync_status.is_empty() {
        ui.add_space(6.0);
        ui.label(app.sync_status.clone());
    }
    ui.add_space(12.0);
    my_counts(app, ui);
    ui.add_space(12.0);
    let id = app.store.data.sync.device_id.clone();
    if !id.is_empty() {
        ui.small(format!("This device: {}", id.get(..8).unwrap_or(&id)));
    }
}

/// The person's own counts and what the reviewer decided.
fn my_counts(app: &App, ui: &mut egui::Ui) {
    ui.heading("My counts");
    let list = &app.store.data.sync.my_counts;
    if list.is_empty() {
        ui.label("Nothing yet. After you sync, your recent counts and the reviewer's decisions show here.");
        return;
    }
    for c in list.iter().take(20) {
        ui.horizontal_wrapped(|ui| {
            let word = sync::status_text(&c.status);
            let color = match c.status.as_str() {
                "APPROVED" => crate::ui::theme::ok(),
                "REJECTED" => crate::ui::theme::danger(),
                "RECOUNT" => crate::ui::theme::warn_text(),
                _ => ui.visuals().weak_text_color(),
            };
            ui.label(format!("{}  {} at {}", c.reference, c.item_code, c.location_code));
            if let Some(n) = c.counted {
                ui.label(format!("counted {n}"));
            }
            ui.colored_label(color, word);
            if !c.note.is_empty() {
                ui.label(format!("\"{}\"", c.note));
            }
        });
    }
}

fn start(app: &mut App) {
    let d = &app.store.data.sync;
    let base = match sync::validate_server_url(&d.server_url) {
        Ok(b) => b,
        Err(e) => {
            app.sync_status = e.to_string();
            return;
        }
    };
    if d.tenant_slug.trim().is_empty() || d.email.trim().is_empty() || app.sync_password.is_empty() {
        app.sync_status = "Enter the company code, email and password.".into();
        return;
    }
    let req = sync::SyncRequest {
        base_url: base,
        tenant_slug: d.tenant_slug.clone(),
        email: d.email.clone(),
        // The password leaves the screen as soon as the sync starts.
        password: std::mem::take(&mut app.sync_password),
        device_id: d.device_id.clone(),
        entries: d.outbox.clone(),
    };
    // A device id is created with the first queued change; make sure one exists even for a sign-in check.
    if req.device_id.is_empty() {
        app.sync_status = "Nothing to send yet. Post a stock count first.".into();
        app.sync_password = req.password;
        return;
    }
    let (tx, rx) = std::sync::mpsc::channel();
    app.sync_rx = Some(rx);
    app.sync_status = "Syncing…".into();
    std::thread::spawn(move || {
        let _ = tx.send(sync::run_sync(req));
    });
}
