//! The app's own background readers of the active Station (#6019,
//! `docs/design/local-host-trust.md`): the tray's client count, the
//! notification feed, the nearby admission check and plugin bundle delivery.
//!
//! Each reads with the active Station's credential and never hands it to the
//! webview. For an ordinary credential nothing changes: the request goes to
//! the origin the caller derived, through the app's ordinary agent. For a
//! host-enrolled credential the request goes only where the request broker
//! sends it: to the listener that proves the identity key recorded beside
//! that exact bearer in the keychain, at the port the home publishes now,
//! over a fresh pinned handshake. A missing, malformed or other-bearer
//! binding, a home whose key changed, an unreachable listener or a listener
//! that cannot prove the key refuses the read. Nothing falls back to the
//! plain listener, and no grant is added: the credential and its scope are
//! the ones the person enrolled.
//!
//! Readers of the Station this app runs (the tray count, plugin bundles)
//! keep that restriction for a host-enrolled credential: its binding must
//! name the desktop runtime's own home.

use crate::native_device_custody::{
    self, CustodyMetadataStore, HostBinding, NativeDeviceCustodyOwner,
};
use crate::pinned_host::{self, PinnedHost, PinnedHostFailure};
use crate::pinned_local_service;
use crate::NativeCredentialReference;
use std::path::Path;
use zeroize::Zeroizing;

/// Why a reader could not use the active Station's credential. It is never
/// shown as a reason to try another route.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ConsumerRefusal {
    /// No authorized Station, or the origin is not the authorized one.
    NotAuthorized,
    /// The OS credential store could not be read.
    CredentialStore,
    /// The keychain record beside a host-enrolled credential is missing, is
    /// for another bearer or has no host binding.
    Unbound,
    /// The binding names a home other than the desktop runtime's own.
    NotLocal,
    /// The pinned listener could not be reached safely.
    Host(PinnedHostFailure),
}

/// Where one reader's request goes, and through which agent.
#[derive(Clone, Debug)]
pub(crate) struct ConsumerTarget {
    origin: String,
    pinned: Option<PinnedHost>,
}

impl ConsumerTarget {
    /// An ordinary credential's target: the origin the caller derived.
    pub(crate) fn plain(origin: &str) -> Self {
        Self {
            origin: origin.to_owned(),
            pinned: None,
        }
    }

    pub(crate) fn pinned(host: PinnedHost) -> Self {
        Self {
            origin: host.origin(),
            pinned: Some(host),
        }
    }

    pub(crate) fn is_pinned(&self) -> bool {
        self.pinned.is_some()
    }

    /// The origin requests go to: the pinned listener's current origin, or
    /// the caller's.
    pub(crate) fn origin(&self) -> &str {
        &self.origin
    }

    /// `path_and_query` on this target's origin. The path must be absolute,
    /// so a caller's path can never name another host.
    pub(crate) fn url(&self, path_and_query: &str) -> Option<url::Url> {
        if !path_and_query.starts_with('/') || path_and_query.starts_with("//") {
            return None;
        }
        let url = url::Url::parse(&self.origin)
            .ok()?
            .join(path_and_query)
            .ok()?;
        (url.origin().ascii_serialization() == self.origin).then_some(url)
    }

    /// An agent from `builder`. For a pinned target, the identity
    /// certificate is the only trust anchor, there is no proxy, no redirect
    /// is followed and no connection is kept, so every read is its own
    /// handshake against the key.
    pub(crate) fn agent(
        &self,
        builder: ureq::config::ConfigBuilder<ureq::typestate::AgentScope>,
    ) -> ureq::Agent {
        match &self.pinned {
            Some(host) => {
                crate::native_http_agent_with(pinned_host::pin_tls(host, builder).build())
            }
            None => crate::native_http_agent_with(builder.build()),
        }
    }
}

/// The active Station's credential and where a reader sends it.
pub(crate) struct ConsumerCredential {
    pub(crate) reference: NativeCredentialReference,
    pub(crate) credential: Zeroizing<String>,
    pub(crate) target: ConsumerTarget,
    /// The keychain binding of a host-enrolled credential.
    pub(crate) binding: Option<HostBinding>,
}

