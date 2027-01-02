//! Decisions the Station app takes for the person over the pinned listener
//! (#6019, `docs/design/local-host-trust.md`).
//!
//! A `desktop-host` credential decides nothing on its own: the host admits a
//! pairing request, approval, device change or the cutover only when the
//! request also carries a proof by the device key the app enrolled with, over
//! that exact request and a fresh single-use nonce
//! (`packages/shared/src/host-device-proof.ts`).
//!
//! This module is the only place the app signs such a request for the
//! renderer, and it signs only a closed set of shapes:
//!
//! - reads the inbox, Devices and Settings pages make (`GET` with no query), signed
//!   without asking, since they change nothing;
//! - decisions: approve or deny a pending request, revoke, rename or change
//!   the access of a device, and the cutover. Each body is rebuilt here from
//!   the fields of its shape, never forwarded from the renderer, and each
//!   needs a native confirmation that names what it changes as the Station
//!   itself reports it, read over the same pinned connection. The renderer
//!   supplies no name, no origin and no extra field.
//!
//! A request to one of these routes in any other shape is refused, never
//! sent. Decisions are taken only for the main window's renderer, one at a
//! time. The credential and its binding are the saved profile's, checked
//! again here: the bearer's custody record names this device, its pin and
//! its home.

use crate::native_device_custody::{self, NativeDeviceCustodyOwner};
use crate::pinned_native_consumer::ConsumerTarget;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

const MAX_ID_BYTES: usize = 128;
const MAX_NAME_CHARS: usize = 64;
const MAX_SCOPE_TOKENS: usize = 32;
const MAX_RESPONSE_BYTES: u64 = 1024 * 1024;

/// What the renderer may ask for over the pinned listener with a proof.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum PinnedCall {
    Read(Read),
    Decision(Decision),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Read {
    Attention,
    Devices,
    Requests,
    AllowedAddresses,
    EndpointSuggestions,
    Cutover,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum Decision {
    /// Approve with the six-digit number the person typed from the device.
    Approve {
        request_id: String,
        match_number: String,
        scope: Option<String>,
        bind_verified_identity: Option<bool>,
        share_machine_load: bool,
    },
    Deny {
        request_id: String,
    },
    Revoke {
        device_id: String,
    },
    Rename {
        device_id: String,
        name: String,
    },
    ChangeAccess {
        device_id: String,
        scope: Vec<String>,
        expected_scope: Option<String>,
    },
    /// Retire the per-boot secret and every credential it minted.
    Cutover,
}

/// Why a call was not made. Each is a state the caller can show.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Refusal {
    /// A pinned decision route in a shape outside the closed set.
    Shape,
    /// Not the main window's own renderer.
    Caller,
    /// The saved profile's credential, custody record or key is unusable.
    Unbound,
    /// The pinned listener could not be reached safely.
    Unreachable,
    /// The request or device is gone, or the host would not describe it.
    Gone,
    /// The person did not confirm.
    Declined,
    /// Another decision is waiting for the person.
    Busy,
    /// The host says this app may not make the change.
    NotPermitted,
    /// The renderer stopped waiting, or the saved profile changed, before
    /// anything was sent.
    Abandoned,
    /// A decision was sent and its answer did not arrive: it may or may
    /// not have been made.
    Uncertain,
    /// The Station predates this route: updating it is the remedy.
    Unsupported,
}

impl Refusal {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Shape => "pinned_decision_shape",
            Self::Caller => "pinned_decision_caller",
            Self::Unbound => "request_binding_stale",
            Self::Unreachable => "transport_unreachable",
            Self::Gone => "pinned_decision_gone",
            Self::Declined => "pinned_decision_declined",
            Self::Busy => "pinned_decision_busy",
            Self::NotPermitted => "approval_requires_operator",
            Self::Abandoned => "pinned_decision_abandoned",
            Self::Uncertain => "pinned_decision_uncertain",
            Self::Unsupported => "pinned_decision_unsupported",
        }
    }
}

/// What the listener answered, passed back to the renderer unchanged.
#[derive(Debug)]
pub(crate) struct Answer {
    pub(crate) status: u16,
    pub(crate) content_type: Option<String>,
    pub(crate) body: Vec<u8>,
}

fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.len() <= MAX_ID_BYTES && !value.chars().any(char::is_control)
}

/// The closed pairing scope vocabulary, `PAIRING_SCOPES` in
/// `packages/contracts/src/environment-security.ts`.
const KNOWN_SCOPES: &[&str] = &[
    "orchestration:read",
    "orchestration:operate",
    "terminal:operate",
    "terminal:observe",
    "access:manage",
    "access:devices",
    "inference:invoke",
    "access:approve",
    "relay:manage",
    "consent:decide",
    "home:transfer",
    "home:control",
    "telemetry:manage",
    "engine:login",
    "coding:exec",
    "approval:full-access",
];

fn valid_scope_token(token: &str) -> bool {
    KNOWN_SCOPES.contains(&token)
}

/// A scope string as `parsePairingScope` accepts it: known tokens, each
/// once, separated by single spaces.
fn scope_tokens(value: &str) -> Option<Vec<&str>> {
    if value.is_empty() || value.len() > 256 {
        return None;
    }
    let tokens: Vec<&str> = value.split(' ').collect();
    let unique: std::collections::HashSet<&&str> = tokens.iter().collect();
    (unique.len() == tokens.len() && tokens.iter().all(|token| valid_scope_token(token)))
        .then_some(tokens)
}

fn valid_scope_list(value: &str) -> bool {
    scope_tokens(value).is_some()
}

/// Characters that reorder, hide or join the text around them. A name
/// carrying one could read as another device's in the dialog.
fn deceptive(character: char) -> bool {
    character.is_control()
        || matches!(
            character,
            '\u{061C}'
                | '\u{115F}'
                | '\u{1160}'
                | '\u{180E}'
                | '\u{200B}'..='\u{200F}'
                | '\u{2028}'..='\u{202E}'
                | '\u{2060}'..='\u{206F}'
                | '\u{3164}'
                | '\u{FE00}'..='\u{FE0F}'
                | '\u{FEFF}'
                | '\u{FFA0}'
                | '\u{FFF9}'..='\u{FFFB}'
                | '\u{E0000}'..='\u{E007F}'
        )
}

/// The JSON object in `body` with exactly the keys in `required` plus any of
/// `optional`, or `None`.
fn object_with<'a>(
    body: Option<&'a [u8]>,
    required: &[&str],
    optional: &[&str],
) -> Option<serde_json::Map<String, serde_json::Value>> {
    let value: serde_json::Value = serde_json::from_slice(body?).ok()?;
    let object = value.as_object()?.clone();
    let known = |key: &str| required.contains(&key) || optional.contains(&key);
    (required.iter().all(|key| object.contains_key(*key)) && object.keys().all(|key| known(key)))
        .then_some(object)
}

fn empty_body(body: Option<&[u8]>) -> bool {
    match body {
        None => true,
        Some(bytes) => {
            bytes.iter().all(u8::is_ascii_whitespace)
                || serde_json::from_slice::<serde_json::Value>(bytes)
                    .ok()
                    .and_then(|value| value.as_object().map(serde_json::Map::is_empty))
                    .unwrap_or(false)
        }
    }
}

