//! Offline sync client.
//!
//! Every change that should reach the server (for now: stock counts) is first
//! written to a local outbox inside the normal data file, so nothing is lost if
//! the network is down or the app is closed. "Sync now" signs in to the
//! AriesForge server with the user's own account, sends the outbox in batches to
//! `POST /api/sync/push`, and removes the entries the server acknowledged.
//!
//! Security notes
//! - The password is typed for one sync, held in memory only and never saved.
//! - Access and refresh tokens live in memory for the length of one sync; the
//!   refresh token is revoked at the end.
//! - Plain `http://` is refused except for a server on this computer.
//! - Server error text is never shown to the user verbatim (it is not trusted).
//! - The server stores and relays changes; it does not apply them to stock.

use crate::model::{AppData, BlindCount, MyCount, OutboxEntry};
use serde_json::{json, Value};
use std::time::Duration;

/// The server accepts at most this many changes per request.
pub const MAX_BATCH: usize = 200;
/// Longest time one sync may take in total.
const TIMEOUT_SECS: u64 = 25;

// ---------------------------------------------------------------------------
// Outbox (pure functions, unit-tested)
// ---------------------------------------------------------------------------

/// Add a change to the outbox and return its device sequence number.
pub fn queue_change(d: &mut AppData, entity_type: &str, entity_id: &str, op: &str, payload: Value) -> u64 {
    if d.sync.device_id.is_empty() {
        d.sync.device_id = uuid::Uuid::new_v4().to_string();
    }
    if d.sync.next_seq == 0 {
        d.sync.next_seq = 1;
    }
    let seq = d.sync.next_seq;
    d.sync.next_seq += 1;
    d.sync.outbox.push(OutboxEntry {
        device_seq: seq,
        entity_type: entity_type.to_string(),
        entity_id: entity_id.to_string(),
        op: op.to_string(),
        payload,
        client_time: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
    });
    seq
}

/// Queue a stock count. `counted` and `system` are the quantities at the moment of counting.
#[allow(clippy::too_many_arguments)]
pub fn queue_stock_count(
    d: &mut AppData,
    reference: &str,
    kind: &str,
    item_id: &str,
    item_code: &str,
    item_name: &str,
    location_id: &str,
    location_code: &str,
    system: f64,
    counted: f64,
    counted_by: &str,
) -> u64 {
    let payload = json!({
        "kind": kind,
        "itemId": item_id,
        // The server matches by these two codes (product SKU, warehouse code), not by this device's own ids.
        "itemCode": item_code,
        "itemName": item_name,
        "locationId": location_id,
        "locationCode": location_code,
        "systemQty": system,
        "countedQty": counted,
        "difference": counted - system,
        "reference": reference,
        "countedBy": counted_by,
    });
    queue_change(d, "STOCK_COUNT", reference, "CREATE", payload)
}

/// Blind counting hides the system quantity from whoever is counting. Admins always see it when the setting is on.
/// An Auditor always counts blind: their count is a spot check that is only recorded and compared on the server.
pub fn blind_counting(d: &AppData, role: &str) -> bool {
    role == "Auditor" || (d.settings.blind_counts && role != "Admin")
}

/// Drop every outbox entry up to and including `upto` (the server has them).
pub fn acknowledge(d: &mut AppData, upto: u64) {
    d.sync.outbox.retain(|e| e.device_seq > upto);
}

/// Accept `https://…`, and `http://` only for this computer. Returns the address
/// without a trailing slash, or a short reason it was refused.
pub fn validate_server_url(raw: &str) -> Result<String, &'static str> {
    let s = raw.trim();
    if s.is_empty() {
        return Err("Enter the server address.");
    }
    if s.chars().any(|c| c.is_whitespace() || c.is_control()) || s.contains(['@', '?', '#', '\\']) {
        return Err("The server address is not valid.");
    }
    let (secure, rest) = if let Some(r) = s.strip_prefix("https://") {
        (true, r)
    } else if let Some(r) = s.strip_prefix("http://") {
        (false, r)
    } else {
        return Err("The server address must start with https://");
    };
    let rest = rest.trim_end_matches('/');
    let host = rest.split('/').next().unwrap_or("");
    if host.is_empty() {
        return Err("The server address is not valid.");
    }
    let host_only = if host.starts_with('[') {
        host.split(']').next().unwrap_or("").trim_start_matches('[')
    } else {
        host.split(':').next().unwrap_or("")
    };
    let local = matches!(host_only, "localhost" | "127.0.0.1" | "::1");
    if !secure && !local {
        return Err("Use https:// (plain http is only allowed for a server on this computer).");
    }
    Ok(format!("{}://{}", if secure { "https" } else { "http" }, rest))
}

