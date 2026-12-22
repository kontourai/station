//! The desktop client of the pinned local listener (#6019,
//! `docs/design/local-host-trust.md`).
//!
//! The app trusts a local Station through one thing: the identity
//! certificate in the owner-only Station home. Everything here follows from
//! that.
//!
//! - [`resolve`] reads the certificate and the published listener port from
//!   the home, refusing files that are not private to this user.
//! - [`pin_tls`] makes a `ureq` configuration that trusts that certificate
//!   and nothing else, uses no proxy, follows no redirect and keeps no
//!   connection. A listener that cannot prove the pinned key gets a refused
//!   handshake and not one byte of a request.
//! - [`enroll`] performs host enrollment: it writes a single-use request
//!   into the home and proves its nonce twice over the pinned connection.
//!
//! The byte formats match `packages/shared/src/host-enrollment.ts`; the two
//! are checked against the same known answers in their tests.

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use ring::rand::SecureRandom;
use ring::{digest, hmac};
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

pub(crate) const HANDSHAKE_PATH: &str = "/.well-known/station/v1";
pub(crate) const ENROLLMENT_REQUESTS_PATH: &str =
    "/.well-known/station/v1/host-enrollment/requests";
const REQUEST_DOMAIN: &str = "station-host-enrollment/v1/request";
const COMPLETE_DOMAIN: &str = "station-host-enrollment/v1/complete";
const REQUEST_LIFETIME_MS: u64 = 60_000;
const MAX_CERTIFICATE_BYTES: u64 = 8192;
const MAX_ENDPOINT_BYTES: u64 = 256;
const MAX_RESPONSE_BYTES: u64 = 64 * 1024;

/// Why a local Station could not be reached safely. Each is a state the
/// person can act on. None of them falls back to an unpinned connection.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum PinnedHostFailure {
    /// The home has no identity certificate: the Station predates this.
    HostTooOld,
    /// The identity or request files are not private to this user.
    HomeUnsafe,
    /// The home's identity key is not the one this app pinned.
    IdentityChanged,
    /// Something answered on the port that could not prove the pinned key.
    IdentityMismatch,
    /// No pinned listener is published, or nothing answered on its port.
    Unreachable,
    EnrollmentExpired,
    EnrollmentLimited,
    EnrollmentRefused,
    /// The listener's Feature Preview is off on the Station.
    PreviewDisabled,
}

impl PinnedHostFailure {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::HostTooOld => "host-too-old",
            Self::HomeUnsafe => "home-unsafe",
            Self::IdentityChanged => "identity-changed",
            Self::IdentityMismatch => "identity-mismatch",
            Self::Unreachable => "unreachable",
            Self::EnrollmentExpired => "enrollment-expired",
            Self::EnrollmentLimited => "enrollment-limited",
            Self::EnrollmentRefused => "enrollment-refused",
            Self::PreviewDisabled => "preview-disabled",
        }
    }
}

/// A local Station's identity and where its pinned listener was published.
#[derive(Clone, Debug)]
pub(crate) struct PinnedHost {
    certificate_der: Vec<u8>,
    /// Base64url SHA-256 of the identity key's SubjectPublicKeyInfo.
    pub(crate) pin: String,
    /// A hint read from the home; trusted only after the handshake.
    pub(crate) tls_port: u16,
}

impl PinnedHost {
    /// The only origin a pinned credential may be sent to.
    pub(crate) fn origin(&self) -> String {
        format!("https://127.0.0.1:{}", self.tls_port)
    }

    /// A `rustls` client configuration that trusts this identity and
    /// nothing else, offering TLS 1.3 only, for a stream that is not an HTTP
    /// request (the pinned socket bridge).
    pub(crate) fn rustls_config(&self) -> Result<Arc<rustls::ClientConfig>, PinnedHostFailure> {
        let mut roots = rustls::RootCertStore::empty();
        roots
            .add(rustls::pki_types::CertificateDer::from(
                self.certificate_der.clone(),
            ))
            .map_err(|_| PinnedHostFailure::HomeUnsafe)?;
        // The provider ureq uses for every other pinned request (its
        // `rustls` feature selects ring), so both paths offer the same
        // algorithms to the listener.
        #[allow(deprecated)]
        let provider = rustls::crypto::ring::default_provider();
        let config = rustls::ClientConfig::builder_with_provider(Arc::new(provider))
            .with_protocol_versions(&[&rustls::version::TLS13])
            .map_err(|_| PinnedHostFailure::IdentityMismatch)?
            .with_root_certificates(roots)
            .with_no_client_auth();
        Ok(Arc::new(config))
    }

    /// The same identity published on another port, as a stale or forged
    /// port hint would name it.
    #[cfg(test)]
    pub(crate) fn on_port(&self, tls_port: u16) -> Self {
        Self {
            tls_port,
            ..self.clone()
        }
    }
}

enum PrivateFileError {
    Missing,
    Unsafe,
}

/// Reads a file private to this user, at most `max_bytes` long. Refuses a
/// link, a file with more than one name, a file or directory another user
/// owns or may access, and a file that changed between the check and the
/// open. `directory_forbidden_bits` are the mode bits the parent directory
/// must not have.
fn read_private_file(
    path: &Path,
    max_bytes: u64,
    #[cfg_attr(not(unix), allow(unused_variables))] directory_forbidden_bits: u32,
) -> Result<Vec<u8>, PrivateFileError> {
    use std::io::ErrorKind;
    let classify = |error: std::io::Error| match error.kind() {
        ErrorKind::NotFound => PrivateFileError::Missing,
        _ => PrivateFileError::Unsafe,
    };
    let parent = path.parent().ok_or(PrivateFileError::Unsafe)?;
    let parent_metadata = std::fs::symlink_metadata(parent).map_err(classify)?;
    if !parent_metadata.file_type().is_dir() {
        return Err(PrivateFileError::Unsafe);
    }
    let metadata = std::fs::symlink_metadata(path).map_err(classify)?;
    if !metadata.file_type().is_file() || metadata.len() > max_bytes {
        return Err(PrivateFileError::Unsafe);
    }
    crate::windows_path_trust::verify(&[
        (crate::windows_path_trust::TrustKind::Directory, parent),
        (crate::windows_path_trust::TrustKind::File, path),
    ])
    .map_err(|_| PrivateFileError::Unsafe)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
        let uid = unsafe { libc::geteuid() };
        if parent_metadata.uid() != uid
            || parent_metadata.mode() & directory_forbidden_bits != 0
            || metadata.uid() != uid
            || metadata.mode() & 0o077 != 0
            || metadata.nlink() != 1
        {
            return Err(PrivateFileError::Unsafe);
        }
        let file = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(path)
            .map_err(classify)?;
        let opened = file.metadata().map_err(|_| PrivateFileError::Unsafe)?;
        if opened.dev() != metadata.dev()
            || opened.ino() != metadata.ino()
            || opened.nlink() != 1
            || !opened.file_type().is_file()
            || opened.len() > max_bytes
        {
            return Err(PrivateFileError::Unsafe);
        }
        let mut bytes = Vec::new();
        file.take(max_bytes + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| PrivateFileError::Unsafe)?;
        if bytes.len() as u64 > max_bytes {
            return Err(PrivateFileError::Unsafe);
        }
        Ok(bytes)
    }
    #[cfg(not(unix))]
    {
        let file = std::fs::File::open(path).map_err(classify)?;
        let mut bytes = Vec::new();
        file.take(max_bytes + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| PrivateFileError::Unsafe)?;
        if bytes.len() as u64 > max_bytes {
            return Err(PrivateFileError::Unsafe);
        }
        Ok(bytes)
    }
}