/// The closed shape of a renderer request, if it is one of the routes this
/// module owns. `None`: not one of them, so the broker sends it as before.
/// `Some(Err)`: one of them in any other shape, refused and never sent.
pub(crate) fn classify(
    method: &str,
    url: &url::Url,
    body: Option<&[u8]>,
) -> Option<Result<PinnedCall, Refusal>> {
    // The inbox also carries pending device requests. Its other reads and
    // mutations stay on the ordinary broker and never receive a proof.
    if method == "GET"
        && url.path() == "/api/attention"
        && url.query().is_none()
        && body.is_none_or(|bytes| bytes.is_empty())
    {
        return Some(Ok(PinnedCall::Read(Read::Attention)));
    }
    let segments: Vec<String> = url
        .path_segments()?
        .map(crate::percent_decode_path_lossy)
        .collect();
    let segments: Vec<&str> = segments.iter().map(String::as_str).collect();
    let owned = matches!(
        segments.as_slice(),
        ["api", "pairing", "devices", ..]
            | ["api", "pairing", "requests", ..]
            | ["api", "pairing", "allowed-addresses"]
            | ["api", "pairing", "endpoint-suggestions"]
            | ["api", "pairing", "local-host", "cutover"]
    );
    if !owned {
        return None;
    }
    let refuse = || Some(Err(Refusal::Shape));
    if url.query().is_some() {
        return refuse();
    }
    let read = |read: Read| {
        if method == "GET" && body.is_none_or(|bytes| bytes.is_empty()) {
            Some(Ok(PinnedCall::Read(read)))
        } else {
            refuse()
        }
    };
    let decision = |decision: Decision| Some(Ok(PinnedCall::Decision(decision)));
    match (method, segments.as_slice()) {
        (_, ["api", "pairing", "devices"]) => read(Read::Devices),
        (_, ["api", "pairing", "requests"]) => read(Read::Requests),
        (_, ["api", "pairing", "allowed-addresses"]) => read(Read::AllowedAddresses),
        (_, ["api", "pairing", "endpoint-suggestions"]) => read(Read::EndpointSuggestions),
        ("GET", ["api", "pairing", "local-host", "cutover"]) => read(Read::Cutover),
        ("POST", ["api", "pairing", "local-host", "cutover"]) if empty_body(body) => {
            decision(Decision::Cutover)
        }
        ("DELETE", ["api", "pairing", "requests", id]) if valid_id(id) && empty_body(body) => {
            decision(Decision::Deny {
                request_id: (*id).to_owned(),
            })
        }
        ("POST", ["api", "pairing", "requests", id, "confirm"]) if valid_id(id) => {
            let Some(object) = object_with(
                body,
                &["matchNumber"],
                &["scope", "bindVerifiedIdentity", "shareMachineLoad"],
            ) else {
                return refuse();
            };
            let match_number = object["matchNumber"].as_str().filter(|number| {
                number.len() == 6 && number.bytes().all(|byte| byte.is_ascii_digit())
            });
            let scope = match object.get("scope") {
                None | Some(serde_json::Value::Null) => Some(None),
                Some(serde_json::Value::String(scope)) if valid_scope_list(scope) => {
                    Some(Some(scope.clone()))
                }
                Some(_) => None,
            };
            let bind_verified_identity = match object.get("bindVerifiedIdentity") {
                None => None,
                Some(serde_json::Value::Bool(answer)) => Some(*answer),
                _ => return refuse(),
            };
            let share_machine_load = match object.get("shareMachineLoad") {
                None => false,
                Some(serde_json::Value::Bool(true))
                    if bind_verified_identity.is_none() && !object.contains_key("scope") =>
                {
                    true
                }
                _ => return refuse(),
            };
            match (match_number, scope) {
                (Some(match_number), Some(scope)) => decision(Decision::Approve {
                    request_id: (*id).to_owned(),
                    match_number: match_number.to_owned(),
                    bind_verified_identity,
                    share_machine_load,
                    scope,
                }),
                _ => refuse(),
            }
        }
        ("DELETE", ["api", "pairing", "devices", id]) if valid_id(id) && empty_body(body) => {
            decision(Decision::Revoke {
                device_id: (*id).to_owned(),
            })
        }
        ("POST", ["api", "pairing", "devices", id, "name"]) if valid_id(id) => {
            let name = object_with(body, &["name"], &[]).and_then(|object| {
                object["name"]
                    .as_str()
                    .map(str::trim)
                    .filter(|name| {
                        !name.is_empty()
                            && name.chars().count() <= MAX_NAME_CHARS
                            && !name.chars().any(deceptive)
                    })
                    .map(str::to_owned)
            });
            match name {
                Some(name) => decision(Decision::Rename {
                    device_id: (*id).to_owned(),
                    name,
                }),
                None => refuse(),
            }
        }
        ("POST", ["api", "pairing", "devices", id, "scope"]) if valid_id(id) => {
            let Some(object) = object_with(body, &["scope"], &["expectedScope"]) else {
                return refuse();
            };
            let scope: Option<Vec<String>> = object["scope"].as_array().and_then(|tokens| {
                (tokens.len() <= MAX_SCOPE_TOKENS)
                    .then(|| {
                        tokens
                            .iter()
                            .map(|token| {
                                token
                                    .as_str()
                                    .filter(|token| valid_scope_token(token))
                                    .map(str::to_owned)
                            })
                            .collect()
                    })
                    .flatten()
            });
            let expected_scope = match object.get("expectedScope") {
                None | Some(serde_json::Value::Null) => Some(None),
                Some(serde_json::Value::String(scope)) if valid_scope_list(scope) => {
                    Some(Some(scope.clone()))
                }
                Some(_) => None,
            };
            match (scope, expected_scope) {
                (Some(scope), Some(expected_scope)) if !scope.is_empty() => {
                    decision(Decision::ChangeAccess {
                        device_id: (*id).to_owned(),
                        scope,
                        expected_scope,
                    })
                }
                _ => refuse(),
            }
        }
        _ => refuse(),
    }
}

/// `segments` as one absolute path, each segment encoded on its own.
fn path_of(segments: &[&str]) -> String {
    let mut url = url::Url::parse("http://station.invalid/").expect("a constant base parses");
    url.path_segments_mut()
        .expect("an http URL has path segments")
        .clear()
        .extend(segments);
    url.path().to_owned()
}

/// The method, path and exact body the host receives for `call`.
pub(crate) fn request_for(call: &PinnedCall) -> (&'static str, String, Option<Vec<u8>>) {
    let json = |value: serde_json::Value| Some(value.to_string().into_bytes());
    match call {
        PinnedCall::Read(read) => (
            "GET",
            match read {
                Read::Attention => path_of(&["api", "attention"]),
                Read::Devices => path_of(&["api", "pairing", "devices"]),
                Read::Requests => path_of(&["api", "pairing", "requests"]),
                Read::AllowedAddresses => path_of(&["api", "pairing", "allowed-addresses"]),
                Read::EndpointSuggestions => path_of(&["api", "pairing", "endpoint-suggestions"]),
                Read::Cutover => path_of(&["api", "pairing", "local-host", "cutover"]),
            },
            None,
        ),
        PinnedCall::Decision(decision) => match decision {
            Decision::Approve {
                request_id,
                match_number,
                bind_verified_identity,
                share_machine_load,
                scope,
            } => {
                let mut body = serde_json::json!({ "matchNumber": match_number });
                if let Some(answer) = bind_verified_identity {
                    body["bindVerifiedIdentity"] = (*answer).into();
                }
                if *share_machine_load {
                    body["shareMachineLoad"] = true.into();
                }
                if let Some(scope) = scope {
                    body["scope"] = scope.clone().into();
                }
                (
                    "POST",
                    path_of(&["api", "pairing", "requests", request_id, "confirm"]),
                    json(body),
                )
            }
            Decision::Deny { request_id } => (
                "DELETE",
                path_of(&["api", "pairing", "requests", request_id]),
                None,
            ),
            Decision::Revoke { device_id } => (
                "DELETE",
                path_of(&["api", "pairing", "devices", device_id]),
                None,
            ),
            Decision::Rename { device_id, name } => (
                "POST",
                path_of(&["api", "pairing", "devices", device_id, "name"]),
                json(serde_json::json!({ "name": name })),
            ),
            Decision::ChangeAccess {
                device_id,
                scope,
                expected_scope,
            } => {
                let mut body = serde_json::json!({ "scope": scope });
                if let Some(expected) = expected_scope {
                    body["expectedScope"] = expected.clone().into();
                }
                (
                    "POST",
                    path_of(&["api", "pairing", "devices", device_id, "scope"]),
                    json(body),
                )
            }
            Decision::Cutover => (
                "POST",
                path_of(&["api", "pairing", "local-host", "cutover"]),
                None,
            ),
        },
    }
}

/// Who signs: the enrolled device and its key.
pub(crate) struct Signer<'a> {
    pub(crate) pin: &'a str,
    pub(crate) device_id: &'a str,
    pub(crate) sign: &'a dyn Fn(&[u8]) -> Option<Vec<u8>>,
}

