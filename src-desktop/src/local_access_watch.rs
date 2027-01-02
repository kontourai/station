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
/// The per-boot secret of a home without a host identity, under the home.
const LEGACY_SECRET: &str = "runtime/local-grant.secret";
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
fn request(
    app: &AppHandle,
    target: &Target,
    action: &str,
    id: Option<&str>,
) -> Result<serde_json::Value, String> {
    // #6019: a home with a host identity is reviewed only over its pinned
    // listener, with this app's enrolled credential and a device proof per
    // request. The per-boot secret is never read for it.
    if crate::pinned_host::has_identity(&target.home) {
        return pinned_request(app, target, action, id);
    }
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
        &target.home.join(LEGACY_SECRET),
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
const RECONNECT: &str = "Connect this Station in the Station app to review access requests here.";
const NOT_AUTHORIZED: &str =
    "The request expired, changed, or could not be authorized. Check pending requests again.";

/// A request to the pinned listener that a device proof may cover: one of
/// these shapes and nothing else, with its body built here, never taken
/// from a renderer.
#[derive(Debug, Eq, PartialEq)]
pub(crate) enum PinnedReview<'a> {
    /// The pending requests.
    List,
    /// Approve a request with the six-digit number the requesting device
    /// shows, which a person typed. The scope it asked for is kept, never
    /// widened.
    #[cfg_attr(not(test), allow(dead_code))]
    Approve {
        request_id: &'a str,
        match_number: &'a str,
    },
    Deny {
        request_id: &'a str,
    },
}

/// The method, path and exact body for `review`. Approving and denying name
/// one request by its id, as one path segment.
fn pinned_route(
    review: &PinnedReview<'_>,
) -> Result<(&'static str, String, Option<Vec<u8>>), String> {
    const REQUESTS: &str = "/api/pairing/requests";
    let request_path = |id: &str, tail: Option<&str>| -> Result<String, String> {
        if id.is_empty() || id.len() > 128 {
            return Err(NOT_AUTHORIZED.into());
        }
        let mut url = url::Url::parse("http://station.invalid")
            .and_then(|base| base.join(REQUESTS))
            .map_err(|_| NOT_AUTHORIZED)?;
        {
            let mut segments = url.path_segments_mut().map_err(|_| NOT_AUTHORIZED)?;
            segments.push(id);
            if let Some(tail) = tail {
                segments.push(tail);
            }
        }
        Ok(url.path().to_owned())
    };
    match *review {
        PinnedReview::List => Ok(("GET", REQUESTS.to_owned(), None)),
        PinnedReview::Deny { request_id } => Ok(("DELETE", request_path(request_id, None)?, None)),
        PinnedReview::Approve {
            request_id,
            match_number,
        } if match_number.len() == 6 && match_number.bytes().all(|byte| byte.is_ascii_digit()) => {
            Ok((
                "POST",
                request_path(request_id, Some("confirm"))?,
                Some(
                    serde_json::json!({ "matchNumber": match_number })
                        .to_string()
                        .into_bytes(),
                ),
            ))
        }
        PinnedReview::Approve { .. } => Err(NOT_AUTHORIZED.into()),
    }
}

/// The legacy action's pinned replacement. Approval was never an action of
/// the tray's review; it stays in Station › Devices with access.
fn pinned_review<'a>(action: &str, id: Option<&'a str>) -> Result<PinnedReview<'a>, String> {
    match (action, id) {
        ("list", None) => Ok(PinnedReview::List),
        ("deny", Some(request_id)) => Ok(PinnedReview::Deny { request_id }),
        _ => Err(NOT_AUTHORIZED.into()),
    }
}

