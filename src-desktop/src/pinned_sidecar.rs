//! The app-only sidecar over its pinned listener (#6019,
//! `docs/design/local-host-trust.md`, "App-only (sidecar) mode").
//!
//! The sidecar is this app's own child. When its `pinned-local-host` preview
//! is on, the readiness line it writes on the stdout pipe only this app holds
//! carries the pinned listener's port and the identity pin
//! (`src-server/runtime/bootstrap/readiness-handshake.ts`). The app keeps the
//! line of the current child generation and nothing else, and trusts it only
//! after three checks: the pin is the one in the home's owner-only identity
//! certificate, the port is the one the home publishes, and a handshake
//! pinned to that key succeeds on the port the child itself reported.
//!
//! Two things use it:
//!
//! - **The startup proof** ([`startup_proof`]). With a readiness pin the
//!   proof is that handshake, and the Station must name the environment the
//!   owned local profile records. Without one, a home that took the
//!   local-host cutover cannot be proven (its per-boot secret and the
//!   exchanges that accept it are gone), so startup refuses with a recovery
//!   step; any other home keeps the existing per-boot secret proof. The
//!   choice is made before anything is sent, and neither path falls back to
//!   the other.
//! - **The owned local profile** ([`provision_owned_profile`]). On a home
//!   that took the cutover, the channel's own saved local Station is enrolled
//!   once over the sidecar's pinned listener, under the same saved Station, so
//!   no second entry appears for it. A host-enrolled credential it already
//!   holds is kept; reconnecting after a revocation is the person's choice.
//!
//! Nothing here reads the per-boot secret, and nothing falls back to it.

use crate::pinned_host::{self, PinnedHost, PinnedHostFailure};
use crate::pinned_local_service::{self, NotOffered, REFERENCE_PREFIX};
use crate::{CredentialProfileStore, NativeCommandError, NativeCredentialReference};
use serde::Deserialize;
use std::path::Path;
use std::sync::Mutex;

/// The record the server writes when a home takes the local-host cutover
/// (`src-server/security/local-host-cutover.ts`). Anything at the path counts,
/// as the server reads it: a link or an unreadable file is not "no cutover".
const CUTOVER_FILE: &str = "local-host-cutover.json";

/// What a person does when a home that took the cutover runs with its
/// private connection off.
pub(crate) const CUT_OVER_PREVIEW_OFF: &str = "This Station accepts the app only over its private connection, which is off. Run \u{201c}station open\u{201d} and follow its steps to turn Private connection for the Station app back on, then restart Station.";

/// Whether the home took the local-host cutover.
///
/// Only a path that does not exist is "no cutover", as the server reads it:
/// a permission or I/O error, a link or a directory there counts as one, so
/// an unreadable record never sends the app back to the secret.
pub(crate) fn home_is_cut_over(home: &Path) -> bool {
    cutover_recorded(std::fs::symlink_metadata(
        home.join("security").join(CUTOVER_FILE),
    ))
}

fn cutover_recorded(lookup: std::io::Result<std::fs::Metadata>) -> bool {
    !matches!(lookup, Err(error) if error.kind() == std::io::ErrorKind::NotFound)
}

/// What the current child's readiness line said about its pinned listener.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ReadinessPin {
    pub(crate) tls_port: u16,
    pub(crate) pin: String,
}

/// The readiness pin of one sidecar generation. Only the latest generation's
/// line is kept, and a line without a pin clears it.
static READINESS: Mutex<Option<(u64, ReadinessPin)>> = Mutex::new(None);

/// Parses the pinned half of a readiness line, or `None` when the line is
/// not a readiness line or carries no well-formed pin and port.
pub(crate) fn parse_readiness_pin(line: &str) -> Option<ReadinessPin> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Line {
        event: String,
        tls_port: Option<u64>,
        pin: Option<String>,
    }
    let line: Line = serde_json::from_str(line.trim()).ok()?;
    if line.event != "listening" {
        return None;
    }
    let tls_port = u16::try_from(line.tls_port?)
        .ok()
        .filter(|port| *port != 0)?;
    let pin = line.pin.filter(|pin| {
        pin.len() == 43
            && pin
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    })?;
    Some(ReadinessPin { tls_port, pin })
}

