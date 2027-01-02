//! Desktop-host credential rotation (#6019, local host trust design). Every
//! 30 days the app replaces its host-enrolled bearer through
//! `POST /api/pairing/devices/self/rotate` on the pinned listener, signed
//! with its device key. The pin, device key, device id and the host's idle
//! clock stay unchanged. Rotation is not enrollment.
//!
//! Crash safety comes from one durable pending value in the keychain:
//! 1. generate the new value and store it as pending;
//! 2. send it, authenticated by the current bearer;
//! 3. on 200 for this device, store it as the bearer, re-bind the custody
//!    record and clear pending.
//!
//! Recovery resends the same pending value, first with the current bearer
//! and then with the pending one. The host answers either as a no-op once it
//! has accepted the value. A stored bearer equal to pending means the host
//! already accepted it, so only the local tail is finished. Neither value
//! crosses IPC or the logs.
use crate::native_device_custody::{self, NativeDeviceCustodyOwner, PairingCustodyWriter};
use crate::NativeCredentialReference;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

pub(crate) const ROTATE_PATH: &str = "/api/pairing/devices/self/rotate";
const RECORD_SERVICE: &str = "io.kontourai.station.credential-rotation";
const RECORD_PREFIX: &str = "credential-rotation:v1";
pub(crate) const CADENCE_MS: u64 = 30 * 24 * 60 * 60 * 1000;
const MAX_RECORD_BYTES: usize = 1024;

/// Durable rotation state for one credential reference. `pending` is a
/// secret and lives only in the keychain. `from` (the SHA-256 of the bearer
/// a pending rotation started from) and `device` bind the record to one
/// enrollment, so a new enrollment under the same reference never resends or
/// restores an earlier rotation. No `Debug` derive: see the manual impl.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct RotationRecord {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    device: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rotated_at: Option<u64>,
}

impl std::fmt::Debug for RotationRecord {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RotationRecord")
            .field("pending", &self.pending.as_ref().map(|_| "<redacted>"))
            .field("from", &self.from)
            .field("device", &self.device)
            .field("rotated_at", &self.rotated_at)
            .finish()
    }
}

fn bearer_digest(bearer: &str) -> String {
    use ring::digest::{digest, SHA256};
    digest(&SHA256, bearer.as_bytes())
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

impl RotationRecord {
    fn parse(raw: &str) -> Result<Self, Failure> {
        if raw.len() > MAX_RECORD_BYTES {
            return Err(Failure::Store);
        }
        let record: Self = serde_json::from_str(raw).map_err(|_| Failure::Store)?;
        if record
            .pending
            .as_deref()
            .is_some_and(|value| !valid_credential(value))
        {
            return Err(Failure::Store);
        }
        Ok(record)
    }
}

/// The 32-byte base64url (no padding) form the host requires.
pub(crate) fn valid_credential(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub(crate) fn generate() -> Result<Zeroizing<String>, Failure> {
    use base64::Engine;
    use ring::rand::{SecureRandom, SystemRandom};
    let mut bytes = Zeroizing::new([0_u8; 32]);
    SystemRandom::new()
        .fill(bytes.as_mut())
        .map_err(|_| Failure::Store)?;
    Ok(Zeroizing::new(
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes.as_ref()),
    ))
}

/// Where rotation records live.
pub(crate) trait RotationRecords {
    fn read(&self, reference: &NativeCredentialReference) -> Result<Option<String>, String>;
    fn write(&self, reference: &NativeCredentialReference, raw: &str) -> Result<(), String>;
    fn delete(&self, reference: &NativeCredentialReference) -> Result<(), String>;
}

/// What the host answered to one rotate request.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Answer {
    Rotated { device_id: String },
    Unauthorized,
    CredentialUnavailable,
    RotationPending,
    Refused,
    Unreachable,
}

/// Sends one rotate request: `bearer` authenticates, `next` is the body's
/// value. The transport signs a fresh device proof for every call.
pub(crate) trait RotationTransport {
    fn rotate(&self, bearer: &str, next: &str) -> Answer;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    /// No record yet: the 30-day clock starts now.
    Scheduled,
    NotDue,
    Rotated,
    /// The host had accepted the pending value. Only the local tail ran.
    Recovered,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Failure {
    /// Keychain or custody storage failed. Nothing is dropped.
    Store,
    /// The bearer is gone from the keychain.
    Missing,
    /// Neither value authenticates: the person must reconnect.
    Reconnect,
    /// The host answered for another device. Nothing is committed.
    DeviceMismatch,
    /// Refused, conflicting or unreachable. The pending value is kept and
    /// resent on the next check.
    RetryLater,
    /// While the request was in flight, the person reconnected, forgot the
    /// Station or chose another one. Nothing of theirs is overwritten.
    Changed,
}

/// Serializes the final compare and writes with every other change to saved
/// Stations and their credentials. `write` runs while the lock is held and
/// is told whether the reference is still the active host-enrolled Station.
/// Network requests never run under the lock.
pub(crate) trait CommitGate {
    fn locked(&self, write: &mut dyn FnMut(bool) -> Result<(), Failure>) -> Result<(), Failure>;
}

/// Custody reads through the writer, for the locked recheck.
struct WriterMetadata<'a>(&'a dyn PairingCustodyWriter);
impl native_device_custody::CustodyMetadataStore for WriterMetadata<'_> {
    fn read(&self, account: &str) -> Result<Option<String>, String> {
        self.0.read_metadata(account)
    }
}

/// Under the lock: the reference is still active, its stored bearer is
/// exactly `expected`, and custody still binds it to `device_id` (when
/// given). Otherwise this rotation's record belongs to no credential any
/// more: retire it and fail closed.
fn recheck(
    active: bool,
    custody: &dyn PairingCustodyWriter,
    records: &dyn RotationRecords,
    reference: &NativeCredentialReference,
    expected: &str,
    device_id: Option<&str>,
) -> Result<(), Failure> {
    let stored = custody.read_bearer(reference).map_err(|_| Failure::Store)?;
    let bound = || {
        device_id.is_none_or(|device_id| {
            native_device_custody::host_device_for(
                custody.owner(),
                reference,
                expected,
                &WriterMetadata(custody),
            )
            .is_ok_and(|(_, device)| device == device_id)
        })
    };
    if active && stored.as_deref() == Some(expected) && bound() {
        return Ok(());
    }
    let _ = records.delete(reference);
    Err(Failure::Changed)
}

