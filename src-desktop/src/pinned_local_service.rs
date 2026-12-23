//! Using the Station already running on this computer (#6020 L10) through
//! the pinned local listener (#6019, `docs/design/local-host-trust.md`).
//!
//! The app offers a running Station only when two things hold. The home's
//! instance registry names exactly one service whose process is proven to be
//! the one that registered (the birth check fails closed here, unlike the
//! writer fence). And a TLS handshake pinned to the home's identity key
//! succeeds, so a stale or reused entry, or a listener that is not this
//! Station, is never offered.
//!
//! Connecting is a person's action. It enrolls through [`pinned_host::enroll`],
//! keeps the credential in the keychain with its pin and home beside it, and
//! saves a Station whose credential the request broker sends only over a
//! connection that proves the pinned key. Nothing is read from the Station
//! home except the identity certificate, the published port and the
//! single-use request file this app writes.

use crate::native_device_custody::{self, HostBinding, NativeDeviceCustodyOwner};
use crate::native_proof_key_core::{
    proof_key_account, valid_app_identifier, KeyringSecretBackend, ProofKeyError, ProofKeyOwner,
    ProofKeyVaultCore,
};
use crate::pinned_host::{self, PinnedHost, PinnedHostFailure};
use crate::{
    CredentialProfile, CredentialProfileStore, NativeCommandError, NativeCredentialReference,
    RegistryBridgeFailure, RegistryInstanceEntry,
};
use crate::unsettled_update::unsettled_update;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Every credential issued by host enrollment has a reference in this
/// namespace, and only those are sent over the pinned listener.
pub(crate) const REFERENCE_PREFIX: &str = "host-enrolled:";
const ENROLLMENT_KEY_SERVICE: &str = "io.kontourai.station.host-enrollment-key";
const ENROLLMENT_KEY_PREFIX: &str = "host-enrollment-key:v1";
const PROFILE_NAME: &str = "this-computer";

pub(crate) fn is_host_enrolled(reference: &NativeCredentialReference) -> bool {
    // Case-insensitive: some credential stores match account names that way,
    // so a case variant of the prefix could name the same secret.
    reference.kind == "station-bearer"
        && reference
            .id
            .get(..REFERENCE_PREFIX.len())
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case(REFERENCE_PREFIX))
}

/// Refuses a host-enrolled credential on a path that does not pin the
/// listener. Call it wherever a bearer leaves the app by any other route.
pub(crate) fn refuse_unpinned(reference: &NativeCredentialReference) -> Result<(), String> {
    if is_host_enrolled(reference) {
        return Err(
            "this Station's credential is sent only over its pinned local connection".to_string(),
        );
    }
    Ok(())
}

/// Why the running Station is not offered. Each code is shown to the person
/// as a state, never as a fallback to another route.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum NotOffered {
    /// The registry names no live service for this home.
    NoService,
    /// More than one live service claims this home.
    AmbiguousService,
    /// The service's process could not be proven to be the one registered.
    UnverifiedService,
    /// The registry could not be read.
    RegistryUnavailable,
    /// Its update has not finished; it may be running right now.
    UpdateRunning,
    /// Its update failed and the earlier data was not put back. Starting it
    /// again can overwrite data, so no other reason's advice may be shown.
    UpdateUnfinished,
    Host(PinnedHostFailure),
}

impl NotOffered {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::NoService => "no-service",
            Self::AmbiguousService => "ambiguous-service",
            Self::UnverifiedService => "unverified-service",
            Self::RegistryUnavailable => "registry-unavailable",
            Self::UpdateRunning => "update-running",
            Self::UpdateUnfinished => "update-unfinished",
            Self::Host(failure) => failure.code(),
        }
    }
}

fn live_services(entries: &[RegistryInstanceEntry]) -> Vec<&RegistryInstanceEntry> {
    entries
        .iter()
        .filter(|entry| {
            entry.instance_type == "service" && entry.pid.is_some() && entry.pid_alive == Some(true)
        })
        .collect()
}

/// What a refusal is about, so its message can name it: this computer's own
/// Station folder, loopback address and service names. Nothing here is a
/// credential, and nothing is read that the offer did not already read.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RefusalSubject {
    /// A service command needs this too: with a name alone it looks in the
    /// command-line tool's own default folder.
    pub(crate) folder: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) address: Option<String>,
    /// The services this home's registry names: the running ones, or when
    /// none runs, the installed ones.
    pub(crate) services: Vec<String>,
    /// How to settle an unfinished update: `reopen` this app, which asks,
    /// `command` when the installed Station has it, or the `installer`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) settle: Option<&'static str>,
    /// The program that has the command, when `settle` is `command`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) program: Option<String>,
}

pub(crate) fn refusal_subject(
    reason: NotOffered,
    home: &Path,
    entries: &[RegistryInstanceEntry],
) -> RefusalSubject {
    let live = live_services(entries);
    let named: Vec<&RegistryInstanceEntry> = if live.is_empty() {
        entries
            .iter()
            .filter(|entry| entry.instance_type == "service")
            .collect()
    } else {
        live
    };
    RefusalSubject {
        folder: home.display().to_string(),
        address: (reason == NotOffered::Host(PinnedHostFailure::IdentityMismatch))
            .then(|| pinned_host::resolve(home, None).ok())
            .flatten()
            .map(|host| format!("127.0.0.1:{}", host.tls_port)),
        services: named.into_iter().map(|entry| entry.id.clone()).collect(),
        settle: None,
        program: None,
    }
}

/// Replaces any refusal while the home's update is unfinished: the others
/// name a restart, and a restart puts the earlier data back over the home.
/// `app_asks` is whether this app offers the choice when it starts.
pub(crate) fn unsettled_refusal(
    home: &Path,
    entries: &[RegistryInstanceEntry],
    app_asks: bool,
) -> Option<(NotOffered, RefusalSubject)> {
    let update = unsettled_update(home)?;
    let running = update.pending && !live_services(entries).is_empty();
    Some((
        if running {
            NotOffered::UpdateRunning
        } else {
            NotOffered::UpdateUnfinished
        },
        RefusalSubject {
            folder: home.display().to_string(),
            address: None,
            services: vec![update.instance],
            settle: (!running).then_some(match (app_asks, &update.recover_program) {
                (true, _) => "reopen",
                (false, Some(_)) => "command",
                (false, None) => "installer",
            }),
            program: update
                .recover_program
                .filter(|_| !running && !app_asks)
                .map(|program| program.display().to_string()),
        },
    ))
}