/// One request to the pinned listener with a device proof: a fresh nonce
/// for this request alone, then the request signed over its exact method,
/// path and body. A proof is never reused; a retry starts from a new nonce.
pub(crate) fn signed_exchange(
    target: &ConsumerTarget,
    credential: &str,
    signer: &Signer<'_>,
    method: &str,
    path: &str,
    body: Option<&[u8]>,
) -> Result<Answer, Refusal> {
    use crate::pinned_host::{device_proof_header, device_proof_message, DeviceProofRequest};
    if !target.is_pinned() {
        return Err(Refusal::Unbound);
    }
    if body.is_some_and(|body| body.len() > crate::pinned_host::DEVICE_PROOF_MAX_BODY_BYTES) {
        return Err(Refusal::Shape);
    }
    let agent = target.agent(
        ureq::Agent::config_builder()
            .max_redirects(0)
            .timeout_global(Some(Duration::from_secs(15)))
            .http_status_as_error(false),
    );
    let send = |method: &str, url: &url::Url, proof: Option<&str>, body: Option<&[u8]>| {
        let mut builder = ureq::http::Request::builder()
            .method(method)
            .uri(url.as_str())
            .header("authorization", format!("Bearer {credential}"))
            .header("accept", "application/json");
        if let Some(proof) = proof {
            builder = builder.header(crate::pinned_host::DEVICE_PROOF_HEADER, proof);
        }
        if body.is_some() {
            builder = builder.header("content-type", "application/json");
        }
        let request = builder
            .body(body.unwrap_or_default().to_vec())
            .map_err(|_| Refusal::Shape)?;
        let mut response = agent.run(request).map_err(|_| Refusal::Unreachable)?;
        let status = response.status().as_u16();
        let content_type = response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        let body = response
            .body_mut()
            .with_config()
            .limit(if url.path() == "/api/attention" {
                crate::NATIVE_HTTP_BODY_LIMIT as u64
            } else {
                MAX_RESPONSE_BYTES
            })
            .read_to_vec()
            .map_err(|_| Refusal::Unreachable)?;
        Ok(Answer {
            status,
            content_type,
            body,
        })
    };
    let nonce_url = target
        .url(crate::pinned_host::DEVICE_PROOF_NONCE_PATH)
        .ok_or(Refusal::Unbound)?;
    let issued = send("POST", &nonce_url, None, None)?;
    if issued.status != 200 {
        return Err(nonce_refusal(issued.status, &issued.body));
    }
    let issued: serde_json::Value =
        serde_json::from_slice(&issued.body).map_err(|_| Refusal::Unbound)?;
    let nonce = issued
        .get("nonce")
        .and_then(|value| value.as_str())
        .ok_or(Refusal::Unbound)?;
    let url = target.url(path).ok_or(Refusal::Shape)?;
    let sent_target = match url.query() {
        Some(query) => format!("{}?{query}", url.path()),
        None => url.path().to_owned(),
    };
    let message = device_proof_message(&DeviceProofRequest {
        pin: signer.pin,
        device_id: signer.device_id,
        method,
        target: &sent_target,
        nonce,
        body: body.unwrap_or_default(),
    });
    let proof = (signer.sign)(&message)
        .and_then(|signature| device_proof_header(nonce, &signature))
        .ok_or(Refusal::Unbound)?;
    send(method, &url, Some(&proof), body).map_err(|refusal| after_sending(method, refusal))
}

/// Once a write's bytes may have left, a lost answer is not a refusal: the
/// change may or may not have been made.
fn after_sending(method: &str, refusal: Refusal) -> Refusal {
    if refusal == Refusal::Unreachable && method != "GET" {
        Refusal::Uncertain
    } else {
        refusal
    }
}

/// What the person is asked before a decision is sent.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Confirmation {
    pub(crate) title: String,
    pub(crate) message: String,
    pub(crate) confirm_label: &'static str,
    /// For the cutover route: which change the person was asked about. It is
    /// checked again before the request is sent.
    pub(crate) cutover: Option<CutoverIntent>,
}

/// What the host reports about the cutover:
/// `{ cutOver: boolean, cutoverAt: number | null }`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum CutoverState {
    /// `{ cutOver: false, cutoverAt: null }`: the old sign-in still works.
    Active,
    /// `{ cutOver: true, cutoverAt: <time> }`: retired at that time.
    Retired(u64),
    /// `{ cutOver: true, cutoverAt: null }`: retired, but the host cannot
    /// read its record, so it refuses every browser sign-in until the
    /// record is repaired by taking the cutover again.
    Damaged,
}

/// What a POST to the cutover route would do, decided by the state the
/// person was shown.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum CutoverIntent {
    Retire,
    Repair,
}

/// The latest time a JavaScript `Date` holds, in milliseconds.
const MAX_CALENDAR_MS: u64 = 8_640_000_000_000_000;

/// A name as the host reported it, quoted, with anything that could break
/// the dialog's layout removed.
fn shown(name: &str) -> Option<String> {
    let clean: String = name
        .chars()
        .filter(|character| !deceptive(*character))
        .take(MAX_NAME_CHARS)
        .collect();
    let clean = clean.trim();
    (!clean.is_empty()).then(|| format!("“{clean}”"))
}

/// What a scope grants, one known token after another, never blank.
fn shown_access(scope: &str) -> Option<String> {
    scope_tokens(scope).map(|tokens| tokens.join(", "))
}

fn signed_json(
    target: &ConsumerTarget,
    credential: &str,
    signer: &Signer<'_>,
    read: Read,
) -> Result<serde_json::Value, Refusal> {
    let (method, path, _) = request_for(&PinnedCall::Read(read));
    let answer = signed_exchange(target, credential, signer, method, &path, None)?;
    match answer.status {
        200 => serde_json::from_slice(&answer.body).map_err(|_| Refusal::Gone),
        // Each read here exists on every Station with this route family's
        // replacement; one that answers 404 predates it.
        404 => Err(Refusal::Unsupported),
        _ => Err(Refusal::Gone),
    }
}

/// The host's cutover state, exactly as its contract allows: a boolean
/// `cutOver` and a `cutoverAt` that is `null` or a positive whole number of
/// milliseconds a calendar holds. A missing or malformed field, or a time
/// without `cutOver: true`, is never read as anything.
fn cutover_state(state: &serde_json::Value) -> Result<CutoverState, Refusal> {
    use serde_json::Value;
    match (state.get("cutOver"), state.get("cutoverAt")) {
        (Some(Value::Bool(false)), Some(Value::Null)) => Ok(CutoverState::Active),
        (Some(Value::Bool(true)), Some(Value::Null)) => Ok(CutoverState::Damaged),
        (Some(Value::Bool(true)), Some(at)) => at
            .as_u64()
            .filter(|at| (1..=MAX_CALENDAR_MS).contains(at))
            .map(CutoverState::Retired)
            .ok_or(Refusal::Shape),
        _ => Err(Refusal::Shape),
    }
}

/// What the cutover route would do now: retire an active sign-in, or repair
/// a damaged record. One already retired with a readable time has nothing
/// left to do.
fn cutover_intent(
    target: &ConsumerTarget,
    credential: &str,
    signer: &Signer<'_>,
) -> Result<CutoverIntent, Refusal> {
    match cutover_state(&signed_json(target, credential, signer, Read::Cutover)?)? {
        CutoverState::Active => Ok(CutoverIntent::Retire),
        CutoverState::Damaged => Ok(CutoverIntent::Repair),
        CutoverState::Retired(_) => Err(Refusal::Gone),
    }
}

/// Why the nonce route refused. A 404 from the preview gate means the
/// private connection is off; any other 404 is a Station from before
/// device proofs, which an update fixes. Neither is tried another way.
fn nonce_refusal(status: u16, body: &[u8]) -> Refusal {
    if status != 404 {
        return Refusal::Unbound;
    }
    let preview_off = serde_json::from_slice::<serde_json::Value>(body)
        .ok()
        .is_some_and(|body| body["code"] == "feature_preview_disabled");
    if preview_off {
        Refusal::Unreachable
    } else {
        Refusal::Unsupported
    }
}