fn write_record(
    records: &dyn RotationRecords,
    reference: &NativeCredentialReference,
    record: &RotationRecord,
) -> Result<(), Failure> {
    let raw = serde_json::to_string(record).map_err(|_| Failure::Store)?;
    records.write(reference, &raw).map_err(|_| Failure::Store)
}

/// Finish a rotation the host already accepted: the bearer slot holds the
/// pending value. Re-bind custody, then clear pending.
pub(crate) fn finish_accepted(
    custody: &dyn PairingCustodyWriter,
    records: &dyn RotationRecords,
    gate: &dyn CommitGate,
    reference: &NativeCredentialReference,
    now_ms: u64,
) -> Result<bool, Failure> {
    let Some(raw) = records.read(reference).map_err(|_| Failure::Store)? else {
        return Ok(false);
    };
    let record = RotationRecord::parse(&raw)?;
    let Some(pending) = record.pending.as_deref() else {
        return Ok(false);
    };
    let bearer = Zeroizing::new(
        custody
            .read_bearer(reference)
            .map_err(|_| Failure::Store)?
            .ok_or(Failure::Missing)?,
    );
    if bearer.as_str() != pending {
        return Ok(false);
    }
    gate.locked(&mut |active| {
        recheck(active, custody, records, reference, pending, None)?;
        native_device_custody::rebind_rotated_host_bearer(custody, reference, None, pending)
            .map_err(|_| Failure::Store)?;
        write_record(
            records,
            reference,
            &RotationRecord {
                device: record.device.clone(),
                rotated_at: Some(now_ms),
                ..RotationRecord::default()
            },
        )
    })?;
    Ok(true)
}

#[allow(clippy::too_many_arguments)]
fn commit(
    custody: &dyn PairingCustodyWriter,
    records: &dyn RotationRecords,
    gate: &dyn CommitGate,
    reference: &NativeCredentialReference,
    current: &str,
    next: &str,
    device_id: &str,
    now_ms: u64,
) -> Result<(), Failure> {
    gate.locked(&mut |active| {
        // Nothing is written unless this is still the same credential.
        recheck(
            active,
            custody,
            records,
            reference,
            current,
            Some(device_id),
        )?;
        // Bearer first: from here a crash leaves bearer == pending, which
        // `finish_accepted` completes without the network.
        custody
            .write_bearer(reference, next)
            .map_err(|_| Failure::Store)?;
        native_device_custody::rebind_rotated_host_bearer(custody, reference, Some(current), next)
            .map_err(|_| Failure::Store)?;
        write_record(
            records,
            reference,
            &RotationRecord {
                device: Some(device_id.to_owned()),
                rotated_at: Some(now_ms),
                ..RotationRecord::default()
            },
        )
    })
}

/// One rotation check for one host-enrolled credential. `device_id` is the
/// id the custody record holds for the current bearer.
#[allow(clippy::too_many_arguments)]
pub(crate) fn run(
    custody: &dyn PairingCustodyWriter,
    records: &dyn RotationRecords,
    gate: &dyn CommitGate,
    transport: &dyn RotationTransport,
    reference: &NativeCredentialReference,
    device_id: &str,
    now_ms: u64,
    fresh: &dyn Fn() -> Result<Zeroizing<String>, Failure>,
) -> Result<Outcome, Failure> {
    if finish_accepted(custody, records, gate, reference, now_ms)? {
        return Ok(Outcome::Recovered);
    }
    let mut record = match records.read(reference).map_err(|_| Failure::Store)? {
        Some(raw) => RotationRecord::parse(&raw)?,
        None => RotationRecord::default(),
    };
    let current = Zeroizing::new(
        custody
            .read_bearer(reference)
            .map_err(|_| Failure::Store)?
            .ok_or(Failure::Missing)?,
    );
    let from = bearer_digest(&current);
    // A record from another enrollment, or a pending value that did not
    // start from this bearer, is stale: start this enrollment's clock.
    let stale = record
        .device
        .as_deref()
        .is_some_and(|device| device != device_id)
        || (record.pending.is_some() && record.from.as_deref() != Some(from.as_str()));
    if stale || record.rotated_at.is_none() {
        write_record(
            records,
            reference,
            &RotationRecord {
                device: Some(device_id.to_owned()),
                rotated_at: Some(now_ms),
                ..RotationRecord::default()
            },
        )?;
        return Ok(Outcome::Scheduled);
    }
    let mut pending = match record.pending.clone() {
        Some(pending) => Zeroizing::new(pending),
        None => {
            match record.rotated_at {
                None => return Ok(Outcome::Scheduled),
                Some(at) if now_ms.saturating_sub(at) < CADENCE_MS => return Ok(Outcome::NotDue),
                Some(_) => {}
            }
            let next = fresh()?;
            record.pending = Some(next.to_string());
            record.from = Some(from.clone());
            record.device = Some(device_id.to_owned());
            // Durable before the host can learn the value.
            write_record(records, reference, &record)?;
            next
        }
    };
    let mut regenerated = false;
    loop {
        let answer = match transport.rotate(&current, &pending) {
            // The overlap may have closed, or the host already used the new
            // value. The pending value authenticates once accepted.
            Answer::Unauthorized => match transport.rotate(&pending, &pending) {
                Answer::Unauthorized => return Err(Failure::Reconnect),
                other => other,
            },
            other => other,
        };
        match answer {
            Answer::Rotated {
                device_id: answered,
            } if answered == device_id => {
                commit(
                    custody, records, gate, reference, &current, &pending, device_id, now_ms,
                )?;
                return Ok(Outcome::Rotated);
            }
            Answer::Rotated { .. } => return Err(Failure::DeviceMismatch),
            // The host stored nothing for this value. Replace it once.
            Answer::CredentialUnavailable if !regenerated => {
                regenerated = true;
                pending = fresh()?;
                record.pending = Some(pending.to_string());
                write_record(records, reference, &record)?;
            }
            Answer::Unauthorized => return Err(Failure::Reconnect),
            _ => return Err(Failure::RetryLater),
        }
    }
}