/// The registry half of the offer. `None` means this session has no
/// registry reader (a managed app with no local host installed); the pinned
/// handshake is then the only proof, and it is required either way.
pub(crate) fn assess_registry(
    registry: Option<Result<&[RegistryInstanceEntry], RegistryBridgeFailure>>,
) -> Result<(), NotOffered> {
    let Some(registry) = registry else {
        return Ok(());
    };
    let entries = registry.map_err(|_| NotOffered::RegistryUnavailable)?;
    match live_services(entries).as_slice() {
        [] => Err(NotOffered::NoService),
        [service] if service.identity_verified == Some(true) => Ok(()),
        [_] => Err(NotOffered::UnverifiedService),
        _ => Err(NotOffered::AmbiguousService),
    }
}

/// Both halves: the registry, then a handshake pinned to the home's key.
/// Returns the host and its environment id. Sends no credential.
pub(crate) fn assess(
    home: &Path,
    registry: Option<Result<&[RegistryInstanceEntry], RegistryBridgeFailure>>,
    identify: impl FnOnce(&PinnedHost) -> Result<String, PinnedHostFailure>,
) -> Result<(PinnedHost, String), NotOffered> {
    assess_registry(registry)?;
    let host = pinned_host::resolve(home, None).map_err(NotOffered::Host)?;
    let environment_id = identify(&host).map_err(NotOffered::Host)?;
    Ok((host, environment_id))
}

/// What the app shows about the Station running on this computer.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LocalServiceOffer {
    /// `available`, `connected` or `unavailable`.
    pub(crate) state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) reason: Option<&'static str>,
    /// The saved Station already connected to it, when `connected`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) profile_name: Option<String>,
    /// What an `unavailable` reason is about.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) subject: Option<RefusalSubject>,
}

impl LocalServiceOffer {
    fn unavailable(reason: NotOffered) -> Self {
        Self {
            state: "unavailable",
            reason: Some(reason.code()),
            profile_name: None,
            subject: None,
        }
    }
}

/// The saved Station already enrolled with this host, found by the binding
/// in the keychain rather than by anything the renderer can write.
pub(crate) fn enrolled_profile_for<'a>(
    store: &'a CredentialProfileStore,
    pin: &str,
    home: &Path,
    binding_of: impl Fn(&NativeCredentialReference) -> Option<HostBinding>,
) -> Option<&'a CredentialProfile> {
    store.profiles.iter().find(|profile| {
        profile.configuration_state == "configured"
            && profile.credential_ref.as_ref().is_some_and(|reference| {
                is_host_enrolled(reference)
                    && binding_of(reference)
                        .is_some_and(|binding| binding.pin == pin && binding.home == home)
            })
    })
}

/// A profile name that collides with no saved Station.
pub(crate) fn unused_profile_name(store: &CredentialProfileStore) -> String {
    let taken = |name: &str| {
        store
            .profiles
            .iter()
            .any(|profile| profile.name.eq_ignore_ascii_case(name))
    };
    if !taken(PROFILE_NAME) {
        return PROFILE_NAME.to_string();
    }
    (2..=u16::MAX)
        .map(|suffix| format!("{PROFILE_NAME}-{suffix}"))
        .find(|name| !taken(name))
        .unwrap_or_else(|| format!("{PROFILE_NAME}-{}", uuid::Uuid::new_v4()))
}

/// The saved Station for a new enrollment, before its credential commits.
pub(crate) fn enrolled_profile(
    name: &str,
    origin: &str,
    reference: &NativeCredentialReference,
    environment_id: &str,
    client_instance_id: &str,
    now_ms: f64,
) -> CredentialProfile {
    CredentialProfile {
        development_http_origin: None,
        schema_version: 1,
        name: name.to_string(),
        endpoint: origin.to_string(),
        credential_ref: Some(reference.clone()),
        _environment_id: Some(environment_id.to_string()),
        // The home and pin live in the keychain beside the credential. A
        // `localService` entry would make the sidecar and service paths treat
        // this Station as one they own.
        local_service: None,
        relay_route: None,
        setup_source: "existing".to_string(),
        configuration_state: "requires-auth".to_string(),
        created_at: now_ms,
        updated_at: now_ms,
        client_instance_id: Some(client_instance_id.to_string()),
    }
}

/// The key this app enrolls with. The host binds a client id to the key it
/// first enrolled with, so the same key is kept for every later enrollment
/// of this install with this home.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct EnrollmentKeyOwner {
    app_identifier: String,
    channel: String,
    client_instance_id: String,
    home: String,
}

impl EnrollmentKeyOwner {
    pub(crate) fn new(
        app_identifier: &str,
        channel: &str,
        client_instance_id: &str,
        home: &Path,
    ) -> Result<Self, String> {
        let canonical = uuid::Uuid::parse_str(client_instance_id)
            .is_ok_and(|parsed| parsed.to_string() == client_instance_id);
        if !valid_app_identifier(app_identifier)
            || !matches!(channel, "dev" | "stable" | "nightly")
            || !canonical
        {
            return Err("invalid Station enrollment key owner".into());
        }
        Ok(Self {
            app_identifier: app_identifier.to_owned(),
            channel: channel.to_owned(),
            client_instance_id: client_instance_id.to_owned(),
            home: home
                .to_str()
                .ok_or("invalid Station enrollment key owner")?
                .to_owned(),
        })
    }
}

impl ProofKeyOwner for EnrollmentKeyOwner {
    fn account(&self) -> String {
        proof_key_account(
            ENROLLMENT_KEY_PREFIX,
            &[
                self.app_identifier.as_bytes(),
                self.channel.as_bytes(),
                self.client_instance_id.as_bytes(),
                self.home.as_bytes(),
            ],
        )
    }
}

pub(crate) fn enrollment_key_vault() -> ProofKeyVaultCore<KeyringSecretBackend> {
    ProofKeyVaultCore::new(KeyringSecretBackend::new(ENROLLMENT_KEY_SERVICE))
}

