//! Desktop-owned access review. It runs from the tray poll, not a WebView.
use serde::Deserialize;
use std::collections::HashSet;
use std::io::Read;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogResult};

const ACCESS_PATH: &str = "/.well-known/station/v1/pairing/local-access";
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Target {
    pub origin: String,
    pub home: PathBuf,
}
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    request_id: String,
    device_name: String,
    status: String,
    expires_at: u64,
}
#[derive(Default)]
struct State {
    target: Option<Target>,
    pending: Vec<Request>,
    seen: HashSet<String>,
}
#[derive(Default)]
pub(crate) struct LocalAccessWatch {
    state: Mutex<State>,
    in_flight: AtomicBool,
}
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn request(target: &Target, action: &str, id: Option<&str>) -> Result<serde_json::Value, String> {
    let mut body = serde_json::json!({"action": action});
    if let Some(id) = id {
        body["requestId"] = id.into();
    }
    local_request(target, ACCESS_PATH, body)
}
fn local_request(
    target: &Target,
    path: &str,
    mut body: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let url = url::Url::parse(&target.origin).map_err(|_| "Invalid local Station address")?;
    if !matches!(
        url.host_str(),
        Some("127.0.0.1") | Some("localhost") | Some("[::1]") | Some("::1")
    ) || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.scheme() != "http"
    {
        return Err("Access review requires the owned local Station".into());
    }
    let secret = crate::service_state::read_owner_only_file(
        &target.home.join("runtime/local-grant.secret"),
        "local grant secret",
    )
    .map_err(|_| "Could not read local Station authorization".to_string())?;
    body["secret"] = secret.trim().into();
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(5)))
        .http_status_as_error(false)
        .build()
        .into();
    let mut response = agent
        .post(&format!("{}{path}", target.origin.trim_end_matches('/')))
        .header("Content-Type", "application/json")
        .send(body.to_string())
        .map_err(|_| "Could not reach this Station")?;
    if response.status().as_u16() != 200 {
        return Err("The request expired, changed, or could not be authorized. Check pending requests again.".into());
    }
    let mut raw = String::new();
    response
        .body_mut()
        .as_reader()
        .take(65537)
        .read_to_string(&mut raw)
        .map_err(|_| "Could not read the Station response")?;
    if raw.len() > 65536 {
        return Err("Station response was too large".into());
    }
    serde_json::from_str(&raw).map_err(|_| "Could not read the Station response".into())
}
fn pending_requests(value: serde_json::Value) -> Result<Vec<Request>, String> {
    let items: Vec<Request> = serde_json::from_value(
        value
            .get("requests")
            .cloned()
            .ok_or("Missing request list")?,
    )
    .map_err(|_| "Invalid request list")?;
    if items.len() > 128 {
        return Err("Too many requests".into());
    }
    Ok(items
        .into_iter()
        .filter(|r| r.status == "pending" && r.expires_at > now_ms())
        .collect())
}
pub(crate) fn refresh(app: AppHandle, target: Option<Target>) {
    let watch = app.state::<LocalAccessWatch>();
    {
        let mut state = watch.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.target != target {
            state.target = target.clone();
            state.pending.clear();
            state.seen.clear();
        }
    }
    let Some(target) = target else {
        return;
    };
    if watch.in_flight.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        let result = request(&target, "list", None).and_then(pending_requests);
        let watch = app.state::<LocalAccessWatch>();
        let mut fresh = Vec::new();
        {
            let mut state = watch.state.lock().unwrap_or_else(|e| e.into_inner());
            if state.target.as_ref() == Some(&target) {
                if let Ok(pending) = result {
                    state
                        .seen
                        .retain(|id| pending.iter().any(|request| &request.request_id == id));
                    for r in &pending {
                        if state.seen.insert(r.request_id.clone()) {
                            fresh.push(r.request_id.clone());
                        }
                    }
                    state.pending = pending;
                }
            }
        }
        watch.in_flight.store(false, Ordering::SeqCst);
        for id in fresh {
            let handle = app.clone();
            let target = target.clone();
            std::thread::spawn(move || {
                let mut notification = notify_rust::Notification::new();
                notification
                    .summary("A device is asking to connect")
                    .body("Review it in Manage Station › Devices with access. You’ll type the number it shows.")
                    .action("default", "Review")
                    .timeout(300000);
                #[cfg(target_os = "macos")]
                let _ = notify_rust::set_application(&handle.config().identifier);
                #[cfg(target_os = "windows")]
                notification.app_id(&handle.config().identifier);
                if let Ok(shown) = notification.show() {
                    shown.wait_for_action(|action| {
                        // macOS reports the action label; other backends use its ID.
                        if action == "default" || action == "Review" {
                            review_in_app(&handle, &target, &id);
                        }
                    });
                }
            });
        }
    });
}
pub(crate) fn pending_count(app: &AppHandle) -> usize {
    app.state::<LocalAccessWatch>()
        .state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .pending
        .iter()
        .filter(|r| r.expires_at > now_ms())
        .count()
}
pub(crate) fn review_next(app: &AppHandle) {
    let state = app.state::<LocalAccessWatch>();
    let state = state.state.lock().unwrap_or_else(|e| e.into_inner());
    if let (Some(target), Some(request)) = (
        state.target.clone(),
        state.pending.iter().find(|r| r.expires_at > now_ms()),
    ) {
        review(app.clone(), target, request.request_id.clone());
    }
}
#[derive(Debug, PartialEq, Eq)]
enum AccessReviewDecision {
    Review,
    Deny,
}