/// Production records: a separate keychain service, keyed like the custody
/// companion so one install's records never collide with another's.
pub(crate) struct KeychainRotationRecords {
    owner: NativeDeviceCustodyOwner,
}

impl KeychainRotationRecords {
    pub(crate) fn new(owner: NativeDeviceCustodyOwner) -> Self {
        Self { owner }
    }

    fn entry(
        &self,
        reference: &NativeCredentialReference,
    ) -> Result<crate::native_secure_entry::NativeSecureEntry, String> {
        let account = native_device_custody::metadata_account(&self.owner, reference)?;
        crate::initialize_credential_store()?;
        crate::native_secure_entry::NativeSecureEntry::new(
            RECORD_SERVICE,
            &format!("{RECORD_PREFIX}:{account}"),
        )
        .map_err(|_| "Station rotation record is unavailable".to_owned())
    }
}

impl RotationRecords for KeychainRotationRecords {
    fn read(&self, reference: &NativeCredentialReference) -> Result<Option<String>, String> {
        match self.entry(reference)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(error) if crate::is_missing_credential(&error) => Ok(None),
            Err(_) => Err("Station rotation record is unavailable".into()),
        }
    }
    fn write(&self, reference: &NativeCredentialReference, raw: &str) -> Result<(), String> {
        self.entry(reference)?
            .set_password(raw)
            .map_err(|_| "Station rotation record is unavailable".into())
    }
    fn delete(&self, reference: &NativeCredentialReference) -> Result<(), String> {
        match self.entry(reference)?.delete_credential() {
            Ok(()) => Ok(()),
            Err(error) if crate::is_missing_credential(&error) => Ok(()),
            Err(_) => Err("Station rotation record is unavailable".into()),
        }
    }
}

/// The pinned transport: a fresh nonce, then the rotate request signed over
/// its exact method, path and body by the enrolled device key.
pub(crate) struct PinnedTransport<'a> {
    pub(crate) target: &'a crate::pinned_native_consumer::ConsumerTarget,
    pub(crate) pin: &'a str,
    pub(crate) device_id: &'a str,
    pub(crate) sign: &'a dyn Fn(&[u8]) -> Option<Vec<u8>>,
}

fn answer(status: u16, body: &[u8]) -> Answer {
    let value: serde_json::Value = serde_json::from_slice(body).unwrap_or_default();
    // The route's own refusals carry a string code. The auth boundary's
    // carry an object: a credential the host no longer knows may be 401 or
    // 403 there, and both mean "try the other value".
    let code = value.get("error").and_then(|v| v.as_str()).unwrap_or("");
    let boundary = value.get("error").is_some_and(|v| v.is_object());
    match (status, code) {
        (403, _) if boundary => Answer::Unauthorized,
        (200, _) => value
            .get("deviceId")
            .and_then(|v| v.as_str())
            .filter(|id| !id.is_empty() && id.len() <= 256)
            .map(|id| Answer::Rotated {
                device_id: id.to_owned(),
            })
            .unwrap_or(Answer::Refused),
        (401, _) => Answer::Unauthorized,
        (409, "credential_unavailable") => Answer::CredentialUnavailable,
        (409, "rotation_pending") => Answer::RotationPending,
        _ => Answer::Refused,
    }
}

impl RotationTransport for PinnedTransport<'_> {
    fn rotate(&self, bearer: &str, next: &str) -> Answer {
        use crate::pinned_host::{device_proof_header, device_proof_message, DeviceProofRequest};
        if !self.target.is_pinned() {
            return Answer::Refused;
        }
        let agent = self.target.agent(
            ureq::Agent::config_builder()
                .max_redirects(0)
                .timeout_global(Some(std::time::Duration::from_secs(15)))
                .http_status_as_error(false),
        );
        let send = |url: &url::Url, proof: Option<&str>, body: &[u8]| {
            let mut builder = ureq::http::Request::builder()
                .method("POST")
                .uri(url.as_str())
                .header("authorization", format!("Bearer {bearer}"));
            if let Some(proof) = proof {
                builder = builder
                    .header(crate::pinned_host::DEVICE_PROOF_HEADER, proof)
                    .header("content-type", "application/json");
            }
            let request = builder.body(body.to_vec()).ok()?;
            let mut response = agent.run(request).ok()?;
            let status = response.status().as_u16();
            let bytes = response
                .body_mut()
                .with_config()
                .limit(65536)
                .read_to_vec()
                .ok()?;
            Some((status, bytes))
        };
        let Some(nonce_url) = self.target.url(crate::pinned_host::DEVICE_PROOF_NONCE_PATH) else {
            return Answer::Refused;
        };
        let nonce = match send(&nonce_url, None, &[]) {
            None => return Answer::Unreachable,
            Some((401 | 403, _)) => return Answer::Unauthorized,
            Some((200, bytes)) => serde_json::from_slice::<serde_json::Value>(&bytes)
                .ok()
                .and_then(|v| v.get("nonce").and_then(|n| n.as_str()).map(str::to_owned)),
            Some(_) => None,
        };
        let Some(nonce) = nonce else {
            return Answer::Refused;
        };
        let Some(url) = self.target.url(ROTATE_PATH) else {
            return Answer::Refused;
        };
        let body = Zeroizing::new(serde_json::json!({ "credential": next }).to_string());
        let sent_target = match url.query() {
            Some(query) => format!("{}?{query}", url.path()),
            None => url.path().to_owned(),
        };
        let message = device_proof_message(&DeviceProofRequest {
            pin: self.pin,
            device_id: self.device_id,
            method: "POST",
            target: &sent_target,
            nonce: &nonce,
            body: body.as_bytes(),
        });
        let Some(proof) =
            (self.sign)(&message).and_then(|signature| device_proof_header(&nonce, &signature))
        else {
            return Answer::Refused;
        };
        match send(&url, Some(&proof), body.as_bytes()) {
            None => Answer::Unreachable,
            Some((status, bytes)) => answer(status, &bytes),
        }
    }
}

