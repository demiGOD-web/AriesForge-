//! The shared look. Colours and corner sizes come from `ariesforge-theme.json` at the root of the repository,
//! the same list the web app keeps as CSS variables (a test on the web side fails if they drift apart).
//! The file is compiled into the program, so there is nothing to ship and nothing on disk to tamper with.

use egui::{Color32, Rounding, Stroke, Visuals};
use serde_json::Value;
use std::sync::OnceLock;

const THEME_JSON: &str = include_str!("../../../ariesforge-theme.json");

fn doc() -> &'static Value {
    static DOC: OnceLock<Value> = OnceLock::new();
    DOC.get_or_init(|| serde_json::from_str(THEME_JSON).expect("ariesforge-theme.json is valid JSON"))
}

/// "#RRGGBB" to a colour. Anything else is refused.
pub fn parse_hex(s: &str) -> Option<Color32> {
    let h = s.strip_prefix('#')?;
    if h.len() != 6 || !h.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let n = u32::from_str_radix(h, 16).ok()?;
    Some(Color32::from_rgb((n >> 16) as u8, (n >> 8) as u8, n as u8))
}

fn token(group: &str, name: &str) -> Color32 {
    doc()[group][name].as_str().and_then(parse_hex).unwrap_or_else(|| panic!("theme token {group}.{name} is missing or not #RRGGBB"))
}

fn mode(dark: bool) -> &'static str {
    if dark { "dark" } else { "light" }
}

/// A colour of the light or dark palette: "bg", "surface", "ink", "muted", "line", "primary" and so on.
pub fn color(dark: bool, name: &str) -> Color32 {
    token(mode(dark), name)
}

pub fn ok() -> Color32 { token("status", "ok") }
pub fn warn() -> Color32 { token("status", "warn") }
pub fn warn_text() -> Color32 { token("status", "warn-text") }
pub fn info() -> Color32 { token("status", "info") }
pub fn danger() -> Color32 { token("status", "danger") }
pub fn neutral() -> Color32 { token("status", "neutral") }
pub fn violet() -> Color32 { token("status", "violet") }
pub fn teal() -> Color32 { token("status", "teal") }
pub fn toast() -> Color32 { token("status", "toast") }

fn radius(name: &str) -> f32 {
    doc()["shape"][name].as_f64().unwrap_or(6.0) as f32
}

/// The egui look for the light or dark palette.
pub fn visuals(dark: bool) -> Visuals {
    let c = |n: &str| color(dark, n);
    let mut v = if dark { Visuals::dark() } else { Visuals::light() };
    let r = Rounding::same(radius("radius"));
    v.panel_fill = c("bg");
    v.window_fill = c("surface");
    v.extreme_bg_color = c("surface2");
    v.faint_bg_color = c("surface2");
    v.window_stroke = Stroke::new(1.0, c("line"));
    v.window_rounding = Rounding::same(radius("radius-large"));
    v.hyperlink_color = c("primary");
    v.selection.bg_fill = c("primary");
    v.selection.stroke = Stroke::new(1.0, c("on-primary"));
    v.widgets.noninteractive.bg_fill = c("surface");
    v.widgets.noninteractive.bg_stroke = Stroke::new(1.0, c("line"));
    v.widgets.noninteractive.fg_stroke = Stroke::new(1.0, c("ink"));
    v.widgets.noninteractive.rounding = r;
    v.widgets.inactive.bg_fill = c("surface2");
    v.widgets.inactive.weak_bg_fill = c("surface2");
    v.widgets.inactive.bg_stroke = Stroke::new(1.0, c("line"));
    v.widgets.inactive.fg_stroke = Stroke::new(1.0, c("ink"));
    v.widgets.inactive.rounding = r;
    v.widgets.hovered.bg_fill = c("hover");
    v.widgets.hovered.weak_bg_fill = c("hover");
    v.widgets.hovered.fg_stroke = Stroke::new(1.5, c("ink"));
    v.widgets.hovered.rounding = r;
    v.widgets.active.bg_fill = c("primary");
    v.widgets.active.weak_bg_fill = c("primary");
    v.widgets.active.fg_stroke = Stroke::new(1.5, c("on-primary"));
    v.widgets.active.rounding = r;
    v.widgets.open.rounding = r;
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    const NAMES: [&str; 10] = ["bg", "surface", "surface2", "hover", "ink", "muted", "line", "track", "primary", "on-primary"];

    #[test]
    fn hex_is_strict() {
        assert_eq!(parse_hex("#0B2065"), Some(Color32::from_rgb(0x0B, 0x20, 0x65)));
        assert_eq!(parse_hex("#0b2065"), Some(Color32::from_rgb(0x0B, 0x20, 0x65)));
        for bad in ["0B2065", "#0B206", "#0B20655", "#GG2065", "", "#"] {
            assert_eq!(parse_hex(bad), None, "{bad}");
        }
    }

    #[test]
    fn every_token_is_present_in_both_palettes() {
        for dark in [false, true] {
            for n in NAMES {
                let _ = color(dark, n);
            }
        }
        for f in [ok, warn, warn_text, info, danger, neutral, violet, teal, toast] {
            let _ = f();
        }
    }

    #[test]
    fn the_palettes_differ_and_match_the_web_app() {
        assert_eq!(color(false, "primary"), Color32::from_rgb(0x0B, 0x20, 0x65));
        assert_eq!(color(false, "bg"), Color32::from_rgb(0xF3, 0xF6, 0xFA));
        assert_eq!(color(true, "bg"), Color32::from_rgb(0x10, 0x1A, 0x17));
        assert_ne!(color(false, "ink"), color(true, "ink"));
    }

    #[test]
    fn visuals_use_the_palette() {
        let l = visuals(false);
        let d = visuals(true);
        assert_eq!(l.panel_fill, color(false, "bg"));
        assert_eq!(d.panel_fill, color(true, "bg"));
        assert_eq!(d.widgets.noninteractive.fg_stroke.color, color(true, "ink"));
        assert!(!l.dark_mode && d.dark_mode);
    }
}