/// The binding of a host-enrolled credential and the listener it names now.
/// The record must be this install's, for this reference and this exact
/// bearer, with a host binding; the home's key must still be its pin.
pub(crate) fn bound_host(
    owner: &NativeDeviceCustodyOwner,
    reference: &NativeCredentialReference,
    credential: &str,
    metadata: &dyn CustodyMetadataStore,
) -> Result<(HostBinding, PinnedHost), ConsumerRefusal> {
    let binding = native_device_custody::host_binding_for(owner, reference, credential, metadata)
        .map_err(|_| ConsumerRefusal::Unbound)?;
    let host = pinned_local_service::pinned_host_for(&binding).map_err(ConsumerRefusal::Host)?;
    Ok((binding, host))
}

/// The target for `credential`: plain for an ordinary credential, pinned
/// under its exact binding for a host-enrolled one.
pub(crate) fn target_for(
    owner: impl FnOnce() -> Result<NativeDeviceCustodyOwner, ConsumerRefusal>,
    reference: &NativeCredentialReference,
    credential: &str,
    origin: &str,
    metadata: &dyn CustodyMetadataStore,
) -> Result<(ConsumerTarget, Option<HostBinding>), ConsumerRefusal> {
    if !pinned_local_service::is_host_enrolled(reference) {
        return Ok((ConsumerTarget::plain(origin), None));
    }
    let (binding, host) = bound_host(&owner()?, reference, credential, metadata)?;
    Ok((ConsumerTarget::pinned(host), Some(binding)))
}

/// Whether `home` is the desktop runtime's own home, by the same identity
/// the sidecar and service ownership checks use.
pub(crate) fn binding_is_local(binding: &HostBinding, home: &Path, station_root: &Path) -> bool {
    match (binding.home.to_str(), home.to_str()) {
        (Some(bound), Some(home)) => crate::same_runtime_home_identity(bound, home, station_root),
        _ => false,
    }
}

/// The active Station's credential for `origin`, which the caller derived
/// from the authorized Station, and where to send it.
pub(crate) fn for_origin(
    app: &tauri::AppHandle,
    origin: &str,
) -> Result<ConsumerCredential, ConsumerRefusal> {
    use tauri::Manager;
    let authority = app
        .try_state::<crate::NativeProfileAuthority>()
        .ok_or(ConsumerRefusal::NotAuthorized)?;
    let reference = crate::authorized_profile_for_origin(app, &authority, origin)
        .map_err(|_| ConsumerRefusal::NotAuthorized)?;
    let credential = Zeroizing::new(
        crate::credential_entry(&reference)
            .map_err(|_| ConsumerRefusal::CredentialStore)?
            .get_password()
            .map_err(|_| ConsumerRefusal::CredentialStore)?,
    );
    let (target, binding) = target_for(
        || NativeDeviceCustodyOwner::for_app(app).map_err(|_| ConsumerRefusal::Unbound),
        &reference,
        &credential,
        origin,
        &native_device_custody::DesktopCustodyMetadataStore,
    )?;
    Ok(ConsumerCredential {
        reference,
        credential,
        target,
        binding,
    })
}

/// Whether a reader of the Station this app runs may use the active
/// Station's credential. An ordinary credential must be the one authorized
/// for the local server's own origin, as before. A host-enrolled one counts
/// as this app's Station only when its binding names the desktop runtime's
/// home, whether its saved Station names the local plain origin (the
/// channel's own local Station after the cutover) or the origin it enrolled
/// under; its reads go to the pinned listener either way.
pub(crate) fn local_station_admits(
    active_is_local_origin: bool,
    binding: Option<&HostBinding>,
    is_local: impl FnOnce(&HostBinding) -> bool,
) -> Result<(), ConsumerRefusal> {
    match binding {
        None if active_is_local_origin => Ok(()),
        None => Err(ConsumerRefusal::NotAuthorized),
        Some(binding) if is_local(binding) => Ok(()),
        Some(_) => Err(ConsumerRefusal::NotLocal),
    }
}