/// The body of one push request.
pub fn push_body(device_id: &str, entries: &[OutboxEntry]) -> Value {
    json!({
        "deviceId": device_id,
        "entries": entries.iter().map(|e| json!({
            "deviceSeq": e.device_seq,
            "entityType": e.entity_type,
            "entityId": e.entity_id,
            "op": e.op,
            "payload": e.payload,
            "clientTime": e.client_time,
        })).collect::<Vec<_>>(),
    })
}

// ---------------------------------------------------------------------------
// Network (runs on a background thread)
// ---------------------------------------------------------------------------

/// Everything one sync needs. The password is consumed by the sync.
pub struct SyncRequest {
    pub base_url: String,
    pub tenant_slug: String,
    pub email: String,
    pub password: String,
    pub device_id: String,
    pub entries: Vec<OutboxEntry>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SyncOutcome {
    /// Highest device sequence the server now has (0 when nothing was sent).
    pub acknowledged_upto: u64,
    pub accepted: u64,
    pub duplicates: u64,
    /// Set when some batches were accepted but a later one failed; the rest stays queued.
    pub error: Option<String>,
    /// The person's own counts and their status, when the server could be asked.
    pub my_counts: Option<Vec<MyCount>>,
}

fn short(v: Option<&Value>, max: usize) -> String {
    v.and_then(Value::as_str).unwrap_or("").chars().filter(|c| !c.is_control()).take(max).collect()
}

/// Read the server's list of the person's counts. Unknown statuses are treated as waiting.
pub fn parse_my_counts(v: &Value) -> Vec<MyCount> {
    let Some(list) = v.as_array() else { return Vec::new() };
    list.iter()
        .take(50)
        .filter_map(|r| {
            let seq = r.get("serverSeq").and_then(Value::as_u64)?;
            let status = match r.get("status").and_then(Value::as_str) {
                Some(s @ ("APPROVED" | "REJECTED" | "RECOUNT")) => s,
                _ => "WAITING",
            };
            Some(MyCount {
                server_seq: seq,
                reference: short(r.get("reference"), 40),
                item_code: short(r.get("itemCode"), 64),
                location_code: short(r.get("locationCode"), 64),
                counted: r.get("counted").and_then(Value::as_f64).filter(|n| n.is_finite()),
                status: status.into(),
                note: short(r.get("note"), 200),
            })
        })
        .collect()
}

/// Apply the server's decisions to blind counts waiting on this computer. An approved count changes stock by the same
/// difference the person counted (counted minus what this computer held then); rejected and sent-back counts change nothing.
/// Each count is handled once because it leaves the waiting list as soon as it is decided. Returns how many were applied.
pub fn apply_decisions(d: &mut AppData, list: &[MyCount]) -> usize {
    let mut applied = 0;
    let waiting = std::mem::take(&mut d.sync.blind_pending);
    for b in waiting {
        match list.iter().find(|c| c.reference == b.reference).map(|c| c.status.as_str()) {
            Some("APPROVED") => {
                let diff = b.counted - b.system;
                if diff.abs() > 1e-9 {
                    crate::store::move_stock(d, &b.location_id, &b.kind, &b.item_id, diff, "Approved stock count", &b.reference);
                }
                applied += 1;
            }
            Some("REJECTED") | Some("RECOUNT") => {}
            _ => d.sync.blind_pending.push(b),
        }
    }
    applied
}

/// Counts the reviewer sent back that the person has not counted again since.
pub fn pending_recounts(list: &[MyCount]) -> Vec<&MyCount> {
    list.iter()
        .filter(|c| c.status == "RECOUNT")
        .filter(|c| !list.iter().any(|n| n.server_seq > c.server_seq && n.item_code == c.item_code && n.location_code == c.location_code))
        .collect()
}

pub fn status_text(status: &str) -> &'static str {
    match status {
        "APPROVED" => "Approved",
        "REJECTED" => "Rejected",
        "RECOUNT" => "Count again",
        _ => "Waiting for review",
    }
}

