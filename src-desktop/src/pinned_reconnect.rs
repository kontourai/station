//! Reconnecting a host-enrolled Station after its access was removed
//! (#6019, `docs/design/local-host-trust.md`, "Lifecycle events" and the
//! `credential-revoked` failure state).
//!
//! Nothing here runs on its own. When the Station refuses the app's
//! credential, every request and background reader simply gets the refusal;
//! none of them enrolls again. Only a person choosing **Reconnect** in the
//! app's main window calls [`station_local_service_reconnect`], and the
//! renderer supplies nothing but the saved Station's name. It proceeds when:
//!
//! - the keychain binding is intact and the Station, over a connection
//!   pinned to that same key, refuses the credential (it was revoked), and
//!   that Station still names the saved environment. A credential that still
//!   works is left alone; or
//! - the home's identity key changed, or the binding is gone (a keychain
//!   reset), and the person confirmed, in a native dialog the webview cannot
//!   drive, trusting the identity key that home holds now. The dialog names
//!   the saved Station, the home, the new key and whether the environment
//!   changed. The app never re-pins without that.
//!
//! Reconnecting enrolls once with this install's existing enrollment key and
//! client id, and saves the new credential under the same saved Station. A
//! revoked device record stays revoked: the Station records the reconnect as
//! a new device, which the person can see and remove in Devices.
//!
//! If saving fails at any step after the Station issued the new credential,
//! the app revokes that device on the Station with the new credential itself,
//! and, if the saved Station already names the new credential, clears it to
//! `unconfigured`, which retires the keychain entry. Nothing is left that the
//! Station still accepts, that the app cannot reach, or that changed the
//! saved Station without saying so.

use crate::native_device_custody::{HostBinding, NativeDeviceCustodyOwner};
use crate::pinned_host::{self, PinnedHost, PinnedHostFailure};
use crate::pinned_local_service::{self, HostEnrollment, REFERENCE_PREFIX};
use crate::pinned_native_consumer::ConsumerTarget;
use crate::{CredentialProfileStore, NativeCommandError, NativeCredentialReference};
use std::path::{Path, PathBuf};

const PROBE_PATH: &str = "/api/auth/status";

/// Why a reconnect does not proceed. Each is a state shown to the person.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ReconnectRefusal {
    /// The request did not come from the app's main window.
    NotAllowed,
    /// The saved Station is not a host-enrolled one.
    NotHostEnrolled,
    /// The Station still accepts the credential: nothing to reconnect.
    CredentialCurrent,
    /// The Station under the pinned key names another environment.
    EnvironmentChanged,
    /// The person did not confirm the identity the home holds now.
    Declined,
    Host(PinnedHostFailure),
}

impl ReconnectRefusal {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::NotAllowed => "not-allowed",
            Self::NotHostEnrolled => "not-host-enrolled",
            Self::CredentialCurrent => "credential-current",
            Self::EnvironmentChanged => "environment-changed",
            Self::Declined => "declined",
            Self::Host(failure) => failure.code(),
        }
    }
}

/// Saving failed after the Station issued a credential, and the Station
/// could not be told to revoke it. The person removes it in Devices.
fn unrevoked() -> NativeCommandError {
    NativeCommandError::new("local_service_reconnect_unrevoked", "reconnect:unrevoked")
}

fn command_error(refusal: ReconnectRefusal) -> NativeCommandError {
    NativeCommandError::new(
        "local_service_reconnect_refused",
        format!("reconnect:{}", refusal.code()),
    )
}

/// The same classification as the pinned client's: nothing listening is
/// unreachable; anything else, including a certificate that does not chain
/// to the pin, is a listener that is not this Station.
fn failure_of(error: &ureq::Error) -> PinnedHostFailure {
    use std::io::ErrorKind;
    match error {
        ureq::Error::Timeout(_) | ureq::Error::ConnectionFailed | ureq::Error::HostNotFound => {
            PinnedHostFailure::Unreachable
        }
        ureq::Error::Io(error)
            if matches!(
                error.kind(),
                ErrorKind::ConnectionRefused
                    | ErrorKind::ConnectionReset
                    | ErrorKind::ConnectionAborted
                    | ErrorKind::BrokenPipe
                    | ErrorKind::TimedOut
                    | ErrorKind::HostUnreachable
                    | ErrorKind::NetworkUnreachable
                    | ErrorKind::NotConnected
            ) =>
        {
            PinnedHostFailure::Unreachable
        }
        _ => PinnedHostFailure::IdentityMismatch,
    }
}

/// One authenticated request to the pinned listener, sent only over a
/// handshake that proves `host`'s key. Returns the status.
fn pinned_request(
    host: &PinnedHost,
    method: &str,
    path: &str,
    credential: &str,
) -> Result<u16, PinnedHostFailure> {
    let target = ConsumerTarget::pinned(host.clone());
    let url = target.url(path).ok_or(PinnedHostFailure::Unreachable)?;
    let agent = target.agent(
        ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(std::time::Duration::from_secs(10))),
    );
    let request = ureq::http::Request::builder()
        .method(method)
        .uri(url.as_str())
        .header("Authorization", format!("Bearer {credential}"))
        .body(Vec::new())
        .map_err(|_| PinnedHostFailure::Unreachable)?;
    agent
        .run(request)
        .map(|response| response.status().as_u16())
        .map_err(|error| failure_of(&error))
}

/// The status the pinned listener gives `credential`.
pub(crate) fn probe_status(host: &PinnedHost, credential: &str) -> Result<u16, PinnedHostFailure> {
    pinned_request(host, "GET", PROBE_PATH, credential)
}