/// The uncompressed P-256 point of a stored key, as the host expects it.
pub(crate) fn enrollment_public_point<B: crate::native_proof_key_core::ProofKeySecretBackend>(
    vault: &ProofKeyVaultCore<B>,
    owner: &EnrollmentKeyOwner,
) -> Result<Vec<u8>, String> {
    let public = match vault.restore(owner) {
        Ok(public) => public,
        Err(ProofKeyError::Missing) => vault
            .create(owner)
            .map_err(|_| "Station could not create its enrollment key".to_string())?,
        Err(_) => return Err("Station could not read its enrollment key".to_string()),
    };
    let coordinate = |value: &str| {
        URL_SAFE_NO_PAD
            .decode(value)
            .ok()
            .filter(|bytes| bytes.len() == 32)
    };
    let (Some(x), Some(y)) = (coordinate(public.jwk().x()), coordinate(public.jwk().y())) else {
        return Err("Station enrollment key is malformed".to_string());
    };
    let mut point = Vec::with_capacity(65);
    point.push(0x04);
    point.extend_from_slice(&x);
    point.extend_from_slice(&y);
    Ok(point)
}

/// Where the broker sends a host-enrolled credential now: the binding in the
/// keychain names the key and the home, and the home names the port. A home
/// whose key changed refuses, so the credential never follows a new key.
pub(crate) fn pinned_host_for(binding: &HostBinding) -> Result<PinnedHost, PinnedHostFailure> {
    pinned_host::resolve(&binding.home, Some(&binding.pin))
}

/// Maps a pinned-transport refusal onto the broker's refusal codes.
pub(crate) fn broker_refusal(failure: PinnedHostFailure) -> &'static str {
    match failure {
        PinnedHostFailure::IdentityChanged | PinnedHostFailure::IdentityMismatch => "transport_tls",
        PinnedHostFailure::Unreachable => "transport_refused",
        _ => "request_binding_stale",
    }
}

/// The error the commands return for a refusal, with its state code.
pub(crate) fn command_error(reason: NotOffered) -> NativeCommandError {
    NativeCommandError::new(
        "local_service_unavailable",
        format!("local-service:{}", reason.code()),
    )
}

pub(crate) fn offer_for(
    assessed: Result<(PinnedHost, String), NotOffered>,
    store: &CredentialProfileStore,
    home: &Path,
    binding_of: impl Fn(&NativeCredentialReference) -> Option<HostBinding>,
) -> LocalServiceOffer {
    match assessed {
        Err(reason) => LocalServiceOffer::unavailable(reason),
        Ok((host, _)) => match enrolled_profile_for(store, &host.pin, home, binding_of) {
            Some(profile) => LocalServiceOffer {
                state: "connected",
                reason: None,
                profile_name: Some(profile.name.clone()),
                subject: None,
            },
            None => LocalServiceOffer {
                state: "available",
                reason: None,
                profile_name: None,
                subject: None,
            },
        },
    }
}

/// The home this app's channel uses, and a registry reader when this
/// session has one.
pub(crate) struct LocalHome {
    pub(crate) home: PathBuf,
    pub(crate) resource_dir: Option<PathBuf>,
}

pub(crate) fn host_binding_reader<'a>(
    owner: &'a NativeDeviceCustodyOwner,
) -> impl Fn(&NativeCredentialReference) -> Option<HostBinding> + 'a {
    move |reference| {
        let bearer = crate::credential_entry(reference)
            .ok()?
            .get_password()
            .ok()?;
        native_device_custody::host_binding_for(
            owner,
            reference,
            &bearer,
            &native_device_custody::DesktopCustodyMetadataStore,
        )
        .ok()
    }
}

/// The client id the host records for this install and key. The same key
/// keeps the same id, so enrolling again replaces the earlier device record.
/// A new key, as after a keychain reset, gets a new id instead of a refusal
/// for the host's rule that an id belongs to the key it first used.
pub(crate) fn client_id_for(installation_id: &str, device_public_key: &[u8]) -> String {
    let mut input = Vec::from("station-host-enrollment/v1/client-id\0".as_bytes());
    input.extend_from_slice(installation_id.as_bytes());
    input.push(0);
    input.extend_from_slice(device_public_key);
    let digest = ring::digest::digest(&ring::digest::SHA256, &input);
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest.as_ref()[..16]);
    uuid::Builder::from_custom_bytes(bytes)
        .into_uuid()
        .hyphenated()
        .to_string()
}

#[cfg(not(mobile))]
fn local_home(app: &tauri::AppHandle) -> Result<LocalHome, NotOffered> {
    use tauri::Manager;
    if cfg!(feature = "remote-client") {
        return Err(NotOffered::NoService);
    }
    if let Some(state) = app.try_state::<crate::DesktopServerState>() {
        let launch = &state.supervisor.context.launch;
        return Ok(LocalHome {
            home: launch.station_home.clone(),
            resource_dir: Some(launch.resource_dir.clone()),
        });
    }
    // A managed app with no local host installed has no registry reader.
    Ok(LocalHome {
        home: channel_home(app)?,
        resource_dir: None,
    })
}

#[cfg(not(mobile))]
fn channel_home(app: &tauri::AppHandle) -> Result<PathBuf, NotOffered> {
    let channel =
        crate::admit_native_startup_channel(&app.config().identifier, cfg!(debug_assertions))
            .map_err(|_| NotOffered::NoService)?;
    Ok(crate::service_state::resolve_station_home_for_channel(
        channel.map(std::ffi::OsStr::new),
    ))
}

#[cfg(not(mobile))]
type LocalRegistry = Option<Result<Vec<RegistryInstanceEntry>, RegistryBridgeFailure>>;

#[cfg(not(mobile))]
fn read_local_registry(local: &LocalHome) -> LocalRegistry {
    local
        .resource_dir
        .as_ref()
        .map(|dir| crate::read_registry_bridge(dir, &local.home))
}

#[cfg(not(mobile))]
fn assess_local(
    local: &LocalHome,
    registry: &LocalRegistry,
) -> Result<(PinnedHost, String), NotOffered> {
    assess(
        &local.home,
        registry
            .as_ref()
            .map(|entries| entries.as_ref().map(Vec::as_slice).map_err(Clone::clone)),
        pinned_host::identify,
    )
}