/// Records what generation `generation`'s readiness line said. Called by the
/// sidecar's stdout reader for every readiness line.
pub(crate) fn record_readiness(generation: u64, line: &str) {
    if crate::bundled_server_state::parse_listening_line(line).is_none() {
        return;
    }
    let mut current = READINESS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if current
        .as_ref()
        .is_some_and(|(recorded, _)| *recorded > generation)
    {
        return;
    }
    *current = parse_readiness_pin(line).map(|pin| (generation, pin));
}

/// The readiness pin of `generation`, if its line carried one.
pub(crate) fn readiness_for(generation: u64) -> Option<ReadinessPin> {
    READINESS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .as_ref()
        .filter(|(recorded, _)| *recorded == generation)
        .map(|(_, pin)| pin.clone())
}

/// The sidecar's pinned host, trusted only when the pipe and the home
/// agree: the home's identity certificate has the pin the child reported,
/// and the home publishes the port the child reported. The handshake that
/// proves the key comes after, in [`sidecar_target`].
pub(crate) fn verify_readiness(
    home: &Path,
    readiness: &ReadinessPin,
) -> Result<PinnedHost, PinnedHostFailure> {
    let host = pinned_host::resolve(home, Some(&readiness.pin))?;
    if host.tls_port != readiness.tls_port {
        return Err(PinnedHostFailure::Unreachable);
    }
    Ok(host)
}

/// The sidecar's pinned host and the environment its handshake names, from
/// the current child's readiness line. `identify` is the pinned handshake; it
/// carries no credential.
pub(crate) fn sidecar_target(
    home: &Path,
    readiness: Option<ReadinessPin>,
    identify: impl FnOnce(&PinnedHost) -> Result<String, PinnedHostFailure>,
) -> Result<(PinnedHost, String), NotOffered> {
    // A readiness line without a pin is a sidecar whose preview is off, or
    // one too old to have the listener.
    let readiness = readiness.ok_or(NotOffered::Host(PinnedHostFailure::PreviewDisabled))?;
    let host = verify_readiness(home, &readiness).map_err(NotOffered::Host)?;
    let environment_id = identify(&host).map_err(NotOffered::Host)?;
    Ok((host, environment_id))
}

/// How the current sidecar generation proves it is the Station this app
/// started.
#[derive(Debug, Eq, PartialEq)]
pub(crate) enum StartupProof {
    /// The pinned handshake proved it; nothing else is sent.
    Pinned,
    /// No readiness pin and no cutover: the existing proof, which presents
    /// the home's per-boot secret with the instance, boot and environment.
    PerBootSecret,
}

/// Decides and, when pinned, performs the startup proof for the generation
/// whose readiness line is `readiness`. `saved_environment` is the owned
/// local profile's environment.
pub(crate) fn startup_proof(
    home: &Path,
    readiness: Option<ReadinessPin>,
    saved_environment: &str,
    identify: impl FnOnce(&PinnedHost) -> Result<String, PinnedHostFailure>,
) -> Result<StartupProof, String> {
    if readiness.is_none() {
        return if home_is_cut_over(home) {
            Err(CUT_OVER_PREVIEW_OFF.to_string())
        } else {
            Ok(StartupProof::PerBootSecret)
        };
    }
    let (_, environment_id) = sidecar_target(home, readiness, identify).map_err(|reason| {
        format!(
            "Desktop startup pinned proof refused the sidecar ({}).",
            reason.code()
        )
    })?;
    if environment_id != saved_environment {
        return Err(
            "Desktop startup pinned proof found another environment than the local profile records."
                .to_string(),
        );
    }
    Ok(StartupProof::Pinned)
}

/// What the owned local profile needs on a home that took the cutover.
#[derive(Debug, Eq, PartialEq)]
pub(crate) enum OwnedProfilePlan {
    /// It holds a host-enrolled credential: keep it.
    Keep,
    /// The sidecar reported no pinned listener: the preview is off.
    PrivateConnectionOff,
    /// Enroll once over the sidecar's pinned listener.
    Enroll,
}