/// Revokes a device the Station just issued, with that device's own
/// credential and a device proof signed by its enrollment key, so an
/// enrollment the app could not save leaves nothing the Station still
/// accepts. `sign` returns the key's ECDSA P-256 SHA-256 signature (`r || s`).
pub(crate) fn revoke_issued(
    host: &PinnedHost,
    enrollment: &HostEnrollment,
    sign: &dyn Fn(&[u8]) -> Option<Vec<u8>>,
) -> Result<(), String> {
    use pinned_host::{device_proof_header, device_proof_message, DeviceProofRequest};
    let device = &enrollment.enrolled.device_id;
    if device.is_empty()
        || device.len() > 128
        || !device
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._~-".contains(&byte))
    {
        return Err("the issued device id is not one Station writes".into());
    }
    let target = ConsumerTarget::pinned(host.clone());
    let agent = target.agent(
        ureq::Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(std::time::Duration::from_secs(10))),
    );
    let credential = enrollment.enrolled.credential.as_str();
    let send = |method: &str, url: &url::Url, proof: Option<&str>| {
        let mut builder = ureq::http::Request::builder()
            .method(method)
            .uri(url.as_str())
            .header("Authorization", format!("Bearer {credential}"));
        if let Some(proof) = proof {
            builder = builder.header(pinned_host::DEVICE_PROOF_HEADER, proof);
        }
        let request = builder
            .body(Vec::new())
            .map_err(|_| "invalid revocation request".to_string())?;
        let mut response = agent.run(request).map_err(|error| {
            format!(
                "Station could not be reached ({})",
                failure_of(&error).code()
            )
        })?;
        let status = response.status().as_u16();
        let body = response
            .body_mut()
            .with_config()
            .limit(65536)
            .read_to_vec()
            .unwrap_or_default();
        Ok::<_, String>((status, body))
    };
    let nonce_url = target
        .url(pinned_host::DEVICE_PROOF_NONCE_PATH)
        .ok_or("invalid nonce path")?;
    let (status, body) = send("POST", &nonce_url, None)?;
    if status != 200 {
        return Err(format!(
            "Station issued no device-proof nonce (HTTP {status})"
        ));
    }
    let nonce = serde_json::from_slice::<serde_json::Value>(&body)
        .ok()
        .and_then(|value| value.get("nonce")?.as_str().map(str::to_owned))
        .ok_or("Station issued no device-proof nonce")?;
    let path = format!("/api/pairing/devices/{device}");
    let url = target.url(&path).ok_or("invalid revocation path")?;
    let message = device_proof_message(&DeviceProofRequest {
        pin: &enrollment.enrolled.pin,
        device_id: device,
        method: "DELETE",
        target: url.path(),
        nonce: &nonce,
        body: &[],
    });
    let proof = sign(&message)
        .and_then(|signature| device_proof_header(&nonce, &signature))
        .ok_or("the enrollment key could not sign the revocation")?;
    match send("DELETE", &url, Some(&proof))? {
        (200..=299, _) => Ok(()),
        (status, body) => {
            let code = serde_json::from_slice::<serde_json::Value>(&body)
                .ok()
                .and_then(|value| value.get("error")?.as_str().map(str::to_owned))
                .filter(|code| code.len() <= 64)
                .unwrap_or_default();
            Err(format!(
                "Station refused the revocation (HTTP {status} {code})"
            ))
        }
    }
}

/// [`revoke_issued`], signed with this install's enrollment key for `home`.
pub(crate) fn revoke_with_install_key(
    app: &tauri::AppHandle,
    home: &Path,
    host: &PinnedHost,
    enrollment: &HostEnrollment,
) -> Result<(), String> {
    let (vault, key_owner, _) =
        pinned_local_service::enrollment_key(app, home).map_err(|error| error.message)?;
    revoke_issued(host, enrollment, &|message| {
        vault.sign_es256_p1363(&key_owner, message).ok()
    })
}

/// What the person is asked to confirm before the app trusts a home's
/// current identity key for a saved Station.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Confirmation {
    pub(crate) station: String,
    pub(crate) home: PathBuf,
    pub(crate) pin: String,
    pub(crate) environment_changed: bool,
}

impl Confirmation {
    pub(crate) fn message(&self) -> String {
        let fingerprint: String = self.pin.chars().take(16).collect();
        let environment = if self.environment_changed {
            "\n\nIt is not the Station this entry was connected to before: its environment changed."
        } else {
            ""
        };
        format!(
            "Reconnect \u{201c}{}\u{201d} to the Station in {}?\n\nIts identity key is not the one this app trusted before. Its key now begins {fingerprint}.{environment}\n\nReconnect only if you reset or replaced this Station yourself.",
            self.station,
            self.home.display(),
        )
    }
}

/// Where the reconnect enrolls, before anything is sent but a probe.
#[derive(Debug, Eq, PartialEq)]
pub(crate) enum Basis {
    /// The bound credential was refused: the same home, under the same pin.
    Revoked { home: PathBuf, pin: String },
    /// The key changed or the binding is gone: the home's current key, if
    /// the person confirms it.
    NeedsConfirmation { home: PathBuf },
}