#[cfg(not(mobile))]
fn local_unsettled_refusal(
    local: &LocalHome,
    registry: &LocalRegistry,
) -> Option<(NotOffered, RefusalSubject)> {
    let entries = match registry {
        Some(Ok(entries)) => entries.as_slice(),
        _ => &[],
    };
    unsettled_refusal(&local.home, entries, local.resource_dir.is_some())
}

#[cfg(not(mobile))]
fn offer_blocking(app: tauri::AppHandle) -> Result<LocalServiceOffer, NativeCommandError> {
    let local = match local_home(&app) {
        Ok(local) => local,
        Err(reason) => {
            // An app that only connects elsewhere still must not suggest
            // starting a service whose update is unfinished.
            let unsettled = channel_home(&app)
                .ok()
                .and_then(|home| unsettled_refusal(&home, &[], false));
            return Ok(match unsettled {
                Some((reason, subject)) => LocalServiceOffer {
                    subject: Some(subject),
                    ..LocalServiceOffer::unavailable(reason)
                },
                None => LocalServiceOffer::unavailable(reason),
            });
        }
    };
    let registry = read_local_registry(&local);
    let assessed = assess_local(&local, &registry);
    if assessed.is_err() {
        if let Some((reason, subject)) = local_unsettled_refusal(&local, &registry) {
            return Ok(LocalServiceOffer {
                subject: Some(subject),
                ..LocalServiceOffer::unavailable(reason)
            });
        }
    }
    let subject = assessed.as_ref().err().map(|reason| {
        let entries = match &registry {
            Some(Ok(entries)) => entries.as_slice(),
            _ => &[],
        };
        refusal_subject(*reason, &local.home, entries)
    });
    let custody = NativeDeviceCustodyOwner::for_app(&app).map_err(NativeCommandError::from)?;
    let store = crate::parse_station_profile_store(&crate::read_station_profile_contents(&app)?)?;
    Ok(LocalServiceOffer {
        subject,
        ..offer_for(assessed, &store, &local.home, host_binding_reader(&custody))
    })
}

/// Whether the Station running on this computer can be used, without
/// sending it anything but a pinned handshake.
#[cfg(not(mobile))]
#[tauri::command]
pub(crate) async fn station_local_service_offer(
    app: tauri::AppHandle,
) -> Result<LocalServiceOffer, NativeCommandError> {
    crate::run_saved_station_command(move || offer_blocking(app)).await
}

/// Connects to the Station running on this computer. Only a person's click
/// calls this; it is the one place the app starts host enrollment.
#[cfg(not(mobile))]
#[tauri::command]
pub(crate) async fn station_local_service_connect(
    app: tauri::AppHandle,
    authority: tauri::State<'_, crate::NativeProfileAuthority>,
    pending: tauri::State<'_, crate::NativePendingPairingCredentials>,
) -> Result<String, NativeCommandError> {
    let authority = authority.inner().clone();
    let pending = pending.inner().clone();
    crate::run_saved_station_command(move || connect_blocking(app, authority, pending)).await
}

#[cfg(not(mobile))]
fn connect_blocking(
    app: tauri::AppHandle,
    authority: crate::NativeProfileAuthority,
    pending: crate::NativePendingPairingCredentials,
) -> Result<String, NativeCommandError> {
    use tauri::Manager;
    let local = local_home(&app).map_err(command_error)?;
    let registry = read_local_registry(&local);
    let (host, environment_id) = assess_local(&local, &registry).map_err(|reason| {
        command_error(
            local_unsettled_refusal(&local, &registry).map_or(reason, |(unsettled, _)| unsettled),
        )
    })?;
    let custody = NativeDeviceCustodyOwner::for_app(&app).map_err(NativeCommandError::from)?;
    let store = crate::parse_station_profile_store(&crate::read_station_profile_contents(&app)?)?;
    if let Some(profile) = enrolled_profile_for(
        &store,
        &host.pin,
        &local.home,
        host_binding_reader(&custody),
    ) {
        let name = profile.name.clone();
        crate::station_profile_authorize_active_internal(&app, &authority, &name)?;
        return Ok(name);
    }

    let identifier = app.config().identifier.clone();
    let channel = crate::native_app_channel(&identifier, cfg!(debug_assertions));
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|_| "Station could not find its configuration directory".to_string())?;
    let installation_id = crate::desktop_installation::read_or_create(&config_dir)?;
    let key_owner = EnrollmentKeyOwner::new(&identifier, channel, &installation_id, &local.home)
        .map_err(NativeCommandError::from)?;
    let vault = enrollment_key_vault();
    let device_public_key = enrollment_public_point(&vault, &key_owner)?;
    let client_instance_id = client_id_for(&installation_id, &device_public_key);
    let device_name = enrollment_device_name(&crate::local_device_name());
    let enrolled = pinned_host::enroll(
        &local.home,
        &pinned_host::EnrollmentInput {
            client_id: &client_instance_id,
            device_name: &device_name,
            purpose: pinned_host::EnrollmentPurpose::Desktop,
            device_public_key: &device_public_key,
            expected_pin: Some(&host.pin),
        },
        &|message| vault.sign_es256_p1363(&key_owner, message).ok(),
    )
    .map_err(|failure| command_error(NotOffered::Host(failure)))?;
    if enrolled.environment_id != environment_id
        || !matches!(enrolled.device_kind.as_str(), "device" | "delegation")
    {
        return Err(command_error(NotOffered::Host(
            PinnedHostFailure::EnrollmentRefused,
        )));
    }

    let reference = NativeCredentialReference {
        kind: "station-bearer".to_string(),
        id: format!("{REFERENCE_PREFIX}{}", uuid::Uuid::new_v4()),
    };
    // The origin at enrollment names this Station to the renderer. The
    // broker sends to wherever the home publishes the key now.
    let origin = host.origin();
    let handle = uuid::Uuid::new_v4().to_string();
    {
        let mut pending_map = pending
            .0
            .lock()
            .map_err(|_| "native pairing credential state unavailable".to_string())?;
        let now = std::time::SystemTime::now();
        pending_map.retain(|_, entry| entry.expires_at > now);
        if pending_map.len() >= 128 {
            return Err("native pairing credential capacity reached"
                .to_string()
                .into());
        }
        pending_map.insert(
            handle.clone(),
            crate::PendingPairingCredential {
                credential: enrolled.credential.to_string(),
                reference: reference.clone(),
                exact_origin: origin.clone(),
                environment_id: enrolled.environment_id.clone(),
                client_instance_id: client_instance_id.clone(),
                device_id: enrolled.device_id.clone(),
                device_kind: enrolled.device_kind.clone(),
                host_binding: Some(HostBinding {
                    pin: enrolled.pin.clone(),
                    home: local.home.clone(),
                }),
                expires_at: now + std::time::Duration::from_secs(120),
                phase: crate::NativePairingPhase::AwaitingRequiresAuth,
            },
        );
    }

    let name = unused_profile_name(&store);
    let profile = enrolled_profile(
        &name,
        &origin,
        &reference,
        &enrolled.environment_id,
        &client_instance_id,
        crate::now_millis_f64()?,
    );
    publish_enrolled_profile(
        &authority,
        &pending,
        &store,
        profile,
        &handle,
        &EnrollmentStore {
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
        },
    )?;
    crate::station_profile_authorize_active_internal(&app, &authority, &name)?;
    Ok(name)
}