pub(crate) fn owned_profile_plan(
    credential: Option<&NativeCredentialReference>,
    readiness: Option<&ReadinessPin>,
) -> OwnedProfilePlan {
    if credential.is_some_and(pinned_local_service::is_host_enrolled) {
        OwnedProfilePlan::Keep
    } else if readiness.is_none() {
        OwnedProfilePlan::PrivateConnectionOff
    } else {
        OwnedProfilePlan::Enroll
    }
}

/// Enrolls the channel's own saved local Station once over the sidecar's
/// pinned listener, on a home that took the cutover. The caller has already
/// proven this desktop owns that profile and its running sidecar.
#[allow(clippy::too_many_arguments)]
pub(crate) fn provision_owned_profile(
    app: &tauri::AppHandle,
    authority: &crate::NativeProfileAuthority,
    pending: &crate::NativePendingPairingCredentials,
    store: &CredentialProfileStore,
    profile_name: &str,
    home: &Path,
    readiness: Option<ReadinessPin>,
) -> Result<(), NativeCommandError> {
    let profile = crate::selected_profile_from_store(store, profile_name)?;
    let profile_name = profile.name.clone();
    // A host-enrolled credential is kept. If the Station revoked it, the
    // saved Station shows Reconnect; nothing enrolls again on its own.
    match owned_profile_plan(profile.credential_ref.as_ref(), readiness.as_ref()) {
        // The same answer the per-boot secret path gives a credential it keeps,
        // so the renderer neither refreshes nor treats it as a new grant.
        OwnedProfilePlan::Keep => {
            return Err(NativeCommandError::new(
                "local_profile_already_provisioned",
                "the selected Station keeps its credential for this computer's private connection",
            ))
        }
        OwnedProfilePlan::PrivateConnectionOff => {
            return Err(NativeCommandError::new(
                "local_profile_private_connection_off",
                CUT_OVER_PREVIEW_OFF,
            ))
        }
        OwnedProfilePlan::Enroll => {}
    }
    let (host, environment_id) = sidecar_target(home, readiness, pinned_host::identify)
        .map_err(pinned_local_service::command_error)?;
    if profile
        ._environment_id
        .as_deref()
        .is_some_and(|saved| saved != environment_id)
    {
        return Err(NativeCommandError::new(
            "local_profile_not_owned",
            "the local Station names another environment than this saved Station",
        ));
    }
    // The saved Station keeps its plain endpoint; the broker reaches the
    // pinned listener through the credential's binding, not the endpoint.
    let saved_origin = crate::exact_origin(&profile.endpoint)?;
    // The client id changes once here, with the credential kind. The host
    // binds a host-enrolled client id to the key it first enrolled with, and
    // this install's id for that key is derived from the install and the key
    // (`client_id_for`), so the earlier credential's id cannot be carried
    // over. Every
    // later enrollment of this install with this home, such as a reconnect,
    // derives the same id from the same key, so the id is stable from here.
    let enrollment = pinned_local_service::enroll_with(app, home, &host, &environment_id)?
        .for_saved_origin(saved_origin);
    let reference = NativeCredentialReference {
        kind: "station-bearer".to_string(),
        id: format!("{REFERENCE_PREFIX}{}", uuid::Uuid::new_v4()),
    };
    let revoke = || crate::pinned_reconnect::revoke_with_install_key(app, home, &host, &enrollment);
    let handle = match pinned_local_service::stage_pending(pending, &enrollment, &reference) {
        Ok(handle) => handle,
        Err(error) => {
            if let Err(revoked) = revoke() {
                log::warn!("could not revoke an unsaved local enrollment: {revoked}");
            }
            return Err(error);
        }
    };
    crate::pinned_reconnect::replace_credential(
        store,
        &profile_name,
        &reference,
        &enrollment.enrolled.environment_id,
        &enrollment.client_instance_id,
        &handle,
        &crate::pinned_reconnect::ReplaceOperations {
            read: &|| {
                crate::parse_station_profile_store(&crate::read_station_profile_contents(app)?)
            },
            write: &|contents, expected, pairing| {
                crate::station_profile_store_write_internal(
                    app, authority, pending, contents, expected, pairing,
                )
            },
            commit: &|handle| {
                crate::credential_vault_commit_pairing_internal(app, authority, pending, handle)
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
    // As the per-boot secret path does after replacing the credential: the
    // native authority follows the saved Station to its new reference, so the
    // broker's next request goes over the pinned listener.
    crate::station_profile_authorize_active_internal(app, authority, &profile_name)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pinned_host::tests::{enroll_app, station_home, DeviceKey, Station};

    fn line(tls_port: serde_json::Value, pin: serde_json::Value) -> String {
        serde_json::json!({
            "event": "listening",
            "port": 4100,
            "host": "127.0.0.1",
            "tlsPort": tls_port,
            "pin": pin,
        })
        .to_string()
    }

    #[test]
    fn only_a_well_formed_readiness_line_names_a_pin() {
        let pin = "a".repeat(43);
        assert_eq!(
            parse_readiness_pin(&line(4101.into(), pin.clone().into())),
            Some(ReadinessPin {
                tls_port: 4101,
                pin: pin.clone()
            })
        );
        // The line the server writes with its preview off.
        assert_eq!(
            parse_readiness_pin(r#"{"event":"listening","port":4100,"host":"127.0.0.1"}"#),
            None
        );
        assert_eq!(
            parse_readiness_pin(&line(0.into(), pin.clone().into())),
            None
        );
        assert_eq!(
            parse_readiness_pin(&line(70000.into(), pin.clone().into())),
            None
        );
        assert_eq!(
            parse_readiness_pin(&line(4101.into(), "short".into())),
            None
        );
        assert_eq!(
            parse_readiness_pin(&line(4101.into(), format!("{}/", "a".repeat(42)).into())),
            None
        );
        assert_eq!(
            parse_readiness_pin(
                &serde_json::json!({"event":"other","tlsPort":4101,"pin":pin}).to_string()
            ),
            None
        );
    }

    #[test]
    fn only_the_current_generations_pin_is_kept() {
        let pin = "b".repeat(43);
        record_readiness(7, &line(4101.into(), pin.clone().into()));
        assert_eq!(readiness_for(7).map(|ready| ready.tls_port), Some(4101));
        assert_eq!(readiness_for(6), None);
        // A late line from an earlier child changes nothing.
        record_readiness(6, &line(4999.into(), pin.clone().into()));
        assert_eq!(readiness_for(7).map(|ready| ready.tls_port), Some(4101));
        // The next child's line without a pin clears it.
        record_readiness(8, r#"{"event":"listening","port":4100,"host":"127.0.0.1"}"#);
        assert_eq!(readiness_for(7), None);
        assert_eq!(readiness_for(8), None);
        // Output that is not a readiness line is ignored.
        record_readiness(9, &line(4102.into(), pin.clone().into()));
        record_readiness(9, "Station listening on 4100");
        assert_eq!(readiness_for(9).map(|ready| ready.tls_port), Some(4102));
    }

    /// What the production host reports on its pipe, against its home.
    fn readiness_of(station_home: &Path) -> ReadinessPin {
        let host = pinned_host::resolve(station_home, None).unwrap();
        ReadinessPin {
            tls_port: host.tls_port,
            pin: host.pin,
        }
    }

    #[test]
    fn the_sidecar_is_trusted_only_when_pipe_home_and_handshake_agree() {
        let home = station_home();
        let mut station = Station::start(home.path());
        let readiness = readiness_of(home.path());

        let (host, environment_id) =
            sidecar_target(home.path(), Some(readiness.clone()), pinned_host::identify)
                .expect("the pipe, the home and the handshake agree");
        assert_eq!(host.pin, readiness.pin);
        assert!(!environment_id.is_empty());
        // The handshake sent no credential and minted nothing.
        assert_eq!(station.command("devices")["issued"], serde_json::json!([]));

        // Enrolling under that pin succeeds once a person asks.
        let enrolled = enroll_app(
            home.path(),
            &uuid::Uuid::new_v4().to_string(),
            &DeviceKey::generate(),
        )
        .unwrap();
        assert_eq!(enrolled.pin, readiness.pin);
        assert_eq!(enrolled.environment_id, environment_id);

        // A pipe whose pin is not the home's.
        let wrong_pin = ReadinessPin {
            pin: "c".repeat(43),
            ..readiness.clone()
        };
        assert_eq!(
            sidecar_target(home.path(), Some(wrong_pin), |_| panic!(
                "a mismatched pin reached the handshake"
            ))
            .err(),
            Some(NotOffered::Host(PinnedHostFailure::IdentityChanged))
        );
        // A pipe whose port is not the one the home publishes.
        let wrong_port = ReadinessPin {
            tls_port: readiness.tls_port.wrapping_add(1).max(1),
            ..readiness.clone()
        };
        assert_eq!(
            sidecar_target(home.path(), Some(wrong_port), |_| panic!(
                "a mismatched port reached the handshake"
            ))
            .err(),
            Some(NotOffered::Host(PinnedHostFailure::Unreachable))
        );
        // No pin on the pipe: the preview is off, and nothing connects.
        assert_eq!(
            sidecar_target(home.path(), None, |_| panic!("no pin, no handshake")).err(),
            Some(NotOffered::Host(PinnedHostFailure::PreviewDisabled))
        );
    }

    #[test]
    fn a_listener_that_cannot_prove_the_key_is_not_the_sidecar() {
        let home = station_home();
        let station = Station::start(home.path());
        let readiness = readiness_of(home.path());
        let host = verify_readiness(home.path(), &readiness).unwrap();
        station.stop();
        // The home withdrew its port when its Station stopped.
        assert_eq!(
            verify_readiness(home.path(), &readiness).err(),
            Some(PinnedHostFailure::Unreachable)
        );
        // Another Station answers on a port the pipe might have named.
        let other = station_home();
        let mut impostor = Station::start(other.path());
        let impostor_port = pinned_host::resolve(other.path(), None).unwrap().tls_port;
        assert_eq!(
            pinned_host::identify(&host.on_port(impostor_port)).err(),
            Some(PinnedHostFailure::IdentityMismatch)
        );
        assert_eq!(impostor.command("devices")["issued"], serde_json::json!([]));
    }

    #[test]
    fn the_startup_proof_is_the_pinned_handshake_and_follows_a_restart() {
        let home = station_home();
        let station = Station::start(home.path());
        let readiness = readiness_of(home.path());
        let host = verify_readiness(home.path(), &readiness).unwrap();
        let environment = pinned_host::identify(&host).unwrap();

        assert_eq!(
            startup_proof(
                home.path(),
                Some(readiness.clone()),
                &environment,
                pinned_host::identify
            ),
            Ok(StartupProof::Pinned)
        );
        // Another environment than the owned profile records.
        assert!(startup_proof(
            home.path(),
            Some(readiness.clone()),
            "another-environment",
            pinned_host::identify
        )
        .is_err());

        // The sidecar restarts: the earlier generation's line proves nothing.
        station.stop();
        let _restarted = Station::start(home.path());
        let next = readiness_of(home.path());
        assert_eq!(next.pin, readiness.pin);
        assert_ne!(next.tls_port, readiness.tls_port);
        assert!(startup_proof(
            home.path(),
            Some(readiness.clone()),
            &environment,
            |_| panic!("a stale port reached the handshake")
        )
        .is_err());
        assert_eq!(
            startup_proof(home.path(), Some(next), &environment, pinned_host::identify),
            Ok(StartupProof::Pinned)
        );
    }

    #[test]
    fn without_a_readiness_pin_only_a_home_that_never_cut_over_uses_the_per_boot_secret_proof() {
        let home = station_home();
        let never = |_: &PinnedHost| -> Result<String, PinnedHostFailure> {
            panic!("no pin, no handshake")
        };
        assert_eq!(
            startup_proof(home.path(), None, "environment", never),
            Ok(StartupProof::PerBootSecret)
        );
        let security = home.path().join("security");
        std::fs::create_dir_all(&security).unwrap();
        std::fs::write(security.join(CUTOVER_FILE), "{}").unwrap();
        assert!(home_is_cut_over(home.path()));
        assert_eq!(
            startup_proof(home.path(), None, "environment", never),
            Err(CUT_OVER_PREVIEW_OFF.to_string())
        );
        // Anything at the path counts, as the server reads it.
        std::fs::remove_file(security.join(CUTOVER_FILE)).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/nonexistent", security.join(CUTOVER_FILE)).unwrap();
            assert!(home_is_cut_over(home.path()));
        }
    }

    #[test]
    fn the_owned_profile_enrolls_once_and_keeps_a_host_enrolled_credential() {
        let readiness = ReadinessPin {
            tls_port: 4101,
            pin: "a".repeat(43),
        };
        let host_enrolled = NativeCredentialReference {
            kind: "station-bearer".into(),
            id: format!("{REFERENCE_PREFIX}one"),
        };
        let earlier = NativeCredentialReference {
            kind: "station-bearer".into(),
            id: "paired:one".into(),
        };
        assert_eq!(
            owned_profile_plan(Some(&host_enrolled), Some(&readiness)),
            OwnedProfilePlan::Keep
        );
        assert_eq!(
            owned_profile_plan(Some(&host_enrolled), None),
            OwnedProfilePlan::Keep
        );
        assert_eq!(
            owned_profile_plan(Some(&earlier), Some(&readiness)),
            OwnedProfilePlan::Enroll
        );
        assert_eq!(
            owned_profile_plan(None, Some(&readiness)),
            OwnedProfilePlan::Enroll
        );
        assert_eq!(
            owned_profile_plan(Some(&earlier), None),
            OwnedProfilePlan::PrivateConnectionOff
        );
    }

    #[test]
    fn only_a_missing_record_is_no_cutover() {
        use std::io::{Error, ErrorKind};
        assert!(!cutover_recorded(Err(Error::from(ErrorKind::NotFound))));
        // The server counts every other failure as a cutover; so does the app.
        assert!(cutover_recorded(Err(Error::from(
            ErrorKind::PermissionDenied
        ))));
        assert!(cutover_recorded(Err(Error::other("I/O error"))));
        let home = station_home();
        assert!(cutover_recorded(std::fs::symlink_metadata(home.path())));

        // A record the app may not look at counts too.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let security = home.path().join("security");
            std::fs::create_dir_all(&security).unwrap();
            std::fs::write(security.join(CUTOVER_FILE), "{}").unwrap();
            std::fs::set_permissions(&security, std::fs::Permissions::from_mode(0o000)).unwrap();
            let unreadable = home_is_cut_over(home.path());
            std::fs::set_permissions(&security, std::fs::Permissions::from_mode(0o700)).unwrap();
            assert!(unreadable);
        }
    }

    fn owned_store() -> CredentialProfileStore {
        crate::parse_station_profile_store(
            r#"{
              "schemaVersion":1,"revision":3,"defaultProfile":"local","projectProfiles":{},
              "profiles":[
                {"schemaVersion":1,"name":"local","endpoint":"http://127.0.0.1:3141","credentialRef":{"kind":"station-bearer","id":"paired:old"},"environmentId":"environment-local","clientInstanceId":"11111111-1111-4111-8111-111111111111","setupSource":"local","configurationState":"configured","localService":{"instanceId":"inst","baseDir":"/home/station","serverPort":3141,"uiPort":3000},"createdAt":1,"updatedAt":1},
                {"schemaVersion":1,"name":"remote","endpoint":"https://station.example","credentialRef":{"kind":"station-bearer","id":"remote-token"},"environmentId":"environment-remote","setupSource":"hosted","configurationState":"configured","createdAt":1,"updatedAt":1}
              ]
            }"#,
        )
        .unwrap()
    }

    fn issued(listener_origin: &str) -> pinned_local_service::HostEnrollment {
        pinned_local_service::HostEnrollment {
            enrolled: pinned_host::Enrolled {
                environment_id: "environment-local".into(),
                device_id: "device-1".into(),
                device_name: "Station app".into(),
                device_kind: "device".into(),
                credential: zeroize::Zeroizing::new("bearer".into()),
                pin: "p".repeat(43),
            },
            client_instance_id: "22222222-2222-4222-8222-222222222222".into(),
            home: std::path::PathBuf::from("/home/station"),
            origin: listener_origin.into(),
        }
    }

    /// The migration's saved-Station writes, checked by the same matcher
    /// the native store writer applies to a pending pairing.
    #[test]
    fn the_cutover_migration_keeps_the_saved_station_and_changes_its_client_id_once() {
        let store = owned_store();
        let pending = crate::NativePendingPairingCredentials::default();
        let reference = NativeCredentialReference {
            kind: "station-bearer".into(),
            id: format!("{REFERENCE_PREFIX}new"),
        };
        let enrollment = issued("https://127.0.0.1:4101");
        let requires_auth: CredentialProfileStore = serde_json::from_str(
            &crate::pinned_reconnect::replaced_store(
                &store,
                4,
                "local",
                Some((
                    &reference,
                    &enrollment.enrolled.environment_id,
                    &enrollment.client_instance_id,
                )),
                "requires-auth",
                2.0,
            )
            .unwrap(),
        )
        .unwrap();
        let matches = |enrollment: &pinned_local_service::HostEnrollment| {
            let handle =
                pinned_local_service::stage_pending(&pending, enrollment, &reference).unwrap();
            let map = pending.0.lock().unwrap();
            crate::pairing_profile_matches(&requires_auth, "local", &map[&handle], "requires-auth")
        };
        // Named by the listener's own origin, the pending pairing would not
        // match the saved Station, and the store writer would refuse it.
        assert!(matches(&enrollment).is_err());
        // Named by the saved Station's own endpoint, it matches.
        let saved_origin = crate::exact_origin(&store.profiles[0].endpoint).unwrap();
        let enrollment = enrollment.for_saved_origin(saved_origin);
        assert_eq!(matches(&enrollment), Ok(()));

        let before = &store.profiles[0];
        let after = &requires_auth.profiles[0];
        // The same saved Station: name, endpoint, setup and local service.
        assert_eq!(after.name, before.name);
        assert_eq!(after.endpoint, before.endpoint);
        assert_eq!(after.setup_source, "local");
        assert_eq!(
            serde_json::to_value(&after.local_service).unwrap(),
            serde_json::to_value(&before.local_service).unwrap()
        );
        assert_eq!(after.credential_ref.as_ref(), Some(&reference));
        // The client id changes once, with the credential kind.
        assert_ne!(after.client_instance_id, before.client_instance_id);
        assert_eq!(
            after.client_instance_id.as_deref(),
            Some(enrollment.client_instance_id.as_str())
        );
        // The default and every other saved Station are untouched.
        assert_eq!(requires_auth.default_profile.as_deref(), Some("local"));
        assert_eq!(
            serde_json::to_value(&requires_auth.profiles[1]).unwrap(),
            serde_json::to_value(&store.profiles[1]).unwrap()
        );

        // A later enrollment of this install with this home, such as a
        // reconnect, derives the same id from the same key: it stays.
        let later = NativeCredentialReference {
            kind: "station-bearer".into(),
            id: format!("{REFERENCE_PREFIX}later"),
        };
        let reconnected: CredentialProfileStore = serde_json::from_str(
            &crate::pinned_reconnect::replaced_store(
                &requires_auth,
                5,
                "local",
                Some((&later, "environment-local", &enrollment.client_instance_id)),
                "configured",
                3.0,
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(
            reconnected.profiles[0].client_instance_id,
            after.client_instance_id
        );
        assert_eq!(reconnected.profiles[0].name, "local");
        assert_eq!(reconnected.default_profile.as_deref(), Some("local"));
    }
}