/// One DER element: its tag, its content, the whole element and what follows.
fn read_tlv(input: &[u8]) -> Option<(u8, &[u8], &[u8], &[u8])> {
    let tag = *input.first()?;
    let first = *input.get(1)?;
    let (length, header) = if first < 0x80 {
        (first as usize, 2)
    } else {
        let count = (first & 0x7f) as usize;
        if count == 0 || count > 4 {
            return None;
        }
        let mut length = 0usize;
        for byte in input.get(2..2 + count)? {
            length = (length << 8) | *byte as usize;
        }
        (length, 2 + count)
    };
    let end = header.checked_add(length)?;
    let whole = input.get(..end)?;
    Some((tag, &whole[header..], whole, &input[end..]))
}

/// The SubjectPublicKeyInfo element of an X.509 certificate, header included.
fn subject_public_key_info(certificate_der: &[u8]) -> Option<&[u8]> {
    let (tag, certificate, _, rest) = read_tlv(certificate_der)?;
    if tag != 0x30 || !rest.is_empty() {
        return None;
    }
    let (tag, to_be_signed, _, _) = read_tlv(certificate)?;
    if tag != 0x30 {
        return None;
    }
    let mut cursor = to_be_signed;
    // version [0] EXPLICIT, present on every v3 certificate
    let (tag, _, _, rest) = read_tlv(cursor)?;
    if tag == 0xa0 {
        cursor = rest;
    }
    // serialNumber, signature, issuer, validity, subject
    for expected in [0x02, 0x30, 0x30, 0x30, 0x30] {
        let (tag, _, _, rest) = read_tlv(cursor)?;
        if tag != expected {
            return None;
        }
        cursor = rest;
    }
    let (tag, _, whole, _) = read_tlv(cursor)?;
    (tag == 0x30).then_some(whole)
}

/// The DER of the single certificate in `pem`. A file holding anything else
/// (a second certificate, text around it) is not Station's.
fn single_certificate_der(pem: &str) -> Option<Vec<u8>> {
    const BEGIN: &str = "-----BEGIN CERTIFICATE-----";
    const END: &str = "-----END CERTIFICATE-----";
    let pem = pem.trim();
    let body = pem.strip_prefix(BEGIN)?.strip_suffix(END)?;
    if body.contains("-----") {
        return None;
    }
    let base64: String = body.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    STANDARD.decode(base64).ok()
}

/// The pin of the identity certificate in `pem`, and its DER.
pub(crate) fn identity_from_pem(pem: &str) -> Option<(String, Vec<u8>)> {
    let der = single_certificate_der(pem)?;
    let pin = URL_SAFE_NO_PAD
        .encode(digest::digest(&digest::SHA256, subject_public_key_info(&der)?).as_ref());
    Some((pin, der))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HostTlsEndpoint {
    schema_version: u32,
    tls_port: u16,
    owner_pid: u32,
}

pub(crate) fn identity_certificate_path(home: &Path) -> PathBuf {
    home.join("security").join("host-identity.crt")
}

fn endpoint_path(home: &Path) -> PathBuf {
    home.join("runtime").join("host-tls.json")
}

fn requests_directory(home: &Path) -> PathBuf {
    home.join("runtime")
        .join("host-enrollment")
        .join("requests")
}

/// Reads the home's identity certificate and the published listener port.
/// With `expected_pin`, refuses a home whose key is not that one: an app
/// that already holds a credential never adopts a new identity on its own.
pub(crate) fn resolve(
    home: &Path,
    expected_pin: Option<&str>,
) -> Result<PinnedHost, PinnedHostFailure> {
    let pem = read_private_file(
        &identity_certificate_path(home),
        MAX_CERTIFICATE_BYTES,
        0o077,
    )
    .map_err(|error| match error {
        PrivateFileError::Missing => PinnedHostFailure::HostTooOld,
        PrivateFileError::Unsafe => PinnedHostFailure::HomeUnsafe,
    })?;
    let (pin, certificate_der) = std::str::from_utf8(&pem)
        .ok()
        .and_then(identity_from_pem)
        .ok_or(PinnedHostFailure::HomeUnsafe)?;
    if expected_pin.is_some_and(|expected| expected != pin) {
        return Err(PinnedHostFailure::IdentityChanged);
    }
    // The port is a hint, so its directory need only be this user's to write.
    let endpoint = read_private_file(&endpoint_path(home), MAX_ENDPOINT_BYTES, 0o022)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<HostTlsEndpoint>(&bytes).ok())
        .filter(|endpoint| {
            endpoint.schema_version == 1 && endpoint.tls_port != 0 && endpoint.owner_pid != 0
        })
        .ok_or(PinnedHostFailure::Unreachable)?;
    Ok(PinnedHost {
        certificate_der,
        pin,
        tls_port: endpoint.tls_port,
    })
}

/// Narrows a `ureq` configuration to the pinned listener: the identity
/// certificate is the only trust anchor, there is no proxy, no redirect is
/// followed and no connection is kept, so every exchange is a new handshake
/// against the key. The stock `rustls` verifier still checks the chain, the
/// dates, the address and the handshake signature.
pub(crate) fn pin_tls(
    host: &PinnedHost,
    builder: ureq::config::ConfigBuilder<ureq::typestate::AgentScope>,
) -> ureq::config::ConfigBuilder<ureq::typestate::AgentScope> {
    pin_anchor(host, builder)
        .max_idle_connections(0)
        .max_idle_connections_per_host(0)
}

/// [`pin_tls`] without its connection limit, for the app's request broker.
/// A kept connection was itself opened by a pinned handshake, so reusing it
/// sends nothing to a listener that has not proved the key.
pub(crate) fn pin_anchor(
    host: &PinnedHost,
    builder: ureq::config::ConfigBuilder<ureq::typestate::AgentScope>,
) -> ureq::config::ConfigBuilder<ureq::typestate::AgentScope> {
    let anchor = ureq::tls::Certificate::from_der(&host.certificate_der).to_owned();
    builder
        .proxy(None)
        .max_redirects(0)
        .https_only(true)
        .tls_config(
            ureq::tls::TlsConfig::builder()
                .root_certs(ureq::tls::RootCerts::Specific(Arc::new(vec![anchor])))
                .build(),
        )
}