/// The saved-Station operations a connect uses, so a test can run them
/// against a store in a temporary directory and fail one on purpose.
pub(crate) struct EnrollmentStore<'a> {
    pub(crate) read: &'a dyn Fn() -> Result<CredentialProfileStore, String>,
    pub(crate) write: &'a dyn Fn(String, u64, Option<String>) -> Result<(), String>,
    pub(crate) commit: &'a dyn Fn(&str) -> Result<(), String>,
}

/// Saves an enrolled Station in the three steps every pairing takes: a
/// `requires-auth` entry, the credential, then `configured`. If a step after
/// the first write fails, the entry, its credential and its pending handle
/// are removed, so the next attempt saves under the same name.
pub(crate) fn publish_enrolled_profile(
    authority: &crate::NativeProfileAuthority,
    pending: &crate::NativePendingPairingCredentials,
    store: &CredentialProfileStore,
    profile: CredentialProfile,
    handle: &str,
    operations: &EnrollmentStore<'_>,
) -> Result<(), NativeCommandError> {
    let name = profile.name.clone();
    let reference = profile
        .credential_ref
        .clone()
        .ok_or_else(|| "an enrolled Station needs its credential reference".to_string())?;
    let mut requires_auth = store.clone();
    requires_auth.revision = store.revision + 1;
    requires_auth.profiles.push(profile);
    let result = (|| -> Result<(), NativeCommandError> {
        (operations.write)(
            serde_json::to_string(&requires_auth)
                .map_err(|_| "invalid saved Station update".to_string())?,
            store.revision,
            Some(handle.to_owned()),
        )?;
        (operations.commit)(handle).map_err(|_| {
            NativeCommandError::new(
                "credential_replacement_write_failed",
                "Station could not save the credential. Unlock your keychain or credential store, then try again.",
            )
        })?;
        let mut configured = requires_auth.clone();
        configured.revision = requires_auth.revision + 1;
        for profile in &mut configured.profiles {
            if profile.name == name {
                profile.configuration_state = "configured".to_string();
            }
        }
        (operations.write)(
            serde_json::to_string(&configured)
                .map_err(|_| "invalid saved Station update".to_string())?,
            requires_auth.revision,
            Some(handle.to_owned()),
        )?;
        Ok(())
    })();
    if result.is_err() {
        if let Err(error) = abandon_enrollment(authority, pending, handle, &reference, operations) {
            log::warn!("could not remove an unfinished Station connection: {error}");
        }
    }
    result
}

/// Undoes an unfinished connect: forgets its pending credential and removes
/// the saved Station that names its reference. Removing the Station also
/// retires a credential that already reached the keychain.
fn abandon_enrollment(
    authority: &crate::NativeProfileAuthority,
    pending: &crate::NativePendingPairingCredentials,
    handle: &str,
    reference: &NativeCredentialReference,
    operations: &EnrollmentStore<'_>,
) -> Result<(), String> {
    pending
        .0
        .lock()
        .map_err(|_| "native pairing credential state unavailable")?
        .remove(handle);
    {
        let key = crate::credential_reference_key(reference)?;
        let mut state = authority
            .0
            .lock()
            .map_err(|_| "Station native authority is unavailable")?;
        state.transitioning.remove(&key);
        state.bindings.remove(&key);
    }
    let current = (operations.read)()?;
    let Some(name) = current
        .profiles
        .iter()
        .find(|profile| profile.credential_ref.as_ref() == Some(reference))
        .map(|profile| profile.name.clone())
    else {
        return Ok(());
    };
    let mut next = current.clone();
    next.revision = current
        .revision
        .checked_add(1)
        .ok_or("Station revision overflow")?;
    next.profiles.retain(|profile| profile.name != name);
    if next.default_profile.as_deref() == Some(name.as_str()) {
        next.default_profile = None;
    }
    next.project_profiles.retain(|_, profile| *profile != name);
    (operations.write)(
        serde_json::to_string(&next).map_err(|_| "invalid saved Station update")?,
        current.revision,
        None,
    )
}