/// Decides the [`Basis`]. Sends the existing credential only to the
/// listener proving the key it is bound to.
pub(crate) fn reconnect_basis(
    bound: Option<(HostBinding, String)>,
    local_home: impl FnOnce() -> Option<PathBuf>,
    probe: impl FnOnce(&PinnedHost, &str) -> Result<u16, PinnedHostFailure>,
) -> Result<Basis, ReconnectRefusal> {
    let Some((binding, credential)) = bound else {
        let home = local_home().ok_or(ReconnectRefusal::Host(PinnedHostFailure::Unreachable))?;
        return Ok(Basis::NeedsConfirmation { home });
    };
    match pinned_local_service::pinned_host_for(&binding) {
        Ok(host) => match probe(&host, &credential).map_err(ReconnectRefusal::Host)? {
            401 => Ok(Basis::Revoked {
                home: binding.home,
                pin: binding.pin,
            }),
            200..=299 => Err(ReconnectRefusal::CredentialCurrent),
            _ => Err(ReconnectRefusal::Host(PinnedHostFailure::Unreachable)),
        },
        Err(PinnedHostFailure::IdentityChanged) => {
            Ok(Basis::NeedsConfirmation { home: binding.home })
        }
        Err(failure) => Err(ReconnectRefusal::Host(failure)),
    }
}

/// The host to enroll with and its environment, once the basis holds: the
/// pinned handshake names the environment; a revoked credential's Station
/// must name the saved one, and any other needs the person's confirmation.
pub(crate) fn reconnect_target(
    station: &str,
    saved_environment: Option<&str>,
    basis: Basis,
    identify: impl FnOnce(&PinnedHost) -> Result<String, PinnedHostFailure>,
    confirm: impl FnOnce(&Confirmation) -> bool,
) -> Result<(PathBuf, PinnedHost, String), ReconnectRefusal> {
    let (home, expected_pin) = match basis {
        Basis::Revoked { home, pin } => (home, Some(pin)),
        Basis::NeedsConfirmation { home } => (home, None),
    };
    let host =
        pinned_host::resolve(&home, expected_pin.as_deref()).map_err(ReconnectRefusal::Host)?;
    let environment_id = identify(&host).map_err(ReconnectRefusal::Host)?;
    let environment_changed = saved_environment.is_some_and(|saved| saved != environment_id);
    if expected_pin.is_some() {
        if environment_changed {
            return Err(ReconnectRefusal::EnvironmentChanged);
        }
    } else if !confirm(&Confirmation {
        station: station.to_string(),
        home: home.clone(),
        pin: host.pin.clone(),
        environment_changed,
    }) {
        return Err(ReconnectRefusal::Declined);
    }
    Ok((home, host, environment_id))
}

/// The saved store with `profile_name`'s credential replaced by
/// `reference` (or cleared, with `None`), in `configuration_state`.
/// Nothing else changes.
pub(crate) fn replaced_store(
    current: &CredentialProfileStore,
    next_revision: u64,
    profile_name: &str,
    replacement: Option<(&NativeCredentialReference, &str, &str)>,
    configuration_state: &str,
    updated_at: f64,
) -> Result<String, String> {
    let mut next = current.clone();
    next.revision = next_revision;
    let profile = next
        .profiles
        .iter_mut()
        .find(|profile| profile.name == profile_name)
        .ok_or("the saved Station is missing")?;
    match replacement {
        Some((reference, environment_id, client_instance_id)) => {
            profile.credential_ref = Some(reference.clone());
            profile._environment_id = Some(environment_id.to_string());
            profile.client_instance_id = Some(client_instance_id.to_string());
        }
        None => {
            profile.credential_ref = None;
            profile._environment_id = None;
        }
    }
    profile.configuration_state = configuration_state.to_string();
    profile.updated_at = updated_at;
    serde_json::to_string(&next).map_err(|_| "invalid saved Station update".to_string())
}

/// The saved-Station operations a replacement uses, so a test can run them
/// against a store in memory and fail one on purpose.
pub(crate) struct ReplaceOperations<'a> {
    pub(crate) read: &'a dyn Fn() -> Result<CredentialProfileStore, String>,
    pub(crate) write: &'a dyn Fn(String, u64, Option<String>) -> Result<(), String>,
    pub(crate) commit: &'a dyn Fn(&str) -> Result<(), String>,
    pub(crate) forget_pending: &'a dyn Fn(&str),
    pub(crate) revoke: &'a dyn Fn() -> Result<(), String>,
    pub(crate) now: f64,
}

/// Saves the new credential under the saved Station in the three steps
/// every pairing takes, from the store the reconnect started with. On any
/// failure it undoes what was done (see the module notes).
pub(crate) fn replace_credential(
    store: &CredentialProfileStore,
    profile_name: &str,
    reference: &NativeCredentialReference,
    environment_id: &str,
    client_instance_id: &str,
    handle: &str,
    operations: &ReplaceOperations<'_>,
) -> Result<(), NativeCommandError> {
    let replacement = Some((reference, environment_id, client_instance_id));
    let contents = |state: &str, revision: u64| {
        replaced_store(
            store,
            revision,
            profile_name,
            replacement,
            state,
            operations.now,
        )
    };
    // The first write is compare-and-swap on the revision this reconnect
    // read, so a saved Station changed meanwhile is never overwritten.
    if let Err(error) = contents("requires-auth", store.revision + 1)
        .and_then(|contents| (operations.write)(contents, store.revision, Some(handle.to_owned())))
    {
        log::warn!(
            "host-enrolled credential save stopped before the credential was stored: {error}"
        );
        if !undo(profile_name, reference, handle, operations, false) {
            return Err(unrevoked());
        }
        return Err(error.into());
    }
    // Each later step has its own refusal: the credential and its custody
    // record could not be stored, or they were stored and the saved Station
    // could not be marked configured. The details carry no credential.
    if let Err(error) = (operations.commit)(handle) {
        log::warn!("host-enrolled credential could not be stored: {error}");
        if !undo(profile_name, reference, handle, operations, true) {
            return Err(unrevoked());
        }
        return Err(NativeCommandError::new(
            "credential_replacement_write_failed",
            "Station could not save the credential. Unlock your keychain or credential store, then try again.",
        ));
    }
    if let Err(error) = contents("configured", store.revision + 2).and_then(|contents| {
        (operations.write)(contents, store.revision + 1, Some(handle.to_owned()))
    }) {
        log::warn!(
            "host-enrolled credential was stored but the saved Station was not updated: {error}"
        );
        if !undo(profile_name, reference, handle, operations, true) {
            return Err(unrevoked());
        }
        return Err(NativeCommandError::new(
            "credential_replacement_publish_failed",
            "Station stored the credential but could not finish saving this Station. Try again.",
        ));
    }
    Ok(())
}