/// `url` with its origin replaced by the pinned listener's. The listener's
/// port can change when the Station restarts; the credential stays bound to
/// the key, so the broker sends each request to wherever the home says the
/// key is served now.
pub(crate) fn rebase(url: &str, host: &PinnedHost) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let mut rebased = url::Url::parse(&host.origin()).ok()?;
    rebased.set_path(parsed.path());
    rebased.set_query(parsed.query());
    Some(rebased.to_string())
}

/// Proves the Station serving `home` holds its key and returns its
/// environment id. Sends no credential.
pub(crate) fn identify(host: &PinnedHost) -> Result<String, PinnedHostFailure> {
    let handshake = exchange(host, "GET", HANDSHAKE_PATH, None)?;
    if handshake.status != 200 {
        return Err(if handshake.status == 404 {
            refusal(&handshake)
        } else {
            PinnedHostFailure::Unreachable
        });
    }
    handshake
        .body
        .get("environmentId")
        .and_then(|value| value.as_str())
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .ok_or(PinnedHostFailure::Unreachable)
}

/// Whether a transport error means nothing was listening, as opposed to
/// something answering that is not this Station.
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
        // A certificate that does not chain to the pin, another address, or
        // something that does not speak TLS at all.
        _ => PinnedHostFailure::IdentityMismatch,
    }
}

struct Exchange {
    status: u16,
    body: serde_json::Value,
}

fn exchange(
    host: &PinnedHost,
    method: &str,
    path: &str,
    body: Option<&serde_json::Value>,
) -> Result<Exchange, PinnedHostFailure> {
    // A new agent for every exchange: nothing is shared between handshakes.
    let agent = ureq::Agent::new_with_config(
        pin_tls(
            host,
            ureq::Agent::config_builder()
                .timeout_global(Some(std::time::Duration::from_secs(15)))
                .http_status_as_error(false),
        )
        .build(),
    );
    let builder = ureq::http::Request::builder()
        .method(method)
        .uri(format!("{}{path}", host.origin()));
    let request = match body {
        Some(body) => builder
            .header("content-type", "application/json")
            .body(serde_json::to_vec(body).map_err(|_| PinnedHostFailure::EnrollmentRefused)?),
        None => builder.body(Vec::new()),
    }
    .map_err(|_| PinnedHostFailure::EnrollmentRefused)?;
    let mut response = agent.run(request).map_err(|error| failure_of(&error))?;
    let status = response.status().as_u16();
    let bytes = response
        .body_mut()
        .with_config()
        .limit(MAX_RESPONSE_BYTES)
        .read_to_vec()
        .map_err(|_| PinnedHostFailure::Unreachable)?;
    Ok(Exchange {
        status,
        body: serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null),
    })
}

/// The state a refusal from the host stands for.
fn refusal(exchange: &Exchange) -> PinnedHostFailure {
    let code = exchange
        .body
        .get("code")
        .and_then(|value| value.as_str())
        .or_else(|| exchange.body.get("error").and_then(|value| value.as_str()))
        .or_else(|| {
            exchange
                .body
                .pointer("/error/code")
                .and_then(|value| value.as_str())
        })
        .unwrap_or("");
    match code {
        "enrollment_expired" => PinnedHostFailure::EnrollmentExpired,
        "enrollment_limited" => PinnedHostFailure::EnrollmentLimited,
        "home_unsafe" => PinnedHostFailure::HomeUnsafe,
        "feature_preview_disabled" => PinnedHostFailure::PreviewDisabled,
        _ => PinnedHostFailure::EnrollmentRefused,
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum EnrollmentPurpose {
    Desktop,
}

impl EnrollmentPurpose {
    fn label(self) -> &'static str {
        match self {
            Self::Desktop => "desktop",
        }
    }
}

/// What both proofs cover, in this order.
pub(crate) struct EnrollmentTranscript<'a> {
    pub(crate) id: &'a str,
    pub(crate) client_id: &'a str,
    pub(crate) environment_id: &'a str,
    pub(crate) purpose: &'a str,
    pub(crate) device_key: &'a str,
    pub(crate) device_name: &'a str,
    pub(crate) pin: &'a str,
}

fn length_prefixed(out: &mut Vec<u8>, field: &str) {
    out.extend_from_slice(&(field.len() as u32).to_be_bytes());
    out.extend_from_slice(field.as_bytes());
}

fn transcript_fields(domain: &str, transcript: &EnrollmentTranscript<'_>) -> Vec<u8> {
    let mut out = Vec::new();
    for field in [
        domain,
        transcript.id,
        transcript.client_id,
        transcript.environment_id,
        transcript.purpose,
        transcript.device_key,
        transcript.device_name,
        transcript.pin,
    ] {
        length_prefixed(&mut out, field);
    }
    out
}

/// The bytes the first proof covers.
pub(crate) fn request_message(transcript: &EnrollmentTranscript<'_>) -> Vec<u8> {
    transcript_fields(REQUEST_DOMAIN, transcript)
}

/// The bytes the second proof and the device key's signature cover.
pub(crate) fn complete_message(transcript: &EnrollmentTranscript<'_>, challenge: &str) -> Vec<u8> {
    let mut out = transcript_fields(COMPLETE_DOMAIN, transcript);
    length_prefixed(&mut out, challenge);
    out
}

fn mac(nonce: &[u8], message: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, nonce), message).as_ref())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Checks that the request directory is private to this user and that
/// nothing between it and the home could be replaced by someone else.
fn assert_private_requests_directory(home: &Path) -> Result<PathBuf, PinnedHostFailure> {
    let directory = requests_directory(home);
    let chain = [
        (home.join("runtime"), 0o022u32),
        (home.join("runtime").join("host-enrollment"), 0o022),
        (directory.clone(), 0o077),
    ];
    for (path, _forbidden) in &chain {
        let metadata = std::fs::symlink_metadata(path).map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                // The Station has not prepared it: it is not accepting requests.
                PinnedHostFailure::Unreachable
            } else {
                PinnedHostFailure::HomeUnsafe
            }
        })?;
        if !metadata.file_type().is_dir() {
            return Err(PinnedHostFailure::HomeUnsafe);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & _forbidden != 0 {
                return Err(PinnedHostFailure::HomeUnsafe);
            }
        }
    }
    crate::windows_path_trust::verify(&[(
        crate::windows_path_trust::TrustKind::Directory,
        directory.as_path(),
    )])
    .map_err(|_| PinnedHostFailure::HomeUnsafe)?;
    Ok(directory)
}

/// Removes the request file when enrollment leaves this scope. The host
/// deletes the file when it takes it; this covers a request that never
/// arrived.
struct RequestFile(PathBuf);
impl Drop for RequestFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn write_request_file(
    directory: &Path,
    id: &str,
    nonce: &[u8],
    expires_at: u64,
) -> Result<RequestFile, PinnedHostFailure> {
    let path = directory.join(id);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options
        .open(&path)
        .map_err(|_| PinnedHostFailure::HomeUnsafe)?;
    let guard = RequestFile(path);
    let content = serde_json::json!({
        "schemaVersion": 1,
        "nonce": URL_SAFE_NO_PAD.encode(nonce),
        "expiresAt": expires_at,
    });
    file.write_all(content.to_string().as_bytes())
        .and_then(|()| file.sync_all())
        .map_err(|_| PinnedHostFailure::HomeUnsafe)?;
    Ok(guard)
}