/// The host's display-name rules: at most 64 characters, trimmed, no
/// control characters.
pub(crate) fn enrollment_device_name(host_name: &str) -> String {
    let cleaned: String = host_name
        .chars()
        .filter(|character| !character.is_control())
        .take(64)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        "Station app".to_string()
    } else {
        trimmed.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every other refusal can name a restart, which puts the earlier data
    /// back over the home.
    #[test]
    fn an_unfinished_update_replaces_the_refusals_that_name_a_restart() {
        use crate::unsettled_update::tests::{fixture, update};
        let held = fixture(update("needs-operator"));
        let live = [entry("service", Some(true), Some(false))];
        // The launcher that gave up still runs, so the registry names it.
        for (app_asks, settle) in [(true, "reopen"), (false, "installer")] {
            let (reason, subject) =
                unsettled_refusal(&held.home, &live, app_asks).expect("a refusal");
            assert_eq!(reason.code(), "update-unfinished");
            assert_eq!(subject.settle, Some(settle));
            assert_eq!(subject.services, ["stable"]);
        }
        std::fs::write(
            held.install_root.join("current/bin/station-launcher.mjs"),
            "run station service recover",
        )
        .unwrap();
        let (_, subject) = unsettled_refusal(&held.home, &[], false).expect("a refusal");
        assert_eq!(subject.settle, Some("command"));
        assert!(subject.program.is_some());

        let updating = fixture(update("pending"));
        let (reason, subject) =
            unsettled_refusal(&updating.home, &live, true).expect("a refusal");
        assert_eq!((reason.code(), subject.settle), ("update-running", None));
        let (reason, _) = unsettled_refusal(&updating.home, &[], true).expect("a refusal");
        assert_eq!(reason.code(), "update-unfinished");
        assert!(unsettled_refusal(&fixture(update("committed")).home, &live, true).is_none());
    }

    fn entry(
        instance_type: &str,
        alive: Option<bool>,
        verified: Option<bool>,
    ) -> RegistryInstanceEntry {
        RegistryInstanceEntry {
            id: format!("{instance_type}-entry"),
            instance_type: instance_type.into(),
            port: Some(3141),
            pid: Some(4242),
            pid_alive: alive,
            identity_verified: verified,
        }
    }

    #[test]
    fn offers_only_one_service_whose_identity_is_proven() {
        let verified = [entry("service", Some(true), Some(true))];
        assert_eq!(assess_registry(Some(Ok(&verified))), Ok(()));
        // The writer fence counts it alive; trust does not.
        let unproven = [entry("service", Some(true), Some(false))];
        assert_eq!(
            assess_registry(Some(Ok(&unproven))),
            Err(NotOffered::UnverifiedService)
        );
        // An older bridge reports no identity at all.
        let unreported = [entry("service", Some(true), None)];
        assert_eq!(
            assess_registry(Some(Ok(&unreported))),
            Err(NotOffered::UnverifiedService)
        );
        let dead = [entry("service", Some(false), Some(false))];
        assert_eq!(assess_registry(Some(Ok(&dead))), Err(NotOffered::NoService));
        let sidecar = [entry("sidecar", Some(true), Some(true))];
        assert_eq!(
            assess_registry(Some(Ok(&sidecar))),
            Err(NotOffered::NoService)
        );
        let two = [
            entry("service", Some(true), Some(true)),
            entry("service", Some(true), Some(true)),
        ];
        assert_eq!(
            assess_registry(Some(Ok(&two))),
            Err(NotOffered::AmbiguousService)
        );
        assert_eq!(
            assess_registry(Some(Err(RegistryBridgeFailure::Timeout))),
            Err(NotOffered::RegistryUnavailable)
        );
        assert_eq!(assess_registry(None), Ok(()));
    }

    #[test]
    fn a_refusal_names_the_folder_address_and_services_it_is_about() {
        let home = tempfile::tempdir().unwrap();
        let named = |id: &str, alive: bool| RegistryInstanceEntry {
            id: id.into(),
            ..entry("service", Some(alive), Some(true))
        };
        let services = |entries: &[RegistryInstanceEntry]| {
            refusal_subject(NotOffered::AmbiguousService, home.path(), entries).services
        };
        // Running services are the ones in the way; a stopped one is not.
        assert_eq!(
            services(&[
                named("nightly", true),
                named("old", false),
                named("work", true),
                entry("sidecar", Some(true), Some(true)),
            ]),
            ["nightly", "work"]
        );
        // With none running, the installed one is the one to start.
        assert_eq!(services(&[named("nightly", false)]), ["nightly"]);

        assert_eq!(
            refusal_subject(NotOffered::NoService, home.path(), &[]).folder,
            home.path().display().to_string()
        );
        // No address is published in this home, so none is claimed.
        assert_eq!(
            refusal_subject(
                NotOffered::Host(PinnedHostFailure::IdentityMismatch),
                home.path(),
                &[]
            )
            .address,
            None
        );
    }

    #[test]
    fn a_registry_refusal_never_reaches_the_home() {
        let home = tempfile::tempdir().unwrap();
        let unproven = [entry("service", Some(true), Some(false))];
        let result = assess(home.path(), Some(Ok(&unproven)), |_| {
            panic!("an unproven service reached the handshake")
        });
        assert_eq!(result.err(), Some(NotOffered::UnverifiedService));
    }

    #[test]
    fn a_home_without_an_identity_is_too_old_and_never_identified() {
        let home = tempfile::tempdir().unwrap();
        let result = assess(home.path(), None, |_| panic!("no key, no handshake"));
        assert_eq!(
            result.err(),
            Some(NotOffered::Host(PinnedHostFailure::HostTooOld))
        );
    }

    #[test]
    fn only_host_enrolled_references_are_refused_off_the_pinned_path() {
        let host = NativeCredentialReference {
            kind: "station-bearer".into(),
            id: format!("{REFERENCE_PREFIX}{}", uuid::Uuid::new_v4()),
        };
        let paired = NativeCredentialReference {
            kind: "station-bearer".into(),
            id: format!("paired:{}", uuid::Uuid::new_v4()),
        };
        assert!(refuse_unpinned(&host).is_err());
        let variant = NativeCredentialReference {
            kind: "station-bearer".into(),
            id: "Host-Enrolled:variant".into(),
        };
        assert!(refuse_unpinned(&variant).is_err());
        assert!(refuse_unpinned(&paired).is_ok());
    }

    // The broker's own path: the custody record, the pinned target, the
    // request rebase and the agent the request broker and its replay use,
    // against the production host (`pinned-host-station-cli.ts`).
    use crate::native_device_custody::{MemoryCustodyMetadataStore, NativeDeviceCustodyMetadata};
    use crate::pinned_host::tests::{enroll_app, station_home, DeviceKey, Station};
    use std::io::{Read, Write};

    struct Enrolled {
        owner: NativeDeviceCustodyOwner,
        reference: NativeCredentialReference,
        credential: String,
        store: MemoryCustodyMetadataStore,
    }

    fn enrolled_with_custody(home: &Path) -> Enrolled {
        let enrolled = enroll_app(
            home,
            &uuid::Uuid::new_v4().to_string(),
            &DeviceKey::generate(),
        )
        .expect("enrollment succeeds");
        let owner = NativeDeviceCustodyOwner::fixture();
        let reference = NativeCredentialReference {
            kind: "station-bearer".into(),
            id: format!("{REFERENCE_PREFIX}{}", uuid::Uuid::new_v4()),
        };
        let host = pinned_host::resolve(home, Some(&enrolled.pin)).unwrap();
        let record = NativeDeviceCustodyMetadata::for_pairing(
            &owner,
            &reference,
            &enrolled.credential,
            &host.origin(),
            &enrolled.environment_id,
            &uuid::Uuid::new_v4().to_string(),
            &enrolled.device_id,
            "device",
        )
        .and_then(|record| {
            record.with_host_binding(&HostBinding {
                pin: enrolled.pin.clone(),
                home: home.to_path_buf(),
            })
        })
        .unwrap();
        let store = MemoryCustodyMetadataStore::default();
        store.lock().insert(
            native_device_custody::metadata_account(&owner, &reference).unwrap(),
            serde_json::to_string(&record).unwrap(),
        );
        Enrolled {
            owner,
            reference,
            credential: enrolled.credential.to_string(),
            store,
        }
    }

    fn target(enrolled: &Enrolled) -> Result<Option<crate::NativePinnedTarget>, &'static str> {
        crate::native_http_pinned_target_with(
            &enrolled.owner,
            &enrolled.reference,
            &enrolled.credential,
            &enrolled.store,
        )
    }

    /// One request exactly as the broker builds it: the renderer's URL,
    /// rebased onto the pinned origin, sent by the broker's agent.
    fn broker_request(
        target: &crate::NativePinnedTarget,
        renderer_url: &str,
        credential: &str,
    ) -> Result<u16, ureq::Error> {
        let request = ureq::http::Request::builder()
            .method("GET")
            .uri(target.rebase(renderer_url).unwrap())
            .header("Authorization", format!("Bearer {credential}"))
            .body(Vec::new())
            .unwrap();
        target
            .agent()
            .run(request)
            .map(|response| response.status().as_u16())
    }

    /// Another program on the address a crashed Station left behind, then the
    /// restart the message asks for, against a real Station.
    #[test]
    fn a_taken_address_is_named_and_a_restart_moves_the_station_off_it() {
        let home = station_home();
        let station = Station::start(home.path());
        let before = pinned_host::resolve(home.path(), None).unwrap().tls_port;
        // Killed, not stopped: a Station that shuts down removes its address.
        drop(station);

        let listener = std::net::TcpListener::bind(("127.0.0.1", before))
            .expect("the Station released its address");
        std::thread::spawn(move || {
            for mut socket in listener.incoming().flatten() {
                let _ = socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}");
                // Closing with the hello unread would reset the connection.
                let _ = std::io::copy(&mut socket, &mut std::io::sink());
            }
        });

        let refused = assess(home.path(), None, pinned_host::identify).unwrap_err();
        assert_eq!(
            refused,
            NotOffered::Host(PinnedHostFailure::IdentityMismatch)
        );
        assert_eq!(
            refusal_subject(refused, home.path(), &[]).address,
            Some(format!("127.0.0.1:{before}"))
        );

        let station = Station::start(home.path());
        let (host, _) = assess(home.path(), None, pinned_host::identify)
            .expect("the restarted Station answers on a free address");
        assert_ne!(host.tls_port, before);
        station.stop();
    }

    #[cfg(unix)]
    #[test]
    fn an_exposed_station_folder_is_named() {
        use std::os::unix::fs::PermissionsExt;
        let home = station_home();
        Station::start(home.path()).stop();
        let certificate = pinned_host::identity_certificate_path(home.path());
        std::fs::set_permissions(&certificate, std::fs::Permissions::from_mode(0o644)).unwrap();
        let refused = assess(home.path(), None, pinned_host::identify).unwrap_err();
        assert_eq!(refused, NotOffered::Host(PinnedHostFailure::HomeUnsafe));
        assert_eq!(
            refusal_subject(refused, home.path(), &[]).folder,
            home.path().display().to_string()
        );
    }

    #[test]
    fn the_broker_sends_a_host_enrolled_credential_to_the_pinned_listener_wherever_it_moved() {
        let home = station_home();
        let station = Station::start(home.path());
        let enrolled = enrolled_with_custody(home.path());
        let first = target(&enrolled).unwrap().expect("a pinned target");
        // The renderer still names the origin it enrolled under.
        let renderer_url = format!("{}/api/auth/status", first.host.origin());
        assert_eq!(
            broker_request(&first, &renderer_url, &enrolled.credential).unwrap(),
            200
        );

        // The Station restarts and binds another port; the binding finds it.
        // The old port is held by a listener that must hear nothing.
        station.stop();
        let old_port = std::net::TcpListener::bind(("127.0.0.1", first.host.tls_port))
            .expect("the Station released its port");
        old_port.set_nonblocking(true).unwrap();
        let _station = Station::start(home.path());
        let moved = target(&enrolled).unwrap().expect("a pinned target");
        assert_ne!(moved.host.tls_port, first.host.tls_port);
        assert_eq!(
            broker_request(&moved, &renderer_url, &enrolled.credential).unwrap(),
            200
        );
        assert!(matches!(
            old_port.accept().map_err(|error| error.kind()),
            Err(std::io::ErrorKind::WouldBlock)
        ));
    }

    #[test]
    fn the_broker_refuses_a_host_enrolled_credential_without_its_exact_binding() {
        let home = station_home();
        let _station = Station::start(home.path());
        let enrolled = enrolled_with_custody(home.path());

        // Another bearer under the same reference has no binding.
        assert_eq!(
            crate::native_http_pinned_target_with(
                &enrolled.owner,
                &enrolled.reference,
                "another-bearer",
                &enrolled.store,
            )
            .err(),
            Some("request_binding_stale")
        );
        // No record at all.
        assert_eq!(
            crate::native_http_pinned_target_with(
                &enrolled.owner,
                &enrolled.reference,
                &enrolled.credential,
                &MemoryCustodyMetadataStore::default(),
            )
            .err(),
            Some("request_binding_stale")
        );
        // A record without a host binding, as every ordinary pairing writes.
        let unbound = MemoryCustodyMetadataStore::default();
        unbound.lock().insert(
            native_device_custody::metadata_account(&enrolled.owner, &enrolled.reference).unwrap(),
            serde_json::to_string(
                &NativeDeviceCustodyMetadata::for_pairing(
                    &enrolled.owner,
                    &enrolled.reference,
                    &enrolled.credential,
                    "https://127.0.0.1:1",
                    &uuid::Uuid::new_v4().to_string(),
                    &uuid::Uuid::new_v4().to_string(),
                    &uuid::Uuid::new_v4().to_string(),
                    "device",
                )
                .unwrap(),
            )
            .unwrap(),
        );
        assert_eq!(
            crate::native_http_pinned_target_with(
                &enrolled.owner,
                &enrolled.reference,
                &enrolled.credential,
                &unbound,
            )
            .err(),
            Some("request_binding_stale")
        );
        // An ordinary credential is never pinned and never reads a record.
        let ordinary = NativeCredentialReference {
            kind: "station-bearer".into(),
            id: "paired:ordinary".into(),
        };
        assert!(crate::native_http_pinned_target_with(
            &enrolled.owner,
            &ordinary,
            &enrolled.credential,
            &MemoryCustodyMetadataStore::default(),
        )
        .unwrap()
        .is_none());
    }

    #[test]
    fn the_broker_refuses_a_home_whose_identity_key_changed() {
        let home = station_home();
        let station = Station::start(home.path());
        let enrolled = enrolled_with_custody(home.path());
        station.stop();
        // The home is replaced by one with another key.
        std::fs::remove_dir_all(home.path().join("security")).unwrap();
        std::fs::remove_dir_all(home.path().join("runtime")).ok();
        let _replacement = Station::start(home.path());
        assert_eq!(target(&enrolled).err(), Some("transport_tls"));
    }

    #[test]
    fn the_broker_sends_nothing_to_another_key_or_a_plain_listener_on_the_port() {
        let home = station_home();
        let station = Station::start(home.path());
        let enrolled = enrolled_with_custody(home.path());
        let pinned = target(&enrolled).unwrap().expect("a pinned target");
        station.stop();

        // Another Station's key answers on the port.
        let other_home = station_home();
        let mut impostor = Station::start(other_home.path());
        let impostor_port = pinned_host::resolve(other_home.path(), None)
            .unwrap()
            .tls_port;
        let redirected = crate::NativePinnedTarget {
            host: pinned.host.on_port(impostor_port),
        };
        let renderer_url = format!("{}/api/auth/status", pinned.host.origin());
        assert!(matches!(
            broker_request(&redirected, &renderer_url, &enrolled.credential),
            Err(ureq::Error::Tls(_) | ureq::Error::Io(_))
        ));
        let devices = impostor.command("devices");
        assert_eq!(devices["devices"].as_array().unwrap().len(), 0);
        drop(impostor);

        // A plain listener on the port records every byte it receives.
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let received = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(std::time::Duration::from_secs(2)))
                .unwrap();
            let _ = socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}");
            let mut bytes = Vec::new();
            let mut buffer = [0u8; 4096];
            while let Ok(count) = socket.read(&mut buffer) {
                if count == 0 {
                    break;
                }
                bytes.extend_from_slice(&buffer[..count]);
            }
            bytes
        });
        let plain = crate::NativePinnedTarget {
            host: pinned.host.on_port(port),
        };
        assert!(broker_request(&plain, &renderer_url, &enrolled.credential).is_err());
        let bytes = received.join().unwrap();
        assert!(!bytes.is_empty(), "the listener saw the TLS hello");
        let text = String::from_utf8_lossy(&bytes).to_lowercase();
        assert!(!text.contains(&enrolled.credential.to_lowercase()));
        assert!(!text.contains("authorization"));
        assert!(!text.contains("/api/auth/status"));
    }

    #[test]
    fn a_rebased_request_keeps_its_path_and_query_and_drops_the_renderer_origin() {
        let home = station_home();
        let _station = Station::start(home.path());
        let host = pinned_host::resolve(home.path(), None).unwrap();
        assert_eq!(
            pinned_host::rebase("https://example.com:9/api/x?y=1", &host).unwrap(),
            format!("{}/api/x?y=1", host.origin())
        );
        assert!(pinned_host::rebase("https://user:pw@127.0.0.1:9/api", &host).is_none());
    }

    #[test]
    fn client_ids_follow_the_key_and_match_the_host_format() {
        let installation = uuid::Uuid::new_v4().to_string();
        let first = client_id_for(&installation, &[4; 65]);
        assert_eq!(first, client_id_for(&installation, &[4; 65]));
        assert_ne!(first, client_id_for(&installation, &[5; 65]));
        assert_ne!(
            first,
            client_id_for(&uuid::Uuid::new_v4().to_string(), &[4; 65])
        );
        let pattern = regex_like_client_id(&first);
        assert!(pattern, "{first}");
    }

    fn regex_like_client_id(value: &str) -> bool {
        let groups: Vec<&str> = value.split('-').collect();
        groups.iter().map(|group| group.len()).collect::<Vec<_>>() == [8, 4, 4, 4, 12]
            && value
                .bytes()
                .all(|byte| byte == b'-' || byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    }

    #[test]
    fn keyring_service_is_registered() {
        crate::native_secure_entry::assert_registered_service(ENROLLMENT_KEY_SERVICE);
    }

    #[test]
    fn device_names_meet_the_host_rules() {
        assert_eq!(enrollment_device_name("  laptop\n "), "laptop");
        assert_eq!(enrollment_device_name("\u{7}"), "Station app");
        assert_eq!(enrollment_device_name(&"a".repeat(80)).len(), 64);
    }

    #[test]
    fn profile_names_never_alias_a_saved_station() {
        let mut store: CredentialProfileStore = serde_json::from_value(serde_json::json!({
            "schemaVersion": 1,
            "revision": 1,
            "defaultProfile": null,
            "profiles": [],
            "projectProfiles": {}
        }))
        .unwrap();
        assert_eq!(unused_profile_name(&store), "this-computer");
        let reference = NativeCredentialReference {
            kind: "station-bearer".into(),
            id: format!("{REFERENCE_PREFIX}one"),
        };
        store.profiles.push(enrolled_profile(
            "This-Computer",
            "https://127.0.0.1:4100",
            &reference,
            &uuid::Uuid::new_v4().to_string(),
            &uuid::Uuid::new_v4().to_string(),
            1.0,
        ));
        assert_eq!(unused_profile_name(&store), "this-computer-2");
    }
}