/// One review request to an identified home: this app's host-enrolled
/// credential for the Station it runs, bound to exactly `target.home`, over
/// the pinned listener, signed by the enrolled device key. Any other state
/// refuses; nothing is retried another way.
fn pinned_request(
    app: &AppHandle,
    target: &Target,
    action: &str,
    id: Option<&str>,
) -> Result<serde_json::Value, String> {
    use crate::native_device_custody::{self, NativeDeviceCustodyOwner};
    use crate::pinned_native_consumer::{self, ConsumerRefusal};
    let review = pinned_review(action, id)?;
    let consumer =
        pinned_native_consumer::for_local_station(app, &target.origin).map_err(|refusal| {
            match refusal {
                ConsumerRefusal::Host(failure) => format!(
                    "This Station's private connection is unavailable ({}).",
                    failure.code()
                ),
                ConsumerRefusal::CredentialStore => {
                    "Station could not read its saved credential.".to_owned()
                }
                _ => RECONNECT.to_owned(),
            }
        })?;
    let binding = consumer
        .binding
        .as_ref()
        .filter(|_| consumer.target.is_pinned())
        .ok_or(RECONNECT)?;
    let station_root = app
        .try_state::<crate::DesktopServerState>()
        .map(|state| state.supervisor.context.launch.station_root.clone())
        .ok_or(RECONNECT)?;
    if !pinned_native_consumer::binding_is_local(binding, &target.home, &station_root) {
        return Err(RECONNECT.into());
    }
    let owner = NativeDeviceCustodyOwner::for_app(app).map_err(|_| RECONNECT)?;
    let (_, device_id) = native_device_custody::host_device_for(
        &owner,
        &consumer.reference,
        &consumer.credential,
        &native_device_custody::DesktopCustodyMetadataStore,
    )
    .map_err(|_| RECONNECT)?;
    crate::pinned_decisions::with_enrolled_signer(app, binding, &device_id, |signer| {
        signed_pinned_request(
            &consumer.target,
            &consumer.credential,
            signer.pin,
            signer.device_id,
            &review,
            signer.sign,
        )
    })
    .map_err(|_| RECONNECT.to_owned())?
}

/// One [`PinnedReview`] to the pinned listener carrying a device proof: a
/// fresh nonce for this one request, then the request signed over its exact
/// method, path and body. A proof is never reused, so a retry starts again
/// from a new nonce.
fn signed_pinned_request(
    target: &crate::pinned_native_consumer::ConsumerTarget,
    credential: &str,
    pin: &str,
    device_id: &str,
    review: &PinnedReview<'_>,
    sign: &dyn Fn(&[u8]) -> Option<Vec<u8>>,
) -> Result<serde_json::Value, String> {
    let (method, path, body) = pinned_route(review)?;
    signed_request_to(
        target,
        credential,
        pin,
        device_id,
        method,
        &path,
        body.as_deref(),
        sign,
    )
}