fn decision(result: MessageDialogResult) -> Option<AccessReviewDecision> {
    match result {
        MessageDialogResult::Custom(label) if label == "Review" => {
            Some(AccessReviewDecision::Review)
        }
        MessageDialogResult::Custom(label) if label == "Deny" => Some(AccessReviewDecision::Deny),
        _ => None,
    }
}
fn current_target(app: &AppHandle, target: &Target) -> bool {
    app.state::<LocalAccessWatch>()
        .state
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .target
        .as_ref()
        == Some(target)
}

fn handled_request(app: &AppHandle) {
    app.dialog()
        .message("This access request has expired or was already handled.")
        .title("Station access")
        .blocking_show();
}

fn review_link(
    current: Option<&Target>,
    target: &Target,
    id: &str,
    pending: &[Request],
) -> Option<crate::notification_feed::NotificationOpen> {
    if current != Some(target)
        || !pending
            .iter()
            .any(|request| request.request_id == id && request.expires_at > now_ms())
    {
        return None;
    }
    let query = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("request", id)
        .finish();
    let link = crate::notification_feed::in_app_link(Some(&format!("/station/devices?{query}")))?;
    Some(crate::notification_feed::NotificationOpen {
        link,
        origin: target.origin.clone(),
    })
}

fn review_in_app(app: &AppHandle, target: &Target, id: &str) {
    if !current_target(app, target) {
        handled_request(app);
        return;
    }
    let pending = request(target, "list", None)
        .and_then(pending_requests)
        .unwrap_or_default();
    let saved = crate::read_station_profile_contents(app)
        .and_then(|contents| crate::parse_station_profile_store(&contents))
        .is_ok_and(|store| {
            store.profiles.iter().any(|profile| {
                crate::exact_origin(&profile.endpoint).ok().as_deref()
                    == Some(target.origin.as_str())
            })
        });
    let link = {
        let watch = app.state::<LocalAccessWatch>();
        let state = watch.state.lock().unwrap_or_else(|e| e.into_inner());
        review_link(state.target.as_ref(), target, id, &pending)
    };
    let Some(link) = link else {
        handled_request(app);
        return;
    };
    if !saved {
        app.dialog()
            .message("Open this Station in the Station app to review it.")
            .title("Station access")
            .blocking_show();
        return;
    }
    crate::notification_feed::open_from_click(app, Some(link));
}