/// Undoes a failed save. Returns whether the Station revoked the device it
/// issued; the local cleanup runs either way.
fn undo(
    profile_name: &str,
    reference: &NativeCredentialReference,
    handle: &str,
    operations: &ReplaceOperations<'_>,
    published: bool,
) -> bool {
    (operations.forget_pending)(handle);
    let revoked = match (operations.revoke)() {
        Ok(()) => true,
        Err(error) => {
            log::warn!("could not revoke an unsaved Station reconnect: {error}");
            false
        }
    };
    if !published {
        return revoked;
    }
    // The saved Station names the new credential: clear it, which retires
    // the keychain entry if the commit reached it, and leaves the Station
    // visibly needing a reconnect.
    let cleared = (operations.read)().and_then(|current| {
        let names_it = current.profiles.iter().any(|profile| {
            profile.name == profile_name && profile.credential_ref.as_ref() == Some(reference)
        });
        if !names_it {
            return Ok(());
        }
        let contents = replaced_store(
            &current,
            current.revision + 1,
            profile_name,
            None,
            "unconfigured",
            operations.now,
        )?;
        (operations.write)(contents, current.revision, None)
    });
    if let Err(error) = cleared {
        log::warn!("could not clear an unsaved Station reconnect: {error}");
    }
    revoked
}

/// Whether a saved Station is one this reconnect may act on: one holding a
/// host-enrolled credential, or one a failed reconnect left without one.
fn reconnectable(profile: &crate::CredentialProfile) -> bool {
    match &profile.credential_ref {
        Some(reference) => pinned_local_service::is_host_enrolled(reference),
        None => {
            profile.setup_source == "existing"
                && profile.local_service.is_none()
                && pinned_host_origin(&profile.endpoint)
        }
    }
}

fn pinned_host_origin(endpoint: &str) -> bool {
    endpoint
        .strip_prefix("https://127.0.0.1:")
        .and_then(|port| port.parse::<u16>().ok())
        .is_some_and(|port| port != 0)
}

fn confirm_natively(app: &tauri::AppHandle, confirmation: &Confirmation) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    app.dialog()
        .message(confirmation.message())
        .title("Trust this Station's new identity?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Trust and reconnect".into(),
            "Cancel".into(),
        ))
        .blocking_show()
}

fn reconnect_blocking(
    app: tauri::AppHandle,
    authority: crate::NativeProfileAuthority,
    pending: crate::NativePendingPairingCredentials,
    profile_name: String,
) -> Result<String, NativeCommandError> {
    let store = crate::parse_station_profile_store(&crate::read_station_profile_contents(&app)?)?;
    // Saved Station names are unique without regard to case; the renderer
    // names one by its connection id, which is lower case.
    let profile = store
        .profiles
        .iter()
        .find(|profile| profile.name.eq_ignore_ascii_case(&profile_name))
        .filter(|profile| reconnectable(profile))
        .ok_or_else(|| command_error(ReconnectRefusal::NotHostEnrolled))?;
    let profile_name = profile.name.clone();
    let saved_environment = profile._environment_id.clone();
    // The pending pairing names the saved Station by its own endpoint, which
    // may be the port it first enrolled under or the owned local Station's
    // plain origin; the listener's present port would not match the entry.
    let saved_origin = crate::exact_origin(&profile.endpoint)?;
    let custody = NativeDeviceCustodyOwner::for_app(&app).map_err(NativeCommandError::from)?;
    let bound = profile.credential_ref.as_ref().and_then(|reference| {
        let credential = crate::credential_entry(reference)
            .ok()?
            .get_password()
            .ok()?;
        crate::native_device_custody::host_binding_for(
            &custody,
            reference,
            &credential,
            &crate::native_device_custody::DesktopCustodyMetadataStore,
        )
        .ok()
        .map(|binding| (binding, credential))
    });
    let basis = reconnect_basis(
        bound,
        || {
            pinned_local_service::local_home(&app)
                .ok()
                .map(|local| local.home)
        },
        probe_status,
    )
    .map_err(command_error)?;
    let (home, host, environment_id) = reconnect_target(
        &profile_name,
        saved_environment.as_deref(),
        basis,
        pinned_host::identify,
        |confirmation| confirm_natively(&app, confirmation),
    )
    .map_err(command_error)?;

    let enrollment = pinned_local_service::enroll_with(&app, &home, &host, &environment_id)?
        .for_saved_origin(saved_origin);
    let reference = NativeCredentialReference {
        kind: "station-bearer".to_string(),
        id: format!("{REFERENCE_PREFIX}{}", uuid::Uuid::new_v4()),
    };
    let revoke = || revoke_with_install_key(&app, &home, &host, &enrollment);
    let handle = match pinned_local_service::stage_pending(&pending, &enrollment, &reference) {
        Ok(handle) => handle,
        Err(error) => {
            if let Err(revoked) = revoke() {
                log::warn!("could not revoke an unsaved Station reconnect: {revoked}");
                return Err(unrevoked());
            }
            return Err(error);
        }
    };
    replace_credential(
        &store,
        &profile_name,
        &reference,
        &enrollment.enrolled.environment_id,
        &enrollment.client_instance_id,
        &handle,
        &ReplaceOperations {
            read: &|| {
                crate::parse_station_profile_store(&crate::read_station_profile_contents(&app)?)
            },
            write: &|contents, expected, pairing| {
                crate::station_profile_store_write_internal(
                    &app, &authority, &pending, contents, expected, pairing,
                )
            },
            commit: &|handle| {
                crate::credential_vault_commit_pairing_internal(&app, &authority, &pending, handle)
            },
            forget_pending: &|handle| {
                if let Ok(mut pending_map) = pending.0.lock() {
                    pending_map.remove(handle);
                }
            },
            revoke: &revoke,
            now: crate::now_millis_f64()?,
        },
    )?;
    crate::station_profile_authorize_active_internal(&app, &authority, &profile_name)?;
    Ok(profile_name)
}