/// What the host issued.
pub(crate) struct Enrolled {
    pub(crate) environment_id: String,
    pub(crate) device_id: String,
    pub(crate) device_name: String,
    pub(crate) device_kind: String,
    /// The bearer. It goes to the keychain and to the pinned listener only.
    pub(crate) credential: zeroize::Zeroizing<String>,
    /// The identity pin to keep beside the credential.
    pub(crate) pin: String,
}

pub(crate) struct EnrollmentInput<'a> {
    /// This app install's stable id.
    pub(crate) client_id: &'a str,
    pub(crate) device_name: &'a str,
    pub(crate) purpose: EnrollmentPurpose,
    /// The app's enrollment key: the uncompressed P-256 point (65 bytes).
    pub(crate) device_public_key: &'a [u8],
    /// Refuse a home whose identity is not this one.
    pub(crate) expected_pin: Option<&'a str>,
}

/// Enrolls with the Station serving `home`. Call it only when a person
/// asked to connect.
///
/// `sign` returns the device key's ECDSA P-256 SHA-256 signature of its
/// argument as 64 bytes (`r || s`).
pub(crate) fn enroll(
    home: &Path,
    input: &EnrollmentInput<'_>,
    sign: &dyn Fn(&[u8]) -> Option<Vec<u8>>,
) -> Result<Enrolled, PinnedHostFailure> {
    let (host, environment_id, completed) = run_enrollment(
        home,
        &EnrollmentRequest {
            client_id: input.client_id,
            device_name: input.device_name,
            purpose: input.purpose.label(),
            device_public_key: input.device_public_key,
            expected_pin: input.expected_pin,
        },
        sign,
    )?;
    let text = |pointer: &str| {
        completed
            .body
            .pointer(pointer)
            .and_then(|value| value.as_str())
            .filter(|value| !value.is_empty())
            .map(str::to_owned)
    };
    let (Some(device_id), Some(device_name), Some(credential)) = (
        text("/device/id"),
        text("/device/name"),
        text("/credential"),
    ) else {
        return Err(PinnedHostFailure::EnrollmentRefused);
    };
    let device_kind = text("/device/kind").unwrap_or_else(|| "device".to_owned());
    Ok(Enrolled {
        environment_id,
        device_id,
        device_name,
        device_kind,
        credential: zeroize::Zeroizing::new(credential),
        pin: host.pin,
    })
}

/// One enrollment exchange, whatever it asks for.
struct EnrollmentRequest<'a> {
    client_id: &'a str,
    device_name: &'a str,
    /// The purpose label both proofs cover.
    purpose: &'a str,
    device_public_key: &'a [u8],
    expected_pin: Option<&'a str>,
}

/// Writes a single-use request into the home, proves its nonce twice over
/// the pinned connection and returns the host's answer to the completion,
/// which names the Station the request was made to.
fn run_enrollment(
    home: &Path,
    input: &EnrollmentRequest<'_>,
    sign: &dyn Fn(&[u8]) -> Option<Vec<u8>>,
) -> Result<(PinnedHost, String, Exchange), PinnedHostFailure> {
    let host = resolve(home, input.expected_pin)?;
    let environment_id = identify(&host)?;

    let directory = assert_private_requests_directory(home)?;
    let random = ring::rand::SystemRandom::new();
    let mut id_bytes = [0u8; 32];
    let mut nonce = zeroize::Zeroizing::new([0u8; 32]);
    random
        .fill(&mut id_bytes)
        .and_then(|()| random.fill(nonce.as_mut()))
        .map_err(|_| PinnedHostFailure::EnrollmentRefused)?;
    let id = hex(&id_bytes);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| PinnedHostFailure::EnrollmentRefused)?
        .as_millis() as u64;
    let request_file =
        write_request_file(&directory, &id, nonce.as_ref(), now + REQUEST_LIFETIME_MS)?;

    let device_key = URL_SAFE_NO_PAD.encode(input.device_public_key);
    let transcript = EnrollmentTranscript {
        id: &id,
        client_id: input.client_id,
        environment_id: &environment_id,
        purpose: input.purpose,
        device_key: &device_key,
        device_name: input.device_name,
        pin: &host.pin,
    };
    let reserved = exchange(
        &host,
        "POST",
        ENROLLMENT_REQUESTS_PATH,
        Some(&serde_json::json!({
            "id": id,
            "clientId": input.client_id,
            "environmentId": environment_id,
            "purpose": input.purpose,
            "deviceKey": device_key,
            "deviceName": input.device_name,
            "mac": mac(nonce.as_ref(), &request_message(&transcript)),
        })),
    );
    drop(request_file);
    let reserved = reserved?;
    if reserved.status != 200 {
        return Err(refusal(&reserved));
    }
    let challenge = reserved
        .body
        .get("challenge")
        .and_then(|value| value.as_str())
        .filter(|challenge| {
            challenge.len() == 64
                && challenge
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
        .ok_or(PinnedHostFailure::EnrollmentRefused)?;

    let message = complete_message(&transcript, challenge);
    let signature = sign(&message)
        .filter(|signature| signature.len() == 64)
        .ok_or(PinnedHostFailure::EnrollmentRefused)?;
    let completed = exchange(
        &host,
        "POST",
        &format!("{ENROLLMENT_REQUESTS_PATH}/{id}/complete"),
        Some(&serde_json::json!({
            "mac": mac(nonce.as_ref(), &message),
            "signature": URL_SAFE_NO_PAD.encode(signature),
        })),
    )?;
    if completed.status != 200 {
        return Err(refusal(&completed));
    }
    if completed
        .body
        .get("environmentId")
        .and_then(|value| value.as_str())
        != Some(environment_id.as_str())
    {
        return Err(PinnedHostFailure::EnrollmentRefused);
    }
    Ok((host, environment_id, completed))
}

/// Where a `desktop-host` credential asks the pinned listener for a
/// single-use device-proof nonce (POST, empty body).
pub(crate) const DEVICE_PROOF_NONCE_PATH: &str = "/api/auth/device-proof/nonce";
/// The request header carrying a device proof.
pub(crate) const DEVICE_PROOF_HEADER: &str = "station-device-proof";
const DEVICE_PROOF_DOMAIN: &str = "station-host-device-proof/v1";
/// The largest request body a device proof may cover.
pub(crate) const DEVICE_PROOF_MAX_BODY_BYTES: usize = 64 * 1024;

/// What a device proof covers. The byte format matches
/// `packages/shared/src/host-device-proof.ts`; the two are checked against
/// the same known answers.
pub(crate) struct DeviceProofRequest<'a> {
    /// The identity pin the credential was issued under.
    pub(crate) pin: &'a str,
    /// The device id enrollment returned.
    pub(crate) device_id: &'a str,
    /// Upper case, as sent.
    pub(crate) method: &'a str,
    /// Path and query exactly as sent.
    pub(crate) target: &'a str,
    pub(crate) nonce: &'a str,
    /// The exact body bytes; empty when there is none.
    pub(crate) body: &'a [u8],
}

