//! AriesForge Desktop — native Rust desktop client for the AriesForge bakery ERP.
//!
//! Runs on macOS (Apple Silicon and Intel), Linux and Windows from one codebase.
//! All data is stored locally in a JSON database; no server is required.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod model;
mod store;
mod sync;
mod ui;

use eframe::egui;

fn main() -> eframe::Result<()> {
    env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("warn")).init();

    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([1280.0, 820.0])
            .with_min_inner_size([980.0, 640.0])
            .with_title("AriesForge Desktop")
            .with_app_id("ai.ariesforge.desktop"),
        ..Default::default()
    };

    eframe::run_native(
        "AriesForge Desktop",
        options,
        Box::new(|cc| Ok(Box::new(ui::App::new(cc)))),
    )
}