/// Only describe an answer the host currently offers. A login must fit
/// verbatim in the dialog, since clipping it could name somebody else.
fn approval_owner(
    request: &serde_json::Value,
    bind: Option<bool>,
    share: bool,
) -> Result<String, Refusal> {
    if request["numberEntry"] != "here" {
        return Err(Refusal::Gone);
    }
    if request["kind"] == "delegation" {
        return match (bind, share) {
            (None, false) => Ok(String::new()),
            (None, true) if request["offersLoadSharing"] == true => {
                Ok("\nThis Station can also see how busy your computer is.".into())
            }
            _ => Err(Refusal::Gone),
        };
    }
    if share {
        return Err(Refusal::Gone);
    }
    let owner = request["deviceOwner"].as_str();
    let login = request["requester"]["login"].as_str();
    if owner == Some("operator") && bind.is_none() && login.is_none() {
        return Ok("\nThis is your device.".into());
    }
    let login = login
        .filter(|value| {
            !value.is_empty()
                && value.trim() == *value
                && value.len() <= 254
                && !value.chars().any(deceptive)
        })
        .ok_or(Refusal::Gone)?;
    match (owner, bind) {
        (Some("person" | "ask"), Some(true)) => {
            let warning = if request["ownerHostLogin"] == true {
                " This computer uses that sign-in. Your own phones using it will stop working until you change this answer here."
            } else {
                ""
            };
            Ok(format!(
                "\nThis device belongs to someone else signed in as “{login}”.{warning}"
            ))
        }
        (Some("ask"), Some(false)) | (Some("operator"), None) => Ok(format!(
            "\nThis is your device. Station will treat “{login}” as your sign-in."
        )),
        _ => Err(Refusal::Gone),
    }
}

/// The confirmation for `decision`, built from what the host reports now
/// over the pinned connection. A request or device the host does not list
/// cannot be decided on.
pub(crate) fn confirmation_for(
    target: &ConsumerTarget,
    credential: &str,
    signer: &Signer<'_>,
    station: &str,
    decision: &Decision,
) -> Result<Confirmation, Refusal> {
    let pending = |request_id: &str| -> Result<serde_json::Value, Refusal> {
        signed_json(target, credential, signer, Read::Requests)?
            .get("requests")
            .and_then(|requests| requests.as_array())
            .and_then(|requests| {
                requests
                    .iter()
                    .find(|request| {
                        request["requestId"] == request_id && request["status"] == "pending"
                    })
                    .cloned()
            })
            .ok_or(Refusal::Gone)
    };
    let device = |device_id: &str| -> Result<serde_json::Value, Refusal> {
        signed_json(target, credential, signer, Read::Devices)?
            .get("devices")
            .and_then(|devices| devices.as_array())
            .and_then(|devices| {
                devices
                    .iter()
                    .find(|device| device["id"] == device_id)
                    .cloned()
            })
            .ok_or(Refusal::Gone)
    };
    let name_of = |value: &serde_json::Value, key: &str| -> Result<String, Refusal> {
        value[key].as_str().and_then(shown).ok_or(Refusal::Gone)
    };
    Ok(match decision {
        Decision::Approve {
            request_id,
            match_number,
            bind_verified_identity,
            share_machine_load,
            scope,
        } => {
            let request = pending(request_id)?;
            let owner = approval_owner(&request, *bind_verified_identity, *share_machine_load)?;
            let name = name_of(&request, "deviceName")?;
            // The access granted is the person's narrower choice or what the
            // device asked for, as the host has it; never blank.
            let access = scope
                .as_deref()
                .or_else(|| request["scope"].as_str())
                .and_then(shown_access)
                .ok_or(Refusal::Gone)?;
            Confirmation {
                title: "Approve device access".into(),
                message: format!(
                    "Allow {name} to connect to this Station?\n\nStation: {station}\nNumber you entered: {match_number}\nAccess: {access}{owner}\n\nApprove only if {name} shows this number now."
                ),
                confirm_label: "Approve",
                cutover: None,
            }
        }
        Decision::Deny { request_id } => {
            let name = name_of(&pending(request_id)?, "deviceName")?;
            Confirmation {
                title: "Deny device access".into(),
                message: format!(
                    "Deny {name}’s request to connect to this Station?\n\nStation: {station}"
                ),
                confirm_label: "Deny",
                cutover: None,
            }
        }
        Decision::Revoke { device_id } => {
            let name = name_of(&device(device_id)?, "name")?;
            Confirmation {
                title: "Remove device access".into(),
                message: format!(
                    "Remove {name}’s access to this Station? It loses access immediately and can connect again later.\n\nStation: {station}"
                ),
                confirm_label: "Remove",
                cutover: None,
            }
        }
        Decision::Rename { device_id, name } => {
            let record = device(device_id)?;
            // The host says per device whether this credential may rename
            // it; nothing is asked of the person for a change it would refuse.
            if record["viewerCanRename"] != true {
                return Err(Refusal::NotPermitted);
            }
            let current = name_of(&record, "name")?;
            Confirmation {
                title: "Rename device".into(),
                message: format!(
                    "Rename {current} to {}?\n\nStation: {station}",
                    shown(name).ok_or(Refusal::Shape)?
                ),
                confirm_label: "Rename",
                cutover: None,
            }
        }
        Decision::ChangeAccess {
            device_id, scope, ..
        } => {
            let name = name_of(&device(device_id)?, "name")?;
            Confirmation {
                title: "Change device access".into(),
                message: format!(
                    "Change {name}’s access to this Station?\n\nStation: {station}\nNew access: {}",
                    scope.join(", ")
                ),
                confirm_label: "Change access",
                cutover: None,
            }
        }
        Decision::Cutover => {
            // Asked only of a Station that has the cutover route: an older
            // one answers its read 404, before the person is asked anything.
            match cutover_intent(target, credential, signer)? {
                CutoverIntent::Retire => Confirmation {
                    title: "Retire the old local sign-in".into(),
                    message: format!(
                        "Retire the old local sign-in for this Station? This cannot be undone.\n\nStation: {station}\n\n• Station apps and CLIs that signed in the old way stop working. Older CLIs report only “authentication_required”. To fix it, update Station there, then connect again.\n• Browser tabs signed in before now must sign in again.\n• Connection requests waiting now are denied.\n• Turning the private connection off later does not bring the old sign-in back."
                    ),
                    confirm_label: "Retire old sign-in",
                    cutover: Some(CutoverIntent::Retire),
                },
                CutoverIntent::Repair => Confirmation {
                    title: "Repair the retired sign-in record".into(),
                    message: format!(
                        "Repair this Station’s record of retiring the old local sign-in?\n\nStation: {station}\n\nThe old sign-in is already retired, but Station cannot read when, so it refuses every browser sign-in.\n\n• The old sign-in and every credential it issued stay retired.\n• Browser tabs can sign in again, starting now.\n• Browser tabs signed in before now must sign in again."
                    ),
                    confirm_label: "Repair record",
                    cutover: Some(CutoverIntent::Repair),
                },
            }
        }
    })
}

/// Takes `call`: a read is sent; a decision is described from the host,
/// confirmed by the person and only then sent.
pub(crate) fn run(
    target: &ConsumerTarget,
    credential: &str,
    signer: &Signer<'_>,
    station: &str,
    call: &PinnedCall,
    confirm: &dyn Fn(&Confirmation) -> bool,
    still_current: &dyn Fn() -> Result<(), Refusal>,
) -> Result<Answer, Refusal> {
    let (method, path, body) = request_for(call);
    if let PinnedCall::Decision(decision) = call {
        let confirmation = confirmation_for(target, credential, signer, station, decision)?;
        if !confirm(&confirmation) {
            return Err(Refusal::Declined);
        }
        // The person may have taken a while. Nothing is signed for a page
        // that stopped waiting, or for a saved profile that was removed or
        // switched meanwhile: the credential read before the dialog is no
        // longer the one the person is using.
        still_current()?;
        // The same POST retires or repairs; send it only if it would still do
        // what the person was asked about.
        if let Some(intent) = confirmation.cutover {
            if cutover_intent(target, credential, signer)? != intent {
                return Err(Refusal::Gone);
            }
        }
    }
    signed_exchange(target, credential, signer, method, &path, body.as_deref())
}