/// The bytes the enrolled device key signs for one privileged request.
pub(crate) fn device_proof_message(request: &DeviceProofRequest<'_>) -> Vec<u8> {
    let body_digest = hex(digest::digest(&digest::SHA256, request.body).as_ref());
    let mut out = Vec::new();
    for field in [
        DEVICE_PROOF_DOMAIN,
        request.pin,
        request.device_id,
        request.method,
        request.target,
        request.nonce,
        &body_digest,
    ] {
        length_prefixed(&mut out, field);
    }
    out
}

/// The header value for a nonce and the device key's 64-byte `r || s`
/// signature, or `None` for anything else.
pub(crate) fn device_proof_header(nonce: &str, signature: &[u8]) -> Option<String> {
    let nonce_ok = nonce.len() == 43
        && nonce
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
    (nonce_ok && signature.len() == 64)
        .then(|| format!("v1.{nonce}.{}", URL_SAFE_NO_PAD.encode(signature)))
}

/// Which single-use browser sign-in link to ask for. Each has its own slot
/// on the host, so a link for one never spends an unopened link for the
/// other (#1259).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum BrowserLink {
    /// The Station UI, as `station open` gets it.
    Launcher,
    /// The API docs launcher page.
    ApiDocs,
}

impl BrowserLink {
    /// The enrollment purpose; it matches `HostEnrollmentPurpose` in
    /// `packages/shared/src/host-enrollment.ts`.
    fn purpose(self) -> &'static str {
        match self {
            Self::Launcher => "browser",
            Self::ApiDocs => "api-docs",
        }
    }
}

/// Whether the home has a host identity, so that every request to it,
/// including a browser link, goes over the pinned listener. Anything at the
/// identity path counts: a link or an unreadable entry is refused when it is
/// read, not taken for a home that predates the listener.
pub(crate) fn has_identity(home: &Path) -> bool {
    match std::fs::symlink_metadata(identity_certificate_path(home)) {
        Ok(_) => true,
        Err(error) => !matches!(
            error.kind(),
            std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
        ),
    }
}

/// Asks the Station serving `home` for a single-use browser sign-in link,
/// with the same proof of access to the home as enrollment. The host issues
/// no credential for it: the browser redeems the token for a session of its
/// own on the ordinary sign-in route. A refusal is returned as it is and is
/// never retried another way.
pub(crate) fn request_browser_sign_in(
    home: &Path,
    link: BrowserLink,
    device_name: &str,
) -> Result<zeroize::Zeroizing<String>, PinnedHostFailure> {
    use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
    // Nothing is recorded for this request, so nothing needs to recognize it
    // again: a fresh client id and key each time, kept nowhere.
    let random = ring::rand::SystemRandom::new();
    let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &random)
        .map_err(|_| PinnedHostFailure::EnrollmentRefused)?;
    let key = EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8.as_ref(), &random)
        .map_err(|_| PinnedHostFailure::EnrollmentRefused)?;
    let client_id = uuid::Uuid::new_v4().to_string();
    let (_, _, completed) = run_enrollment(
        home,
        &EnrollmentRequest {
            client_id: &client_id,
            device_name,
            purpose: link.purpose(),
            device_public_key: key.public_key().as_ref(),
            expected_pin: None,
        },
        &|message| {
            key.sign(&random, message)
                .ok()
                .map(|signature| signature.as_ref().to_vec())
        },
    )?;
    let token = completed
        .body
        .get("token")
        .and_then(|value| value.as_str())
        .filter(|token| {
            token.len() == 43
                && token
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        })
        .ok_or(PinnedHostFailure::EnrollmentRefused)?;
    Ok(zeroize::Zeroizing::new(token.to_owned()))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use ring::signature::{self, KeyPair};
    use std::io::{BufRead, BufReader};
    use std::process::{Child, Command, Stdio};

    /// An identity certificate written by the host's own encoder
    /// (`src-server/security/host-identity-certificate.ts`), and its pin.
    const IDENTITY_PEM: &str = "-----BEGIN CERTIFICATE-----