/// [`signed_pinned_request`] for a route and body already chosen. Only a
/// 200 answer with a JSON body is a result.
#[allow(clippy::too_many_arguments)]
fn signed_request_to(
    target: &crate::pinned_native_consumer::ConsumerTarget,
    credential: &str,
    pin: &str,
    device_id: &str,
    method: &str,
    path: &str,
    body: Option<&[u8]>,
    sign: &dyn Fn(&[u8]) -> Option<Vec<u8>>,
) -> Result<serde_json::Value, String> {
    use crate::pinned_decisions::{signed_exchange, Refusal, Signer};
    let answer = signed_exchange(
        target,
        credential,
        &Signer {
            pin,
            device_id,
            sign,
        },
        method,
        path,
        body,
    )
    .map_err(|refusal| match refusal {
        Refusal::Unbound => RECONNECT.to_owned(),
        Refusal::Unreachable => "Could not reach this Station's private connection".to_owned(),
        _ => NOT_AUTHORIZED.to_owned(),
    })?;
    if answer.status != 200 || answer.body.len() > 65536 {
        return Err(NOT_AUTHORIZED.into());
    }
    serde_json::from_slice(&answer.body).map_err(|_| "Could not read the Station response".into())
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
        let result = request(&app, &target, "list", None).and_then(pending_requests);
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
    let pending = request(app, target, "list", None)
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
        let current = request(&app, &target, "list", None)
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
                if let Err(error) = request(&app, &target, "deny", Some(&id)) {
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
    let token = browser_token(target)?;
    app.opener()
        .open_url(
            format!("{origin}/#station-ui-bootstrap={}", token.as_str()),
            None::<&str>,
        )
        .map_err(|_| "Could not open the browser".into())
}

/// The single-use sign-in link for the target's home. A home with a host
/// identity gets it only from its pinned listener (#6019); a refusal there
/// is the answer, never a reason to ask over plain HTTP.
fn browser_token(target: &Target) -> Result<zeroize::Zeroizing<String>, String> {
    if crate::pinned_host::has_identity(&target.home) {
        return crate::pinned_host::request_browser_sign_in(
            &target.home,
            crate::pinned_host::BrowserLink::Launcher,
            "Station app",
        )
        .map_err(|failure| {
            format!(
                "This Station's private connection did not issue a browser sign-in ({}). Nothing was sent another way.",
                failure.code()
            )
        });
    }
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
    Ok(zeroize::Zeroizing::new(token.to_owned()))
}

#[cfg(test)]
mod pinned_review_tests {
    use super::*;
    use crate::pinned_host::tests::{enroll_app, station_home, DeviceKey, Station};
    use crate::pinned_native_consumer::ConsumerTarget;

    #[test]
    fn each_review_has_one_route_and_a_body_built_here() {
        assert_eq!(
            pinned_route(&PinnedReview::List).unwrap(),
            ("GET", "/api/pairing/requests".to_owned(), None)
        );
        assert_eq!(
            pinned_route(&PinnedReview::Deny {
                request_id: "a b/../c?d"
            })
            .unwrap(),
            (
                "DELETE",
                "/api/pairing/requests/a%20b%2F..%2Fc%3Fd".to_owned(),
                None
            )
        );
        assert_eq!(
            pinned_route(&PinnedReview::Approve {
                request_id: "r/1",
                match_number: "042317"
            })
            .unwrap(),
            (
                "POST",
                "/api/pairing/requests/r%2F1/confirm".to_owned(),
                Some(br#"{"matchNumber":"042317"}"#.to_vec())
            )
        );
        for review in [
            PinnedReview::Deny { request_id: "" },
            PinnedReview::Deny {
                request_id: &"r".repeat(129),
            },
            PinnedReview::Approve {
                request_id: "r",
                match_number: "12345",
            },
            PinnedReview::Approve {
                request_id: "r",
                match_number: "12345a",
            },
            PinnedReview::Approve {
                request_id: "r",
                match_number: "1234567",
            },
        ] {
            assert!(pinned_route(&review).is_err(), "{review:?}");
        }
        // The tray's legacy actions map to list and deny only: approval is
        // not one of them.
        assert_eq!(pinned_review("list", None).unwrap(), PinnedReview::List);
        assert_eq!(
            pinned_review("deny", Some("r")).unwrap(),
            PinnedReview::Deny { request_id: "r" }
        );
        for (action, id) in [("approve", Some("r")), ("deny", None), ("list", Some("r"))] {
            assert!(pinned_review(action, id).is_err(), "{action} {id:?}");
        }
    }

    /// The real host's proof verifier decides: a request signed by the
    /// enrolled key carries the app's authority to decide, and a proof by
    /// another key, for another device or sent to the plain listener does
    /// not reach the route at all.
    #[test]
    fn a_signed_review_request_carries_the_enrolled_devices_authority_and_nothing_else_does() {
        let home = station_home();
        let mut station = Station::start(home.path());
        let key = DeviceKey::generate();
        let enrolled = enroll_app(home.path(), &uuid::Uuid::new_v4().to_string(), &key).unwrap();
        let host = crate::pinned_host::resolve(home.path(), Some(&enrolled.pin)).unwrap();
        let target = ConsumerTarget::pinned(host.clone());
        let signed = |device_id: &str, sign: &dyn Fn(&[u8]) -> Option<Vec<u8>>| {
            signed_request_to(
                &target,
                &enrolled.credential,
                &enrolled.pin,
                device_id,
                "GET",
                "/api/auth/status",
                None,
                sign,
            )
        };

        let body = signed(&enrolled.device_id, &|message| key.sign(message)).unwrap();
        assert_eq!(body["mintKind"], "desktop-host");
        assert_eq!(body["mayApprove"], true);

        // The same bearer with no proof is a local operator that may not
        // decide.
        let unsigned = target
            .agent(ureq::Agent::config_builder().http_status_as_error(false))
            .get(target.url("/api/auth/status").unwrap().as_str())
            .header(
                "authorization",
                format!("Bearer {}", enrolled.credential.as_str()),
            )
            .call()
            .unwrap()
            .into_body()
            .read_to_vec()
            .unwrap();
        let unsigned: serde_json::Value = serde_json::from_slice(&unsigned).unwrap();
        assert_eq!(unsigned["mayApprove"], false);

        // Another key, or the right key for another device, is refused.
        let other = DeviceKey::generate();
        assert!(signed(&enrolled.device_id, &|message| other.sign(message)).is_err());
        assert!(signed(&uuid::Uuid::new_v4().to_string(), &|message| key
            .sign(message))
        .is_err());
        // A plain target is never signed for.
        let plain = ConsumerTarget::plain(&station.plain);
        assert_eq!(
            signed_pinned_request(
                &plain,
                &enrolled.credential,
                &enrolled.pin,
                &enrolled.device_id,
                &PinnedReview::List,
                &|message| key.sign(message),
            )
            .unwrap_err(),
            RECONNECT
        );
        // With the preview off nothing answers, and nothing is tried another way.
        station.command("preview-off");
        assert!(signed(&enrolled.device_id, &|message| key.sign(message)).is_err());
    }

    /// Real pending requests on the real host's pairing routes: listed,
    /// approved with the device's number and denied, each only with the
    /// enrolled key's proof.
    #[test]
    fn the_enrolled_app_lists_approves_and_denies_real_requests_only_with_its_proof() {
        let home = station_home();
        let mut station = Station::start(home.path());
        let key = DeviceKey::generate();
        let enrolled = enroll_app(home.path(), &uuid::Uuid::new_v4().to_string(), &key).unwrap();
        let host = crate::pinned_host::resolve(home.path(), Some(&enrolled.pin)).unwrap();
        let target = ConsumerTarget::pinned(host);
        let review = |review: PinnedReview<'_>, sign: &dyn Fn(&[u8]) -> Option<Vec<u8>>| {
            signed_pinned_request(
                &target,
                &enrolled.credential,
                &enrolled.pin,
                &enrolled.device_id,
                &review,
                sign,
            )
        };
        let by_key = |message: &[u8]| key.sign(message);
        let other = DeviceKey::generate();
        let by_other = |message: &[u8]| other.sign(message);
        let status_of = |station: &mut Station, id: &str| {
            station.command("requests")["requests"]
                .as_array()
                .unwrap()
                .iter()
                .find(|request| request["requestId"] == id)
                .map(|request| request["status"].as_str().unwrap().to_owned())
        };

        let approve = station.command("request-pairing");
        let approve_id = approve["requestId"].as_str().unwrap().to_owned();
        let number = approve["matchNumber"].as_str().unwrap().to_owned();
        let deny = station.command("request-pairing");
        let deny_id = deny["requestId"].as_str().unwrap().to_owned();

        // Listing needs the proof too; the tray's parser sees both requests.
        assert!(review(PinnedReview::List, &by_other).is_err());
        let listed = pending_requests(review(PinnedReview::List, &by_key).unwrap()).unwrap();
        for id in [&approve_id, &deny_id] {
            assert!(listed.iter().any(|request| &request.request_id == id));
        }

        // Another key's proof never reaches the route, so the request is
        // still pending for the person.
        assert!(review(
            PinnedReview::Approve {
                request_id: &approve_id,
                match_number: &number,
            },
            &by_other
        )
        .is_err());
        assert_eq!(
            status_of(&mut station, &approve_id).as_deref(),
            Some("pending")
        );
        // A wrong number with a valid proof reaches the route and is refused
        // there, and that request is spent, as the host does for any approver.
        let guessed = station.command("request-pairing");
        let guessed_id = guessed["requestId"].as_str().unwrap().to_owned();
        let guessed_number = guessed["matchNumber"].as_str().unwrap();
        let wrong = format!(
            "{:06}",
            (guessed_number.parse::<u32>().unwrap() + 1) % 1_000_000
        );
        assert!(review(
            PinnedReview::Approve {
                request_id: &guessed_id,
                match_number: &wrong,
            },
            &by_key
        )
        .is_err());
        assert_eq!(
            status_of(&mut station, &guessed_id).as_deref(),
            Some("denied")
        );
        // The person's number with the enrolled key's proof approves.
        review(
            PinnedReview::Approve {
                request_id: &approve_id,
                match_number: &number,
            },
            &by_key,
        )
        .unwrap();
        assert_eq!(
            status_of(&mut station, &approve_id).as_deref(),
            Some("confirmed")
        );

        let deny_review = || PinnedReview::Deny {
            request_id: &deny_id,
        };
        assert!(review(deny_review(), &by_other).is_err());
        assert_eq!(
            status_of(&mut station, &deny_id).as_deref(),
            Some("pending")
        );
        review(deny_review(), &by_key).unwrap();
        assert_eq!(status_of(&mut station, &deny_id).as_deref(), Some("denied"));
    }
}

#[cfg(test)]
pub(crate) mod browser_tests {
    use super::*;
    use crate::pinned_host::tests::{redeem_browser_link, station_home, Station};
    use std::io::Write;

    /// Bounds on one exchange with [`PlainMint`]: a request larger than this,
    /// or slower than the deadline, is recorded as a failure, never served.
    const MINT_REQUEST_LIMIT: usize = 64 * 1024;
    const MINT_EXCHANGE_DEADLINE: std::time::Duration = std::time::Duration::from_secs(10);

    /// A plain loopback listener standing in for the per-boot secret's mint.
    ///
    /// Each connection is one exchange: the whole request (request line,
    /// headers and exactly `Content-Length` body bytes, however the client
    /// split its writes) is read before a well-formed link is written back
    /// in full. A request that is malformed, oversized, cut short or slow is
    /// recorded as a failure, and [`PlainMint::served`] panics with it, so a
    /// broken exchange can never pass as a served one or as none at all.
    /// Dropping it stops the listener thread and waits for it.
    pub(crate) struct PlainMint {
        pub(crate) origin: String,
        address: std::net::SocketAddr,
        outcomes: std::sync::Arc<Mutex<Vec<Result<(), String>>>>,
        stop: std::sync::Arc<AtomicBool>,
        thread: Option<std::thread::JoinHandle<()>>,
    }

    impl PlainMint {
        pub(crate) fn start() -> Self {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let outcomes = std::sync::Arc::new(Mutex::new(Vec::new()));
            let stop = std::sync::Arc::new(AtomicBool::new(false));
            let thread = {
                let outcomes = outcomes.clone();
                let stop = stop.clone();
                std::thread::spawn(move || {
                    for stream in listener.incoming() {
                        if stop.load(Ordering::SeqCst) {
                            return;
                        }
                        match stream {
                            Ok(stream) => serve_mint_exchange(stream, &outcomes),
                            Err(error) => outcomes
                                .lock()
                                .unwrap()
                                .push(Err(format!("accept failed: {error}"))),
                        }
                    }
                })
            };
            Self {
                origin: format!("http://{address}"),
                address,
                outcomes,
                stop,
                thread: Some(thread),
            }
        }

        /// How many complete exchanges it served. Panics if any connection
        /// failed instead.
        pub(crate) fn served(&self) -> usize {
            let served = self
                .outcomes
                .lock()
                .unwrap()
                .iter()
                .filter(|o| o.is_ok())
                .count();
            // Checked with the lock released, so this panic poisons nothing.
            let failures = self.failures();
            assert!(
                failures.is_empty(),
                "the plain mint saw a broken exchange: {failures:?}"
            );
            served
        }

        fn failures(&self) -> Vec<String> {
            self.outcomes
                .lock()
                .unwrap()
                .iter()
                .filter_map(|o| o.as_ref().err().cloned())
                .collect()
        }
    }

    impl Drop for PlainMint {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            // Wakes the blocking accept, which then sees `stop`.
            let _ = std::net::TcpStream::connect(self.address);
            if let Some(thread) = self.thread.take() {
                let _ = thread.join();
            }
        }
    }

    /// Reads one complete HTTP/1.1 request and answers it. The exchange is
    /// recorded before the answer is written, so a client that has its
    /// answer always finds it counted.
    fn serve_mint_exchange(
        mut stream: std::net::TcpStream,
        outcomes: &Mutex<Vec<Result<(), String>>>,
    ) {
        let received = stream
            .set_read_timeout(Some(MINT_EXCHANGE_DEADLINE))
            .and_then(|()| stream.set_write_timeout(Some(MINT_EXCHANGE_DEADLINE)))
            .map_err(|error| format!("could not bound the exchange: {error}"))
            .and_then(|()| read_complete_request(&mut stream));
        let failed = received.is_err();
        outcomes.lock().unwrap().push(received);
        if failed {
            return;
        }
        let body = format!(r#"{{"token":"{}"}}"#, "t".repeat(43));
        let written = stream
            .write_all(
                format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .as_bytes(),
            )
            .and_then(|()| stream.flush());
        if let Err(error) = written {
            outcomes
                .lock()
                .unwrap()
                .push(Err(format!("could not write the response: {error}")));
            return;
        }
        // Everything the client sent was read, so closing sends FIN, not
        // RST. A client that already closed makes this fail harmlessly.
        let _ = stream.shutdown(std::net::Shutdown::Write);
    }

    /// The request line, headers and exactly `Content-Length` body bytes.
    fn read_complete_request(stream: &mut impl Read) -> Result<(), String> {
        let mut received = Vec::new();
        let mut chunk = [0u8; 4096];
        let header_end = loop {
            if let Some(at) = received.windows(4).position(|w| w == b"\r\n\r\n") {
                // The terminator may arrive past the limit in the same read.
                if at + 4 > MINT_REQUEST_LIMIT {
                    return Err("request headers exceed the limit".into());
                }
                break at + 4;
            }
            if received.len() > MINT_REQUEST_LIMIT {
                return Err("request headers exceed the limit".into());
            }
            match stream.read(&mut chunk) {
                Ok(0) => {
                    return Err(format!(
                        "connection closed after {} bytes, before the headers ended",
                        received.len()
                    ))
                }
                Ok(n) => received.extend_from_slice(&chunk[..n]),
                Err(error) => return Err(format!("reading the headers failed: {error}")),
            }
        };
        let head = std::str::from_utf8(&received[..header_end])
            .map_err(|_| "request headers are not UTF-8".to_string())?;
        let mut lines = head.split("\r\n");
        let request_line = lines.next().unwrap_or_default();
        let parts: Vec<&str> = request_line.split(' ').collect();
        if parts.len() != 3 || parts[2] != "HTTP/1.1" || !parts[1].starts_with('/') {
            return Err(format!("malformed request line: {request_line:?}"));
        }
        let mut content_length = 0usize;
        for line in lines.filter(|line| !line.is_empty()) {
            let (name, value) = line
                .split_once(':')
                .ok_or_else(|| format!("malformed header: {line:?}"))?;
            let name = name.trim().to_ascii_lowercase();
            if name == "transfer-encoding" {
                return Err("a chunked request body is not supported by this fixture".into());
            }
            if name == "content-length" {
                content_length = value
                    .trim()
                    .parse()
                    .map_err(|_| format!("malformed Content-Length: {value:?}"))?;
            }
        }
        if content_length > MINT_REQUEST_LIMIT {
            return Err("request body exceeds the limit".into());
        }
        while received.len() - header_end < content_length {
            match stream.read(&mut chunk) {
                Ok(0) => {
                    return Err(format!(
                        "connection closed after {} of {content_length} body bytes",
                        received.len() - header_end
                    ))
                }
                Ok(n) => received.extend_from_slice(&chunk[..n]),
                Err(error) => return Err(format!("reading the body failed: {error}")),
            }
        }
        if received.len() - header_end != content_length {
            return Err("more bytes than Content-Length arrived".into());
        }
        Ok(())
    }

    /// Hands out the given bytes a few at a time, so every read is split.
    struct Fragmented {
        bytes: Vec<u8>,
        at: usize,
        step: usize,
    }

    impl Read for Fragmented {
        fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
            let n = self.step.min(buffer.len()).min(self.bytes.len() - self.at);
            buffer[..n].copy_from_slice(&self.bytes[self.at..self.at + n]);
            self.at += n;
            Ok(n)
        }
    }

    fn fragmented(bytes: &[u8], step: usize) -> Fragmented {
        Fragmented {
            bytes: bytes.to_vec(),
            at: 0,
            step,
        }
    }

    /// A request that arrives a few bytes per read, across the request
    /// line, the headers, the terminator and the body, is read completely,
    /// and every byte of it is consumed before the answer.
    #[test]
    fn the_plain_mint_reads_a_request_split_across_every_read() {
        let request =
            b"POST /mint HTTP/1.1\r\nContent-Type: application/json\r\nContent-Length: 14\r\n\r\n{\"secret\":\"s\"}";
        for step in [1, 3, 7] {
            let mut reader = fragmented(request, step);
            assert_eq!(read_complete_request(&mut reader), Ok(()), "step {step}");
            assert_eq!(reader.at, request.len(), "step {step}");
        }
        // Cut short at every point, it is a failure, never a request.
        for cut in 1..request.len() {
            assert!(
                read_complete_request(&mut fragmented(&request[..cut], 5)).is_err(),
                "cut at {cut}"
            );
        }
    }

    /// Headers whose terminator arrives past the limit, even in the same read
    /// as the bytes before it, are refused.
    #[test]
    fn the_plain_mint_refuses_headers_over_the_limit() {
        let mut request = b"POST /mint HTTP/1.1\r\nX-Fill: ".to_vec();
        request.resize(MINT_REQUEST_LIMIT, b'a');
        request.extend_from_slice(b"\r\n\r\n");
        let refused = read_complete_request(&mut fragmented(&request, request.len()));
        assert_eq!(refused, Err("request headers exceed the limit".into()));
    }

    /// One real exchange over TCP: answered in full and counted by the time
    /// the client has the answer.
    #[test]
    fn the_plain_mint_answers_a_complete_request_and_counts_it() {
        let mint = PlainMint::start();
        let mut client = std::net::TcpStream::connect(mint.address).unwrap();
        client
            .set_read_timeout(Some(MINT_EXCHANGE_DEADLINE))
            .unwrap();
        client
            .write_all(b"POST /mint HTTP/1.1\r\nContent-Length: 2\r\n\r\n{}")
            .unwrap();
        let mut response = String::new();
        client.read_to_string(&mut response).unwrap();
        assert!(response.starts_with("HTTP/1.1 200 OK\r\n"), "{response}");
        assert!(
            response.ends_with(&format!(r#"{{"token":"{}"}}"#, "t".repeat(43))),
            "{response}"
        );
        assert_eq!(mint.served(), 1);
    }

    /// A request cut short or malformed is a recorded failure, not a pass.
    /// The fixture records it before it closes the connection, so the client
    /// seeing the close is enough.
    #[test]
    fn the_plain_mint_records_a_broken_exchange_as_a_failure() {
        let mint = PlainMint::start();
        for request in [
            b"POST /mint HTTP/1.1\r\nContent-Length: 10\r\n\r\nshort".as_slice(),
            b"garbage\r\n\r\n".as_slice(),
        ] {
            let mut client = std::net::TcpStream::connect(mint.address).unwrap();
            client
                .set_read_timeout(Some(MINT_EXCHANGE_DEADLINE))
                .unwrap();
            client.write_all(request).unwrap();
            client.shutdown(std::net::Shutdown::Write).unwrap();
            let mut answer = Vec::new();
            client.read_to_end(&mut answer).unwrap();
            assert!(answer.is_empty(), "a broken request was answered");
        }
        let failures = mint.failures();
        assert_eq!(failures.len(), 2, "{failures:?}");
        assert!(failures[0].contains("5 of 10 body bytes"), "{failures:?}");
        assert!(
            failures[1].contains("malformed request line"),
            "{failures:?}"
        );
        assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| mint.served())).is_err());
    }

    /// With nothing asked, dropping it stops its thread.
    #[test]
    fn the_plain_mint_stops_when_dropped_without_a_request() {
        let mint = PlainMint::start();
        assert_eq!(mint.served(), 0);
        let address = mint.address;
        drop(mint);
        assert!(
            std::net::TcpStream::connect_timeout(&address, std::time::Duration::from_secs(1))
                .is_err()
        );
    }

    #[cfg(unix)]
    pub(crate) fn write_secret(home: &std::path::Path) {
        use std::os::unix::fs::PermissionsExt;
        let runtime = home.join("runtime");
        std::fs::create_dir_all(&runtime).unwrap();
        std::fs::set_permissions(&runtime, std::fs::Permissions::from_mode(0o700)).unwrap();
        let secret = home.join(LEGACY_SECRET);
        std::fs::write(&secret, "s".repeat(43)).unwrap();
        std::fs::set_permissions(&secret, std::fs::Permissions::from_mode(0o600)).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn an_identified_home_gets_its_link_only_from_the_pinned_listener() {
        let home = station_home();
        let mut station = Station::start(home.path());
        // The per-boot secret is present and a plain mint answers, so a
        // fallback would succeed and be counted.
        write_secret(home.path());
        let mint = PlainMint::start();
        let target = Target {
            origin: mint.origin.clone(),
            home: home.path().to_owned(),
        };

        let token = browser_token(&target).unwrap();
        assert_eq!(redeem_browser_link(&station, &token), 200);
        let devices = station.command("devices");
        assert_eq!(devices["issued"].as_array().unwrap().len(), 0);

        // A pinned refusal is the answer; nothing is asked over plain HTTP.
        station.command("preview-off");
        let refused = browser_token(&target).unwrap_err();
        assert!(refused.contains("(unreachable)"), "{refused}");
        assert_eq!(mint.served(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn a_home_without_a_host_identity_keeps_the_per_boot_secret_mint() {
        let home = station_home();
        write_secret(home.path());
        let mint = PlainMint::start();
        let token = browser_token(&Target {
            origin: mint.origin.clone(),
            home: home.path().to_owned(),
        })
        .unwrap();
        assert_eq!(token.as_str(), "t".repeat(43));
        assert_eq!(mint.served(), 1);
    }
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