/// The production gate: the saved-Station lock every profile and credential
/// change already takes, then a fresh check that `reference` is still the
/// active Station's authorized credential.
struct AppGate<'a> {
    app: &'a tauri::AppHandle,
    origin: &'a str,
    reference: &'a NativeCredentialReference,
}

impl CommitGate for AppGate<'_> {
    fn locked(&self, write: &mut dyn FnMut(bool) -> Result<(), Failure>) -> Result<(), Failure> {
        use tauri::Manager;
        let path = crate::station_profiles_path(self.app).map_err(|_| Failure::Store)?;
        let _lock =
            crate::lock_station_profiles_for_app(self.app, &path).map_err(|_| Failure::Store)?;
        let active = crate::native_active_station_origin(self.app).as_deref() == Some(self.origin)
            && self
                .app
                .try_state::<crate::NativeProfileAuthority>()
                .is_some_and(|authority| {
                    crate::authorized_profile_for_origin(self.app, &authority, self.origin)
                        .is_ok_and(|reference| &reference == self.reference)
                });
        write(active)
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// One production check for the active Station's host-enrolled credential.
/// Anything else is left alone.
pub(crate) fn check(app: &tauri::AppHandle) -> Result<Option<Outcome>, Failure> {
    use tauri::Manager;
    let Some(origin) = crate::native_active_station_origin(app) else {
        return Ok(None);
    };
    let Some(authority) = app.try_state::<crate::NativeProfileAuthority>() else {
        return Ok(None);
    };
    let Ok(reference) = crate::authorized_profile_for_origin(app, &authority, &origin) else {
        return Ok(None);
    };
    if !crate::pinned_local_service::is_host_enrolled(&reference) {
        return Ok(None);
    }
    let custody =
        native_device_custody::DesktopPairingCustody::for_app(app).map_err(|_| Failure::Store)?;
    let owner = NativeDeviceCustodyOwner::for_app(app).map_err(|_| Failure::Store)?;
    let records = KeychainRotationRecords::new(owner.clone());
    let gate = AppGate {
        app,
        origin: &origin,
        reference: &reference,
    };
    // Finish an accepted rotation first: until then the custody record names
    // the old bearer and the pinned consumer would refuse the new one.
    if finish_accepted(&custody, &records, &gate, &reference, now_ms())? {
        return Ok(Some(Outcome::Recovered));
    }
    let consumer =
        crate::pinned_native_consumer::for_origin(app, &origin).map_err(|_| Failure::Reconnect)?;
    let binding = consumer
        .binding
        .as_ref()
        .filter(|_| consumer.target.is_pinned())
        .ok_or(Failure::Reconnect)?;
    let (_, device_id) = native_device_custody::host_device_for(
        &owner,
        &reference,
        &consumer.credential,
        &native_device_custody::DesktopCustodyMetadataStore,
    )
    .map_err(|_| Failure::Reconnect)?;
    let identifier = app.config().identifier.clone();
    let channel = crate::native_app_channel(&identifier, cfg!(debug_assertions));
    let config_dir = app.path().app_config_dir().map_err(|_| Failure::Store)?;
    let installation_id =
        crate::desktop_installation::read_or_create(&config_dir).map_err(|_| Failure::Store)?;
    let key_owner = crate::pinned_local_service::EnrollmentKeyOwner::new(
        &identifier,
        channel,
        &installation_id,
        &binding.home,
    )
    .map_err(|_| Failure::Store)?;
    let vault = crate::pinned_local_service::enrollment_key_vault();
    let sign = |message: &[u8]| vault.sign_es256_p1363(&key_owner, message).ok();
    let transport = PinnedTransport {
        target: &consumer.target,
        pin: &binding.pin,
        device_id: &device_id,
        sign: &sign,
    };
    run(
        &custody,
        &records,
        &gate,
        &transport,
        &reference,
        &device_id,
        now_ms(),
        &generate,
    )
    .map(Some)
}

/// Check shortly after startup, then every six hours. Failures keep every
/// stored value and wait for the next check.
pub(crate) fn start(app: tauri::AppHandle) {
    let _ = std::thread::Builder::new()
        .name("station-credential-rotation".into())
        .spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(90));
            loop {
                match check(&app) {
                    Ok(Some(outcome)) => log::info!("desktop credential rotation: {outcome:?}"),
                    Ok(None) => {}
                    Err(failure) => log::warn!("desktop credential rotation: {failure:?}"),
                }
                std::thread::sleep(std::time::Duration::from_secs(6 * 60 * 60));
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::native_device_custody::{HostBinding, NativeDeviceCustodyMetadata};
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::sync::Mutex;

    const PIN: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const DEVICE: &str = "5b8f3c2a-1d4e-4f6a-9b7c-0e1d2c3b4a59";

    fn reference() -> NativeCredentialReference {
        NativeCredentialReference {
            kind: "station-bearer".into(),
            id: format!(
                "{}this-computer",
                crate::pinned_local_service::REFERENCE_PREFIX
            ),
        }
    }

    #[derive(Default)]
    struct Memory {
        owner: Option<NativeDeviceCustodyOwner>,
        bearer: Mutex<Option<String>>,
        metadata: Mutex<HashMap<String, String>>,
        records: Mutex<Option<String>>,
        /// Fail the next custody write, to stop at that crash point.
        fail_metadata_write: Mutex<bool>,
    }

    impl Memory {
        fn enrolled(bearer: &str) -> Self {
            let owner = NativeDeviceCustodyOwner::fixture();
            let memory = Self {
                owner: Some(owner.clone()),
                ..Self::default()
            };
            *memory.bearer.lock().unwrap() = Some(bearer.into());
            let record = NativeDeviceCustodyMetadata::for_pairing(
                &owner,
                &reference(),
                bearer,
                "https://127.0.0.1:41000",
                "3c6f0a2b-7d1e-4b9a-8c5f-1e2d3c4b5a69",
                "8a0e6b55-3c1c-4b1e-9b8e-2b4f6c7d8e9f",
                DEVICE,
                "device",
            )
            .unwrap()
            .with_host_binding(&HostBinding {
                pin: PIN.into(),
                home: std::env::temp_dir(),
            })
            .unwrap();
            memory.write_metadata(&record).unwrap();
            memory
        }

        fn bound_to(&self, bearer: &str) -> bool {
            native_device_custody::host_device_for(
                self.owner(),
                &reference(),
                bearer,
                &MetadataView(self),
            )
            .is_ok_and(|(binding, device)| binding.pin == PIN && device == DEVICE)
        }

        fn record(&self) -> RotationRecord {
            self.records
                .lock()
                .unwrap()
                .as_deref()
                .map(|raw| RotationRecord::parse(raw).unwrap())
                .unwrap_or_default()
        }
    }

    struct MetadataView<'a>(&'a Memory);
    impl native_device_custody::CustodyMetadataStore for MetadataView<'_> {
        fn read(&self, account: &str) -> Result<Option<String>, String> {
            Ok(self.0.metadata.lock().unwrap().get(account).cloned())
        }
    }

    impl PairingCustodyWriter for Memory {
        fn owner(&self) -> &NativeDeviceCustodyOwner {
            self.owner.as_ref().unwrap()
        }
        fn read_bearer(&self, _: &NativeCredentialReference) -> Result<Option<String>, String> {
            Ok(self.bearer.lock().unwrap().clone())
        }
        fn read_metadata(&self, account: &str) -> Result<Option<String>, String> {
            Ok(self.metadata.lock().unwrap().get(account).cloned())
        }
        fn write_journal(&self, _: &str, _: &str) -> Result<(), String> {
            Ok(())
        }
        fn write_bearer(
            &self,
            _: &NativeCredentialReference,
            password: &str,
        ) -> Result<(), String> {
            *self.bearer.lock().unwrap() = Some(password.into());
            Ok(())
        }
        fn write_metadata(&self, metadata: &NativeDeviceCustodyMetadata) -> Result<(), String> {
            if std::mem::take(&mut *self.fail_metadata_write.lock().unwrap()) {
                return Err("crash".into());
            }
            let account =
                native_device_custody::metadata_account(self.owner(), &metadata.reference)?;
            self.metadata
                .lock()
                .unwrap()
                .insert(account, serde_json::to_string(metadata).unwrap());
            Ok(())
        }
        fn delete_bearer(&self, _: &NativeCredentialReference) -> Result<(), String> {
            *self.bearer.lock().unwrap() = None;
            Ok(())
        }
        fn delete_metadata(&self, _: &NativeCredentialReference) -> Result<(), String> {
            Ok(())
        }
    }

    impl RotationRecords for Memory {
        fn read(&self, _: &NativeCredentialReference) -> Result<Option<String>, String> {
            Ok(self.records.lock().unwrap().clone())
        }
        fn write(&self, _: &NativeCredentialReference, raw: &str) -> Result<(), String> {
            *self.records.lock().unwrap() = Some(raw.into());
            Ok(())
        }
        fn delete(&self, _: &NativeCredentialReference) -> Result<(), String> {
            *self.records.lock().unwrap() = None;
            Ok(())
        }
    }

    /// A host following the confirmed wire contract: the old value works
    /// until the overlap closes or the new value is used; a resend of the
    /// accepted value is a no-op under either credential.
    struct Host {
        current: RefCell<String>,
        previous: RefCell<Option<String>>,
        overlap_open: RefCell<bool>,
        calls: RefCell<Vec<(String, String)>>,
        script: RefCell<Vec<Answer>>,
        device: String,
    }

    impl Host {
        fn new(current: &str) -> Self {
            Self {
                current: RefCell::new(current.into()),
                previous: RefCell::new(None),
                overlap_open: RefCell::new(false),
                calls: RefCell::new(Vec::new()),
                script: RefCell::new(Vec::new()),
                device: DEVICE.into(),
            }
        }
        fn authenticates(&self, bearer: &str) -> bool {
            *self.current.borrow() == bearer
                || (*self.overlap_open.borrow()
                    && self.previous.borrow().as_deref() == Some(bearer))
        }
    }

    impl RotationTransport for Host {
        fn rotate(&self, bearer: &str, next: &str) -> Answer {
            self.calls.borrow_mut().push((bearer.into(), next.into()));
            if let Some(scripted) = self.script.borrow_mut().pop() {
                return scripted;
            }
            if !self.authenticates(bearer) {
                return Answer::Unauthorized;
            }
            if bearer == next && *self.current.borrow() == next {
                // First use of the new value closes the overlap.
                *self.overlap_open.borrow_mut() = false;
                return Answer::Rotated {
                    device_id: self.device.clone(),
                };
            }
            if *self.current.borrow() == next {
                return Answer::Rotated {
                    device_id: self.device.clone(),
                };
            }
            let old = self.current.replace(next.into());
            *self.previous.borrow_mut() = Some(old);
            *self.overlap_open.borrow_mut() = true;
            Answer::Rotated {
                device_id: self.device.clone(),
            }
        }
    }

    fn sequence(
        values: &'static [&'static str],
    ) -> impl Fn() -> Result<Zeroizing<String>, Failure> {
        let next = Mutex::new(0_usize);
        move || {
            let mut index = next.lock().unwrap();
            let value = values[*index];
            *index += 1;
            Ok(Zeroizing::new(value.to_owned()))
        }
    }

    /// The lock is free and the reference is still active.
    struct Open;
    impl CommitGate for Open {
        fn locked(
            &self,
            write: &mut dyn FnMut(bool) -> Result<(), Failure>,
        ) -> Result<(), Failure> {
            write(true)
        }
    }

    /// The person chose another Station while the request was in flight.
    struct Switched;
    impl CommitGate for Switched {
        fn locked(
            &self,
            write: &mut dyn FnMut(bool) -> Result<(), Failure>,
        ) -> Result<(), Failure> {
            write(false)
        }
    }

    /// Runs another writer's change while the request is in flight, then
    /// lets the host answer.
    struct During<'a> {
        host: &'a Host,
        action: &'a dyn Fn(),
    }
    impl RotationTransport for During<'_> {
        fn rotate(&self, bearer: &str, next: &str) -> Answer {
            (self.action)();
            self.host.rotate(bearer, next)
        }
    }

    const RECONNECTED: &str = "ccccccccccccccccccccccccccccccccccccccccccc";

    #[test]
    fn a_reconnect_forget_or_switch_during_the_request_is_never_overwritten() {
        // Reconnect: a new enrollment replaced the bearer and its custody.
        let store = Memory::enrolled(OLD);
        due(&store);
        let host = Host::new(OLD);
        let reconnect = || {
            let fresh = Memory::enrolled(RECONNECTED);
            *store.bearer.lock().unwrap() = Some(RECONNECTED.into());
            *store.metadata.lock().unwrap() = fresh.metadata.lock().unwrap().clone();
        };
        let during = During {
            host: &host,
            action: &reconnect,
        };
        assert_eq!(
            run(
                &store,
                &store,
                &Open,
                &during,
                &reference(),
                DEVICE,
                31 * DAY,
                &sequence(&[NEW])
            ),
            Err(Failure::Changed)
        );
        assert_eq!(store.bearer.lock().unwrap().as_deref(), Some(RECONNECTED));
        assert!(store.bound_to(RECONNECTED) && !store.bound_to(NEW));
        assert_eq!(*store.records.lock().unwrap(), None);

        // Forget: the bearer is removed and must not be recreated.
        let store = Memory::enrolled(OLD);
        due(&store);
        let host = Host::new(OLD);
        let forget = || *store.bearer.lock().unwrap() = None;
        let during = During {
            host: &host,
            action: &forget,
        };
        assert_eq!(
            run(
                &store,
                &store,
                &Open,
                &during,
                &reference(),
                DEVICE,
                31 * DAY,
                &sequence(&[NEW])
            ),
            Err(Failure::Changed)
        );
        assert_eq!(*store.bearer.lock().unwrap(), None);
        assert_eq!(*store.records.lock().unwrap(), None);

        // Another Station became active: nothing is written.
        let store = Memory::enrolled(OLD);
        due(&store);
        let host = Host::new(OLD);
        assert_eq!(
            run(
                &store,
                &store,
                &Switched,
                &host,
                &reference(),
                DEVICE,
                31 * DAY,
                &sequence(&[NEW])
            ),
            Err(Failure::Changed)
        );
        assert_eq!(store.bearer.lock().unwrap().as_deref(), Some(OLD));
        assert!(store.bound_to(OLD));

        // The local tail of an accepted rotation obeys the same lock.
        let store = Memory::enrolled(OLD);
        *store.bearer.lock().unwrap() = Some(NEW.into());
        store
            .write(
                &reference(),
                &serde_json::to_string(&RotationRecord {
                    pending: Some(NEW.into()),
                    from: Some(bearer_digest(OLD)),
                    device: Some(DEVICE.into()),
                    rotated_at: Some(0),
                })
                .unwrap(),
            )
            .unwrap();
        assert_eq!(
            finish_accepted(&store, &store, &Switched, &reference(), 1),
            Err(Failure::Changed)
        );
        assert!(!store.bound_to(NEW));
    }

    const OLD: &str = "oooooooooooooooooooooooooooooooooooooooooo0";
    const NEW: &str = "nnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn1";
    const OTHER: &str = "rrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrr2";
    const DAY: u64 = 24 * 60 * 60 * 1000;

    #[test]
    fn generated_values_have_the_host_form() {
        let value = generate().unwrap();
        assert!(valid_credential(&value));
        assert_ne!(*value, *generate().unwrap());
    }

    #[test]
    fn the_first_check_starts_the_clock_and_rotation_waits_thirty_days() {
        let store = Memory::enrolled(OLD);
        let host = Host::new(OLD);
        let fresh = sequence(&[NEW]);
        let run_at = |now| {
            run(
                &store,
                &store,
                &Open,
                &host,
                &reference(),
                DEVICE,
                now,
                &fresh,
            )
        };
        assert_eq!(run_at(1_000), Ok(Outcome::Scheduled));
        assert_eq!(run_at(1_000 + 29 * DAY), Ok(Outcome::NotDue));
        assert!(host.calls.borrow().is_empty());
        assert_eq!(run_at(1_000 + 30 * DAY), Ok(Outcome::Rotated));
        assert_eq!(store.bearer.lock().unwrap().as_deref(), Some(NEW));
        assert!(store.bound_to(NEW) && !store.bound_to(OLD));
        assert_eq!(
            store.record(),
            RotationRecord {
                device: Some(DEVICE.into()),
                rotated_at: Some(1_000 + 30 * DAY),
                ..RotationRecord::default()
            }
        );
        assert_eq!(*host.calls.borrow(), vec![(OLD.into(), NEW.into())]);
    }

    fn due(store: &Memory) {
        store
            .write(
                &reference(),
                &serde_json::to_string(&RotationRecord {
                    rotated_at: Some(0),
                    ..RotationRecord::default()
                })
                .unwrap(),
            )
            .unwrap();
    }

    #[test]
    fn a_crash_before_the_host_answered_resends_the_same_pending_value() {
        let store = Memory::enrolled(OLD);
        due(&store);
        let host = Host::new(OLD);
        host.script.borrow_mut().push(Answer::Unreachable);
        let fresh = sequence(&[NEW]);
        assert_eq!(
            run(
                &store,
                &store,
                &Open,
                &host,
                &reference(),
                DEVICE,
                31 * DAY,
                &fresh
            ),
            Err(Failure::RetryLater)
        );
        assert_eq!(store.record().pending.as_deref(), Some(NEW));
        assert_eq!(store.bearer.lock().unwrap().as_deref(), Some(OLD));
        // The retry never generates another value.
        let none = sequence(&[]);
        assert_eq!(
            run(
                &store,
                &store,
                &Open,
                &host,
                &reference(),
                DEVICE,
                31 * DAY,
                &none
            ),
            Ok(Outcome::Rotated)
        );
        assert!(store.bound_to(NEW));
    }

    #[test]
    fn after_the_overlap_closed_the_accepted_pending_value_authenticates() {
        let store = Memory::enrolled(OLD);
        due(&store);
        let host = Host::new(OLD);
        // The host accepted NEW, the app crashed before committing, and the
        // five-minute overlap has closed.
        store
            .write(
                &reference(),
                &serde_json::to_string(&RotationRecord {
                    pending: Some(NEW.into()),
                    from: Some(bearer_digest(OLD)),
                    device: Some(DEVICE.into()),
                    rotated_at: Some(0),
                })
                .unwrap(),
            )
            .unwrap();
        host.rotate(OLD, NEW);
        *host.overlap_open.borrow_mut() = false;
        host.calls.borrow_mut().clear();
        let none = sequence(&[]);
        assert_eq!(
            run(
                &store,
                &store,
                &Open,
                &host,
                &reference(),
                DEVICE,
                31 * DAY,
                &none
            ),
            Ok(Outcome::Rotated)
        );
        assert_eq!(
            *host.calls.borrow(),
            vec![(OLD.into(), NEW.into()), (NEW.into(), NEW.into())]
        );
        assert!(store.bound_to(NEW));
    }

    #[test]
    fn a_crash_after_storing_the_bearer_finishes_locally_without_the_host() {
        let store = Memory::enrolled(OLD);
        due(&store);
        let host = Host::new(OLD);
        *store.fail_metadata_write.lock().unwrap() = true;
        let fresh = sequence(&[NEW]);
        assert_eq!(
            run(
                &store,
                &store,
                &Open,
                &host,
                &reference(),
                DEVICE,
                31 * DAY,
                &fresh
            ),
            Err(Failure::Store)
        );
        // Bearer moved, custody still names the old one: the pinned consumer
        // would refuse until recovery.
        assert_eq!(store.bearer.lock().unwrap().as_deref(), Some(NEW));
        assert!(!store.bound_to(NEW));
        host.calls.borrow_mut().clear();
        assert_eq!(
            run(
                &store,
                &store,
                &Open,
                &host,
                &reference(),
                DEVICE,
                32 * DAY,
                &sequence(&[])
            ),
            Ok(Outcome::Recovered)
        );
        assert!(host.calls.borrow().is_empty());
        assert!(store.bound_to(NEW));
        assert_eq!(store.record().pending, None);
        assert_eq!(store.record().rotated_at, Some(32 * DAY));
    }

    #[test]
    fn a_new_enrollment_never_resends_or_restores_an_earlier_rotation() {
        // The earlier enrollment left a pending value that started from its
        // own bearer. The new enrollment has a fresh bearer under the same
        // reference.
        for stale in [
            RotationRecord {
                pending: Some(NEW.into()),
                from: Some(bearer_digest(OTHER)),
                device: Some(DEVICE.into()),
                rotated_at: Some(0),
            },
            RotationRecord {
                pending: Some(NEW.into()),
                from: Some(bearer_digest(OLD)),
                device: Some("device-0".into()),
                rotated_at: Some(0),
            },
            RotationRecord {
                device: Some("device-0".into()),
                rotated_at: Some(0),
                ..RotationRecord::default()
            },
        ] {
            let store = Memory::enrolled(OLD);
            store
                .write(&reference(), &serde_json::to_string(&stale).unwrap())
                .unwrap();
            let host = Host::new(OLD);
            assert_eq!(
                run(
                    &store,
                    &store,
                    &Open,
                    &host,
                    &reference(),
                    DEVICE,
                    90 * DAY,
                    &|| { panic!("a stale record never starts a rotation") }
                ),
                Ok(Outcome::Scheduled)
            );
            assert!(host.calls.borrow().is_empty());
            assert_eq!(store.bearer.lock().unwrap().as_deref(), Some(OLD));
            assert!(store.bound_to(OLD));
            assert_eq!(
                store.record(),
                RotationRecord {
                    device: Some(DEVICE.into()),
                    rotated_at: Some(90 * DAY),
                    ..RotationRecord::default()
                }
            );
        }
    }

    #[test]
    fn debug_never_prints_a_pending_value() {
        let record = RotationRecord {
            pending: Some(NEW.into()),
            ..RotationRecord::default()
        };
        let printed = format!("{record:?}");
        assert!(!printed.contains(NEW) && printed.contains("<redacted>"));
    }

    #[test]
    fn two_refusals_mean_reconnect_and_nothing_is_dropped() {
        let store = Memory::enrolled(OLD);
        due(&store);
        let host = Host::new(OTHER);
        assert_eq!(
            run(
                &store,
                &store,
                &Open,
                &host,
                &reference(),
                DEVICE,
                31 * DAY,
                &sequence(&[NEW])
            ),
            Err(Failure::Reconnect)
        );
        assert_eq!(store.bearer.lock().unwrap().as_deref(), Some(OLD));
        assert!(store.bound_to(OLD));
        assert_eq!(store.record().pending.as_deref(), Some(NEW));
    }

    #[test]
    fn another_device_answer_never_commits() {
        let store = Memory::enrolled(OLD);
        due(&store);
        let mut host = Host::new(OLD);
        host.device = "device-2".into();
        assert_eq!(
            run(
                &store,
                &store,
                &Open,
                &host,
                &reference(),
                DEVICE,
                31 * DAY,
                &sequence(&[NEW])
            ),
            Err(Failure::DeviceMismatch)
        );
        assert_eq!(store.bearer.lock().unwrap().as_deref(), Some(OLD));
        assert!(store.bound_to(OLD));
    }

    #[test]
    fn a_colliding_value_is_replaced_once_and_conflicts_wait() {
        let store = Memory::enrolled(OLD);
        due(&store);
        let host = Host::new(OLD);
        host.script.borrow_mut().push(Answer::CredentialUnavailable);
        assert_eq!(
            run(
                &store,
                &store,
                &Open,
                &host,
                &reference(),
                DEVICE,
                31 * DAY,
                &sequence(&[NEW, OTHER])
            ),
            Ok(Outcome::Rotated)
        );
        assert_eq!(store.bearer.lock().unwrap().as_deref(), Some(OTHER));
        assert!(store.bound_to(OTHER));

        let store = Memory::enrolled(OLD);
        due(&store);
        let host = Host::new(OLD);
        host.script.borrow_mut().push(Answer::RotationPending);
        assert_eq!(
            run(
                &store,
                &store,
                &Open,
                &host,
                &reference(),
                DEVICE,
                31 * DAY,
                &sequence(&[NEW])
            ),
            Err(Failure::RetryLater)
        );
        assert_eq!(store.record().pending.as_deref(), Some(NEW));
        assert!(store.bound_to(OLD));
    }

    #[test]
    fn wire_answers_follow_the_confirmed_contract() {
        assert_eq!(
            answer(200, br#"{"deviceId":"d","previousValidUntil":5}"#),
            Answer::Rotated {
                device_id: "d".into()
            }
        );
        assert_eq!(answer(200, b"{}"), Answer::Refused);
        assert_eq!(
            answer(401, br#"{"error":"device_proof_invalid"}"#),
            Answer::Unauthorized
        );
        assert_eq!(
            answer(409, br#"{"error":"credential_unavailable"}"#),
            Answer::CredentialUnavailable
        );
        assert_eq!(
            answer(409, br#"{"error":"rotation_pending"}"#),
            Answer::RotationPending
        );
        assert_eq!(
            answer(403, br#"{"error":"desktop_host_required"}"#),
            Answer::Refused
        );
        assert_eq!(
            answer(401, br#"{"error":{"code":"device_proof_invalid"}}"#),
            Answer::Unauthorized
        );
        assert_eq!(
            answer(403, br#"{"error":{"code":"authentication_required"}}"#),
            Answer::Unauthorized
        );
        assert_eq!(
            answer(503, br#"{"error":"rotation_unavailable"}"#),
            Answer::Refused
        );
        assert_eq!(
            answer(400, br#"{"error":"invalid_request"}"#),
            Answer::Refused
        );
    }

    /// The production host (`pinned-host-station-cli.ts`), over the pinned
    /// listener with a real device proof.
    #[test]
    fn rotates_against_the_real_host_and_recovers_an_uncommitted_rotation() {
        use crate::pinned_host::tests::{enroll_app, station_home, DeviceKey, Station};
        let home = station_home();
        let _station = Station::start(home.path());
        let key = DeviceKey::generate();
        let enrolled = enroll_app(home.path(), &uuid::Uuid::new_v4().to_string(), &key)
            .expect("enrollment succeeds");
        let first = enrolled.credential.to_string();
        let host = crate::pinned_host::resolve(home.path(), Some(&enrolled.pin)).unwrap();
        let origin = host.origin();
        let target = crate::pinned_native_consumer::ConsumerTarget::pinned(host);
        let owner = NativeDeviceCustodyOwner::fixture();
        let store = Memory {
            owner: Some(owner.clone()),
            ..Memory::default()
        };
        *store.bearer.lock().unwrap() = Some(first.clone());
        store
            .write_metadata(
                &NativeDeviceCustodyMetadata::for_pairing(
                    &owner,
                    &reference(),
                    &first,
                    &origin,
                    &enrolled.environment_id,
                    &uuid::Uuid::new_v4().to_string(),
                    &enrolled.device_id,
                    "device",
                )
                .unwrap()
                .with_host_binding(&HostBinding {
                    pin: enrolled.pin.clone(),
                    home: home.path().to_path_buf(),
                })
                .unwrap(),
            )
            .unwrap();
        due(&store);
        let sign = |message: &[u8]| key.sign(message);
        let transport = PinnedTransport {
            target: &target,
            pin: &enrolled.pin,
            device_id: &enrolled.device_id,
            sign: &sign,
        };
        let id = enrolled.device_id.as_str();

        // A full rotation.
        assert_eq!(
            run(
                &store,
                &store,
                &Open,
                &transport,
                &reference(),
                id,
                31 * DAY,
                &generate
            ),
            Ok(Outcome::Rotated)
        );
        let second = store.bearer.lock().unwrap().clone().unwrap();
        assert_ne!(second, first);
        let custody = MetadataView(&store);
        assert!(
            native_device_custody::host_device_for(&owner, &reference(), &second, &custody).is_ok()
        );
        // Resending the accepted value is a no-op, and its first use closed
        // the overlap: the old value no longer authenticates.
        assert_eq!(
            transport.rotate(&second, &second),
            Answer::Rotated {
                device_id: id.into()
            }
        );
        assert_eq!(transport.rotate(&first, &second), Answer::Unauthorized);

        // A crash after the host accepted a value but before the app
        // committed it: the stored bearer is still the old one.
        let third = generate().unwrap();
        store
            .write(
                &reference(),
                &serde_json::to_string(&RotationRecord {
                    pending: Some(third.to_string()),
                    from: Some(bearer_digest(&second)),
                    device: Some(id.into()),
                    rotated_at: Some(0),
                })
                .unwrap(),
            )
            .unwrap();
        assert_eq!(
            transport.rotate(&second, &third),
            Answer::Rotated {
                device_id: id.into()
            }
        );
        assert_eq!(
            run(
                &store,
                &store,
                &Open,
                &transport,
                &reference(),
                id,
                62 * DAY,
                &|| { panic!("recovery never generates a value") }
            ),
            Ok(Outcome::Rotated)
        );
        assert_eq!(
            store.bearer.lock().unwrap().as_deref(),
            Some(third.as_str())
        );
        assert!(
            native_device_custody::host_device_for(&owner, &reference(), &third, &custody).is_ok()
        );
        assert_eq!(store.record().pending, None);
    }

    #[test]
    fn records_refuse_malformed_or_oversized_state() {
        for raw in [
            r#"{"pending":"short"}"#,
            r#"{"pending":null,"extra":1}"#,
            "not json",
        ] {
            assert_eq!(RotationRecord::parse(raw), Err(Failure::Store), "{raw}");
        }
        assert_eq!(
            RotationRecord::parse(&"x".repeat(MAX_RECORD_BYTES + 1)),
            Err(Failure::Store)
        );
    }
}