/// Reconnects a saved host-enrolled Station. Only a person choosing
/// **Reconnect** in the main window calls this. A changed or missing
/// identity is confirmed natively, never by the renderer.
#[tauri::command]
pub(crate) async fn station_local_service_reconnect(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    authority: tauri::State<'_, crate::NativeProfileAuthority>,
    pending: tauri::State<'_, crate::NativePendingPairingCredentials>,
    profile_name: String,
) -> Result<String, NativeCommandError> {
    if window.label() != "main" {
        return Err(command_error(ReconnectRefusal::NotAllowed));
    }
    let authority = authority.inner().clone();
    let pending = pending.inner().clone();
    crate::run_saved_station_command(move || {
        reconnect_blocking(app, authority, pending, profile_name)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pinned_host::tests::{enroll_app, station_home, DeviceKey, Station};
    use crate::pinned_native_consumer::tests::{enrolled_with_custody, pinned_target};
    use std::cell::{Cell, RefCell};

    fn bound(home: &Path, pin: &str, credential: &str) -> Option<(HostBinding, String)> {
        Some((
            HostBinding {
                pin: pin.to_string(),
                home: home.to_path_buf(),
            },
            credential.to_string(),
        ))
    }

    fn never_confirm(_: &Confirmation) -> bool {
        panic!("a revoked credential under the same key needs no confirmation")
    }

    #[test]
    fn a_revoked_credential_is_reconnected_under_the_same_key_and_environment() {
        let home = station_home();
        let mut station = Station::start(home.path());
        let key = DeviceKey::generate();
        let client_id = uuid::Uuid::new_v4().to_string();
        let first = enroll_app(home.path(), &client_id, &key).unwrap();
        let host = pinned_host::resolve(home.path(), Some(&first.pin)).unwrap();

        // While the credential works there is nothing to reconnect.
        assert_eq!(
            reconnect_basis(
                bound(home.path(), &first.pin, &first.credential),
                || panic!("a bound credential never falls back to the default home"),
                probe_status,
            )
            .err(),
            Some(ReconnectRefusal::CredentialCurrent)
        );

        // The operator removes the device from the Devices list.
        station.command(&format!("revoke {}", first.device_id));
        assert_eq!(probe_status(&host, &first.credential), Ok(401));
        let issued_before = station.command("devices")["issued"]
            .as_array()
            .unwrap()
            .len();

        let basis = reconnect_basis(
            bound(home.path(), &first.pin, &first.credential),
            || None,
            probe_status,
        )
        .expect("a revoked credential may be reconnected");
        assert_eq!(
            basis,
            Basis::Revoked {
                home: home.path().to_path_buf(),
                pin: first.pin.clone()
            }
        );
        // The pinned Station names another environment than the saved one.
        assert_eq!(
            reconnect_target(
                "this-computer",
                Some("another-environment"),
                Basis::Revoked {
                    home: home.path().to_path_buf(),
                    pin: first.pin.clone()
                },
                pinned_host::identify,
                never_confirm,
            )
            .err(),
            Some(ReconnectRefusal::EnvironmentChanged)
        );
        let (_, target, environment_id) = reconnect_target(
            "this-computer",
            Some(&first.environment_id),
            basis,
            pinned_host::identify,
            never_confirm,
        )
        .unwrap();
        assert_eq!(target.pin, first.pin);

        // Enrolling again with this install's key issues exactly one new
        // credential; the revoked one stays refused.
        let again = enroll_app(home.path(), &client_id, &key).unwrap();
        assert_eq!(again.environment_id, environment_id);
        assert_ne!(again.device_id, first.device_id);
        assert_eq!(probe_status(&host, &again.credential), Ok(200));
        assert_eq!(probe_status(&host, &first.credential), Ok(401));
        assert_eq!(
            station.command("devices")["issued"]
                .as_array()
                .unwrap()
                .len(),
            issued_before + 1
        );
    }

    /// An enrollment key for a test, signing as the app's key does.
    struct TestKey(ring::signature::EcdsaKeyPair);

    impl TestKey {
        fn generate() -> Self {
            use ring::signature::{EcdsaKeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
            let random = ring::rand::SystemRandom::new();
            let pkcs8 =
                EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &random).unwrap();
            Self(
                EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &random)
                    .unwrap(),
            )
        }

        fn sign(&self, message: &[u8]) -> Option<Vec<u8>> {
            self.0
                .sign(&ring::rand::SystemRandom::new(), message)
                .ok()
                .map(|signature| signature.as_ref().to_vec())
        }

        fn enroll(&self, home: &Path) -> pinned_host::Enrolled {
            use ring::signature::KeyPair as _;
            pinned_host::enroll(
                home,
                &pinned_host::EnrollmentInput {
                    client_id: &uuid::Uuid::new_v4().to_string(),
                    device_name: "Station app",
                    purpose: pinned_host::EnrollmentPurpose::Desktop,
                    device_public_key: self.0.public_key().as_ref(),
                    expected_pin: None,
                },
                &|message| self.sign(message),
            )
            .expect("enrollment succeeds")
        }
    }

    #[test]
    fn an_unsaved_reconnect_is_revoked_with_its_own_credential_and_key() {
        let home = station_home();
        let _station = Station::start(home.path());
        let key = TestKey::generate();
        let issued = key.enroll(home.path());
        let host = pinned_host::resolve(home.path(), Some(&issued.pin)).unwrap();
        assert_eq!(probe_status(&host, &issued.credential), Ok(200));
        let enrollment = HostEnrollment {
            client_instance_id: uuid::Uuid::new_v4().to_string(),
            home: home.path().to_path_buf(),
            origin: host.origin(),
            enrolled: issued,
        };
        // Another key cannot sign the revocation.
        let other = TestKey::generate();
        assert!(revoke_issued(&host, &enrollment, &|message| other.sign(message)).is_err());
        assert_eq!(
            probe_status(&host, &enrollment.enrolled.credential),
            Ok(200)
        );
        revoke_issued(&host, &enrollment, &|message| key.sign(message))
            .expect("the device revokes itself with its own key");
        assert_eq!(
            probe_status(&host, &enrollment.enrolled.credential),
            Ok(401)
        );
    }

    #[test]
    fn a_background_reader_gets_the_refusal_and_never_enrolls() {
        let home = station_home();
        let mut station = Station::start(home.path());
        let enrolled = enrolled_with_custody(home.path());
        let target = pinned_target(&enrolled, "https://127.0.0.1:1");
        let devices = station.command("devices");
        let device_id = devices["devices"][0]["id"].as_str().unwrap().to_owned();
        let issued = devices["issued"].as_array().unwrap().len();
        station.command(&format!("revoke {device_id}"));
        let agent = target.agent(ureq::Agent::config_builder().http_status_as_error(false));
        let status = agent
            .get(target.url(PROBE_PATH).unwrap().as_str())
            .header("Authorization", &format!("Bearer {}", enrolled.credential))
            .call()
            .unwrap()
            .status()
            .as_u16();
        assert_eq!(status, 401);
        assert_eq!(
            station.command("devices")["issued"]
                .as_array()
                .unwrap()
                .len(),
            issued
        );
    }

    #[test]
    fn a_changed_identity_is_trusted_only_after_the_persons_confirmation() {
        let home = station_home();
        let station = Station::start(home.path());
        let first = enroll_app(
            home.path(),
            &uuid::Uuid::new_v4().to_string(),
            &DeviceKey::generate(),
        )
        .unwrap();
        station.stop();
        std::fs::remove_dir_all(home.path().join("security")).unwrap();
        std::fs::remove_dir_all(home.path().join("runtime")).ok();
        let _replacement = Station::start(home.path());
        let new_pin = pinned_host::resolve(home.path(), None).unwrap().pin;
        assert_ne!(new_pin, first.pin);

        let basis = || {
            reconnect_basis(
                bound(home.path(), &first.pin, &first.credential),
                || None,
                |_, _| panic!("the credential went to a listener with another key"),
            )
            .unwrap()
        };
        assert_eq!(
            basis(),
            Basis::NeedsConfirmation {
                home: home.path().to_path_buf()
            }
        );
        let asked = RefCell::new(None);
        assert_eq!(
            reconnect_target(
                "this-computer",
                Some(&first.environment_id),
                basis(),
                pinned_host::identify,
                |confirmation| {
                    *asked.borrow_mut() = Some(confirmation.clone());
                    false
                },
            )
            .err(),
            Some(ReconnectRefusal::Declined)
        );
        let asked = asked.into_inner().expect("the person was asked");
        assert_eq!(asked.station, "this-computer");
        assert_eq!(asked.home, home.path());
        assert_eq!(asked.pin, new_pin);
        // A replaced home is a new environment, and the dialog says so.
        assert!(asked.environment_changed);
        let message = asked.message();
        assert!(message.contains("this-computer"));
        assert!(message.contains(&home.path().display().to_string()));
        assert!(message.contains(&new_pin[..16]));
        assert!(message.contains("environment changed"));

        let (_, host, _) = reconnect_target(
            "this-computer",
            Some(&first.environment_id),
            basis(),
            pinned_host::identify,
            |_| true,
        )
        .expect("the person confirmed the new key");
        assert_eq!(host.pin, new_pin);
    }

    #[test]
    fn a_missing_binding_is_trusted_only_after_the_persons_confirmation() {
        let home = station_home();
        let _station = Station::start(home.path());
        let basis = reconnect_basis(
            None,
            || Some(home.path().to_path_buf()),
            |_, _| unreachable!(),
        )
        .unwrap();
        assert_eq!(
            basis,
            Basis::NeedsConfirmation {
                home: home.path().to_path_buf()
            }
        );
        let asked = Cell::new(false);
        assert_eq!(
            reconnect_target("this-computer", None, basis, pinned_host::identify, |c| {
                asked.set(true);
                assert!(!c.environment_changed);
                false
            })
            .err(),
            Some(ReconnectRefusal::Declined)
        );
        assert!(asked.get());
        assert_eq!(
            reconnect_basis(None, || None, |_, _| unreachable!()).err(),
            Some(ReconnectRefusal::Host(PinnedHostFailure::Unreachable))
        );
    }

    #[test]
    fn a_stopped_station_or_an_impostor_is_not_reconnected() {
        let home = station_home();
        let station = Station::start(home.path());
        let first = enroll_app(
            home.path(),
            &uuid::Uuid::new_v4().to_string(),
            &DeviceKey::generate(),
        )
        .unwrap();
        let host = pinned_host::resolve(home.path(), Some(&first.pin)).unwrap();
        station.stop();
        assert_eq!(
            reconnect_basis(
                bound(home.path(), &first.pin, &first.credential),
                || None,
                probe_status,
            )
            .err(),
            Some(ReconnectRefusal::Host(PinnedHostFailure::Unreachable))
        );
        let other = station_home();
        let mut impostor = Station::start(other.path());
        let port = pinned_host::resolve(other.path(), None).unwrap().tls_port;
        assert_eq!(
            probe_status(&host.on_port(port), &first.credential),
            Err(PinnedHostFailure::IdentityMismatch)
        );
        assert_eq!(impostor.command("devices")["issued"], serde_json::json!([]));
    }

    // The replacement's own steps, against a store in memory.

    fn store_with(reference: &NativeCredentialReference) -> CredentialProfileStore {
        let mut store: CredentialProfileStore = serde_json::from_value(serde_json::json!({
            "schemaVersion": 1,
            "revision": 4,
            "defaultProfile": null,
            "profiles": [],
            "projectProfiles": {}
        }))
        .unwrap();
        for name in ["this-computer", "remote"] {
            let mut profile = pinned_local_service::enrolled_profile(
                name,
                "https://127.0.0.1:4100",
                reference,
                "environment",
                &uuid::Uuid::new_v4().to_string(),
                1.0,
            );
            profile.configuration_state = "configured".into();
            store.profiles.push(profile);
        }
        store
    }

    fn reference(id: &str) -> NativeCredentialReference {
        NativeCredentialReference {
            kind: "station-bearer".into(),
            id: format!("{REFERENCE_PREFIX}{id}"),
        }
    }

    struct Fake {
        store: RefCell<CredentialProfileStore>,
        fail_write: Cell<Option<u64>>,
        fail_commit: bool,
        committed: Cell<bool>,
        forgotten: Cell<bool>,
        revoked: Cell<u32>,
    }

    impl Fake {
        fn new(store: CredentialProfileStore) -> Self {
            Self {
                store: RefCell::new(store),
                fail_write: Cell::new(None),
                fail_commit: false,
                committed: Cell::new(false),
                forgotten: Cell::new(false),
                revoked: Cell::new(0),
            }
        }

        fn run(&self, new: &NativeCredentialReference) -> Result<(), NativeCommandError> {
            let start = self.store.borrow().clone();
            replace_credential(
                &start,
                "this-computer",
                new,
                "environment",
                "11111111-1111-4111-8111-111111111111",
                "handle",
                &ReplaceOperations {
                    read: &|| Ok(self.store.borrow().clone()),
                    write: &|contents, expected, _| {
                        let current = self.store.borrow().revision;
                        if current != expected {
                            return Err("revision moved".into());
                        }
                        // One injected failure; the undo's own write proceeds.
                        if self.fail_write.get() == Some(expected) {
                            self.fail_write.set(None);
                            return Err("write refused".into());
                        }
                        *self.store.borrow_mut() = serde_json::from_str(&contents).unwrap();
                        Ok(())
                    },
                    commit: &|_| {
                        if self.fail_commit {
                            Err("keychain locked".into())
                        } else {
                            self.committed.set(true);
                            Ok(())
                        }
                    },
                    forget_pending: &|_| self.forgotten.set(true),
                    revoke: &|| {
                        self.revoked.set(self.revoked.get() + 1);
                        Ok(())
                    },
                    now: 2.0,
                },
            )
        }

        fn profile(&self) -> crate::CredentialProfile {
            self.store.borrow().profiles[0].clone()
        }
    }

    #[test]
    fn a_saved_reconnect_replaces_only_that_stations_credential() {
        let old = reference("old");
        let new = reference("new");
        let fake = Fake::new(store_with(&old));
        fake.run(&new).unwrap();
        let profile = fake.profile();
        assert_eq!(profile.credential_ref.as_ref(), Some(&new));
        assert_eq!(profile.configuration_state, "configured");
        assert_eq!(profile.endpoint, "https://127.0.0.1:4100");
        assert_eq!(
            fake.store.borrow().profiles[1].credential_ref.as_ref(),
            Some(&old)
        );
        assert_eq!(fake.store.borrow().revision, 6);
        assert_eq!(fake.revoked.get(), 0);
        assert!(!fake.forgotten.get());
    }

    #[test]
    fn a_reconnect_that_cannot_write_changes_nothing_and_revokes_the_new_device() {
        let old = reference("old");
        let fake = Fake::new(store_with(&old));
        fake.fail_write.set(Some(4));
        assert!(fake.run(&reference("new")).is_err());
        assert_eq!(fake.profile().credential_ref.as_ref(), Some(&old));
        assert_eq!(fake.profile().configuration_state, "configured");
        assert_eq!(fake.store.borrow().revision, 4);
        assert!(!fake.committed.get());
        assert!(fake.forgotten.get());
        assert_eq!(fake.revoked.get(), 1);
    }

    #[test]
    fn a_saved_station_changed_meanwhile_is_not_overwritten() {
        let old = reference("old");
        let fake = Fake::new(store_with(&old));
        let start = fake.store.borrow().clone();
        // Another writer moves the store on after the reconnect read it.
        fake.store.borrow_mut().revision = 5;
        let result = replace_credential(
            &start,
            "this-computer",
            &reference("new"),
            "environment",
            "11111111-1111-4111-8111-111111111111",
            "handle",
            &ReplaceOperations {
                read: &|| Ok(fake.store.borrow().clone()),
                write: &|_, expected, _| {
                    if fake.store.borrow().revision == expected {
                        Ok(())
                    } else {
                        Err("revision moved".into())
                    }
                },
                commit: &|_| panic!("nothing is committed over a moved store"),
                forget_pending: &|_| fake.forgotten.set(true),
                revoke: &|| {
                    fake.revoked.set(fake.revoked.get() + 1);
                    Ok(())
                },
                now: 2.0,
            },
        );
        assert!(result.is_err());
        assert_eq!(fake.profile().credential_ref.as_ref(), Some(&old));
        assert_eq!(fake.revoked.get(), 1);
    }

    #[test]
    fn a_reconnect_whose_keychain_commit_fails_is_cleared_and_revoked() {
        let old = reference("old");
        let fake = Fake {
            fail_commit: true,
            ..Fake::new(store_with(&old))
        };
        let error = fake.run(&reference("new")).unwrap_err();
        assert_eq!(error.code, "credential_replacement_write_failed");
        let profile = fake.profile();
        // Not left naming a credential the keychain never received.
        assert_eq!(profile.credential_ref, None);
        assert_eq!(profile.configuration_state, "unconfigured");
        assert_eq!(
            fake.store.borrow().profiles[1].credential_ref.as_ref(),
            Some(&old)
        );
        assert!(fake.forgotten.get());
        assert_eq!(fake.revoked.get(), 1);
        // A cleared saved Station can still be reconnected.
        assert!(reconnectable(&profile));
    }

    #[test]
    fn a_reconnect_whose_last_write_fails_retires_the_committed_credential() {
        let old = reference("old");
        let fake = Fake::new(store_with(&old));
        // The second write (expected revision 5) fails after the commit.
        fake.fail_write.set(Some(5));
        let error = fake.run(&reference("new")).unwrap_err();
        // Told apart from a credential that never reached the keychain.
        assert_eq!(error.code, "credential_replacement_publish_failed");
        assert!(fake.committed.get());
        let profile = fake.profile();
        // Clearing the reference retires the committed keychain entry.
        assert_eq!(profile.credential_ref, None);
        assert_eq!(profile.configuration_state, "unconfigured");
        assert_eq!(fake.revoked.get(), 1);
    }

    #[test]
    fn only_saved_stations_of_this_kind_are_reconnectable() {
        let mut profile = store_with(&reference("old")).profiles[0].clone();
        assert!(reconnectable(&profile));
        profile.credential_ref = Some(NativeCredentialReference {
            kind: "station-bearer".into(),
            id: "paired:other".into(),
        });
        assert!(!reconnectable(&profile));
        profile.credential_ref = None;
        assert!(reconnectable(&profile));
        profile.endpoint = "https://example.com:4100".into();
        assert!(!reconnectable(&profile));
        profile.endpoint = "https://127.0.0.1:4100".into();
        profile.setup_source = "local".into();
        assert!(!reconnectable(&profile));
    }

    #[test]
    fn a_failed_save_whose_revocation_fails_says_so_and_still_cleans_up() {
        let old = reference("old");
        let store = store_with(&old);
        let current = RefCell::new(store.clone());
        let forgotten = Cell::new(false);
        let result = replace_credential(
            &store,
            "this-computer",
            &reference("new"),
            "environment",
            "11111111-1111-4111-8111-111111111111",
            "handle",
            &ReplaceOperations {
                read: &|| Ok(current.borrow().clone()),
                write: &|contents, expected, _| {
                    assert_eq!(current.borrow().revision, expected);
                    *current.borrow_mut() = serde_json::from_str(&contents).unwrap();
                    Ok(())
                },
                commit: &|_| Err("keychain locked".into()),
                forget_pending: &|_| forgotten.set(true),
                revoke: &|| Err("Station could not be reached (unreachable)".into()),
                now: 2.0,
            },
        );
        let error = result.unwrap_err();
        assert_eq!(error.code, "local_service_reconnect_unrevoked");
        assert_eq!(error.message, "reconnect:unrevoked");
        // The keychain cleanup ran anyway.
        let profile = current.borrow().profiles[0].clone();
        assert_eq!(profile.credential_ref, None);
        assert_eq!(profile.configuration_state, "unconfigured");
        assert!(forgotten.get());
    }
}