fn describe(e: ureq::Error, signing_in: bool) -> String {
    match e {
        ureq::Error::StatusCode(401) | ureq::Error::StatusCode(403) if signing_in => {
            "Sign-in failed. Check the company code, email and password.".into()
        }
        ureq::Error::StatusCode(401) | ureq::Error::StatusCode(403) => "The server refused this device. Sign in again.".into(),
        ureq::Error::StatusCode(429) => "Too many attempts. Wait a minute and try again.".into(),
        ureq::Error::StatusCode(400) => "The server rejected the data. Update the app and try again.".into(),
        ureq::Error::StatusCode(c) => format!("The server answered with an error ({c})."),
        ureq::Error::Timeout(_) => "The server did not answer in time.".into(),
        _ => "Could not reach the server. Check the address and your connection.".into(),
    }
}

/// Sign in, send the entries, sign out. Blocking: call from a worker thread.
pub fn run_sync(req: SyncRequest) -> Result<SyncOutcome, String> {
    let base = validate_server_url(&req.base_url).map_err(|e| e.to_string())?;
    if req.tenant_slug.trim().is_empty() || req.email.trim().is_empty() || req.password.is_empty() {
        return Err("Enter the company code, email and password.".into());
    }
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(TIMEOUT_SECS)))
        .build()
        .into();

    let login: Value = agent
        .post(&format!("{base}/api/auth/login"))
        .send_json(&json!({
            "email": req.email.trim(),
            "password": req.password,
            "tenantSlug": req.tenant_slug.trim(),
        }))
        .map_err(|e| describe(e, true))?
        .body_mut()
        .read_json()
        .map_err(|_| "The server sent an unexpected answer.".to_string())?;
    let access = login.get("accessToken").and_then(Value::as_str).ok_or("The server sent an unexpected answer.")?.to_string();
    let refresh = login.get("refreshToken").and_then(Value::as_str).map(str::to_string);

    let mut outcome = SyncOutcome { acknowledged_upto: 0, accepted: 0, duplicates: 0, error: None, my_counts: None };
    let mut result = Ok(());
    for chunk in req.entries.chunks(MAX_BATCH) {
        let resp: Result<Value, String> = agent
            .post(&format!("{base}/api/sync/push"))
            .header("Authorization", format!("Bearer {access}"))
            .send_json(&push_body(&req.device_id, chunk))
            .map_err(|e| describe(e, false))
            .and_then(|mut r| r.body_mut().read_json().map_err(|_| "The server sent an unexpected answer.".to_string()));
        match resp {
            Ok(v) => {
                outcome.accepted += v.get("accepted").and_then(Value::as_u64).unwrap_or(0);
                outcome.duplicates += v.get("duplicates").and_then(Value::as_u64).unwrap_or(0);
                if let Some(last) = chunk.last() {
                    outcome.acknowledged_upto = last.device_seq;
                }
            }
            Err(m) => {
                result = Err(m);
                break;
            }
        }
    }

    // Best effort: ask what became of this person's counts. A failure here never fails the sync.
    if result.is_ok() {
        outcome.my_counts = agent
            .get(&format!("{base}/api/sync/counts/mine"))
            .header("Authorization", format!("Bearer {access}"))
            .call()
            .ok()
            .and_then(|mut r| r.body_mut().read_json::<Value>().ok())
            .map(|v| parse_my_counts(&v));
    }

    // Best effort: do not leave a usable refresh token behind.
    if let Some(rt) = refresh {
        let _ = agent.post(&format!("{base}/api/auth/revoke")).send_json(&json!({ "refreshToken": rt }));
    }
    match result {
        Ok(()) => Ok(outcome),
        // Part of the queue got through: report it, so those entries are cleared and the rest retried later.
        Err(m) if outcome.acknowledged_upto > 0 => Ok(SyncOutcome { error: Some(m), ..outcome }),
        Err(m) => Err(m),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn entry(seq: u64) -> OutboxEntry {
        OutboxEntry {
            device_seq: seq,
            entity_type: "STOCK_COUNT".into(),
            entity_id: format!("ADJ-{seq:05}"),
            op: "CREATE".into(),
            payload: json!({"countedQty": 3}),
            client_time: "2026-01-01T00:00:00.000Z".into(),
        }
    }

    #[test]
    fn queue_numbers_changes_from_one_and_creates_a_device_id() {
        let mut d = AppData::default();
        assert_eq!(queue_change(&mut d, "STOCK_COUNT", "ADJ-00001", "CREATE", json!({})), 1);
        assert_eq!(queue_change(&mut d, "STOCK_COUNT", "ADJ-00002", "CREATE", json!({})), 2);
        assert_eq!(d.sync.device_id.len(), 36);
        assert_eq!(d.sync.outbox.len(), 2);
    }

    #[test]
    fn stock_count_payload_has_the_counted_and_system_quantities() {
        let mut d = AppData::default();
        queue_stock_count(&mut d, "ADJ-00007", "p", "p1", "SD-01", "Sourdough", "l1", "MAIN", 10.0, 8.5, "Ada");
        let p = &d.sync.outbox[0].payload;
        assert_eq!(p["systemQty"], 10.0);
        assert_eq!(p["countedQty"], 8.5);
        assert_eq!(p["difference"], -1.5);
        assert_eq!(p["itemCode"], "SD-01");
        assert_eq!(p["locationCode"], "MAIN");
        assert_eq!(d.sync.outbox[0].entity_id, "ADJ-00007");
    }

    #[test]
    fn blind_counting_hides_quantities_from_everyone_but_admin() {
        let mut d = AppData::default();
        assert!(!blind_counting(&d, "Baker"));
        d.settings.blind_counts = true;
        assert!(blind_counting(&d, "Baker"));
        assert!(blind_counting(&d, "Manager"));
        assert!(!blind_counting(&d, "Admin"));
    }

    #[test]
    fn an_auditor_always_counts_blind() {
        let mut d = AppData::default();
        assert!(blind_counting(&d, "Auditor"), "even with blind counting switched off");
        d.settings.blind_counts = true;
        assert!(blind_counting(&d, "Auditor"));
    }

    #[test]
    fn settings_saved_before_blind_counting_still_load() {
        let old = r#"{"company":"X","currency":"USD","vat_rate":5.0,"theme":"light","api_base":"","api_token":"","edition":"full"}"#;
        let s: crate::model::Settings = serde_json::from_str(old).unwrap();
        assert!(!s.blind_counts);
    }

    #[test]
    fn an_approved_blind_count_changes_stock_once_and_others_change_nothing() {
        let mut d = AppData::default();
        let b = |r: &str, counted: f64| BlindCount { reference: r.into(), kind: "p".into(), item_id: "p1".into(), location_id: "l1".into(), system: 10.0, counted };
        d.sync.blind_pending = vec![b("CNT-1", 8.0), b("CNT-2", 99.0), b("CNT-3", 99.0), b("CNT-4", 99.0)];
        d.stock.insert(crate::model::stock_key("l1", "p", "p1"), 10.0);
        let c = |r: &str, s: &str| MyCount { reference: r.into(), status: s.into(), ..Default::default() };
        let list = vec![c("CNT-1", "APPROVED"), c("CNT-2", "REJECTED"), c("CNT-3", "RECOUNT"), c("CNT-4", "WAITING")];
        assert_eq!(apply_decisions(&mut d, &list), 1);
        assert_eq!(d.qty("l1", "p", "p1"), 8.0);
        assert_eq!(d.sync.blind_pending.len(), 1, "only the undecided one is still waiting");
        assert_eq!(d.sync.blind_pending[0].reference, "CNT-4");
        assert_eq!(apply_decisions(&mut d, &list), 0, "a second sync does not apply it again");
        assert_eq!(d.qty("l1", "p", "p1"), 8.0);
    }

    #[test]
    fn my_counts_are_read_safely() {
        let v = json!([
            {"serverSeq": 3, "reference": "CNT-1", "itemCode": "A", "locationCode": "M", "counted": 4, "status": "RECOUNT", "note": "again\u{7}"},
            {"serverSeq": 4, "itemCode": "A", "locationCode": "M", "counted": null, "status": "something-new"},
            {"reference": "no sequence"}
        ]);
        let list = parse_my_counts(&v);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].note, "again");
        assert_eq!(list[1].status, "WAITING");
        assert_eq!(list[1].counted, None);
        assert!(parse_my_counts(&json!({"x": 1})).is_empty());
    }

    #[test]
    fn a_recount_request_disappears_once_the_item_is_counted_again() {
        let c = |seq, item: &str, status: &str| MyCount { server_seq: seq, item_code: item.into(), location_code: "M".into(), status: status.into(), ..Default::default() };
        let list = vec![c(9, "A", "WAITING"), c(5, "A", "RECOUNT"), c(4, "B", "RECOUNT")];
        let open: Vec<u64> = pending_recounts(&list).iter().map(|c| c.server_seq).collect();
        assert_eq!(open, vec![4]);
    }

    #[test]
    fn acknowledge_removes_only_what_the_server_has() {
        let mut d = AppData::default();
        for i in 1..=5 {
            queue_change(&mut d, "STOCK_COUNT", &format!("ADJ-{i:05}"), "CREATE", json!({}));
        }
        acknowledge(&mut d, 3);
        let left: Vec<u64> = d.sync.outbox.iter().map(|e| e.device_seq).collect();
        assert_eq!(left, vec![4, 5]);
    }

    #[test]
    fn server_address_rules() {
        assert_eq!(validate_server_url(" https://erp.example.com/ ").unwrap(), "https://erp.example.com");
        assert_eq!(validate_server_url("https://erp.example.com:8443").unwrap(), "https://erp.example.com:8443");
        assert_eq!(validate_server_url("http://127.0.0.1:3000").unwrap(), "http://127.0.0.1:3000");
        assert_eq!(validate_server_url("http://localhost:3000/").unwrap(), "http://localhost:3000");
        assert!(validate_server_url("http://erp.example.com").is_err(), "plain http to a remote host");
        assert!(validate_server_url("ftp://erp.example.com").is_err());
        assert!(validate_server_url("erp.example.com").is_err());
        assert!(validate_server_url("https://user:pw@erp.example.com").is_err(), "no credentials in the address");
        assert!(validate_server_url("https://erp.example.com/?x=1").is_err());
        assert!(validate_server_url("https://").is_err());
        assert!(validate_server_url("").is_err());
    }

    #[test]
    fn push_body_matches_the_server_contract() {
        let b = push_body("11111111-1111-4111-8111-111111111111", &[entry(1)]);
        assert_eq!(b["deviceId"], "11111111-1111-4111-8111-111111111111");
        let e = &b["entries"][0];
        assert_eq!(e["deviceSeq"], 1);
        assert_eq!(e["entityType"], "STOCK_COUNT");
        assert_eq!(e["op"], "CREATE");
        assert_eq!(e["clientTime"], "2026-01-01T00:00:00.000Z");
    }

    /// Decode a chunked HTTP body once it is complete (None while more is still to come).
    fn decode_chunked(data: &[u8]) -> Option<String> {
        let mut out = Vec::new();
        let mut i = 0;
        loop {
            let rel = data.get(i..)?.windows(2).position(|w| w == b"\r\n")?;
            let size = usize::from_str_radix(std::str::from_utf8(&data[i..i + rel]).ok()?.trim(), 16).ok()?;
            i += rel + 2;
            if size == 0 {
                return Some(String::from_utf8_lossy(&out).to_string());
            }
            if data.len() < i + size + 2 {
                return None;
            }
            out.extend_from_slice(&data[i..i + size]);
            i += size + 2;
        }
    }

    /// Read one HTTP request and return (request line, body). Reads until the client has
    /// been quiet for a moment, so it does not depend on how the body is framed.
    fn read_request(stream: &mut std::net::TcpStream) -> (String, String) {
        stream.set_read_timeout(Some(std::time::Duration::from_millis(400))).unwrap();
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            match stream.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
                Err(_) => break,
            }
        }
        let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") else {
            return (String::new(), String::new());
        };
        let head = String::from_utf8_lossy(&buf[..pos]).to_string();
        let first = head.lines().next().unwrap_or("").to_string();
        let raw = &buf[pos + 4..];
        let body = if head.to_ascii_lowercase().contains("transfer-encoding: chunked") {
            decode_chunked(raw).unwrap_or_else(|| String::from_utf8_lossy(raw).to_string())
        } else {
            String::from_utf8_lossy(raw).to_string()
        };
        (first, body)
    }

    fn reply(stream: &mut std::net::TcpStream, status: &str, body: &str) {
        let r = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(r.as_bytes()).unwrap();
    }

    #[test]
    fn a_full_sync_signs_in_pushes_and_signs_out() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let mut seen = Vec::new();
            for _ in 0..4 {
                let (mut s, _) = listener.accept().unwrap();
                let (line, body) = read_request(&mut s);
                if line.contains("/api/auth/login") {
                    reply(&mut s, "200 OK", r#"{"accessToken":"tok","refreshToken":"ref","tokenType":"Bearer"}"#);
                } else if line.contains("/api/sync/push") {
                    reply(&mut s, "200 OK", r#"{"accepted":2,"duplicates":0,"serverSeq":2}"#);
                } else if line.contains("/api/sync/counts/mine") {
                    reply(&mut s, "200 OK", r#"[{"serverSeq":5,"reference":"CNT-00001","itemCode":"SD-01","locationCode":"MAIN","counted":8.5,"status":"RECOUNT","note":"Count the back shelf too"}]"#);
                } else {
                    reply(&mut s, "200 OK", "{}");
                }
                seen.push((line, body));
            }
            seen
        });
        let out = run_sync(SyncRequest {
            base_url: format!("http://127.0.0.1:{port}"),
            tenant_slug: "bakery".into(),
            email: "a@b.co".into(),
            password: "correct-horse-1".into(),
            device_id: "11111111-1111-4111-8111-111111111111".into(),
            entries: vec![entry(1), entry(2)],
        })
        .unwrap();
        assert_eq!((out.acknowledged_upto, out.accepted, out.duplicates, out.error.clone()), (2, 2, 0, None));
        let mine = out.my_counts.clone().unwrap();
        assert_eq!(mine.len(), 1);
        assert_eq!((mine[0].status.as_str(), mine[0].note.as_str()), ("RECOUNT", "Count the back shelf too"));
        let seen = server.join().unwrap();
        assert!(seen[0].0.contains("/api/auth/login"));
        assert!(seen[0].1.contains("tenantSlug") && seen[0].1.contains("bakery"), "login request seen: {:?}", seen[0]);
        assert!(seen[1].0.contains("/api/sync/push"));
        assert!(seen[1].1.contains("deviceSeq"), "push request seen: {:?}", seen[1]);
        assert!(seen[2].0.contains("/api/sync/counts/mine"));
        assert!(seen[3].0.contains("/api/auth/revoke"));
    }

    #[test]
    fn a_refused_sign_in_gives_a_plain_message_and_sends_nothing() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let _ = read_request(&mut s);
            reply(&mut s, "401 Unauthorized", r#"{"message":"internal detail that must not be shown"}"#);
        });
        let err = run_sync(SyncRequest {
            base_url: format!("http://127.0.0.1:{port}"),
            tenant_slug: "bakery".into(),
            email: "a@b.co".into(),
            password: "wrong-password-1".into(),
            device_id: "11111111-1111-4111-8111-111111111111".into(),
            entries: vec![entry(1)],
        })
        .unwrap_err();
        server.join().unwrap();
        assert!(err.starts_with("Sign-in failed"), "{err}");
        assert!(!err.contains("internal detail"));
    }

    #[test]
    fn missing_fields_and_bad_addresses_are_refused_before_any_network_call() {
        let base = |url: &str, pw: &str| SyncRequest {
            base_url: url.into(),
            tenant_slug: "bakery".into(),
            email: "a@b.co".into(),
            password: pw.into(),
            device_id: "d".into(),
            entries: vec![],
        };
        assert!(run_sync(base("http://erp.example.com", "x")).is_err());
        assert!(run_sync(base("https://erp.example.com", "")).is_err());
    }
}