fn review(app: AppHandle, target: Target, id: String) {
    std::thread::spawn(move || {
        if !current_target(&app, &target) {
            handled_request(&app);
            return;
        }
        let current = request(&target, "list", None)
            .and_then(pending_requests)
            .ok()
            .and_then(|items| items.into_iter().find(|r| r.request_id == id));
        let Some(current) = current else {
            handled_request(&app);
            return;
        };
        let result = app
            .dialog()
            .message(format!(
                "“{}” is asking to connect to this Station.\n\nStation: {}\nRequest: {}",
                current.device_name, target.origin, current.request_id
            ))
            .title("Review Station access")
            .buttons(MessageDialogButtons::YesNoCancelCustom(
                "Review".into(),
                "Deny".into(),
                "Not now".into(),
            ))
            .blocking_show_with_result();
        match decision(result) {
            Some(AccessReviewDecision::Review) => review_in_app(&app, &target, &id),
            Some(AccessReviewDecision::Deny) => {
                if !current_target(&app, &target) {
                    handled_request(&app);
                    return;
                }
                if let Err(error) = request(&target, "deny", Some(&id)) {
                    app.dialog()
                        .message(error)
                        .title("Could not update access")
                        .blocking_show();
                }
                refresh(app.clone(), Some(target));
            }
            None => {}
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn no_tray_choice_approves() {
        assert_eq!(decision(MessageDialogResult::Cancel), None);
        assert_eq!(
            decision(MessageDialogResult::Custom("Not now".into())),
            None
        );
        assert_eq!(
            decision(MessageDialogResult::Custom("Approve".into())),
            None
        );
        assert_eq!(
            decision(MessageDialogResult::Custom("Deny".into())),
            Some(AccessReviewDecision::Deny)
        );
        assert_eq!(
            decision(MessageDialogResult::Custom("Review".into())),
            Some(AccessReviewDecision::Review)
        );
    }

    fn review_target(port: u16) -> Target {
        Target {
            origin: format!("http://127.0.0.1:{port}"),
            home: PathBuf::new(),
        }
    }

    fn pending_fixture(status: &str, expires_at: u64) -> Vec<Request> {
        pending_requests(serde_json::json!({"requests": [{
            "requestId": "request-id",
            "deviceName": "Phone",
            "status": status,
            "expiresAt": expires_at,
        }]}))
        .unwrap()
    }

    #[test]
    fn review_hands_the_in_app_path_for_that_request() {
        let target = review_target(4101);
        let pending = pending_fixture("pending", now_ms() + 60_000);
        let link = review_link(Some(&target), &target, "request-id", &pending).unwrap();
        assert_eq!(link.link, "/station/devices?request=request-id");
        assert_eq!(link.origin, target.origin);
    }

    #[test]
    fn a_stale_request_or_a_switched_target_never_yields_a_review_link() {
        let target = review_target(4101);
        let switched = review_target(4102);
        let pending = pending_fixture("pending", now_ms() + 60_000);
        let mut expired = pending.clone();
        expired[0].expires_at = now_ms();
        let decided = pending_fixture("confirmed", now_ms() + 60_000);
        assert!(review_link(Some(&switched), &target, "request-id", &pending).is_none());
        assert!(review_link(Some(&target), &target, "request-id", &expired).is_none());
        assert!(review_link(Some(&target), &target, "request-id", &decided).is_none());
    }
}

pub(crate) fn browser_origin(
    raw: &str,
    scheme: &str,
    owned_origin: &str,
) -> Result<String, String> {
    let link = url::Url::parse(raw).map_err(|_| "Invalid Station link")?;
    let pairs: Vec<_> = link.query_pairs().collect();
    if link.scheme() != scheme
        || link.host_str() != Some("open-browser")
        || !link.path().is_empty()
        || link.fragment().is_some()
        || link.port().is_some()
        || !link.username().is_empty()
        || link.password().is_some()
        || !(link.query().is_none() || (pairs.len() == 1 && pairs[0].0 == "origin"))
    {
        return Err("Invalid Station browser handoff".into());
    }
    // No destination means the native app's own workspace, never the page
    // that happened to invoke it. Explicit destinations retain their guard.
    let requested = pairs
        .first()
        .map(|pair| pair.1.as_ref())
        .unwrap_or(owned_origin);
    let origin = url::Url::parse(requested).map_err(|_| "Invalid browser address")?;
    let owned = url::Url::parse(owned_origin).map_err(|_| "Station browser address unavailable")?;
    if origin.scheme() != "http"
        || !matches!(
            origin.host_str(),
            Some("localhost") | Some("127.0.0.1") | Some("[::1]") | Some("::1")
        )
        || origin.port_or_known_default() != owned.port_or_known_default()
        || !origin.username().is_empty()
        || origin.password().is_some()
        || origin.path() != "/"
        || origin.query().is_some()
        || origin.fragment().is_some()
    {
        return Err("This browser is requesting a different Station. Open the app for that instance or use its launcher link.".into());
    }
    Ok(origin.origin().ascii_serialization())
}
pub(crate) fn open_browser(app: &AppHandle, target: &Target, origin: &str) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let response = local_request(
        target,
        "/.well-known/station/v1/pairing/mint-ui-bootstrap",
        serde_json::json!({"purpose":"launcher"}),
    )?;
    let token = response
        .get("token")
        .and_then(|v| v.as_str())
        .ok_or("No browser authorization returned")?;
    if token.len() != 43
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("Invalid browser authorization".into());
    }
    app.opener()
        .open_url(
            format!("{origin}/#station-ui-bootstrap={token}"),
            None::<&str>,
        )
        .map_err(|_| "Could not open the browser".into())
}

#[cfg(test)]
mod browser_tests {
    use super::*;
    #[test]
    fn default_handoff_uses_only_the_apps_owned_local_workspace() {
        let link = "station-stable://open-browser";
        assert_eq!(
            browser_origin(link, "station-stable", "http://127.0.0.1:7331").unwrap(),
            "http://127.0.0.1:7331"
        );
        assert!(browser_origin(link, "station-nightly", "http://127.0.0.1:7331").is_err());
        for owned in [
            "https://example.com",
            "http://example.com:7331",
            "http://127.0.0.1:7331/private",
            "http://user:secret@127.0.0.1:7331",
        ] {
            assert!(browser_origin(link, "station-stable", owned).is_err());
        }
        for invalid in [
            "station-stable://open-browser?",
            "station-stable://open-browser?extra=1",
            "station-stable://open-browser#fragment",
        ] {
            assert!(browser_origin(invalid, "station-stable", "http://127.0.0.1:7331").is_err());
        }
    }
    #[test]
    fn handoff_is_bound_to_the_owned_local_browser_port_and_channel() {
        assert_eq!(
            browser_origin(
                "station-nightly://open-browser?origin=http%3A%2F%2Flocalhost%3A5492",
                "station-nightly",
                "http://127.0.0.1:5492"
            )
            .unwrap(),
            "http://localhost:5492"
        );
        for url in [
            "station-stable://open-browser?origin=http%3A%2F%2Flocalhost%3A5492",
            "station-nightly://open-browser?origin=http%3A%2F%2Flocalhost%3A9999",
            "station-nightly://open-browser?origin=https%3A%2F%2Fevil.example",
            "station-nightly://open-browser?origin=http%3A%2F%2Flocalhost%3A5492&extra=1",
            "station-nightly://open-browser?origin=http%3A%2F%2Flocalhost%3A5492%2Felsewhere",
        ] {
            assert!(browser_origin(url, "station-nightly", "http://127.0.0.1:5492").is_err());
        }
    }
}