MIIBhTCCASugAwIBAgIQXA5euulbqy7sBl33W86zhTAKBggqhkjOPQQDAjAgMR4w
HAYDVQQDDBVTdGF0aW9uIGhvc3QgaWRlbnRpdHkwIBcNMjYxMjE3MTIwMDAwWhgP
MjA1NjEyMTAxMjAwMDBaMCAxHjAcBgNVBAMMFVN0YXRpb24gaG9zdCBpZGVudGl0
eTBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABFZUH08pXfetyoAKz8ILnRrs+zcZ
t52QJB6m1xeziLg3ngrIRMk/tYmprCW9zv94Wxjiut0R68CkJG4hKxywWtijRTBD
MBIGA1UdEwEB/wQIMAYBAf8CAQAwDgYDVR0PAQH/BAQDAgIEMB0GA1UdDgQWBBRg
OqVSJUgk98gO0czQHz8wEsIm+jAKBggqhkjOPQQDAgNIADBFAiAofnHDkGpZXcBv
A6BwRcZgp8pLrChGje2n7DBBmrE5HAIhAN7zmW399mOjMgtarzdLXKJsnBRmDMxw
CMzGqbxYvNv7
-----END CERTIFICATE-----
";
    const IDENTITY_PIN: &str = "YDqlUiVIJPfIDtHM0B8_MBLCJvoNbJy_mZUsIFdpSA8";

    /// The same inputs and answers as `host-enrollment.test.ts` in
    /// `packages/shared`. Change one only together with the other.
    #[test]
    fn known_answers() {
        let nonce: Vec<u8> = (0u8..32).collect();
        let id = "ab".repeat(32);
        let device_key = format!("BA{}", "k".repeat(85));
        let pin = "p".repeat(43);
        let transcript = EnrollmentTranscript {
            id: &id,
            client_id: "0f8fad5b-d9cb-469f-a165-70867728950e",
            environment_id: "env-1",
            purpose: "desktop",
            device_key: &device_key,
            device_name: "Café Mac — Station",
            pin: &pin,
        };

        let request = request_message(&transcript);
        assert_eq!(request.len(), 329);
        assert_eq!(
            hex(digest::digest(&digest::SHA256, &request).as_ref()),
            "c5ccb08f6b5094176e27078e97af1a12eea7c1a44958a07d02659797184e2c97"
        );
        assert_eq!(
            mac(&nonce, &request),
            "zb9hV83ppJChVkWFRcSO4kPqdWcGBDJLYn6Tkeq9fps"
        );

        let challenge = "cd".repeat(32);
        let complete = complete_message(&transcript, &challenge);
        assert_eq!(complete.len(), 398);
        assert_eq!(
            hex(digest::digest(&digest::SHA256, &complete).as_ref()),
            "e00900678989f65ea44fa73585bc45675364a6a138379f886a64abd238a0b855"
        );
        assert_eq!(
            mac(&nonce, &complete),
            "A8NKs5RNuspopjzt8LHCDo9EmoLY1kyfa5ggQlrSf58"
        );
    }

    /// The same inputs and answers as `hostDeviceProofMessage` in
    /// `packages/shared/src/host-device-proof.ts`.
    #[test]
    fn device_proof_known_answers() {
        let pin = "p".repeat(43);
        let nonce = "n".repeat(43);
        let with_body = device_proof_message(&DeviceProofRequest {
            pin: &pin,
            device_id: "0f8fad5b-d9cb-469f-a165-70867728950e",
            method: "DELETE",
            target: "/api/pairing/requests/req%201?x=1",
            nonce: &nonce,
            body: "{\"a\":\"é\"}".as_bytes(),
        });
        assert_eq!(with_body.len(), 281);
        assert_eq!(
            hex(digest::digest(&digest::SHA256, &with_body).as_ref()),
            "a4475162eca2f6c36035e9470f2035ad7a7785dd356d3f20b4265218af97ea66"
        );
        let empty = device_proof_message(&DeviceProofRequest {
            pin: &pin,
            device_id: "d",
            method: "GET",
            target: "/api/pairing/requests",
            nonce: &nonce,
            body: &[],
        });
        assert_eq!(empty.len(), 231);
        assert_eq!(
            hex(digest::digest(&digest::SHA256, &empty).as_ref()),
            "f7970b3775cb07554a4cd4de7266fd2a56a02fbc2f8a1f089ce3f1d03ffc0fdd"
        );
        assert_eq!(
            device_proof_header(&nonce, &[0u8; 64]).unwrap(),
            format!("v1.{nonce}.{}", "A".repeat(86))
        );
        assert!(device_proof_header(&nonce, &[0u8; 63]).is_none());
        assert!(device_proof_header("short", &[0u8; 64]).is_none());
    }

    #[test]
    fn pins_the_public_key_of_a_certificate_the_host_wrote() {
        let (pin, der) = identity_from_pem(IDENTITY_PEM).expect("the host's certificate parses");
        assert_eq!(pin, IDENTITY_PIN);
        assert_eq!(der.first(), Some(&0x30));
    }

    #[test]
    fn refuses_a_certificate_file_that_holds_anything_else() {
        let twice = format!("{IDENTITY_PEM}{IDENTITY_PEM}");
        assert!(identity_from_pem(&twice).is_none(), "a second anchor");
        assert!(identity_from_pem(&format!("note\n{IDENTITY_PEM}")).is_none());
        assert!(identity_from_pem(&format!("{IDENTITY_PEM}trailing")).is_none());
        assert!(identity_from_pem("").is_none());
        assert!(identity_from_pem(
            "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n"
        )
        .is_none());
        // A truncated certificate has no public key to pin.
        let truncated = IDENTITY_PEM.replacen("MIIBhTCCASug", "MIIBhTCCAAAA", 1);
        assert!(identity_from_pem(&truncated).is_none());
    }

    #[cfg(unix)]
    fn private_home() -> tempfile::TempDir {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        for directory in ["security", "runtime"] {
            let path = home.path().join(directory);
            std::fs::create_dir(&path).unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        home
    }

    #[cfg(unix)]
    fn write_private(path: &Path, content: &str) {
        use std::os::unix::fs::PermissionsExt;
        std::fs::write(path, content).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
    }

    #[cfg(unix)]
    fn published_home() -> tempfile::TempDir {
        let home = private_home();
        write_private(&identity_certificate_path(home.path()), IDENTITY_PEM);
        write_private(
            &endpoint_path(home.path()),
            r#"{"schemaVersion":1,"tlsPort":41000,"ownerPid":77}"#,
        );
        home
    }

    #[cfg(unix)]
    #[test]
    fn resolves_the_identity_and_port_a_station_published() {
        let home = published_home();
        let host = resolve(home.path(), None).unwrap();
        assert_eq!(host.pin, IDENTITY_PIN);
        assert_eq!(host.tls_port, 41000);
        assert_eq!(host.origin(), "https://127.0.0.1:41000");
        assert!(resolve(home.path(), Some(IDENTITY_PIN)).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn names_each_way_a_home_cannot_be_trusted() {
        use std::os::unix::fs::PermissionsExt;
        let failure = |home: &Path, pin: Option<&str>| resolve(home, pin).unwrap_err();

        // No identity certificate: the Station predates the pinned listener.
        let home = private_home();
        assert_eq!(failure(home.path(), None), PinnedHostFailure::HostTooOld);

        // A different key than the one this app pinned.
        let home = published_home();
        assert_eq!(
            failure(home.path(), Some(&"x".repeat(43))),
            PinnedHostFailure::IdentityChanged
        );

        // No published port: nothing is serving this home.
        std::fs::remove_file(endpoint_path(home.path())).unwrap();
        assert_eq!(failure(home.path(), None), PinnedHostFailure::Unreachable);

        // A certificate other users can read.
        let home = published_home();
        let certificate = identity_certificate_path(home.path());
        std::fs::set_permissions(&certificate, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(failure(home.path(), None), PinnedHostFailure::HomeUnsafe);

        // A security directory other users can enter.
        let home = published_home();
        std::fs::set_permissions(
            home.path().join("security"),
            std::fs::Permissions::from_mode(0o755),
        )
        .unwrap();
        assert_eq!(failure(home.path(), None), PinnedHostFailure::HomeUnsafe);

        // A certificate reached through a link.
        let home = published_home();
        let certificate = identity_certificate_path(home.path());
        let elsewhere = home.path().join("elsewhere.crt");
        std::fs::rename(&certificate, &elsewhere).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &certificate).unwrap();
        assert_eq!(failure(home.path(), None), PinnedHostFailure::HomeUnsafe);

        // A certificate with a second name.
        let home = published_home();
        std::fs::hard_link(
            identity_certificate_path(home.path()),
            home.path().join("second-name"),
        )
        .unwrap();
        assert_eq!(failure(home.path(), None), PinnedHostFailure::HomeUnsafe);

        // A file that is not Station's certificate.
        let home = published_home();
        write_private(&identity_certificate_path(home.path()), "not a certificate");
        assert_eq!(failure(home.path(), None), PinnedHostFailure::HomeUnsafe);
    }

    /// The real host: `src-server/__test-utils__/pinned-host-station-cli.ts`
    /// serves the production routes, middleware and pinned listener.
    pub(crate) struct Station {
        child: Child,
        output: BufReader<std::process::ChildStdout>,
        pub(crate) plain: String,
    }

    impl Station {
        pub(crate) fn start(home: &Path) -> Self {
            let mut command = Command::new("node");
            command
                .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap())
                .args([
                    "--import",
                    "tsx",
                    "src-server/__test-utils__/pinned-host-station-cli.ts",
                ])
                .arg(home)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                command.creation_flags(0x08000000);
            }
            let mut child = command
                .spawn()
                .expect("managed Node/tsx dependencies are required");
            let mut output = BufReader::new(child.stdout.take().unwrap());
            let mut line = String::new();
            output.read_line(&mut line).unwrap();
            let serving: serde_json::Value =
                serde_json::from_str(&line).expect("the Station must report that it is serving");
            assert_eq!(serving["event"], "serving", "{line}");
            Self {
                child,
                output,
                plain: serving["plain"].as_str().unwrap().to_owned(),
            }
        }

        pub(crate) fn command(&mut self, command: &str) -> serde_json::Value {
            let stdin = self.child.stdin.as_mut().unwrap();
            writeln!(stdin, "{command}").unwrap();
            stdin.flush().unwrap();
            let mut line = String::new();
            self.output.read_line(&mut line).unwrap();
            serde_json::from_str(&line).unwrap()
        }

        /// Stops the Station and waits until it has released its ports.
        pub(crate) fn stop(mut self) {
            drop(self.child.stdin.take());
            let _ = self.child.wait();
        }
    }

    impl Drop for Station {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }

    pub(crate) struct DeviceKey(signature::EcdsaKeyPair);

    impl DeviceKey {
        pub(crate) fn generate() -> Self {
            let random = ring::rand::SystemRandom::new();
            let pkcs8 = signature::EcdsaKeyPair::generate_pkcs8(
                &signature::ECDSA_P256_SHA256_FIXED_SIGNING,
                &random,
            )
            .unwrap();
            Self(
                signature::EcdsaKeyPair::from_pkcs8(
                    &signature::ECDSA_P256_SHA256_FIXED_SIGNING,
                    pkcs8.as_ref(),
                    &random,
                )
                .unwrap(),
            )
        }

        pub(crate) fn public(&self) -> Vec<u8> {
            self.0.public_key().as_ref().to_vec()
        }

        pub(crate) fn sign(&self, message: &[u8]) -> Option<Vec<u8>> {
            self.0
                .sign(&ring::rand::SystemRandom::new(), message)
                .ok()
                .map(|signature| signature.as_ref().to_vec())
        }
    }

    pub(crate) fn enroll_app(
        home: &Path,
        client_id: &str,
        key: &DeviceKey,
    ) -> Result<Enrolled, PinnedHostFailure> {
        let public = key.public();
        enroll(
            home,
            &EnrollmentInput {
                client_id,
                device_name: "Station app",
                purpose: EnrollmentPurpose::Desktop,
                device_public_key: &public,
                expected_pin: None,
            },
            &|message| key.sign(message),
        )
    }

    /// One authenticated request through the pinned configuration.
    fn probe(
        host: &PinnedHost,
        credential: &str,
    ) -> Result<(u16, serde_json::Value), PinnedHostFailure> {
        let agent = ureq::Agent::new_with_config(
            pin_tls(
                host,
                ureq::Agent::config_builder()
                    .timeout_global(Some(std::time::Duration::from_secs(10)))
                    .http_status_as_error(false),
            )
            .build(),
        );
        let request = ureq::http::Request::builder()
            .method("GET")
            .uri(format!("{}/api/auth/status", host.origin()))
            .header("authorization", format!("Bearer {credential}"))
            .body(Vec::new())
            .unwrap();
        let mut response = agent.run(request).map_err(|error| failure_of(&error))?;
        let status = response.status().as_u16();
        let body = response.body_mut().read_to_vec().unwrap_or_default();
        Ok((
            status,
            serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null),
        ))
    }

    pub(crate) fn station_home() -> tempfile::TempDir {
        let home = tempfile::tempdir().unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(home.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        home
    }

    #[test]
    fn enrolls_with_the_real_host_and_is_accepted_only_over_the_pinned_connection() {
        let home = station_home();
        let mut station = Station::start(home.path());
        let key = DeviceKey::generate();
        let client_id = uuid::Uuid::new_v4().to_string();

        let enrolled = enroll_app(home.path(), &client_id, &key).expect("enrollment succeeds");

        let host = resolve(home.path(), Some(&enrolled.pin)).unwrap();
        let (status, body) = probe(&host, &enrolled.credential).unwrap();
        assert_eq!(status, 200);
        assert_eq!(body["mintKind"], "desktop-host");
        assert_eq!(body["locality"], "home-possession");
        // Without a device proof the bearer may not decide for the person;
        // with one it may (`local_access_watch`'s signed review tests).
        assert_eq!(body["mayApprove"], false);

        // The same bearer, replayed to the genuine Station's plain listener.
        let plain = ureq::Agent::new_with_config(
            ureq::Agent::config_builder()
                .http_status_as_error(false)
                .build(),
        )
        .get(format!("{}/api/auth/status", station.plain))
        .header(
            "authorization",
            format!("Bearer {}", enrolled.credential.as_str()),
        )
        .call()
        .unwrap();
        assert_eq!(plain.status().as_u16(), 401);

        // The host recorded the device and told the person.
        let devices = station.command("devices");
        assert_eq!(devices["devices"][0]["id"], enrolled.device_id.as_str());
        assert_eq!(devices["issued"][0]["purpose"], "desktop");
        // The request file is gone.
        assert_eq!(
            std::fs::read_dir(requests_directory(home.path()))
                .unwrap()
                .count(),
            0
        );

        // The same key enrolls again for the same client; another key may not.
        let again = enroll_app(home.path(), &client_id, &key).expect("the same key replaces");
        assert_eq!(probe(&host, &enrolled.credential).unwrap().0, 401);
        assert_eq!(probe(&host, &again.credential).unwrap().0, 200);
        assert_eq!(
            enroll_app(home.path(), &client_id, &DeviceKey::generate()).err(),
            Some(PinnedHostFailure::EnrollmentRefused)
        );

        // With the preview off there is no listener to reach.
        station.command("preview-off");
        assert_eq!(
            probe(&host, &again.credential).err(),
            Some(PinnedHostFailure::Unreachable)
        );
        assert_eq!(
            enroll_app(home.path(), &client_id, &key).err(),
            Some(PinnedHostFailure::Unreachable)
        );
    }

    /// A browser on the Station's own origin redeeming a sign-in link on the
    /// ordinary sign-in route of the plain listener.
    pub(crate) fn redeem_browser_link(station: &Station, token: &str) -> u16 {
        ureq::Agent::new_with_config(
            ureq::Agent::config_builder()
                .http_status_as_error(false)
                .build(),
        )
        .post(format!(
            "{}/.well-known/station/v1/pairing/ui-bootstrap",
            station.plain
        ))
        .header("content-type", "application/json")
        .header("origin", &station.plain)
        .header("sec-fetch-site", "same-origin")
        .send(serde_json::json!({ "token": token }).to_string())
        .unwrap()
        .status()
        .as_u16()
    }

    #[test]
    fn browser_links_come_from_the_real_host_in_separate_single_use_slots_and_issue_no_credential()
    {
        let home = station_home();
        assert!(!has_identity(home.path()), "a home that predates the key");
        let mut station = Station::start(home.path());
        assert!(has_identity(home.path()));

        let launcher =
            request_browser_sign_in(home.path(), BrowserLink::Launcher, "Station app").unwrap();
        let api_docs =
            request_browser_sign_in(home.path(), BrowserLink::ApiDocs, "Station app").unwrap();
        assert_ne!(launcher.as_str(), api_docs.as_str());
        // Minting recorded no device and issued no credential.
        let devices = station.command("devices");
        assert_eq!(devices["devices"].as_array().unwrap().len(), 0);
        assert_eq!(devices["issued"].as_array().unwrap().len(), 0);
        // Minting the API docs link left the launcher's unspent (#1259), and
        // each is redeemed once on the ordinary sign-in route.
        for token in [&launcher, &api_docs] {
            assert_eq!(redeem_browser_link(&station, token), 200);
            assert_eq!(redeem_browser_link(&station, token), 403);
        }
        // A fresh link for a slot replaces only that slot's unspent link.
        let stale =
            request_browser_sign_in(home.path(), BrowserLink::ApiDocs, "Station app").unwrap();
        let launcher =
            request_browser_sign_in(home.path(), BrowserLink::Launcher, "Station app").unwrap();
        let fresh =
            request_browser_sign_in(home.path(), BrowserLink::ApiDocs, "Station app").unwrap();
        assert_eq!(redeem_browser_link(&station, &stale), 403);
        assert_eq!(redeem_browser_link(&station, &fresh), 200);
        assert_eq!(redeem_browser_link(&station, &launcher), 200);

        // Redemption gave the browser sessions of its own; no host
        // credential was issued for any link, and no request file is left.
        let devices = station.command("devices");
        assert_eq!(devices["issued"].as_array().unwrap().len(), 0);
        assert_eq!(
            std::fs::read_dir(requests_directory(home.path()))
                .unwrap()
                .count(),
            0
        );

        // With the preview off the link is refused, as the state it is.
        station.command("preview-off");
        assert_eq!(
            request_browser_sign_in(home.path(), BrowserLink::ApiDocs, "Station app").err(),
            Some(PinnedHostFailure::Unreachable)
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_browser_link_is_never_asked_of_another_stations_key_on_the_published_port() {
        let home = station_home();
        let station = Station::start(home.path());
        let published = std::fs::read_to_string(endpoint_path(home.path())).unwrap();
        station.stop();

        let other_home = station_home();
        let mut impostor = Station::start(other_home.path());
        let impostor_port = resolve(other_home.path(), None).unwrap().tls_port;
        // The home now names the impostor's port, as a stale hint would.
        let mut endpoint: serde_json::Value = serde_json::from_str(&published).unwrap();
        endpoint["tlsPort"] = impostor_port.into();
        write_private(&endpoint_path(home.path()), &endpoint.to_string());

        for link in [BrowserLink::Launcher, BrowserLink::ApiDocs] {
            assert_eq!(
                request_browser_sign_in(home.path(), link, "Station app").err(),
                Some(PinnedHostFailure::IdentityMismatch)
            );
        }
        let devices = impostor.command("devices");
        assert_eq!(devices["issued"].as_array().unwrap().len(), 0);
        // The handshake failed before any request file was written.
        assert_eq!(
            std::fs::read_dir(requests_directory(home.path()))
                .unwrap()
                .count(),
            0
        );
    }

    #[test]
    fn sends_nothing_to_another_stations_key_on_the_port() {
        let home = station_home();
        let station = Station::start(home.path());
        let enrolled = enroll_app(
            home.path(),
            &uuid::Uuid::new_v4().to_string(),
            &DeviceKey::generate(),
        )
        .unwrap();
        let pinned = resolve(home.path(), None).unwrap();
        station.stop();

        // Another Station, with its own identity key, is what answers now.
        let other_home = station_home();
        let mut impostor = Station::start(other_home.path());
        let impostor_host = resolve(other_home.path(), None).unwrap();
        assert_ne!(impostor_host.pin, pinned.pin);
        let redirected = PinnedHost {
            tls_port: impostor_host.tls_port,
            ..pinned.clone()
        };

        assert_eq!(
            probe(&redirected, &enrolled.credential).err(),
            Some(PinnedHostFailure::IdentityMismatch)
        );
        // Enrollment under the pinned key reaches nothing there either: the
        // impostor issued no credential and saw no enrollment request.
        assert_eq!(
            exchange(&redirected, "GET", HANDSHAKE_PATH, None).err(),
            Some(PinnedHostFailure::IdentityMismatch)
        );
        let devices = impostor.command("devices");
        assert_eq!(devices["devices"].as_array().unwrap().len(), 0);
        assert_eq!(devices["issued"].as_array().unwrap().len(), 0);
    }

    #[test]
    fn sends_nothing_of_a_request_to_a_plain_listener_on_the_port() {
        let home = station_home();
        let station = Station::start(home.path());
        let enrolled = enroll_app(
            home.path(),
            &uuid::Uuid::new_v4().to_string(),
            &DeviceKey::generate(),
        )
        .unwrap();
        let host = resolve(home.path(), None).unwrap();
        station.stop();

        let listener = std::net::TcpListener::bind(("127.0.0.1", host.tls_port))
            .expect("the Station released its port");
        let received = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(std::time::Duration::from_secs(2)))
                .unwrap();
            // Answer as an HTTP server would, then keep reading.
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

        let outcome = probe(&host, &enrolled.credential).err();
        assert!(
            matches!(
                outcome,
                Some(PinnedHostFailure::IdentityMismatch | PinnedHostFailure::Unreachable)
            ),
            "{outcome:?}"
        );
        let bytes = received.join().unwrap();
        assert!(!bytes.is_empty(), "the impostor saw the TLS hello");
        let text = String::from_utf8_lossy(&bytes).to_lowercase();
        assert!(!text.contains(&enrolled.credential.to_lowercase()));
        assert!(!text.contains("authorization"));
        assert!(!text.contains("/api/auth/status"));
    }

    #[test]
    fn nothing_on_the_port_is_unreachable() {
        let home = station_home();
        let station = Station::start(home.path());
        let host = resolve(home.path(), None).unwrap();
        station.stop();
        // The Station removed its published port when it stopped.
        assert_eq!(
            resolve(home.path(), None).err(),
            Some(PinnedHostFailure::Unreachable)
        );
        assert_eq!(
            exchange(&host, "GET", HANDSHAKE_PATH, None).err(),
            Some(PinnedHostFailure::Unreachable)
        );
    }
}