/// The credential for a reader of the Station this app runs, whose plain
/// origin is `local_origin` (see [`local_station_admits`]).
pub(crate) fn for_local_station(
    app: &tauri::AppHandle,
    local_origin: &str,
) -> Result<ConsumerCredential, ConsumerRefusal> {
    use tauri::Manager;
    let active = crate::native_active_station_origin(app).ok_or(ConsumerRefusal::NotAuthorized)?;
    let consumer = for_origin(app, &active)?;
    local_station_admits(
        active == local_origin,
        consumer.binding.as_ref(),
        |binding| {
            app.try_state::<crate::DesktopServerState>()
                .is_some_and(|state| {
                    let launch = &state.supervisor.context.launch;
                    binding_is_local(binding, &launch.station_home, &launch.station_root)
                })
        },
    )?;
    Ok(consumer)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::native_device_custody::{MemoryCustodyMetadataStore, NativeDeviceCustodyMetadata};
    use crate::pinned_host::tests::{enroll_app, station_home, DeviceKey, Station};
    use std::io::{Read, Write};

    pub(crate) struct Enrolled {
        pub(crate) owner: NativeDeviceCustodyOwner,
        pub(crate) reference: NativeCredentialReference,
        pub(crate) credential: String,
        pub(crate) store: MemoryCustodyMetadataStore,
        pub(crate) pin: String,
    }

    /// Enrolls with the production host and writes the keychain companion
    /// record the app writes, with its host binding.
    pub(crate) fn enrolled_with_custody(home: &Path) -> Enrolled {
        let enrolled = enroll_app(
            home,
            &uuid::Uuid::new_v4().to_string(),
            &DeviceKey::generate(),
        )
        .expect("enrollment succeeds");
        let owner = NativeDeviceCustodyOwner::fixture();
        let reference = NativeCredentialReference {
            kind: "station-bearer".into(),
            id: format!(
                "{}{}",
                pinned_local_service::REFERENCE_PREFIX,
                uuid::Uuid::new_v4()
            ),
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
            pin: enrolled.pin.clone(),
        }
    }

    pub(crate) fn pinned_target(enrolled: &Enrolled, renderer_origin: &str) -> ConsumerTarget {
        target_for(
            || Ok(enrolled.owner.clone()),
            &enrolled.reference,
            &enrolled.credential,
            renderer_origin,
            &enrolled.store,
        )
        .expect("a bound target")
        .0
    }

    /// One authenticated read through a reader's target, as each reader
    /// builds it. Returns the status and the body.
    fn read(
        target: &ConsumerTarget,
        path: &str,
        credential: &str,
    ) -> Result<(u16, serde_json::Value), ureq::Error> {
        let agent = target.agent(
            ureq::Agent::config_builder()
                .http_status_as_error(false)
                .timeout_global(Some(std::time::Duration::from_secs(10))),
        );
        let request = ureq::http::Request::builder()
            .method("GET")
            .uri(target.url(path).unwrap().as_str())
            .header("Authorization", format!("Bearer {credential}"))
            .body(Vec::new())
            .unwrap();
        let mut response = agent.run(request)?;
        let status = response.status().as_u16();
        let body = response.body_mut().read_to_vec().unwrap_or_default();
        Ok((
            status,
            serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null),
        ))
    }

    /// A plain listener that answers like HTTP and records every byte.
    pub(crate) fn recording_listener() -> (u16, std::thread::JoinHandle<Vec<u8>>) {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let thread = std::thread::spawn(move || {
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
        (port, thread)
    }

    #[test]
    fn a_host_enrolled_reader_reaches_the_pinned_listener_as_the_enrolled_device() {
        let home = station_home();
        let station = Station::start(home.path());
        let enrolled = enrolled_with_custody(home.path());
        // The renderer still names the origin it enrolled under; a reader
        // derives its origin from that.
        let enrolled_origin = pinned_host::resolve(home.path(), None).unwrap().origin();
        let target = pinned_target(&enrolled, &enrolled_origin);
        assert!(target.is_pinned());
        let (status, body) = read(&target, "/api/auth/status", &enrolled.credential).unwrap();
        assert_eq!(status, 200);
        assert_eq!(body["mintKind"], "desktop-host");

        // The Station restarts on another port; the reader follows the key
        // there and sends nothing to the old port.
        station.stop();
        let old_port = std::net::TcpListener::bind(("127.0.0.1", target_port(&target)))
            .expect("the Station released its port");
        old_port.set_nonblocking(true).unwrap();
        let _station = Station::start(home.path());
        let moved = pinned_target(&enrolled, &enrolled_origin);
        assert_ne!(moved.origin(), target.origin());
        assert_eq!(
            read(&moved, "/api/auth/status", &enrolled.credential)
                .unwrap()
                .0,
            200
        );
        assert!(matches!(
            old_port.accept().map_err(|error| error.kind()),
            Err(std::io::ErrorKind::WouldBlock)
        ));
    }

    fn target_port(target: &ConsumerTarget) -> u16 {
        url::Url::parse(target.origin()).unwrap().port().unwrap()
    }

    #[test]
    fn a_host_enrolled_reader_refuses_without_its_exact_binding() {
        let home = station_home();
        let _station = Station::start(home.path());
        let enrolled = enrolled_with_custody(home.path());
        let origin = "https://127.0.0.1:1";
        let refusal = |credential: &str, store: &MemoryCustodyMetadataStore| {
            target_for(
                || Ok(enrolled.owner.clone()),
                &enrolled.reference,
                credential,
                origin,
                store,
            )
            .err()
        };
        // Another bearer under the same reference.
        assert_eq!(
            refusal("another-bearer", &enrolled.store),
            Some(ConsumerRefusal::Unbound)
        );
        // No record.
        assert_eq!(
            refusal(&enrolled.credential, &MemoryCustodyMetadataStore::default()),
            Some(ConsumerRefusal::Unbound)
        );
        // A record without a host binding, as an ordinary pairing writes.
        let unbound = MemoryCustodyMetadataStore::default();
        unbound.lock().insert(
            native_device_custody::metadata_account(&enrolled.owner, &enrolled.reference).unwrap(),
            serde_json::to_string(
                &NativeDeviceCustodyMetadata::for_pairing(
                    &enrolled.owner,
                    &enrolled.reference,
                    &enrolled.credential,
                    origin,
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
            refusal(&enrolled.credential, &unbound),
            Some(ConsumerRefusal::Unbound)
        );
        // The owner could not be determined.
        assert_eq!(
            target_for(
                || Err(ConsumerRefusal::Unbound),
                &enrolled.reference,
                &enrolled.credential,
                origin,
                &enrolled.store,
            )
            .err(),
            Some(ConsumerRefusal::Unbound)
        );
        // An ordinary credential is plain and never reads a record.
        let ordinary = NativeCredentialReference {
            kind: "station-bearer".into(),
            id: "paired:ordinary".into(),
        };
        let (target, binding) = target_for(
            || panic!("an ordinary credential read the custody owner"),
            &ordinary,
            &enrolled.credential,
            "http://127.0.0.1:4100",
            &MemoryCustodyMetadataStore::default(),
        )
        .unwrap();
        assert!(!target.is_pinned() && binding.is_none());
        assert_eq!(target.origin(), "http://127.0.0.1:4100");
    }

    #[test]
    fn a_host_enrolled_reader_refuses_a_replaced_home_key_and_a_stopped_listener() {
        let home = station_home();
        let station = Station::start(home.path());
        let enrolled = enrolled_with_custody(home.path());
        let refusal = || {
            target_for(
                || Ok(enrolled.owner.clone()),
                &enrolled.reference,
                &enrolled.credential,
                "https://127.0.0.1:1",
                &enrolled.store,
            )
            .err()
        };
        station.stop();
        assert_eq!(
            refusal(),
            Some(ConsumerRefusal::Host(PinnedHostFailure::Unreachable))
        );
        std::fs::remove_dir_all(home.path().join("security")).unwrap();
        std::fs::remove_dir_all(home.path().join("runtime")).ok();
        let _replacement = Station::start(home.path());
        assert_eq!(
            refusal(),
            Some(ConsumerRefusal::Host(PinnedHostFailure::IdentityChanged))
        );
    }

    #[test]
    fn a_host_enrolled_reader_sends_nothing_to_another_key_or_a_plain_listener() {
        let home = station_home();
        let station = Station::start(home.path());
        let enrolled = enrolled_with_custody(home.path());
        let pinned = pinned_target(&enrolled, "https://127.0.0.1:1");
        let host = pinned.pinned.clone().unwrap();
        station.stop();

        // Another Station's key answers on the port.
        let other_home = station_home();
        let mut impostor = Station::start(other_home.path());
        let impostor_port = pinned_host::resolve(other_home.path(), None)
            .unwrap()
            .tls_port;
        let redirected = ConsumerTarget::pinned(host.on_port(impostor_port));
        assert!(matches!(
            read(&redirected, "/api/auth/status", &enrolled.credential),
            Err(ureq::Error::Tls(_) | ureq::Error::Io(_))
        ));
        let devices = impostor.command("devices");
        assert_eq!(devices["devices"].as_array().unwrap().len(), 0);
        drop(impostor);

        // A plain listener records every byte it receives.
        let (port, received) = recording_listener();
        let plain = ConsumerTarget::pinned(host.on_port(port));
        assert!(read(
            &plain,
            "/api/notifications/deliveries",
            &enrolled.credential
        )
        .is_err());
        let bytes = received.join().unwrap();
        assert!(!bytes.is_empty(), "the listener saw the TLS hello");
        let text = String::from_utf8_lossy(&bytes).to_lowercase();
        assert!(!text.contains(&enrolled.credential.to_lowercase()));
        assert!(!text.contains("authorization"));
        assert!(!text.contains("/api/notifications"));
    }

    #[test]
    fn a_target_url_stays_on_its_origin() {
        let target = ConsumerTarget::plain("http://127.0.0.1:4100");
        assert_eq!(
            target.url("/api/x?y=1").unwrap().as_str(),
            "http://127.0.0.1:4100/api/x?y=1"
        );
        assert!(target.url("//example.com/api").is_none());
        assert!(target.url("https://example.com/api").is_none());
        assert!(target.url("api").is_none());
    }

    #[test]
    fn only_the_runtime_home_is_local() {
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("home");
        let other = root.path().join("other");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let binding = |home: &Path| HostBinding {
            pin: "p".repeat(43),
            home: home.to_path_buf(),
        };
        let station_root = root.path().join("station-root");
        std::fs::create_dir_all(&station_root).unwrap();
        assert!(binding_is_local(&binding(&home), &home, &station_root));
        assert!(!binding_is_local(&binding(&other), &home, &station_root));
    }

    #[test]
    fn the_local_station_is_the_local_origin_or_a_binding_to_this_home() {
        let binding = HostBinding {
            pin: "p".repeat(43),
            home: std::path::PathBuf::from("/home"),
        };
        // An ordinary credential, only for the local origin itself.
        assert_eq!(local_station_admits(true, None, |_| unreachable!()), Ok(()));
        assert_eq!(
            local_station_admits(false, None, |_| unreachable!()),
            Err(ConsumerRefusal::NotAuthorized)
        );
        // A host-enrolled credential at the local plain origin: the owned
        // local Station after the cutover. Its binding must name this home.
        assert_eq!(local_station_admits(true, Some(&binding), |_| true), Ok(()));
        assert_eq!(
            local_station_admits(true, Some(&binding), |_| false),
            Err(ConsumerRefusal::NotLocal)
        );
        // At its enrolled origin, the same rule.
        assert_eq!(
            local_station_admits(false, Some(&binding), |_| true),
            Ok(())
        );
        assert_eq!(
            local_station_admits(false, Some(&binding), |_| false),
            Err(ConsumerRefusal::NotLocal)
        );
    }
}