/// Whether the caller is the main window's own renderer: its label is
/// `main` and it shows the app's bundled UI, not a page it navigated to.
pub(crate) fn main_renderer(label: &str, url: &url::Url, dev_build: bool) -> bool {
    let bundled = match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => {
            url.host_str() == Some("tauri.localhost")
                || (dev_build && matches!(url.host_str(), Some("localhost" | "127.0.0.1")))
        }
        _ => false,
    };
    label == "main" && bundled
}

static DECISION_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

/// Held while one decision waits for the person.
struct DecisionLease;

impl DecisionLease {
    /// `None` while another decision waits. Builds the guard only when it
    /// took the flag, so a refused attempt never releases its holder's.
    fn acquire() -> Option<Self> {
        if DECISION_IN_FLIGHT.swap(true, Ordering::SeqCst) {
            None
        } else {
            Some(Self)
        }
    }
}

impl Drop for DecisionLease {
    fn drop(&mut self) {
        DECISION_IN_FLIGHT.store(false, Ordering::SeqCst);
    }
}

/// Runs `f` with the enrolled device's signer for `binding`'s home.
pub(crate) fn with_enrolled_signer<T>(
    app: &tauri::AppHandle,
    binding: &native_device_custody::HostBinding,
    device_id: &str,
    f: impl FnOnce(&Signer<'_>) -> T,
) -> Result<T, Refusal> {
    use tauri::Manager;
    let identifier = app.config().identifier.clone();
    let channel = crate::native_app_channel(&identifier, cfg!(debug_assertions));
    let config_dir = app.path().app_config_dir().map_err(|_| Refusal::Unbound)?;
    let installation_id =
        crate::desktop_installation::read_or_create(&config_dir).map_err(|_| Refusal::Unbound)?;
    let key_owner = crate::pinned_local_service::EnrollmentKeyOwner::new(
        &identifier,
        channel,
        &installation_id,
        &binding.home,
    )
    .map_err(|_| Refusal::Unbound)?;
    let vault = crate::pinned_local_service::enrollment_key_vault();
    let sign = |message: &[u8]| vault.sign_es256_p1363(&key_owner, message).ok();
    Ok(f(&Signer {
        pin: &binding.pin,
        device_id,
        sign: &sign,
    }))
}

/// A decision only from the main window's bundled renderer; a read from
/// any of the app's renderers.
fn admit_caller(call: &PinnedCall, caller: Option<(&str, &url::Url)>) -> Result<(), Refusal> {
    let decision = matches!(call, PinnedCall::Decision(_));
    if decision
        && !caller.is_some_and(|(label, url)| main_renderer(label, url, cfg!(debug_assertions)))
    {
        return Err(Refusal::Caller);
    }
    Ok(())
}

/// The renderer's call for the saved profile `reference`, whose credential
/// is `credential`: from the main window only for a decision, over the
/// listener the custody record's binding names, signed by the enrolled key,
/// with a decision confirmed in a native dialog.
pub(crate) fn handle(
    app: &tauri::AppHandle,
    caller: Option<(&str, &url::Url)>,
    reference: &crate::NativeCredentialReference,
    credential: &str,
    call: &PinnedCall,
    still_current: &dyn Fn() -> Result<(), Refusal>,
) -> Result<Answer, Refusal> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    admit_caller(call, caller)?;
    let decision = matches!(call, PinnedCall::Decision(_));
    let owner = NativeDeviceCustodyOwner::for_app(app).map_err(|_| Refusal::Unbound)?;
    let (binding, device_id) = native_device_custody::host_device_for(
        &owner,
        reference,
        credential,
        &native_device_custody::DesktopCustodyMetadataStore,
    )
    .map_err(|_| Refusal::Unbound)?;
    let host =
        crate::pinned_local_service::pinned_host_for(&binding).map_err(|_| Refusal::Unreachable)?;
    let station = binding.home.display().to_string();
    let target = ConsumerTarget::pinned(host);
    let _lease = if decision {
        Some(DecisionLease::acquire().ok_or(Refusal::Busy)?)
    } else {
        None
    };
    let confirm = |confirmation: &Confirmation| {
        // A native dialog: chrome the renderer cannot draw over or script.
        // Dismissing it is a refusal.
        app.dialog()
            .message(confirmation.message.clone())
            .title(confirmation.title.clone())
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                confirmation.confirm_label.to_owned(),
                "Cancel".to_owned(),
            ))
            .blocking_show()
    };
    with_enrolled_signer(app, &binding, &device_id, |signer| {
        run(
            &target,
            credential,
            signer,
            &station,
            call,
            &confirm,
            still_current,
        )
    })?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pinned_host::tests::{enroll_app, station_home, DeviceKey, Station};

    fn url(path: &str) -> url::Url {
        url::Url::parse(&format!("https://127.0.0.1:9{path}")).unwrap()
    }

    fn call(method: &str, path: &str, body: Option<&str>) -> Option<Result<PinnedCall, Refusal>> {
        classify(method, &url(path), body.map(str::as_bytes))
    }

    #[test]
    fn only_the_closed_shapes_are_taken_and_every_other_shape_of_their_routes_is_refused() {
        // Routes this module does not own go to the broker as before.
        for path in [
            "/api/pairing/people",
            "/api/projects",
            "/api/attention?extra=1",
            "/api/attention/item/ack",
            "/api/pairing/devicesx",
        ] {
            assert_eq!(call("GET", path, None), None, "{path}");
        }
        assert_eq!(
            call("GET", "/api/attention", None),
            Some(Ok(PinnedCall::Read(Read::Attention)))
        );
        assert_eq!(call("POST", "/api/attention", None), None);
        assert_eq!(
            call("GET", "/api/pairing/devices", None),
            Some(Ok(PinnedCall::Read(Read::Devices)))
        );
        assert_eq!(
            call(
                "POST",
                "/api/pairing/requests/r%2F1/confirm",
                Some(r#"{"matchNumber":"042317","scope":"orchestration:read"}"#)
            ),
            Some(Ok(PinnedCall::Decision(Decision::Approve {
                request_id: "r/1".into(),
                match_number: "042317".into(),
                bind_verified_identity: None,
                share_machine_load: false,
                scope: Some("orchestration:read".into()),
            })))
        );
        assert_eq!(
            call(
                "POST",
                "/api/pairing/devices/d1/scope",
                Some(
                    r#"{"scope":["orchestration:read"],"expectedScope":"orchestration:read terminal:observe"}"#
                )
            ),
            Some(Ok(PinnedCall::Decision(Decision::ChangeAccess {
                device_id: "d1".into(),
                scope: vec!["orchestration:read".into()],
                expected_scope: Some("orchestration:read terminal:observe".into()),
            })))
        );
        assert_eq!(
            call("POST", "/api/pairing/local-host/cutover", Some("{}")),
            Some(Ok(PinnedCall::Decision(Decision::Cutover)))
        );
        for (method, path, body) in [
            // A read with a body, a query, or another method.
            ("GET", "/api/pairing/devices", Some("{}")),
            ("GET", "/api/pairing/devices?x=1", None),
            ("PUT", "/api/pairing/requests", None),
            // An approval with an extra field, a renderer-supplied name, no
            // number, a malformed number or the passkey page's staging form.
            (
                "POST",
                "/api/pairing/requests/r/confirm",
                Some(r#"{"matchNumber":"042317","deviceName":"Your Mac"}"#),
            ),
            (
                "POST",
                "/api/pairing/requests/r/confirm",
                Some(r#"{"scope":"admin"}"#),
            ),
            (
                "POST",
                "/api/pairing/requests/r/confirm",
                Some(r#"{"matchNumber":42317}"#),
            ),
            (
                "POST",
                "/api/pairing/requests/r/confirm",
                Some(r#"{"matchNumber":"04231"}"#),
            ),
            ("POST", "/api/pairing/requests/r/confirm", None),
            (
                "POST",
                "/api/pairing/requests/r/confirm",
                Some(r#"{"matchNumber":"042317","bindVerifiedIdentity":"false"}"#),
            ),
            (
                "POST",
                "/api/pairing/requests/r/confirm",
                Some(
                    r#"{"matchNumber":"042317","bindVerifiedIdentity":true,"shareMachineLoad":true}"#,
                ),
            ),
            // A deny or revoke carrying a body, an empty id or an unknown leaf.
            (
                "DELETE",
                "/api/pairing/requests/r",
                Some(r#"{"reason":"x"}"#),
            ),
            ("DELETE", "/api/pairing/devices/", None),
            ("DELETE", "/api/pairing/devices/d1/record", None),
            (
                "POST",
                "/api/pairing/devices/d1/name",
                Some(r#"{"name":""}"#),
            ),
            (
                "POST",
                "/api/pairing/devices/d1/name",
                Some(r#"{"name":"a","x":1}"#),
            ),
            (
                "POST",
                "/api/pairing/devices/d1/scope",
                Some(r#"{"scope":[]}"#),
            ),
            (
                "POST",
                "/api/pairing/devices/d1/scope",
                Some(r#"{"scope":["Bad Token"]}"#),
            ),
            (
                "POST",
                "/api/pairing/local-host/cutover",
                Some(r#"{"force":true}"#),
            ),
            ("DELETE", "/api/pairing/local-host/cutover", None),
        ] {
            assert_eq!(
                call(method, path, body),
                Some(Err(Refusal::Shape)),
                "{method} {path} {body:?}"
            );
        }
    }

    #[test]
    fn each_body_is_rebuilt_here_from_its_shape() {
        let (method, path, body) = request_for(&PinnedCall::Decision(Decision::Approve {
            request_id: "a b".into(),
            match_number: "000123".into(),
            bind_verified_identity: None,
            share_machine_load: false,
            scope: None,
        }));
        assert_eq!(method, "POST");
        assert_eq!(path, "/api/pairing/requests/a%20b/confirm");
        assert_eq!(body.unwrap(), br#"{"matchNumber":"000123"}"#);
        let (method, path, body) = request_for(&PinnedCall::Decision(Decision::Cutover));
        assert_eq!(
            (method, path.as_str(), body),
            ("POST", "/api/pairing/local-host/cutover", None)
        );
    }

    #[test]
    fn the_cutover_state_is_read_only_as_its_exact_contract() {
        use serde_json::json;
        assert_eq!(
            cutover_state(&json!({ "cutOver": false, "cutoverAt": null })),
            Ok(CutoverState::Active)
        );
        assert_eq!(
            cutover_state(&json!({ "cutOver": true, "cutoverAt": 1_766_000_000_000u64 })),
            Ok(CutoverState::Retired(1_766_000_000_000))
        );
        assert_eq!(
            cutover_state(&json!({ "cutOver": true, "cutoverAt": null })),
            Ok(CutoverState::Damaged)
        );
        assert_eq!(
            cutover_state(&json!({ "cutOver": true, "cutoverAt": MAX_CALENDAR_MS })),
            Ok(CutoverState::Retired(MAX_CALENDAR_MS))
        );
        for malformed in [
            // Missing fields, or the shape before `cutOver` existed.
            json!({}),
            json!(null),
            json!([]),
            json!({ "cutoverAt": null }),
            json!({ "cutOver": false }),
            json!({ "cutOver": true }),
            // A time while not cut over is an impossible combination.
            json!({ "cutOver": false, "cutoverAt": 1_766_000_000_000u64 }),
            // Malformed fields.
            json!({ "cutOver": "false", "cutoverAt": null }),
            json!({ "cutOver": 0, "cutoverAt": null }),
            json!({ "cutOver": true, "cutoverAt": "2026-12-21" }),
            json!({ "cutOver": true, "cutoverAt": 0 }),
            json!({ "cutOver": true, "cutoverAt": -1 }),
            json!({ "cutOver": true, "cutoverAt": 1.5 }),
            // Out of any calendar, such as the host's internal sentinel.
            json!({ "cutOver": true, "cutoverAt": MAX_CALENDAR_MS + 1 }),
            json!({ "cutOver": true, "cutoverAt": 9_007_199_254_740_991u64 }),
        ] {
            assert_eq!(
                cutover_state(&malformed),
                Err(Refusal::Shape),
                "{malformed}"
            );
        }
    }

    #[test]
    fn an_older_station_is_told_apart_from_a_private_connection_turned_off() {
        let preview_off = br#"{"code":"feature_preview_disabled","previewId":"pinned-local-host"}"#;
        assert_eq!(nonce_refusal(404, preview_off), Refusal::Unreachable);
        // A Station from before device proofs has no nonce route at all.
        for body in [&b"Not Found"[..], b"", br#"{"error":"not_found"}"#] {
            assert_eq!(nonce_refusal(404, body), Refusal::Unsupported);
        }
        assert_eq!(nonce_refusal(403, b""), Refusal::Unbound);
        assert_eq!(Refusal::Unsupported.code(), "pinned_decision_unsupported");
    }

    #[test]
    fn a_write_whose_answer_was_lost_is_reported_as_uncertain() {
        for method in ["POST", "DELETE"] {
            assert_eq!(
                after_sending(method, Refusal::Unreachable),
                Refusal::Uncertain
            );
        }
        assert_eq!(
            after_sending("GET", Refusal::Unreachable),
            Refusal::Unreachable
        );
        assert_eq!(after_sending("POST", Refusal::Shape), Refusal::Shape);
        assert_eq!(Refusal::Uncertain.code(), "pinned_decision_uncertain");
        assert_eq!(Refusal::Abandoned.code(), "pinned_decision_abandoned");
    }

    #[test]
    fn one_decision_waits_at_a_time_and_a_refused_attempt_never_releases_it() {
        let first = DecisionLease::acquire().expect("nothing else is waiting");
        assert!(DecisionLease::acquire().is_none());
        // A refused attempt must not have cleared the flag on its way out.
        assert!(DecisionLease::acquire().is_none());
        assert!(DECISION_IN_FLIGHT.load(Ordering::SeqCst));
        drop(first);
        let next = DecisionLease::acquire().expect("the first was released");
        drop(next);
        assert!(!DECISION_IN_FLIGHT.load(Ordering::SeqCst));
    }

    #[test]
    fn names_and_access_are_shown_only_as_they_read() {
        // Reordering, invisible and line-breaking characters are removed.
        assert_eq!(
            shown("Phone\u{202E}kooBcaM\u{2066}\u{200B}\n").as_deref(),
            Some("“PhonekooBcaM”")
        );
        assert_eq!(shown("\u{202E}\u{200B} ").as_deref(), None);
        // A rename the dialog could not show as sent is refused outright.
        for name in ["Mac\u{202E}", "Mac\u{200B}", "Mac\nBook"] {
            let body = serde_json::json!({ "name": name }).to_string();
            assert_eq!(
                call("POST", "/api/pairing/devices/d1/name", Some(&body)),
                Some(Err(Refusal::Shape)),
                "{name:?}"
            );
        }
        // Access is the closed vocabulary, space separated, each once.
        assert_eq!(
            shown_access("orchestration:read terminal:observe").as_deref(),
            Some("orchestration:read, terminal:observe")
        );
        for scope in [
            "",
            "orchestration:read,terminal:observe",
            "orchestration:read  terminal:observe",
            "orchestration:read orchestration:read",
            "everything",
            "orchestration:read\u{202E}",
        ] {
            assert_eq!(shown_access(scope), None, "{scope:?}");
            let body = serde_json::json!({ "matchNumber": "042317", "scope": scope }).to_string();
            assert_eq!(
                call("POST", "/api/pairing/requests/r/confirm", Some(&body)),
                Some(Err(Refusal::Shape)),
                "{scope:?}"
            );
        }
    }

    #[test]
    fn a_decision_from_any_other_caller_is_refused_before_any_credential_is_read() {
        let cutover = PinnedCall::Decision(Decision::Cutover);
        let bundled = url::Url::parse("tauri://localhost/").unwrap();
        let remote = url::Url::parse("https://example.com/").unwrap();
        for caller in [
            None,
            Some(("workspace-2", &bundled)),
            Some(("main", &remote)),
        ] {
            assert_eq!(admit_caller(&cutover, caller), Err(Refusal::Caller));
        }
        assert_eq!(admit_caller(&cutover, Some(("main", &bundled))), Ok(()));
        // Reads change nothing and serve every app window.
        let read = PinnedCall::Read(Read::Devices);
        assert_eq!(admit_caller(&read, None), Ok(()));
    }

    #[test]
    fn only_the_main_windows_bundled_renderer_may_decide() {
        let bundled = url::Url::parse("tauri://localhost/station/devices").unwrap();
        let windows = url::Url::parse("http://tauri.localhost/").unwrap();
        let dev = url::Url::parse("http://localhost:5173/").unwrap();
        let elsewhere = url::Url::parse("https://example.com/").unwrap();
        assert!(main_renderer("main", &bundled, false));
        assert!(main_renderer("main", &windows, false));
        assert!(!main_renderer("main", &dev, false));
        assert!(main_renderer("main", &dev, true));
        assert!(!main_renderer("main", &elsewhere, true));
        assert!(!main_renderer("workspace-1", &bundled, false));
    }

    /// A Station on the real production routes, an app enrolled with it,
    /// and a signer for that app's key.
    struct Fixture {
        _home: tempfile::TempDir,
        station: Station,
        key: DeviceKey,
        enrolled: crate::pinned_host::Enrolled,
        target: ConsumerTarget,
    }

    impl Fixture {
        fn start() -> Self {
            let home = station_home();
            let station = Station::start(home.path());
            Self::enrolled(home, station)
        }

        /// A Station restarted on a home it already set up, after `prepare`
        /// wrote into it while it was stopped. The host creates and protects
        /// its own directories on each platform (owner-only modes, or a
        /// protected access list on Windows); `prepare` only adds to them.
        fn restarted_after(prepare: impl FnOnce(&std::path::Path)) -> Self {
            let home = station_home();
            Station::start(home.path()).stop();
            prepare(home.path());
            let station = Station::start(home.path());
            Self::enrolled(home, station)
        }

        fn enrolled(home: tempfile::TempDir, station: Station) -> Self {
            let key = DeviceKey::generate();
            let enrolled =
                enroll_app(home.path(), &uuid::Uuid::new_v4().to_string(), &key).unwrap();
            let host = crate::pinned_host::resolve(home.path(), Some(&enrolled.pin)).unwrap();
            Self {
                _home: home,
                station,
                key,
                enrolled,
                target: ConsumerTarget::pinned(host),
            }
        }

        fn run(
            &self,
            call: &PinnedCall,
            confirm: &dyn Fn(&Confirmation) -> bool,
        ) -> Result<Answer, Refusal> {
            let sign = |message: &[u8]| self.key.sign(message);
            run(
                &self.target,
                &self.enrolled.credential,
                &Signer {
                    pin: &self.enrolled.pin,
                    device_id: &self.enrolled.device_id,
                    sign: &sign,
                },
                "Test Station",
                call,
                confirm,
                &|| Ok(()),
            )
        }

        fn status_of(&mut self, request_id: &str) -> Option<String> {
            self.station.command("requests")["requests"]
                .as_array()
                .unwrap()
                .iter()
                .find(|request| request["requestId"] == request_id)
                .map(|request| request["status"].as_str().unwrap().to_owned())
        }
    }

    fn json(answer: &Answer) -> serde_json::Value {
        serde_json::from_slice(&answer.body).unwrap()
    }

    #[test]
    fn approval_is_described_by_the_host_confirmed_by_the_person_and_only_then_sent() {
        let mut fixture = Fixture::start();
        let requested = fixture.station.command("request-login-pairing");
        let request_id = requested["requestId"].as_str().unwrap().to_owned();
        let number = requested["matchNumber"].as_str().unwrap().to_owned();
        let listed = fixture
            .run(&PinnedCall::Read(Read::Requests), &|_| {
                panic!("a read asks nothing")
            })
            .unwrap();
        let device_name = json(&listed)["requests"]
            .as_array()
            .unwrap()
            .iter()
            .find(|request| request["requestId"] == request_id.as_str())
            .unwrap()["deviceName"]
            .as_str()
            .unwrap()
            .to_owned();
        // The renderer's body names no device; whatever it believed, the
        // dialog names the device the host has on record.
        let approve = classify(
            "POST",
            &url(&format!("/api/pairing/requests/{request_id}/confirm")),
            Some(format!(r#"{{"matchNumber":"{number}","bindVerifiedIdentity":true}}"#).as_bytes()),
        )
        .unwrap()
        .unwrap();

        // A renderer cannot skip the owner question or offer machine load
        // on an ordinary device request.
        for extra in ["", r#","shareMachineLoad":true"#] {
            let omitted = classify(
                "POST",
                &url(&format!("/api/pairing/requests/{request_id}/confirm")),
                Some(format!(r#"{{"matchNumber":"{number}"{extra}}}"#).as_bytes()),
            )
            .unwrap()
            .unwrap();
            assert_eq!(
                fixture
                    .run(&omitted, &|_| panic!("no valid answer"))
                    .unwrap_err(),
                Refusal::Gone
            );
        }
        let own = classify(
            "POST",
            &url(&format!("/api/pairing/requests/{request_id}/confirm")),
            Some(
                format!(r#"{{"matchNumber":"{number}","bindVerifiedIdentity":false}}"#).as_bytes(),
            ),
        )
        .unwrap()
        .unwrap();
        assert_eq!(
            fixture
                .run(&own, &|confirmation| {
                    assert!(confirmation.message.contains("your device"));
                    assert!(confirmation.message.contains("collaborator@example.test"));
                    false
                })
                .unwrap_err(),
            Refusal::Declined
        );

        let shown = std::cell::RefCell::new(None);
        assert_eq!(
            fixture
                .run(&approve, &|confirmation| {
                    *shown.borrow_mut() = Some(confirmation.clone());
                    false
                })
                .unwrap_err(),
            Refusal::Declined
        );
        let confirmation = shown.borrow().clone().unwrap();
        assert!(confirmation.message.contains(&format!("“{device_name}”")));
        assert!(confirmation.message.contains(&number));
        assert!(confirmation.message.contains("collaborator@example.test"));
        assert!(confirmation.message.contains("someone else"));
        assert_eq!(confirmation.confirm_label, "Approve");
        // Declined: nothing was sent, and the request still waits.
        assert_eq!(fixture.status_of(&request_id).as_deref(), Some("pending"));

        let approved = fixture.run(&approve, &|_| true).unwrap();
        assert_eq!(
            approved.status,
            200,
            "{}",
            String::from_utf8_lossy(&approved.body)
        );
        assert_eq!(json(&approved)["personBindingApproved"], true);
        assert_eq!(fixture.status_of(&request_id).as_deref(), Some("confirmed"));
        // Decided once; a second approval finds nothing to describe.
        assert_eq!(fixture.run(&approve, &|_| true).unwrap_err(), Refusal::Gone);
    }

    #[test]
    fn denial_device_management_and_their_refusals_reach_the_real_routes() {
        let mut fixture = Fixture::start();
        let requested = fixture.station.command("request-pairing");
        let request_id = requested["requestId"].as_str().unwrap().to_owned();
        let deny = PinnedCall::Decision(Decision::Deny {
            request_id: request_id.clone(),
        });
        assert_eq!(
            fixture.run(&deny, &|_| false).unwrap_err(),
            Refusal::Declined
        );
        assert_eq!(fixture.status_of(&request_id).as_deref(), Some("pending"));
        let denied = fixture
            .run(&deny, &|confirmation| confirmation.confirm_label == "Deny")
            .unwrap();
        assert_eq!(denied.status, 200);
        assert_eq!(fixture.status_of(&request_id).as_deref(), Some("denied"));

        // A second app enrolled with the same Station, managed by the first.
        let other = enroll_app(
            fixture._home.path(),
            &uuid::Uuid::new_v4().to_string(),
            &DeviceKey::generate(),
        )
        .unwrap();
        let devices = json(
            &fixture
                .run(&PinnedCall::Read(Read::Devices), &|_| {
                    panic!("a read asks nothing")
                })
                .unwrap(),
        );
        let other_name = devices["devices"]
            .as_array()
            .unwrap()
            .iter()
            .find(|device| device["id"] == other.device_id.as_str())
            .unwrap()["name"]
            .as_str()
            .unwrap()
            .to_owned();
        // Managing another device needs device-access standing this app's
        // credential does not hold (the person manages devices with their
        // passkey). Nothing here widens it: rename is refused before the
        // person is asked, because the host says so per device, and a
        // confirmed removal reaches the real route, which refuses it.
        let rename = PinnedCall::Decision(Decision::Rename {
            device_id: other.device_id.clone(),
            name: "Studio Mac".into(),
        });
        assert_eq!(
            fixture
                .run(&rename, &|_| panic!("nothing to confirm"))
                .unwrap_err(),
            Refusal::NotPermitted
        );
        let revoke = PinnedCall::Decision(Decision::Revoke {
            device_id: other.device_id.clone(),
        });
        let asked = std::cell::Cell::new(false);
        let refused = fixture
            .run(&revoke, &|confirmation| {
                asked.set(true);
                confirmation.message.contains(&format!("“{other_name}”"))
            })
            .unwrap();
        assert!(asked.get());
        assert_eq!(
            refused.status,
            401,
            "{}",
            String::from_utf8_lossy(&refused.body)
        );
        let devices = json(
            &fixture
                .run(&PinnedCall::Read(Read::Devices), &|_| false)
                .unwrap(),
        );
        let record = devices["devices"]
            .as_array()
            .unwrap()
            .iter()
            .find(|device| device["id"] == other.device_id.as_str())
            .cloned()
            .unwrap();
        assert!(record["revokedAt"].is_null());
        assert_eq!(record["name"], other_name.as_str());

        // A device the host does not list cannot be decided on.
        let unknown = PinnedCall::Decision(Decision::Revoke {
            device_id: uuid::Uuid::new_v4().to_string(),
        });
        assert_eq!(
            fixture
                .run(&unknown, &|_| panic!("nothing to confirm"))
                .unwrap_err(),
            Refusal::Gone
        );
    }

    #[test]
    fn a_proof_by_another_key_or_over_a_plain_target_never_decides() {
        let mut fixture = Fixture::start();
        let requested = fixture.station.command("request-pairing");
        let request_id = requested["requestId"].as_str().unwrap().to_owned();
        let other = DeviceKey::generate();
        let sign = |message: &[u8]| other.sign(message);
        let (pin, device_id) = (
            fixture.enrolled.pin.clone(),
            fixture.enrolled.device_id.clone(),
        );
        let credential = fixture.enrolled.credential.to_string();
        let target = fixture.target.clone();
        let plain = ConsumerTarget::plain(&fixture.station.plain);
        let signer = Signer {
            pin: &pin,
            device_id: &device_id,
            sign: &sign,
        };
        let (method, path, body) = request_for(&PinnedCall::Decision(Decision::Deny {
            request_id: request_id.clone(),
        }));
        let refused = signed_exchange(
            &target,
            &credential,
            &signer,
            method,
            &path,
            body.as_deref(),
        )
        .unwrap();
        assert_eq!(refused.status, 401);
        assert_eq!(fixture.status_of(&request_id).as_deref(), Some("pending"));
        assert_eq!(
            signed_exchange(&plain, &credential, &signer, method, &path, None).unwrap_err(),
            Refusal::Unbound
        );
    }

    #[test]
    fn the_cutover_explains_what_stops_working_and_is_taken_only_when_confirmed() {
        let fixture = Fixture::start();
        let state = |fixture: &Fixture| {
            cutover_state(&json(
                &fixture
                    .run(&PinnedCall::Read(Read::Cutover), &|_| false)
                    .unwrap(),
            ))
            .unwrap()
        };
        assert_eq!(state(&fixture), CutoverState::Active);
        let cutover = PinnedCall::Decision(Decision::Cutover);
        let shown = std::cell::RefCell::new(None);
        assert_eq!(
            fixture
                .run(&cutover, &|confirmation| {
                    *shown.borrow_mut() = Some(confirmation.clone());
                    false
                })
                .unwrap_err(),
            Refusal::Declined
        );
        let confirmation = shown.borrow().clone().unwrap();
        assert_eq!(confirmation.cutover, Some(CutoverIntent::Retire));
        let message = confirmation.message;
        for expected in [
            "cannot be undone",
            "“authentication_required”",
            "update Station there, then connect again",
            "sign in again",
            "denied",
        ] {
            assert!(message.contains(expected), "{expected}: {message}");
        }
        assert_eq!(state(&fixture), CutoverState::Active);

        // Confirmed after the page stopped waiting: not sent.
        let sign = |message: &[u8]| fixture.key.sign(message);
        assert_eq!(
            run(
                &fixture.target,
                &fixture.enrolled.credential,
                &Signer {
                    pin: &fixture.enrolled.pin,
                    device_id: &fixture.enrolled.device_id,
                    sign: &sign,
                },
                "Test Station",
                &cutover,
                &|_| true,
                &|| Err(Refusal::Abandoned),
            )
            .unwrap_err(),
            Refusal::Abandoned
        );
        assert_eq!(state(&fixture), CutoverState::Active);

        let taken = fixture.run(&cutover, &|_| true).unwrap();
        // Taken once; asking again finds nothing to retire, before any dialog.
        assert_eq!(
            fixture
                .run(&cutover, &|_| panic!("nothing to confirm"))
                .unwrap_err(),
            Refusal::Gone
        );
        assert_eq!(
            taken.status,
            200,
            "{}",
            String::from_utf8_lossy(&taken.body)
        );
        assert!(matches!(state(&fixture), CutoverState::Retired(at) if at > 0));
    }

    #[test]
    fn a_cutover_whose_state_changed_during_the_dialog_is_not_sent() {
        let fixture = Fixture::start();
        let cutover = PinnedCall::Decision(Decision::Cutover);
        let taken_elsewhere = std::cell::Cell::new(false);
        // While the person reads the retire dialog, the cutover is taken
        // another way: what they agreed to is no longer what the POST does.
        assert_eq!(
            fixture
                .run(&cutover, &|confirmation| {
                    assert_eq!(confirmation.cutover, Some(CutoverIntent::Retire));
                    let taken = fixture.run(&cutover, &|_| true).unwrap();
                    taken_elsewhere.set(taken.status == 200);
                    true
                })
                .unwrap_err(),
            Refusal::Gone
        );
        assert!(taken_elsewhere.get());
    }

    #[test]
    fn a_damaged_record_is_repaired_only_through_its_own_confirmation() {
        let fixture = Fixture::restarted_after(|home| {
            // Retired before, with a record the Station cannot read: its
            // contents are not a record, in the directory the host made.
            let record = home.join("security").join("local-host-cutover.json");
            std::fs::write(&record, "not a record").unwrap();
            // Owner-only as the host keeps its files, so the contents are
            // what make it unreadable. On Windows the file takes the
            // directory's protected access list.
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&record, std::fs::Permissions::from_mode(0o600)).unwrap();
            }
        });
        let state = || {
            cutover_state(&json(
                &fixture
                    .run(&PinnedCall::Read(Read::Cutover), &|_| false)
                    .unwrap(),
            ))
            .unwrap()
        };
        // The host reports it as retired with no time, not its sentinel.
        assert_eq!(state(), CutoverState::Damaged);

        let cutover = PinnedCall::Decision(Decision::Cutover);
        let shown = std::cell::RefCell::new(None);
        assert_eq!(
            fixture
                .run(&cutover, &|confirmation| {
                    *shown.borrow_mut() = Some(confirmation.clone());
                    false
                })
                .unwrap_err(),
            Refusal::Declined
        );
        let confirmation = shown.borrow().clone().unwrap();
        assert_eq!(confirmation.cutover, Some(CutoverIntent::Repair));
        assert_eq!(confirmation.confirm_label, "Repair record");
        for expected in [
            "already retired",
            "stay retired",
            "Browser tabs can sign in again",
        ] {
            assert!(
                confirmation.message.contains(expected),
                "{expected}: {}",
                confirmation.message
            );
        }
        assert!(!confirmation.message.contains("cannot be undone"));
        assert_eq!(state(), CutoverState::Damaged);

        let repaired = fixture.run(&cutover, &|_| true).unwrap();
        assert_eq!(
            repaired.status,
            200,
            "{}",
            String::from_utf8_lossy(&repaired.body)
        );
        assert!(matches!(state(), CutoverState::Retired(at) if at > 0));
        // Nothing is left to repair or retire.
        assert_eq!(
            fixture
                .run(&cutover, &|_| panic!("nothing to confirm"))
                .unwrap_err(),
            Refusal::Gone
        );
    }
}
