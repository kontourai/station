//! A local Station's lifetime as a reversible setting (desktop host
//! lifecycle L3, L4, L6; #6022), behind a desktop-shell preview that is off
//! by default on every channel.
//!
//! App-only and background are two supervisors of one local Station: the
//! same verified host, `STATION_HOME` and channel. Switching is a hand-over,
//! never an overlap. The outgoing owner stops Station and releases its
//! claim; the incoming owner claims through `claimHostOwner` (the sidecar's
//! claim, or `station service install`). Each step is journaled before it
//! runs, so an app killed between release and claim recovers on its next
//! launch to exactly one owner.
//!
//! Background mode is offered only when the preview is on, the platform
//! supports it (macOS 13 and later, Windows, Linux) and the #6019 trust
//! prerequisite holds: the app reaches a service only through the pinned
//! local listener, after the person chooses it. A switch to background never
//! connects the app to the service by itself.

// The Settings, first-run and tray callers are staged separately (#6020,
// #6022); until they land, only the macOS entry points in `main.rs` and the
// tests reach this module.
#![cfg_attr(not(test), allow(dead_code))]

use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

const PREVIEW_FILE: &str = "lifecycle-preview";
const MODE_FILE: &str = "lifecycle-mode";
const JOURNAL_FILE: &str = "lifecycle-handover.json";
const STORAGE: &str =
    "Station could not save its lifetime setting. Check folder permissions and available space.";

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum LifecycleMode {
    /// The app supervises Station; it stops when the app quits.
    AppOnly,
    /// The operating system supervises Station; it keeps running.
    Background,
}

impl LifecycleMode {
    fn as_bytes(self) -> &'static [u8] {
        match self {
            Self::AppOnly => b"app-only",
            Self::Background => b"background",
        }
    }

    fn parse(bytes: &[u8]) -> Option<Self> {
        match bytes {
            b"app-only" => Some(Self::AppOnly),
            b"background" => Some(Self::Background),
            _ => None,
        }
    }
}

/// The #6019 prerequisite. A listener that is up proves nothing; background
/// mode needs both:
///
/// - `cutover_verified`: this home recorded its cutover from the per-boot
///   secret to host enrollment (`security/local-host-cutover.json`), so no
///   per-boot secret file remains for an agent to use;
/// - `trust_qualified`: the local host trust design is approved as the
///   default after its signed-build evidence (S3, S4, S7) and independent
///   security confirmation. Until the owner records that, it is
///   [`TRUST_QUALIFIED`] = false and background mode is never offered.
///
/// Even then the app connects only through the pinned listener, after the
/// person chooses the Station (`pinned_local_service`).
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct TrustEvidence {
    pub(crate) cutover_verified: bool,
    pub(crate) trust_qualified: bool,
}

/// The owner's qualification of the local host trust design (#6019). Only an
/// owner decision recorded in `docs/decisions/desktop-host-lifecycle.md` L9
/// may change this.
pub(crate) const TRUST_QUALIFIED: bool = false;

/// Whether the home recorded its cutover: an owner-only regular file with
/// schema version 1 and a positive time. Anything else is not evidence.
#[cfg(unix)]
pub(crate) fn cutover_recorded(home: &Path) -> bool {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Cutover {
        schema_version: u32,
        cutover_at: u64,
    }
    crate::service_launcher::read_private_json::<Cutover>(
        &home.join("security").join("local-host-cutover.json"),
    )
    .is_some_and(|record| {
        record.schema_version == 1 && record.cutover_at > 0 && record.cutover_at < (1u64 << 53) - 1
    })
}

/// Windows: the existing current-user ACL and reparse-point verifier must
/// accept both the directory and the record before it is read.
#[cfg(windows)]
pub(crate) fn cutover_recorded(home: &Path) -> bool {
    use crate::windows_path_trust::{verify, TrustKind};
    use std::io::Read;
    let security = home.join("security");
    let record = security.join("local-host-cutover.json");
    if verify(&[
        (TrustKind::Directory, &security),
        (TrustKind::File, &record),
    ])
    .is_err()
    {
        return false;
    }
    let mut bytes = Vec::new();
    let read = File::open(&record).and_then(|file| file.take(1025).read_to_end(&mut bytes));
    if read.is_err() || bytes.len() > 1024 {
        return false;
    }
    serde_json::from_slice::<serde_json::Value>(&bytes).is_ok_and(|value| {
        value
            .get("schemaVersion")
            .and_then(serde_json::Value::as_u64)
            == Some(1)
            && value
                .get("cutoverAt")
                .and_then(serde_json::Value::as_u64)
                .is_some_and(|at| at > 0 && at < (1u64 << 53) - 1)
    })
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn cutover_recorded(_home: &Path) -> bool {
    false
}

pub(crate) fn trust_evidence(home: &Path) -> TrustEvidence {
    TrustEvidence {
        cutover_verified: cutover_recorded(home),
        trust_qualified: TRUST_QUALIFIED,
    }
}

/// What Settings, first-run local setup and the tray may offer.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Availability {
    pub(crate) background_offered: bool,
    /// L4: the recommended default where background mode is offered.
    pub(crate) recommended: LifecycleMode,
    /// Why background mode is absent, with its remedy.
    pub(crate) reason: Option<&'static str>,
}

pub(crate) const PREVIEW_OFF: &str =
    "Turn on “Background Station preview on this device” in Settings to choose how long Station runs.";
pub(crate) const TRUST_UNAVAILABLE: &str = "Keeping Station running in the background needs this app’s verified local connection, which is not available yet. Station runs only while the app is open.";

/// L2/L4/L5: app-only is always offered; background is offered only when
/// every gate holds, and is then the recommended default.
pub(crate) fn availability(
    preview: bool,
    platform: Result<(), &'static str>,
    trust: TrustEvidence,
) -> Availability {
    let reason = if !preview {
        Some(PREVIEW_OFF)
    } else if let Err(reason) = platform {
        Some(reason)
    } else if !(trust.cutover_verified && trust.trust_qualified) {
        Some(TRUST_UNAVAILABLE)
    } else {
        None
    };
    Availability {
        background_offered: reason.is_none(),
        recommended: if reason.is_none() {
            LifecycleMode::Background
        } else {
            LifecycleMode::AppOnly
        },
        reason,
    }
}

/// Which host this session runs. Background mode serves only the verified
/// managed host in `managed-host/<channel>`, the one root the launcher
/// verifies; a developer-selected host never qualifies.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum LocalHost {
    /// The verified managed host for this channel.
    Verified,
    /// No host is installed yet (first setup has not run).
    NotInstalled,
    /// A developer-selected host: a local checkout, a pinned version or
    /// another channel (L8).
    Developer,
}

pub(crate) const NO_LOCAL_HOST: &str = "Keeping Station running in the background becomes available after Station is set up on this computer.";
pub(crate) const DEVELOPER_HOST: &str = "Keeping Station running in the background runs only the verified Station host for this app’s channel. Switch back from the developer host selection (Settings → Advanced → Developer tools), then choose the background option again.";
pub(crate) const DEVELOPER_BLOCKED: &str = "Station is set to keep running in the background, which runs only the verified Station host. Switch to “Only while the app is open” before selecting a developer host.";

impl LocalHost {
    pub(crate) fn refusal(self) -> Option<&'static str> {
        match self {
            Self::Verified => None,
            Self::NotInstalled => Some(NO_LOCAL_HOST),
            Self::Developer => Some(DEVELOPER_HOST),
        }
    }
}

/// [`availability`] for this session's host: anything but the verified
/// managed host refuses background with its own remedy.
pub(crate) fn availability_for(
    local: LocalHost,
    preview: bool,
    platform: Result<(), &'static str>,
    trust: TrustEvidence,
) -> Availability {
    match local.refusal() {
        Some(reason) => Availability {
            background_offered: false,
            recommended: LifecycleMode::AppOnly,
            reason: Some(reason),
        },
        None => availability(preview, platform, trust),
    }
}

/// The per-channel store beside the managed host (`managed-host/<channel>`).
pub(crate) struct LifecycleStore {
    root: PathBuf,
}

fn write_atomic(root: &Path, name: &str, bytes: &[u8]) -> Result<(), &'static str> {
    if root.try_exists().map_err(|_| STORAGE)? {
        crate::validate_station_profile_store_root(root).map_err(|_| STORAGE)?;
    } else {
        crate::ensure_station_profile_store_root(root).map_err(|_| STORAGE)?;
    }
    let temp = root.join(format!(".{name}-{}", uuid::Uuid::new_v4()));
    let mut file = File::create_new(&temp).map_err(|_| STORAGE)?;
    let written = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    if written
        .and_then(|_| fs::rename(&temp, root.join(name)))
        .is_err()
    {
        let _ = fs::remove_file(temp);
        return Err(STORAGE);
    }
    Ok(())
}

fn read_small(path: &Path, limit: u64) -> Result<Option<Vec<u8>>, &'static str> {
    match path.symlink_metadata() {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Ok(meta) if meta.is_file() && meta.len() <= limit => {
            fs::read(path).map(Some).map_err(|_| STORAGE)
        }
        _ => Err(STORAGE),
    }
}

impl LifecycleStore {
    pub(crate) fn new(root: PathBuf) -> Self {
        Self { root }
    }

    /// Off unless this device turned it on for this channel. Unreadable
    /// state reads as off.
    pub(crate) fn preview_enabled(&self) -> bool {
        matches!(
            read_small(&self.root.join(PREVIEW_FILE), 16),
            Ok(Some(bytes)) if bytes == b"enabled"
        )
    }

    pub(crate) fn set_preview(&self, enabled: bool) -> Result<(), &'static str> {
        write_atomic(
            &self.root,
            PREVIEW_FILE,
            if enabled { b"enabled" } else { b"disabled" },
        )
    }

    /// The chosen mode. App-only until a person chooses otherwise; with the
    /// preview off the saved choice is ignored and today's behavior holds.
    pub(crate) fn mode(&self) -> LifecycleMode {
        if !self.preview_enabled() {
            return LifecycleMode::AppOnly;
        }
        read_small(&self.root.join(MODE_FILE), 16)
            .ok()
            .flatten()
            .and_then(|bytes| LifecycleMode::parse(&bytes))
            .unwrap_or(LifecycleMode::AppOnly)
    }

    /// Whether this device chose background: the saved mode, or a hand-over
    /// in progress toward it (the service starts during its own install,
    /// before the mode is saved). Off whenever the preview is off.
    pub(crate) fn intends_background(&self) -> bool {
        self.preview_enabled()
            && (self.mode() == LifecycleMode::Background
                || matches!(
                    self.journal(),
                    Ok(Some(Handover {
                        to: LifecycleMode::Background,
                        ..
                    }))
                ))
    }

    fn save_mode(&self, mode: LifecycleMode) -> Result<(), &'static str> {
        write_atomic(&self.root, MODE_FILE, mode.as_bytes())
    }

    fn journal(&self) -> Result<Option<Handover>, &'static str> {
        match read_small(&self.root.join(JOURNAL_FILE), 4096)? {
            None => Ok(None),
            Some(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|_| STORAGE),
        }
    }

    fn write_journal(&self, handover: &Handover) -> Result<(), &'static str> {
        let bytes = serde_json::to_vec(handover).map_err(|_| STORAGE)?;
        write_atomic(&self.root, JOURNAL_FILE, &bytes)
    }

    fn clear_journal(&self) -> Result<(), &'static str> {
        match fs::remove_file(self.root.join(JOURNAL_FILE)) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(STORAGE),
            _ => Ok(()),
        }
    }
}

/// Where the hand-over stands. Written before each step runs.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum Phase {
    /// The outgoing owner is stopping and releasing its claim.
    Releasing,
    /// The incoming owner is claiming.
    Claiming,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(crate) struct Handover {
    pub(crate) from: LifecycleMode,
    pub(crate) to: LifecycleMode,
    pub(crate) phase: Phase,
}

/// Who owns the home right now, as the registry and the OS report it.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct Owners {
    /// This app's own sidecar id holds a live claim. Another app's sidecar
    /// is never counted as this hand-over's incoming owner.
    pub(crate) sidecar: bool,
    /// The app-managed service is installed (registered with the OS).
    pub(crate) service_installed: bool,
    /// The app-managed service holds a live, identity-verified claim.
    pub(crate) service_live: bool,
}

/// Whether a claim is held now, or will be made by the next launch.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Claim {
    /// The incoming owner holds the home (verified by its own readiness).
    Held,
    /// The sidecar claims when the app relaunches. The journal stays until
    /// that claim is observed.
    Pending,
}

/// The side effects a hand-over needs. The real implementation drives the
/// sidecar supervisor and the verified host's `station service`; tests use
/// a model of one home whose claims refuse exactly as `claimHostOwner` does.
pub(crate) trait HandoverPorts {
    /// Running agent turns, from the server's running-turn state.
    fn running_turns(&mut self) -> Result<u32, &'static str>;
    /// The restart confirmation (#3851). True to proceed.
    fn confirm_interrupt(&mut self, turns: u32) -> bool;
    fn owners(&mut self) -> Result<Owners, &'static str>;
    /// Stop the sidecar and release its claim.
    fn stop_sidecar(&mut self) -> Result<(), &'static str>;
    /// Start the sidecar, which claims through `claimHostOwner`.
    fn start_sidecar(&mut self) -> Result<Claim, &'static str>;
    /// `station service install`, which claims through `claimHostOwner` and
    /// returns once the service's own readiness is observed.
    fn install_service(&mut self) -> Result<(), &'static str>;
    /// `station service uninstall`, which stops Station and releases.
    fn uninstall_service(&mut self) -> Result<(), &'static str>;
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum SwitchOutcome {
    Unchanged,
    Cancelled,
    Switched(LifecycleMode),
    /// Released, and the incoming sidecar claims on the next launch.
    Pending(LifecycleMode),
    /// The incoming owner refused; the outgoing mode was restored (or its
    /// sidecar claims on the next launch).
    Restored {
        mode: LifecycleMode,
        reason: &'static str,
    },
}

pub(crate) const BACKGROUND_UNAVAILABLE: &str = "Background mode is not available on this device.";
pub(crate) const RECOVERY_FAILED: &str = "Station could not finish switching how long it runs, and could not restore the previous setting. Open Station again, or run `station service status` to check the background service.";

/// What a person reads when the incoming owner refused and the earlier mode
/// was put back: the native reason, then what happens now.
pub(crate) fn restored_message(mode: LifecycleMode, reason: &str) -> String {
    let kept = match mode {
        LifecycleMode::AppOnly => "Station keeps running only while the app is open",
        LifecycleMode::Background => "Station keeps running in the background",
    };
    format!("{reason} {kept}, and restarts to put it back.")
}

/// The confirmation text for a switch, matching the restart confirmation.
pub(crate) fn interrupt_message(turns: u32) -> String {
    match turns {
        0 => "Switching restarts Station and disconnects its clients.".to_owned(),
        1 => "Switching restarts Station and can interrupt one running agent turn.".to_owned(),
        n => format!("Switching restarts Station and can interrupt up to {n} running agent turns."),
    }
}

fn release(mode: LifecycleMode, ports: &mut impl HandoverPorts) -> Result<(), &'static str> {
    match mode {
        LifecycleMode::AppOnly => ports.stop_sidecar(),
        LifecycleMode::Background => ports.uninstall_service(),
    }
}

/// Claims `mode`. Background is re-checked against every gate here, at the
/// moment of registration, not only when the switch began.
fn claim(
    mode: LifecycleMode,
    availability: &Availability,
    ports: &mut impl HandoverPorts,
) -> Result<Claim, &'static str> {
    match mode {
        LifecycleMode::AppOnly => ports.start_sidecar(),
        LifecycleMode::Background if !availability.background_offered => {
            Err(availability.reason.unwrap_or(BACKGROUND_UNAVAILABLE))
        }
        LifecycleMode::Background => ports.install_service().map(|()| Claim::Held),
    }
}

/// Records a held claim, or keeps the journal for a pending one.
fn settle(
    store: &LifecycleStore,
    handover: Handover,
    claimed: Claim,
) -> Result<bool, &'static str> {
    match claimed {
        Claim::Held => {
            store.save_mode(handover.to)?;
            store.clear_journal()?;
            Ok(true)
        }
        Claim::Pending => {
            store.write_journal(&Handover {
                phase: Phase::Claiming,
                ..handover
            })?;
            Ok(false)
        }
    }
}

/// Puts `mode` back after the incoming owner refused.
fn restore(
    store: &LifecycleStore,
    refused: LifecycleMode,
    mode: LifecycleMode,
    availability: &Availability,
    ports: &mut impl HandoverPorts,
) -> Result<Claim, &'static str> {
    let handover = Handover {
        from: refused,
        to: mode,
        phase: Phase::Claiming,
    };
    store.write_journal(&handover)?;
    let claimed = claim(mode, availability, ports).map_err(|_| RECOVERY_FAILED)?;
    settle(store, handover, claimed)?;
    Ok(claimed)
}

/// L3's hand-over. Never overlaps owners: the outgoing owner is fully
/// released before the incoming one claims, and a refused claim restores
/// the outgoing owner. A sidecar claim made by the next launch leaves the
/// journal pending until [`observe`] sees it.
pub(crate) fn switch(
    store: &LifecycleStore,
    availability: &Availability,
    target: LifecycleMode,
    ports: &mut impl HandoverPorts,
) -> Result<SwitchOutcome, &'static str> {
    if let Some(pending) = store.journal()? {
        // Finish an interrupted switch before starting another.
        match recover_with(store, availability, pending, ports)? {
            Recovery::Pending(_) => return Err(
                "Station is still finishing the previous switch. Restart Station to complete it.",
            ),
            _ => {}
        }
    }
    let current = store.mode();
    if current == target {
        return Ok(SwitchOutcome::Unchanged);
    }
    if target == LifecycleMode::Background && !availability.background_offered {
        return Err(availability.reason.unwrap_or(BACKGROUND_UNAVAILABLE));
    }
    let turns = ports.running_turns()?;
    if turns > 0 && !ports.confirm_interrupt(turns) {
        return Ok(SwitchOutcome::Cancelled);
    }
    let handover = Handover {
        from: current,
        to: target,
        phase: Phase::Releasing,
    };
    store.write_journal(&handover)?;
    release(current, ports)?;
    store.write_journal(&Handover {
        phase: Phase::Claiming,
        ..handover
    })?;
    match claim(target, availability, ports) {
        Ok(claimed) => Ok(if settle(store, handover, claimed)? {
            SwitchOutcome::Switched(target)
        } else {
            SwitchOutcome::Pending(target)
        }),
        Err(reason) => {
            restore(store, target, current, availability, ports)?;
            Ok(SwitchOutcome::Restored {
                mode: current,
                reason,
            })
        }
    }
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum Recovery {
    /// No hand-over was pending.
    None,
    /// The interrupted switch completed.
    Completed(LifecycleMode),
    /// The incoming sidecar claims as this launch continues.
    Pending(LifecycleMode),
    /// The interrupted switch could not complete, or Background no longer
    /// qualifies; the app-only or earlier mode resumes.
    Restored(LifecycleMode),
}

/// On launch: finish or undo an interrupted hand-over so exactly one owner
/// holds the home. Call before the app starts its own sidecar. Every gate is
/// checked again: a journal never claims Background on its own authority.
pub(crate) fn recover(
    store: &LifecycleStore,
    availability: &Availability,
    ports: &mut impl HandoverPorts,
) -> Result<Recovery, &'static str> {
    match store.journal()? {
        None => Ok(Recovery::None),
        Some(pending) => recover_with(store, availability, pending, ports),
    }
}

fn recover_with(
    store: &LifecycleStore,
    availability: &Availability,
    pending: Handover,
    ports: &mut impl HandoverPorts,
) -> Result<Recovery, &'static str> {
    let owners = ports.owners()?;
    // Background that no longer qualifies is undone, never finished.
    if pending.to == LifecycleMode::Background && !availability.background_offered {
        if owners.service_installed || owners.service_live {
            ports.uninstall_service()?;
        }
        let claimed = restore(
            store,
            LifecycleMode::Background,
            LifecycleMode::AppOnly,
            availability,
            ports,
        )?;
        return Ok(match claimed {
            Claim::Held => Recovery::Restored(LifecycleMode::AppOnly),
            Claim::Pending => Recovery::Pending(LifecycleMode::AppOnly),
        });
    }
    if let Some(done) = observed(store, pending, owners, ports)? {
        return Ok(Recovery::Completed(done));
    }
    // Neither, or only the outgoing owner, holds the home. Release whatever
    // the outgoing mode left, then claim the target; on refusal, resume the
    // outgoing mode.
    let outgoing_holds = match pending.from {
        LifecycleMode::AppOnly => owners.sidecar,
        LifecycleMode::Background => owners.service_installed || owners.service_live,
    };
    if outgoing_holds && pending.from != pending.to {
        release(pending.from, ports)?;
    }
    store.write_journal(&Handover {
        phase: Phase::Claiming,
        ..pending
    })?;
    match claim(pending.to, availability, ports) {
        Ok(claimed) => Ok(if settle(store, pending, claimed)? {
            Recovery::Completed(pending.to)
        } else {
            Recovery::Pending(pending.to)
        }),
        Err(_) => {
            let fallback = if pending.from == pending.to {
                LifecycleMode::AppOnly
            } else {
                pending.from
            };
            let claimed = restore(store, pending.to, fallback, availability, ports)?;
            Ok(match claimed {
                Claim::Held => Recovery::Restored(fallback),
                Claim::Pending => Recovery::Pending(fallback),
            })
        }
    }
}

/// When the incoming owner already holds the home, removes any outgoing
/// owner left behind and records the switch.
fn observed(
    store: &LifecycleStore,
    pending: Handover,
    owners: Owners,
    ports: &mut impl HandoverPorts,
) -> Result<Option<LifecycleMode>, &'static str> {
    let target_holds = match pending.to {
        LifecycleMode::AppOnly => owners.sidecar,
        LifecycleMode::Background => owners.service_live,
    };
    if !target_holds {
        return Ok(None);
    }
    if pending.to == LifecycleMode::AppOnly && owners.service_installed {
        ports.uninstall_service()?;
    }
    store.save_mode(pending.to)?;
    store.clear_journal()?;
    Ok(Some(pending.to))
}

/// After a pending claim: finalizes the hand-over once its incoming owner is
/// observed. Returns the recorded mode, or `None` while still pending.
pub(crate) fn observe(
    store: &LifecycleStore,
    ports: &mut impl HandoverPorts,
) -> Result<Option<LifecycleMode>, &'static str> {
    match store.journal()? {
        Some(pending) if pending.phase == Phase::Claiming => {
            let owners = ports.owners()?;
            observed(store, pending, owners, ports)
        }
        _ => Ok(None),
    }
}

/// L6: what the tray or menu bar shows for the local Station.
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TraySummary {
    pub(crate) status: String,
    /// The tray stays after the window closes only in background mode.
    pub(crate) keep_after_window_closes: bool,
    pub(crate) open_station: bool,
    pub(crate) stop_station: bool,
    /// After **Stop Station** in background mode: start it again.
    pub(crate) start_station: bool,
}

/// `active_turns` must come from the server's running-turn state; `None`
/// when it could not be read, which the tray shows as such, never as zero.
pub(crate) fn tray_summary(
    mode: LifecycleMode,
    running: bool,
    active_turns: Option<u32>,
) -> TraySummary {
    let status = match (running, active_turns) {
        (false, _) => "Station is stopped".to_owned(),
        (true, None) => "Station is running".to_owned(),
        (true, Some(0)) => "Station is running · no active agents".to_owned(),
        (true, Some(1)) => "Station is running · 1 active agent".to_owned(),
        (true, Some(n)) => format!("Station is running · {n} active agents"),
    };
    TraySummary {
        status,
        keep_after_window_closes: mode == LifecycleMode::Background,
        open_station: running,
        stop_station: running && mode == LifecycleMode::Background,
        start_station: !running && mode == LifecycleMode::Background,
    }
}

/// Whether to start the chosen background Station again: after **Stop
/// Station** (which on macOS unregisters the agent), at the next app launch
/// or from the tray. Only with no hand-over pending, background chosen and
/// still offered (every gate), and no owner holding the home.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Resume {
    Nothing,
    Start,
}

pub(crate) fn resume_decision(
    pending: bool,
    intends_background: bool,
    availability: &Availability,
    owners: Owners,
) -> Resume {
    if pending
        || !intends_background
        || !availability.background_offered
        || owners.service_live
        || owners.sidecar
    {
        Resume::Nothing
    } else {
        Resume::Start
    }
}

/// L6: app-only mode says that Station stops with the app before quitting.
pub(crate) fn quit_notice(mode: LifecycleMode) -> Option<&'static str> {
    match mode {
        LifecycleMode::AppOnly => {
            Some("Station stops when you quit the app. Agents that are running will stop too.")
        }
        LifecycleMode::Background => None,
    }
}

/// The confirmation for **Stop Station**. An unreadable count is never read
/// as zero: it asks, and says the count is unknown.
pub(crate) fn stop_confirmation(turns: Option<u32>) -> Option<String> {
    match turns {
        Some(0) => None,
        Some(1) => Some("Stopping Station can interrupt one running agent turn.".to_owned()),
        Some(n) => Some(format!(
            "Stopping Station can interrupt up to {n} running agent turns."
        )),
        None => Some("Station could not read its running agent turns. Stopping Station can interrupt any that are running.".to_owned()),
    }
}

/// The registration helper's gate, from the app's own data directory for
/// its bundle identifier: the device preview, and the #6019 trust evidence
/// for the home the app recorded for its own service.
#[cfg(target_os = "macos")]
pub(crate) fn registration_enabled_for(identifier: &str) -> bool {
    let Some(channel) = crate::channel_ports_generated::desktop_channel_from_identifier(identifier)
    else {
        return false;
    };
    let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else {
        return false;
    };
    if !home.is_absolute() {
        return false;
    }
    let root = home
        .join("Library/Application Support")
        .join(identifier)
        .join("managed-host")
        .join(channel);
    if !LifecycleStore::new(root.clone()).preview_enabled() {
        return false;
    }
    let Some(record) = crate::service_launcher::read_private_json::<
        crate::service_launcher::AppLaunchRecord,
    >(&root.join(crate::service_launcher::APP_RECORD_FILE)) else {
        return false;
    };
    let trust = trust_evidence(&record.home);
    #[cfg(feature = "managed-host")]
    if crate::developer_host::background_exclusion(&root).is_some() {
        return false;
    }
    record.channel == channel
        && Some(record.instance_id.as_str()) == crate::os_service::service_instance_id(channel)
        && trust.cutover_verified
        && trust.trust_qualified
}

/// The home's owners as the packaged registry bridge reports them. Only this
/// app's own sidecar id counts as its sidecar, and a service counts as live
/// only when its process is proven to be the one that registered, the same
/// fail-closed rule the L10 offer uses.
#[cfg(not(mobile))]
pub(crate) fn owners_from_registry(
    entries: &[crate::RegistryInstanceEntry],
    sidecar_id: &str,
    service_id: &str,
    manifest_exists: bool,
) -> Owners {
    let mut owners = Owners {
        service_installed: manifest_exists,
        ..Owners::default()
    };
    for entry in entries {
        let alive = entry.pid.is_some() && entry.pid_alive == Some(true);
        match entry.instance_type.as_str() {
            "sidecar" if alive && entry.id == sidecar_id => owners.sidecar = true,
            "service" if entry.id == service_id => {
                owners.service_installed = true;
                if alive && entry.identity_verified == Some(true) {
                    owners.service_live = true;
                }
            }
            _ => {}
        }
    }
    owners
}

/// The number of running agent turns from the server's running-turn state
/// (`GET /api/system/core-update/running-turns`): the turns the caller may
/// read plus the count of the others. `None` for any other shape.
pub(crate) fn running_turns_from_body(body: &str) -> Option<u32> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct RunningTurns {
        turns: Vec<serde_json::Value>,
        hidden_count: u32,
    }
    let parsed: RunningTurns = serde_json::from_str(body).ok()?;
    u32::try_from(parsed.turns.len())
        .ok()?
        .checked_add(parsed.hidden_count)
}

const RUNNING_TURNS_LIMIT: u64 = 256 * 1024;

/// Reads the running turns through the reader's target: the pinned listener
/// for a host-enrolled credential, the local origin otherwise. Blocking.
#[cfg(not(mobile))]
pub(crate) fn read_running_turns_at(
    target: &crate::pinned_native_consumer::ConsumerTarget,
    credential: &str,
) -> Option<u32> {
    use std::io::Read;
    let endpoint = target.url("/api/system/core-update/running-turns")?;
    let request = ureq::http::Request::builder()
        .method("GET")
        .uri(endpoint.as_str())
        .header("Authorization", format!("Bearer {credential}"))
        .body(Vec::new())
        .ok()?;
    let mut response = target
        .agent(crate::native_http_agent_config())
        .run(request)
        .ok()?;
    if response.status().as_u16() != 200 {
        return None;
    }
    let mut body = String::new();
    response
        .body_mut()
        .as_reader()
        .take(RUNNING_TURNS_LIMIT + 1)
        .read_to_string(&mut body)
        .ok()?;
    if body.len() as u64 > RUNNING_TURNS_LIMIT {
        return None;
    }
    running_turns_from_body(&body)
}

/// What Settings, first run, Updates and the tray read and change. The
/// command and event names are the contract those surfaces consume
/// (`src-ui/src/platform/native/hostLifecycle.ts`).
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopLifecycleView {
    pub(crate) preview: bool,
    pub(crate) mode: LifecycleMode,
    pub(crate) background_offered: bool,
    pub(crate) recommended: LifecycleMode,
    pub(crate) reason: Option<&'static str>,
    /// The macOS agent's state, where one applies and could be read.
    pub(crate) agent: Option<&'static str>,
    pub(crate) agent_explanation: Option<&'static str>,
    /// From the server's running-turn state; `None` when unreadable.
    pub(crate) active_turns: Option<u32>,
    /// A hand-over is pending recovery.
    pub(crate) recovering: bool,
    /// In background mode with the verified host: whether the service holds
    /// the home now (registry, identity-verified). `None` otherwise or when
    /// the registry could not be read.
    pub(crate) service_running: Option<bool>,
}

pub(crate) const LIFECYCLE_EVENT: &str = "station://desktop-lifecycle";

/// The production side, in the app-only build that installs a host.
#[cfg(all(not(mobile), feature = "managed-host"))]
pub(crate) mod app {
    use super::*;
    use crate::os_service::{self, HostServiceSpec};
    use tauri::{AppHandle, Emitter, Manager};

    const BUSY: &str = "Station is already changing how long it runs.";
    const TURNS_UNREADABLE: &str = "Station could not read its running agent turns, so it did not switch. Try again once Station is connected.";
    const SERVICE_SECONDS: u64 = 900;

    /// Managed for every app-only session: with the verified host when one
    /// is installed, and without one (`host: None`) before first setup, where
    /// only the preview and status are available and every switch refuses.
    pub(crate) struct LifecycleState {
        store: LifecycleStore,
        root: PathBuf,
        channel: &'static str,
        /// This app's own sidecar registry id; no other counts as its claim.
        sidecar_id: String,
        home: PathBuf,
        /// Canonical `active/station` from this launch's verification.
        host: Option<PathBuf>,
        local: LocalHost,
        /// Read on every check: a developer selection saved, or running, now
        /// (it can change without a restart) excludes background mode.
        app: AppHandle,
        operation: std::sync::Mutex<()>,
    }

    impl LifecycleState {
        pub(crate) fn new(
            app: &AppHandle,
            root: &Path,
            channel: &'static str,
            home: &Path,
            host: Option<&Path>,
        ) -> Self {
            let identifier = &app.config().identifier;
            let packaged = crate::admit_native_startup_channel(identifier, cfg!(debug_assertions))
                .ok()
                .flatten();
            Self {
                store: LifecycleStore::new(root.to_owned()),
                root: root.to_owned(),
                channel,
                sidecar_id: crate::desktop_sidecar_instance_id(packaged, identifier),
                home: home.to_owned(),
                host: host.map(Path::to_owned),
                local: if host.is_some() {
                    LocalHost::Verified
                } else {
                    LocalHost::NotInstalled
                },
                app: app.clone(),
                operation: std::sync::Mutex::new(()),
            }
        }

        /// A session running a developer-selected host: status only; every
        /// switch, recovery and registration refuses.
        pub(crate) fn developer(
            app: &AppHandle,
            root: &Path,
            channel: &'static str,
            home: &Path,
        ) -> Self {
            Self {
                local: LocalHost::Developer,
                ..Self::new(app, root, channel, home, None)
            }
        }

        fn ports<'a>(&'a self, app: Option<&'a AppHandle>) -> Ports<'a> {
            Ports { app, state: self }
        }

        fn service_instance(&self) -> &'static str {
            os_service::service_instance_id(self.channel).unwrap_or("desktop-unknown-service")
        }

        /// A developer host selected or running now, per the developer-host
        /// lane (#6025). An unreadable selection also excludes.
        fn developer_exclusion(&self) -> Option<&'static str> {
            crate::developer_host::background_exclusion_for_app(&self.app, &self.root)
        }

        fn host(&self) -> Result<&Path, &'static str> {
            if let Some(reason) = self.local.refusal() {
                return Err(reason);
            }
            if let Some(reason) = self.developer_exclusion() {
                return Err(reason);
            }
            self.host.as_deref().ok_or(NO_LOCAL_HOST)
        }

        fn availability(&self) -> Availability {
            if self.local == LocalHost::Verified {
                if let Some(reason) = self.developer_exclusion() {
                    return Availability {
                        background_offered: false,
                        recommended: LifecycleMode::AppOnly,
                        reason: Some(reason),
                    };
                }
            }
            availability_for(
                self.local,
                self.store.preview_enabled(),
                os_service::platform_background_support(),
                trust_evidence(&self.home),
            )
        }

        fn ports_for_service(&self) -> (u16, u16) {
            let channel = Some(self.channel);
            (
                crate::channel_ports_generated::default_desktop_port(channel).unwrap_or(0),
                crate::channel_ports_generated::default_desktop_ui_port(channel).unwrap_or(0),
            )
        }

        /// macOS: the app's own record the in-bundle launcher reads.
        #[cfg(target_os = "macos")]
        fn write_launch_record(&self) -> Result<(), &'static str> {
            use crate::service_launcher::DESKTOP_LAUNCHER_PROTOCOL;
            // The installer refused this host unless its signed range holds
            // the launcher's protocol (exit 11), so this exact range is true.
            let record = serde_json::json!({
                "version": 1,
                "channel": self.channel,
                "host": self.host()?,
                "home": self.home,
                "instanceId": self.service_instance(),
                "launcherProtocol": {
                    "min": DESKTOP_LAUNCHER_PROTOCOL,
                    "max": DESKTOP_LAUNCHER_PROTOCOL,
                },
            });
            let bytes = serde_json::to_vec(&record).map_err(|_| STORAGE)?;
            write_atomic(&self.root, crate::service_launcher::APP_RECORD_FILE, &bytes)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(
                    self.root.join(crate::service_launcher::APP_RECORD_FILE),
                    fs::Permissions::from_mode(0o600),
                )
                .map_err(|_| STORAGE)?;
            }
            Ok(())
        }

        fn service(&self, action: &str) -> Result<(), &'static str> {
            let (port, ui_port) = self.ports_for_service();
            #[cfg(target_os = "macos")]
            let helper = std::env::current_exe()
                .ok()
                .and_then(|path| dunce::canonicalize(path).ok());
            #[cfg(not(target_os = "macos"))]
            let helper: Option<PathBuf> = None;
            #[cfg(target_os = "macos")]
            if helper.is_none() {
                return Err(os_service::MACOS_12_EXPLANATION);
            }
            let command = os_service::host_service_command(
                &HostServiceSpec {
                    host: self.host()?,
                    home: &self.home,
                    channel: self.channel,
                    action,
                    port,
                    ui_port,
                    registration_helper: helper.as_deref(),
                },
                |key| std::env::var_os(key),
            )?;
            os_service::run_host_service(&command, SERVICE_SECONDS)
        }
    }

    struct Ports<'a> {
        app: Option<&'a AppHandle>,
        state: &'a LifecycleState,
    }

    impl Ports<'_> {
        /// Blocking network read; never call it on the main thread. Skipped
        /// entirely while the preview is off.
        fn running_turns_now(&self) -> Option<u32> {
            let app = self.app?;
            if !self.state.store.preview_enabled() {
                return None;
            }
            let base = crate::unified_server_status(app).api_base?;
            let origin = crate::exact_origin(&base).ok()?;
            let consumer = crate::pinned_native_consumer::for_local_station(app, &origin).ok()?;
            read_running_turns_at(&consumer.target, &consumer.credential)
        }
    }

    impl HandoverPorts for Ports<'_> {
        fn running_turns(&mut self) -> Result<u32, &'static str> {
            self.running_turns_now().ok_or(TURNS_UNREADABLE)
        }

        fn confirm_interrupt(&mut self, turns: u32) -> bool {
            use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
            let Some(app) = self.app else { return false };
            app.dialog()
                .message(interrupt_message(turns))
                .title("Switch how long Station runs?")
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "Switch and restart Station".into(),
                    "Cancel".into(),
                ))
                .blocking_show()
        }

        fn owners(&mut self) -> Result<Owners, &'static str> {
            let entries = crate::read_registry_bridge(self.state.host()?, &self.state.home)
                .map_err(|_| {
                    "Station could not read which process owns its home. Open Station again."
                })?;
            let manifest = self
                .state
                .home
                .join("service")
                .join(format!("{}.json", self.state.service_instance()));
            Ok(owners_from_registry(
                &entries,
                &self.state.sidecar_id,
                self.state.service_instance(),
                manifest.symlink_metadata().is_ok(),
            ))
        }

        fn stop_sidecar(&mut self) -> Result<(), &'static str> {
            if let Some(app) = self.app {
                // Reaps the child and removes its registry claim before
                // returning (the supervisor is the claim's only writer).
                crate::teardown_sidecar(app);
            }
            Ok(())
        }

        fn start_sidecar(&mut self) -> Result<Claim, &'static str> {
            // The sidecar claims as the next launch starts. The journal stays
            // until `observe_owner` sees this app's own sidecar live.
            Ok(Claim::Pending)
        }

        fn install_service(&mut self) -> Result<(), &'static str> {
            // Re-check every gate at the moment of registration.
            let availability = self.state.availability();
            if !availability.background_offered {
                return Err(availability.reason.unwrap_or(BACKGROUND_UNAVAILABLE));
            }
            #[cfg(target_os = "macos")]
            self.state.write_launch_record()?;
            self.state.service("install")
        }

        fn uninstall_service(&mut self) -> Result<(), &'static str> {
            self.state.service("uninstall")
        }
    }

    /// Before the sidecar starts: finish or undo an interrupted hand-over.
    /// Runs on the startup thread that verified the host; no sidecar exists
    /// yet, so the sidecar's claim is the normal startup that follows.
    pub(crate) fn recover_at_startup(state: &LifecycleState) -> Result<Recovery, &'static str> {
        let _guard = state.operation.lock().map_err(|_| BUSY)?;
        recover(&state.store, &state.availability(), &mut state.ports(None))
    }

    /// Starts the chosen background Station again when [`resume_decision`]
    /// says so: macOS registers through `station service install`'s policy
    /// path (the claim and every gate are checked again), Windows and Linux
    /// run `station service start`. At launch this runs before the sidecar,
    /// so the sidecar cannot quietly take a home background mode owns.
    pub(crate) fn resume_background(
        state: &LifecycleState,
        app: Option<&AppHandle>,
    ) -> Result<bool, &'static str> {
        state.host()?;
        let mut ports = state.ports(app);
        let pending = !matches!(state.store.journal(), Ok(None));
        let owners = ports.owners()?;
        match resume_decision(
            pending,
            state.store.intends_background(),
            &state.availability(),
            owners,
        ) {
            Resume::Nothing => Ok(false),
            Resume::Start => {
                #[cfg(target_os = "macos")]
                ports.install_service()?;
                #[cfg(not(target_os = "macos"))]
                state.service("start")?;
                Ok(true)
            }
        }
    }

    /// At launch, after recovery: resume background mode the person chose.
    /// A failure is logged; the home stays with whichever owner claims it.
    pub(crate) fn resume_at_startup(state: &LifecycleState) {
        let Ok(_guard) = state.operation.lock() else {
            return;
        };
        if state.host.is_none() || !state.store.intends_background() {
            return;
        }
        if let Err(reason) = resume_background(state, None) {
            log::warn!("Station could not start its background service: {reason}");
        }
    }

    /// For the developer-host lane (L8): selecting a developer host is
    /// refused while this device chose background or a hand-over is pending,
    /// because the background service runs only the verified managed host.
    pub(crate) fn blocks_developer_selection(app: &AppHandle) -> Option<&'static str> {
        let state = app.try_state::<LifecycleState>()?;
        let pending = !matches!(state.store.journal(), Ok(None));
        (state.store.intends_background() || pending).then_some(DEVELOPER_BLOCKED)
    }

    /// Finalizes a pending hand-over once its incoming owner is live. Cheap
    /// when nothing is pending; the registry read runs off the main thread.
    /// Called on each server status change.
    pub(crate) fn observe_owner(app: &AppHandle) {
        let Some(state) = app.try_state::<LifecycleState>() else {
            return;
        };
        if state.host.is_none() || !matches!(state.store.journal(), Ok(Some(_))) {
            return;
        }
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let Some(state) = app.try_state::<LifecycleState>() else {
                return;
            };
            let Ok(_guard) = state.operation.try_lock() else {
                return;
            };
            match observe(&state.store, &mut state.ports(None)) {
                Ok(Some(_)) => {
                    let _ = app.emit(LIFECYCLE_EVENT, view(&app, &state));
                }
                Ok(None) => {}
                Err(reason) => log::warn!("Station lifetime hand-over still pending: {reason}"),
            }
        });
    }

    fn agent_state(state: &LifecycleState) -> Option<os_service::AgentState> {
        #[cfg(target_os = "macos")]
        {
            if state.host.is_none() || !state.store.preview_enabled() {
                return None;
            }
            let label = crate::service_launcher::service_label(state.service_instance());
            Some(os_service::smappservice::status(&label))
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = state;
            None
        }
    }

    fn view(app: &AppHandle, state: &LifecycleState) -> DesktopLifecycleView {
        let availability = state.availability();
        let agent = agent_state(state);
        DesktopLifecycleView {
            preview: state.store.preview_enabled(),
            mode: state.store.mode(),
            background_offered: availability.background_offered,
            recommended: availability.recommended,
            reason: availability.reason,
            agent: agent.map(|agent| match agent {
                os_service::AgentState::Enabled => "enabled",
                os_service::AgentState::RequiresApproval => "requires-approval",
                os_service::AgentState::NotRegistered => "not-registered",
                os_service::AgentState::NotFound => "not-found",
                os_service::AgentState::Unsupported => "unsupported",
                os_service::AgentState::Failed => "failed",
            }),
            agent_explanation: agent.and_then(os_service::AgentState::explanation),
            active_turns: state.ports(Some(app)).running_turns_now(),
            recovering: matches!(state.store.journal(), Ok(Some(_)) | Err(_)),
            service_running: (state.host.is_some()
                && state.store.preview_enabled()
                && state.store.mode() == LifecycleMode::Background)
                .then(|| {
                    state
                        .ports(None)
                        .owners()
                        .ok()
                        .map(|owners| owners.service_live)
                })
                .flatten(),
        }
    }

    fn stop_station(app: &AppHandle, state: &LifecycleState) -> Result<(), &'static str> {
        if state.store.mode() != LifecycleMode::Background {
            return Err("Stop Station applies to a Station that keeps running in the background.");
        }
        state.host()?;
        let turns = state.ports(Some(app)).running_turns_now();
        if let Some(message) = stop_confirmation(turns) {
            use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
            let approved = app
                .dialog()
                .message(message)
                .title("Stop Station?")
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "Stop Station".into(),
                    "Cancel".into(),
                ))
                .blocking_show();
            if !approved {
                return Ok(());
            }
        }
        // `SMAppService` has no stop: unregister stops the agent. Windows and
        // Linux stop through the verified host's `station service stop`. The
        // mode stays background either way.
        #[cfg(target_os = "macos")]
        {
            let label = crate::service_launcher::service_label(state.service_instance());
            match os_service::smappservice::unregister(&label) {
                os_service::AgentState::Enabled => Ok(()),
                other => Err(other
                    .explanation()
                    .unwrap_or("Station could not stop its background agent.")),
            }
        }
        #[cfg(not(target_os = "macos"))]
        {
            state.service("stop")
        }
    }

    /// **Start Station** after a stop. Refuses with the reason when a gate is
    /// gone; a Station that already runs is left as it is.
    fn start_station(app: &AppHandle, state: &LifecycleState) -> Result<(), &'static str> {
        if state.store.mode() != LifecycleMode::Background {
            return Err("Start Station applies to a Station that keeps running in the background.");
        }
        let availability = state.availability();
        if !availability.background_offered {
            return Err(availability.reason.unwrap_or(BACKGROUND_UNAVAILABLE));
        }
        resume_background(state, Some(app)).map(|_| ())
    }

    /// L6's tray rows, held for updates from the tray's poll thread.
    pub(crate) struct TrayRows {
        status: tauri::menu::MenuItem<tauri::Wry>,
        stop: tauri::menu::MenuItem<tauri::Wry>,
        /// What the last poll saw, so the row's action matches its label.
        running: std::sync::atomic::AtomicBool,
    }

    pub(crate) const TRAY_STATUS_ID: &str = "tray-lifecycle-status";
    pub(crate) const TRAY_STOP_ID: &str = "tray-lifecycle-stop";

    /// Adds the status line and **Stop Station** after the tray's status row,
    /// for a verified local host with the preview on. Otherwise the menu is
    /// unchanged.
    pub(crate) fn attach_tray_rows(
        app: &AppHandle,
        root: &tauri::menu::Menu<tauri::Wry>,
    ) -> tauri::Result<()> {
        use tauri::menu::MenuItem;
        let Some(state) = app.try_state::<LifecycleState>() else {
            return Ok(());
        };
        if state.host.is_none() || !state.store.preview_enabled() {
            return Ok(());
        }
        let status = MenuItem::with_id(
            app,
            TRAY_STATUS_ID,
            "Station is starting…",
            false,
            None::<&str>,
        )?;
        let stop = MenuItem::with_id(app, TRAY_STOP_ID, "Stop Station", false, None::<&str>)?;
        let index = root
            .items()?
            .iter()
            .position(|row| row.id().as_ref() == "tray-status")
            .map_or(0, |index| index + 1);
        root.insert(&status, index)?;
        root.insert(&stop, index + 1)?;
        app.manage(TrayRows {
            status,
            stop,
            running: std::sync::atomic::AtomicBool::new(false),
        });
        Ok(())
    }

    /// On the tray's poll thread: reads the server's running-turn count
    /// (blocking, never on the main thread) and updates the rows. No request
    /// is made unless the rows exist, which needs the preview.
    pub(crate) fn refresh_tray_rows(app: &AppHandle, running: bool) {
        let (Some(rows), Some(state)) = (
            app.try_state::<TrayRows>(),
            app.try_state::<LifecycleState>(),
        ) else {
            return;
        };
        let turns = if running {
            state.ports(Some(app)).running_turns_now()
        } else {
            None
        };
        let summary = tray_summary(state.store.mode(), running, turns);
        rows.running
            .store(running, std::sync::atomic::Ordering::SeqCst);
        let _ = rows.status.set_text(&summary.status);
        let _ = rows.stop.set_text(if summary.start_station {
            "Start Station"
        } else {
            "Stop Station"
        });
        let _ = rows.stop.set_enabled(
            summary.stop_station
                || (summary.start_station && state.availability().background_offered),
        );
    }

    /// **Stop Station** or, once stopped, **Start Station** from the tray.
    /// Runs off the main thread, since it may ask for confirmation and calls
    /// the OS.
    pub(crate) fn tray_stop(app: &AppHandle) {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let Some(state) = app.try_state::<LifecycleState>() else {
                return;
            };
            let running = app
                .try_state::<TrayRows>()
                .is_some_and(|rows| rows.running.load(std::sync::atomic::Ordering::SeqCst));
            let result = match state.operation.try_lock() {
                Ok(_guard) if running => stop_station(&app, &state),
                Ok(_guard) => start_station(&app, &state),
                Err(_) => Err(BUSY),
            };
            if let Err(reason) = result {
                use tauri_plugin_dialog::DialogExt;
                app.dialog()
                    .message(reason)
                    .title(if running {
                        "Station could not stop"
                    } else {
                        "Station could not start"
                    })
                    .show(|_| {});
            }
            crate::invalidate_home_ownership(&app);
            crate::tray::kick(&app);
        });
    }

    /// Set while the quit notice is showing, so a second quit request (a
    /// repeated Cmd+Q, or the tray while the menu's prompt is open) never
    /// opens a second one.
    static QUIT_PROMPT_OPEN: std::sync::atomic::AtomicBool =
        std::sync::atomic::AtomicBool::new(false);

    /// L6: in app-only mode with the preview on, quitting first says that
    /// Station stops with the app. Returns `true` when the caller should quit
    /// now; otherwise `quit` runs after the person confirms. Without the
    /// preview or a local host, nothing changes. Every person-initiated quit
    /// reaches this once, through `desktop_companion::request_quit_with_notice`.
    pub(crate) fn quit_or_confirm<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
        quit: impl FnOnce(&tauri::AppHandle<R>) + Send + 'static,
    ) -> bool {
        use std::sync::atomic::Ordering;
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
        let Some(state) = app.try_state::<LifecycleState>() else {
            return true;
        };
        if state.host.is_none() || !state.store.preview_enabled() {
            return true;
        }
        let Some(notice) = quit_notice(state.store.mode()) else {
            return true;
        };
        if QUIT_PROMPT_OPEN.swap(true, Ordering::SeqCst) {
            return false;
        }
        let handle = app.clone();
        app.dialog()
            .message(notice)
            .title("Quit Station?")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Quit".into(),
                "Cancel".into(),
            ))
            .show(move |confirmed| {
                QUIT_PROMPT_OPEN.store(false, Ordering::SeqCst);
                if confirmed {
                    quit(&handle);
                }
            });
        false
    }

    /// `desktop_lifecycle`: the one command Settings, first run, Updates and
    /// the tray use. Main window only; a switch needs a person's action and
    /// the native confirmation, and background needs every gate.
    ///
    /// `status` only reads: it emits no event. Every other action emits the
    /// resulting view. A cancelled confirmation answers with the unchanged
    /// view; a refusal rejects with a readable message, including a switch
    /// whose incoming owner refused and was put back.
    #[tauri::command]
    pub(crate) async fn desktop_lifecycle(
        window: tauri::WebviewWindow,
        app: AppHandle,
        action: String,
    ) -> Result<Option<DesktopLifecycleView>, String> {
        if window.label() != "main" {
            return Ok(None);
        }
        tauri::async_runtime::spawn_blocking(move || {
            let Some(state) = app.try_state::<LifecycleState>() else {
                return Ok(None);
            };
            let mut refusal: Option<String> = None;
            let restart = {
                let _guard = state.operation.try_lock().map_err(|_| BUSY)?;
                match action.as_str() {
                    "status" => false,
                    "enable-preview" => {
                        state.store.set_preview(true)?;
                        false
                    }
                    "disable-preview" => {
                        // Turning the preview off never strands a running
                        // service: switch back first.
                        if state.store.mode() == LifecycleMode::Background {
                            return Err("Switch to “Only while the app is open” before turning off the preview.".into());
                        }
                        state.store.set_preview(false)?;
                        false
                    }
                    "switch-background" | "switch-app-only" => {
                        let target = if action == "switch-background" {
                            LifecycleMode::Background
                        } else {
                            LifecycleMode::AppOnly
                        };
                        if !state.store.preview_enabled() {
                            return Err(PREVIEW_OFF.into());
                        }
                        state.host()?;
                        let availability = state.availability();
                        let mut ports = state.ports(Some(&app));
                        match switch(&state.store, &availability, target, &mut ports)? {
                            SwitchOutcome::Unchanged | SwitchOutcome::Cancelled => false,
                            SwitchOutcome::Switched(_) | SwitchOutcome::Pending(_) => true,
                            SwitchOutcome::Restored { mode, reason } => {
                                log::warn!("Station lifetime switch restored: {reason}");
                                refusal = Some(restored_message(mode, reason));
                                true
                            }
                        }
                    }
                    "stop-station" => {
                        stop_station(&app, &state)?;
                        false
                    }
                    "start-station" => {
                        start_station(&app, &state)?;
                        false
                    }
                    "open-login-items" => {
                        #[cfg(target_os = "macos")]
                        os_service::smappservice::open_login_items();
                        false
                    }
                    _ => return Err("Unknown Station lifetime action.".into()),
                }
            };
            let current = view(&app, &state);
            if action != "status" {
                let _ = app.emit(LIFECYCLE_EVENT, &current);
            }
            if restart {
                // The incoming owner takes over in a fresh process: the
                // sidecar claims at launch, or the app starts without one
                // and offers the background Station through the pinned
                // listener only after the person chooses it. If the restart
                // never happens, the journal stays pending and the next
                // launch's recovery finishes the hand-over.
                app.request_restart();
            }
            match refusal {
                Some(message) => Err(message),
                None => Ok(Some(current)),
            }
        })
        .await
        .map_err(|_| "Station could not change how long it runs.".to_owned())?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A faithful model of one home's owners: claims refuse while another
    /// owner is live, exactly as `claimHostOwner` does, and every call is
    /// recorded so a test sees the order.
    #[derive(Default)]
    struct Home {
        owners: Owners,
        turns: u32,
        confirm: bool,
        refuse_service: bool,
        /// The production sidecar claims on the next launch.
        defer_sidecar: bool,
        calls: Vec<&'static str>,
        overlaps: u32,
    }

    impl Home {
        fn check_one_owner(&mut self) {
            if self.owners.sidecar && self.owners.service_live {
                self.overlaps += 1;
            }
        }
    }

    impl HandoverPorts for Home {
        fn running_turns(&mut self) -> Result<u32, &'static str> {
            self.calls.push("turns");
            Ok(self.turns)
        }
        fn confirm_interrupt(&mut self, _: u32) -> bool {
            self.calls.push("confirm");
            self.confirm
        }
        fn owners(&mut self) -> Result<Owners, &'static str> {
            Ok(self.owners)
        }
        fn stop_sidecar(&mut self) -> Result<(), &'static str> {
            self.calls.push("stop-sidecar");
            self.owners.sidecar = false;
            Ok(())
        }
        fn start_sidecar(&mut self) -> Result<Claim, &'static str> {
            self.calls.push("start-sidecar");
            if self.owners.service_live {
                return Err("host-owned");
            }
            if self.defer_sidecar {
                return Ok(Claim::Pending);
            }
            self.owners.sidecar = true;
            self.check_one_owner();
            Ok(Claim::Held)
        }
        fn install_service(&mut self) -> Result<(), &'static str> {
            self.calls.push("install-service");
            if self.owners.sidecar || self.refuse_service {
                return Err("host-owned");
            }
            self.owners.service_installed = true;
            self.owners.service_live = true;
            self.check_one_owner();
            Ok(())
        }
        fn uninstall_service(&mut self) -> Result<(), &'static str> {
            self.calls.push("uninstall-service");
            self.owners.service_installed = false;
            self.owners.service_live = false;
            Ok(())
        }
    }

    fn store() -> (tempfile::TempDir, LifecycleStore) {
        let dir = tempfile::tempdir().unwrap();
        let store = LifecycleStore::new(dir.path().join("managed-host/nightly"));
        store.set_preview(true).unwrap();
        (dir, store)
    }

    const QUALIFIED: TrustEvidence = TrustEvidence {
        cutover_verified: true,
        trust_qualified: true,
    };

    fn offered() -> Availability {
        availability(true, Ok(()), QUALIFIED)
    }

    #[test]
    fn a_handover_toward_background_counts_as_intended_only_with_the_preview() {
        let (_dir, store) = store();
        assert!(!store.intends_background());
        store
            .write_journal(&Handover {
                from: LifecycleMode::AppOnly,
                to: LifecycleMode::Background,
                phase: Phase::Claiming,
            })
            .unwrap();
        assert!(store.intends_background());
        store.set_preview(false).unwrap();
        assert!(!store.intends_background());
        store.set_preview(true).unwrap();
        store.clear_journal().unwrap();
        store.save_mode(LifecycleMode::Background).unwrap();
        assert!(store.intends_background());
    }

    #[test]
    fn only_the_verified_managed_host_can_offer_background() {
        assert!(availability_for(LocalHost::Verified, true, Ok(()), QUALIFIED).background_offered);
        for (local, reason) in [
            (LocalHost::NotInstalled, NO_LOCAL_HOST),
            (LocalHost::Developer, DEVELOPER_HOST),
        ] {
            let refused = availability_for(local, true, Ok(()), QUALIFIED);
            assert!(!refused.background_offered);
            assert_eq!(refused.recommended, LifecycleMode::AppOnly);
            assert_eq!(refused.reason, Some(reason));
        }
        assert!(DEVELOPER_HOST.contains("Developer tools"));
        // A developer host refuses the switch before any side effect.
        let (_dir, store) = store();
        let mut home = Home {
            owners: Owners {
                sidecar: true,
                ..Owners::default()
            },
            ..Home::default()
        };
        let developer = availability_for(LocalHost::Developer, true, Ok(()), QUALIFIED);
        assert_eq!(
            switch(&store, &developer, LifecycleMode::Background, &mut home),
            Err(DEVELOPER_HOST)
        );
        assert!(home.calls.is_empty());
        // And recovery undoes, never finishes, a hand-over toward background.
        store
            .write_journal(&Handover {
                from: LifecycleMode::AppOnly,
                to: LifecycleMode::Background,
                phase: Phase::Claiming,
            })
            .unwrap();
        assert_eq!(
            recover(&store, &developer, &mut home),
            Ok(Recovery::Restored(LifecycleMode::AppOnly))
        );
        assert!(!home.calls.contains(&"install-service"));
    }

    #[test]
    fn a_stopped_background_station_resumes_only_with_every_gate_and_a_free_home() {
        let free = Owners::default();
        assert_eq!(
            resume_decision(false, true, &offered(), free),
            Resume::Start
        );
        let live_service = Owners {
            service_installed: true,
            service_live: true,
            ..Owners::default()
        };
        let live_sidecar = Owners {
            sidecar: true,
            ..Owners::default()
        };
        for (pending, intends, availability, owners) in [
            (true, true, offered(), free),
            (false, false, offered(), free),
            (false, true, availability(false, Ok(()), QUALIFIED), free),
            (
                false,
                true,
                availability(true, Ok(()), TrustEvidence::default()),
                free,
            ),
            (
                false,
                true,
                availability_for(LocalHost::Developer, true, Ok(()), QUALIFIED),
                free,
            ),
            (false, true, offered(), live_service),
            (false, true, offered(), live_sidecar),
        ] {
            assert_eq!(
                resume_decision(pending, intends, &availability, owners),
                Resume::Nothing
            );
        }
        // Today's default never resumes: #6019 is not qualified.
        assert_eq!(
            resume_decision(
                false,
                true,
                &availability(
                    true,
                    Ok(()),
                    TrustEvidence {
                        cutover_verified: true,
                        trust_qualified: TRUST_QUALIFIED,
                    }
                ),
                free
            ),
            Resume::Nothing
        );
    }

    #[test]
    fn the_preview_is_off_by_default_and_off_keeps_todays_app_only_behavior() {
        let dir = tempfile::tempdir().unwrap();
        let store = LifecycleStore::new(dir.path().join("managed-host/nightly"));
        assert!(!store.preview_enabled());
        assert_eq!(store.mode(), LifecycleMode::AppOnly);
        store.set_preview(true).unwrap();
        store.save_mode(LifecycleMode::Background).unwrap();
        assert_eq!(store.mode(), LifecycleMode::Background);
        store.set_preview(false).unwrap();
        assert_eq!(store.mode(), LifecycleMode::AppOnly);
        let off = availability(false, Ok(()), QUALIFIED);
        assert!(!off.background_offered);
        assert_eq!(off.recommended, LifecycleMode::AppOnly);
    }

    #[test]
    fn background_is_recommended_only_when_every_gate_holds() {
        assert_eq!(
            offered(),
            Availability {
                background_offered: true,
                recommended: LifecycleMode::Background,
                reason: None
            }
        );
        let macos12 = availability(
            true,
            Err(crate::os_service::MACOS_12_EXPLANATION),
            QUALIFIED,
        );
        assert!(!macos12.background_offered);
        assert!(macos12.reason.unwrap().contains("station service install"));
        let untrusted = availability(true, Ok(()), TrustEvidence::default());
        assert_eq!(untrusted.reason, Some(TRUST_UNAVAILABLE));
        for partial in [
            TrustEvidence {
                cutover_verified: true,
                trust_qualified: false,
            },
            TrustEvidence {
                cutover_verified: false,
                trust_qualified: true,
            },
        ] {
            assert!(!availability(true, Ok(()), partial).background_offered);
        }
        // Not offered by default anywhere until the owner qualifies #6019.
        assert!(!TRUST_QUALIFIED);
    }

    #[cfg(unix)]
    #[test]
    fn only_an_owner_only_cutover_record_counts_as_evidence() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        assert!(!cutover_recorded(home.path()));
        let security = home.path().join("security");
        fs::create_dir(&security).unwrap();
        fs::set_permissions(&security, fs::Permissions::from_mode(0o700)).unwrap();
        let record = security.join("local-host-cutover.json");
        fs::write(&record, br#"{"schemaVersion":1,"cutoverAt":1766000000000}"#).unwrap();
        fs::set_permissions(&record, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(!cutover_recorded(home.path()));
        fs::set_permissions(&record, fs::Permissions::from_mode(0o600)).unwrap();
        assert!(cutover_recorded(home.path()));
        fs::write(&record, br#"{"schemaVersion":2,"cutoverAt":1}"#).unwrap();
        assert!(!cutover_recorded(home.path()));
        assert!(!trust_evidence(home.path()).trust_qualified);
    }

    #[test]
    fn switching_releases_before_claiming_and_never_overlaps_owners() {
        let (_dir, store) = store();
        let mut home = Home {
            owners: Owners {
                sidecar: true,
                ..Owners::default()
            },
            ..Home::default()
        };
        assert_eq!(
            switch(&store, &offered(), LifecycleMode::Background, &mut home),
            Ok(SwitchOutcome::Switched(LifecycleMode::Background))
        );
        assert_eq!(home.calls, ["turns", "stop-sidecar", "install-service"]);
        assert_eq!(store.mode(), LifecycleMode::Background);
        home.calls.clear();
        assert_eq!(
            switch(&store, &offered(), LifecycleMode::AppOnly, &mut home),
            Ok(SwitchOutcome::Switched(LifecycleMode::AppOnly))
        );
        assert_eq!(home.calls, ["turns", "uninstall-service", "start-sidecar"]);
        assert_eq!(home.overlaps, 0);
        assert!(store.journal().unwrap().is_none());
    }

    #[test]
    fn running_turns_ask_for_the_restart_confirmation_and_cancel_changes_nothing() {
        let (_dir, store) = store();
        let mut home = Home {
            owners: Owners {
                sidecar: true,
                ..Owners::default()
            },
            turns: 2,
            confirm: false,
            ..Home::default()
        };
        assert_eq!(
            switch(&store, &offered(), LifecycleMode::Background, &mut home),
            Ok(SwitchOutcome::Cancelled)
        );
        assert_eq!(home.calls, ["turns", "confirm"]);
        assert!(home.owners.sidecar);
        assert_eq!(store.mode(), LifecycleMode::AppOnly);
        assert!(interrupt_message(2).contains("up to 2 running agent turns"));
        home.confirm = true;
        assert_eq!(
            switch(&store, &offered(), LifecycleMode::Background, &mut home),
            Ok(SwitchOutcome::Switched(LifecycleMode::Background))
        );
    }

    #[test]
    fn a_restored_switch_is_reported_as_a_refusal_with_its_reason() {
        let message = restored_message(LifecycleMode::AppOnly, TRUST_UNAVAILABLE);
        assert!(message.starts_with(TRUST_UNAVAILABLE));
        assert!(message.contains("only while the app is open"));
        assert_ne!(message, interrupt_message(0));
    }

    #[test]
    fn a_refused_service_claim_restores_the_sidecar() {
        let (_dir, store) = store();
        let mut home = Home {
            owners: Owners {
                sidecar: true,
                ..Owners::default()
            },
            refuse_service: true,
            ..Home::default()
        };
        assert_eq!(
            switch(&store, &offered(), LifecycleMode::Background, &mut home),
            Ok(SwitchOutcome::Restored {
                mode: LifecycleMode::AppOnly,
                reason: "host-owned"
            })
        );
        assert!(home.owners.sidecar && !home.owners.service_live);
        assert_eq!(store.mode(), LifecycleMode::AppOnly);
    }

    #[test]
    fn background_is_refused_when_not_offered() {
        let (_dir, store) = store();
        let mut home = Home::default();
        let gated = availability(true, Ok(()), TrustEvidence::default());
        assert_eq!(
            switch(&store, &gated, LifecycleMode::Background, &mut home),
            Err(TRUST_UNAVAILABLE)
        );
        assert!(home.calls.is_empty());
    }

    /// An app killed at each point of the hand-over recovers to exactly one
    /// owner on its next launch.
    #[test]
    fn an_interrupted_switch_recovers_to_exactly_one_owner() {
        for (from, to, phase, owners, expected) in [
            // Killed after the sidecar stopped, before the service claimed.
            (
                LifecycleMode::AppOnly,
                LifecycleMode::Background,
                Phase::Claiming,
                Owners::default(),
                Recovery::Completed(LifecycleMode::Background),
            ),
            // Killed after the service claimed, before the journal cleared.
            (
                LifecycleMode::AppOnly,
                LifecycleMode::Background,
                Phase::Claiming,
                Owners {
                    service_installed: true,
                    service_live: true,
                    ..Owners::default()
                },
                Recovery::Completed(LifecycleMode::Background),
            ),
            // Killed while the sidecar was still being stopped.
            (
                LifecycleMode::AppOnly,
                LifecycleMode::Background,
                Phase::Releasing,
                Owners {
                    sidecar: true,
                    ..Owners::default()
                },
                Recovery::Completed(LifecycleMode::Background),
            ),
            // Killed while the service was still being uninstalled.
            (
                LifecycleMode::Background,
                LifecycleMode::AppOnly,
                Phase::Releasing,
                Owners {
                    service_installed: true,
                    service_live: true,
                    ..Owners::default()
                },
                Recovery::Completed(LifecycleMode::AppOnly),
            ),
            // Killed after uninstall, before the sidecar claimed.
            (
                LifecycleMode::Background,
                LifecycleMode::AppOnly,
                Phase::Claiming,
                Owners::default(),
                Recovery::Completed(LifecycleMode::AppOnly),
            ),
        ] {
            let (_dir, store) = store();
            store.write_journal(&Handover { from, to, phase }).unwrap();
            let mut home = Home {
                owners,
                ..Home::default()
            };
            assert_eq!(recover(&store, &offered(), &mut home), Ok(expected));
            let live = u32::from(home.owners.sidecar) + u32::from(home.owners.service_live);
            assert_eq!(live, 1, "{from:?} → {to:?} at {phase:?}");
            assert_eq!(home.overlaps, 0);
            assert!(store.journal().unwrap().is_none());
        }
    }

    #[test]
    fn recovery_resumes_the_earlier_mode_when_the_target_refuses() {
        let (_dir, store) = store();
        store
            .write_journal(&Handover {
                from: LifecycleMode::AppOnly,
                to: LifecycleMode::Background,
                phase: Phase::Claiming,
            })
            .unwrap();
        let mut home = Home {
            refuse_service: true,
            ..Home::default()
        };
        assert_eq!(
            recover(&store, &offered(), &mut home),
            Ok(Recovery::Restored(LifecycleMode::AppOnly))
        );
        assert!(home.owners.sidecar && !home.owners.service_live);
        assert_eq!(store.mode(), LifecycleMode::AppOnly);
    }

    fn entry(
        id: &str,
        kind: &str,
        alive: bool,
        verified: Option<bool>,
    ) -> crate::RegistryInstanceEntry {
        serde_json::from_value(serde_json::json!({
            "id": id,
            "type": kind,
            "port": 1,
            "pid": 42,
            "pidAlive": alive,
            "identityVerified": verified,
        }))
        .unwrap()
    }

    #[test]
    fn registry_owners_count_a_service_live_only_when_its_identity_is_verified() {
        let service = "desktop-nightly-service";
        let sidecar = "desktop-sidecar-nightly";
        let owners = owners_from_registry(
            &[
                entry(sidecar, "sidecar", true, None),
                entry(service, "service", true, Some(false)),
            ],
            sidecar,
            service,
            false,
        );
        assert!(owners.sidecar && owners.service_installed && !owners.service_live);
        let owners = owners_from_registry(
            &[entry(service, "service", true, Some(true))],
            sidecar,
            service,
            false,
        );
        assert!(owners.service_live && !owners.sidecar);
        // Another id's service is not this app's background Station.
        let owners = owners_from_registry(
            &[
                entry("cli-service", "service", true, Some(true)),
                // Another app's (or channel's) sidecar is not this claim.
                entry("desktop-sidecar-stable", "sidecar", true, None),
            ],
            sidecar,
            service,
            false,
        );
        assert_eq!(owners, Owners::default());
        assert!(owners_from_registry(&[], sidecar, service, true).service_installed);
    }

    #[test]
    fn running_turns_come_from_the_servers_running_turn_shape_only() {
        assert_eq!(
            running_turns_from_body(r#"{"turns":[{"id":"a"},{"id":"b"}],"hiddenCount":3}"#),
            Some(5)
        );
        assert_eq!(
            running_turns_from_body(r#"{"turns":[],"hiddenCount":0}"#),
            Some(0)
        );
        for bad in [
            r#"{"turns":[]}"#,
            r#"{"count":2}"#,
            "not json",
            r#"{"turns":[],"hiddenCount":-1}"#,
        ] {
            assert_eq!(running_turns_from_body(bad), None, "{bad}");
        }
    }

    #[test]
    fn running_turns_are_read_from_a_real_listener_with_the_credential() {
        use std::io::{Read as _, Write as _};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0u8; 4096];
            let read = stream.read(&mut request).unwrap();
            let body = r#"{"turns":[{"id":"t"}],"hiddenCount":1}"#;
            write!(
                stream,
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
            String::from_utf8_lossy(&request[..read]).into_owned()
        });
        let target = crate::pinned_native_consumer::ConsumerTarget::plain(&format!(
            "http://127.0.0.1:{port}"
        ));
        assert_eq!(read_running_turns_at(&target, "bearer-x"), Some(2));
        let request = server.join().unwrap();
        assert!(request.starts_with("GET /api/system/core-update/running-turns "));
        assert!(request
            .to_ascii_lowercase()
            .contains("authorization: bearer bearer-x"));
    }

    #[test]
    fn a_deferred_sidecar_claim_keeps_the_journal_until_this_apps_sidecar_is_observed() {
        let (_dir, store) = store();
        store.save_mode(LifecycleMode::Background).unwrap();
        let mut home = Home {
            owners: Owners {
                service_installed: true,
                service_live: true,
                ..Owners::default()
            },
            defer_sidecar: true,
            ..Home::default()
        };
        assert_eq!(
            switch(&store, &offered(), LifecycleMode::AppOnly, &mut home),
            Ok(SwitchOutcome::Pending(LifecycleMode::AppOnly))
        );
        let pending = store.journal().unwrap().unwrap();
        assert_eq!(pending.phase, Phase::Claiming);
        assert_eq!(pending.to, LifecycleMode::AppOnly);
        // Not finalized while no sidecar of this app is live.
        assert_eq!(observe(&store, &mut home), Ok(None));
        assert!(store.journal().unwrap().is_some());
        // A new switch cannot start over a pending claim.
        home.calls.clear();
        assert!(switch(&store, &offered(), LifecycleMode::Background, &mut home).is_err());
        assert!(!home.calls.contains(&"install-service"));
        // The relaunched app's sidecar claims; observation finalizes.
        home.owners.sidecar = true;
        assert_eq!(observe(&store, &mut home), Ok(Some(LifecycleMode::AppOnly)));
        assert!(store.journal().unwrap().is_none());
        assert_eq!(store.mode(), LifecycleMode::AppOnly);
        assert_eq!(home.overlaps, 0);
    }

    #[test]
    fn recovery_never_finishes_background_once_a_gate_is_gone() {
        for gone in [
            availability(false, Ok(()), QUALIFIED),
            availability(
                true,
                Err(crate::os_service::MACOS_12_EXPLANATION),
                QUALIFIED,
            ),
            availability(true, Ok(()), TrustEvidence::default()),
        ] {
            let (_dir, store) = store();
            store
                .write_journal(&Handover {
                    from: LifecycleMode::AppOnly,
                    to: LifecycleMode::Background,
                    phase: Phase::Claiming,
                })
                .unwrap();
            // Even a service already registered is removed, not adopted.
            let mut home = Home {
                owners: Owners {
                    service_installed: true,
                    service_live: true,
                    ..Owners::default()
                },
                ..Home::default()
            };
            assert_eq!(
                recover(&store, &gone, &mut home),
                Ok(Recovery::Restored(LifecycleMode::AppOnly))
            );
            assert!(!home.calls.contains(&"install-service"));
            assert!(home.owners.sidecar && !home.owners.service_installed);
            assert_eq!(store.mode(), LifecycleMode::AppOnly);
        }
    }

    #[test]
    fn registration_rechecks_the_gates_when_the_switch_reaches_it() {
        let (_dir, store) = store();
        let mut home = Home {
            owners: Owners {
                sidecar: true,
                ..Owners::default()
            },
            ..Home::default()
        };
        // Offered when the switch began, gone by the time it claims: the
        // claim checks the availability it is given, which the production
        // ports re-read; here the refused claim restores the sidecar.
        let mut gated = offered();
        gated.background_offered = false;
        gated.reason = Some(TRUST_UNAVAILABLE);
        assert_eq!(
            claim(LifecycleMode::Background, &gated, &mut home),
            Err(TRUST_UNAVAILABLE)
        );
        assert!(!home.calls.contains(&"install-service"));
        let _ = store;
    }

    #[test]
    fn the_tray_shows_the_servers_count_and_keeps_stop_for_background_only() {
        let background = tray_summary(LifecycleMode::Background, true, Some(3));
        assert_eq!(background.status, "Station is running · 3 active agents");
        assert!(background.keep_after_window_closes && background.stop_station);
        let unknown = tray_summary(LifecycleMode::Background, true, None);
        assert_eq!(unknown.status, "Station is running");
        let stopped = tray_summary(LifecycleMode::Background, false, None);
        assert_eq!(stopped.status, "Station is stopped");
        assert!(stopped.start_station && !stopped.stop_station);
        let app_only = tray_summary(LifecycleMode::AppOnly, true, Some(1));
        assert!(!app_only.start_station);
        assert!(!app_only.keep_after_window_closes && !app_only.stop_station);
        assert!(quit_notice(LifecycleMode::AppOnly)
            .unwrap()
            .contains("stops when you quit"));
        assert_eq!(quit_notice(LifecycleMode::Background), None);
        assert_eq!(stop_confirmation(Some(0)), None);
        assert!(stop_confirmation(Some(2)).unwrap().contains("up to 2"));
        assert!(stop_confirmation(None).unwrap().contains("could not read"));
    }

    #[test]
    fn a_corrupt_journal_or_mode_fails_closed() {
        let (_dir, store) = store();
        fs::write(store.root.join(JOURNAL_FILE), b"{not json").unwrap();
        let mut home = Home::default();
        assert_eq!(recover(&store, &offered(), &mut home), Err(STORAGE));
        assert!(home.calls.is_empty());
        fs::write(store.root.join(MODE_FILE), b"forever").unwrap();
        assert_eq!(store.mode(), LifecycleMode::AppOnly);
    }
}

/// The hand-over at process level (#6022 acceptance): real disposable owner
/// processes claim a temporary home through the production `claimHostOwner`
/// (`src-server/__test-utils__/host-owner-child.ts`), owners are read through
/// the production registry bridge, and the production `switch` runs in a
/// separate process that is killed between release and claim. The next
/// launch's production `recover` must leave exactly one owner. No OS service
/// manager is involved; nothing is registered on the machine.
#[cfg(all(test, unix))]
mod process_handover_tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::process::{Child, Command, Stdio};

    const SIDECAR: &str = "desktop-sidecar-nightly";
    const SERVICE: &str = "desktop-nightly-service";
    const CHILD_ENV: &str = "STATION_HANDOVER_REGRESSION_CHILD";
    const CHILD_TEST: &str = "host_lifecycle::process_handover_tests::handover_crash_child";
    const CLAIMING: &str = "STATION-HANDOVER-CLAIMING";

    fn qualified() -> Availability {
        availability(
            true,
            Ok(()),
            TrustEvidence {
                cutover_verified: true,
                trust_qualified: true,
            },
        )
    }

    fn node(script: &str) -> Command {
        let mut command = Command::new("node");
        command
            .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap())
            .args(["--import", "tsx", script]);
        command
    }

    /// One disposable owner process holding a real registry claim.
    struct Owner(Child);

    impl Owner {
        fn claim(home: &Path, kind: &str, id: &str) -> Option<Self> {
            let mut child = node("src-server/__test-utils__/host-owner-child.ts")
                .arg(home)
                .arg(kind)
                .arg(id)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::inherit())
                .spawn()
                .expect("managed Node/tsx dependencies are required");
            let mut line = String::new();
            BufReader::new(child.stdout.take().unwrap())
                .read_line(&mut line)
                .unwrap();
            let answer: serde_json::Value = serde_json::from_str(&line).unwrap();
            if answer["won"].as_bool() == Some(true) {
                Some(Self(child))
            } else {
                let _ = child.wait();
                None
            }
        }

        fn release(mut self) {
            drop(self.0.stdin.take());
            let _ = self.0.wait();
        }
    }

    fn release_record(home: &Path, id: &str) {
        let status = node("src-server/__test-utils__/host-owner-child.ts")
            .arg(home)
            .arg("release")
            .arg(id)
            .status()
            .unwrap();
        assert!(status.success());
    }

    fn owners(home: &Path) -> Owners {
        let mut child = node("src-server/tools/instance-registry-bridge.ts")
            .arg("read")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(serde_json::json!({ "home": home }).to_string().as_bytes())
            .unwrap();
        let output = child.wait_with_output().unwrap();
        let answer: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(answer["ok"], true, "{answer}");
        let entries: Vec<crate::RegistryInstanceEntry> =
            serde_json::from_value(answer["instances"].clone()).unwrap();
        owners_from_registry(&entries, SIDECAR, SERVICE, false)
    }

    /// The production hand-over's side effects over real owner processes.
    struct ProcessHome {
        home: PathBuf,
        sidecar: Option<Owner>,
        service: Option<Owner>,
        /// In the crash child: stop at the claim so the parent can kill it.
        block_on_claim: bool,
    }

    impl ProcessHome {
        fn new(home: &Path) -> Self {
            Self {
                home: home.to_owned(),
                sidecar: None,
                service: None,
                block_on_claim: false,
            }
        }

        fn reach_claim(&self) {
            if self.block_on_claim {
                println!("{CLAIMING}");
                let _ = std::io::stdout().flush();
                std::thread::sleep(std::time::Duration::from_secs(120));
                panic!("the crash child was not killed");
            }
        }
    }

    impl Drop for ProcessHome {
        fn drop(&mut self) {
            for owner in [self.sidecar.take(), self.service.take()]
                .into_iter()
                .flatten()
            {
                owner.release();
            }
        }
    }

    impl HandoverPorts for ProcessHome {
        fn running_turns(&mut self) -> Result<u32, &'static str> {
            Ok(0)
        }
        fn confirm_interrupt(&mut self, _: u32) -> bool {
            true
        }
        fn owners(&mut self) -> Result<Owners, &'static str> {
            Ok(owners(&self.home))
        }
        fn stop_sidecar(&mut self) -> Result<(), &'static str> {
            match self.sidecar.take() {
                Some(owner) => owner.release(),
                None => release_record(&self.home, SIDECAR),
            }
            Ok(())
        }
        fn start_sidecar(&mut self) -> Result<Claim, &'static str> {
            self.reach_claim();
            self.sidecar = Some(Owner::claim(&self.home, "sidecar", SIDECAR).ok_or("host-owned")?);
            Ok(Claim::Held)
        }
        fn install_service(&mut self) -> Result<(), &'static str> {
            self.reach_claim();
            self.service = Some(Owner::claim(&self.home, "service", SERVICE).ok_or("host-owned")?);
            Ok(())
        }
        fn uninstall_service(&mut self) -> Result<(), &'static str> {
            match self.service.take() {
                Some(owner) => owner.release(),
                None => release_record(&self.home, SERVICE),
            }
            Ok(())
        }
    }

    fn live(owners: Owners) -> u32 {
        u32::from(owners.sidecar) + u32::from(owners.service_live)
    }

    /// Runs the production `switch` toward `target` from the opposite mode,
    /// with its outgoing owner live, in whichever process calls it.
    fn run_switch(dir: &Path, target: LifecycleMode, ports: &mut ProcessHome) -> SwitchOutcome {
        let store = LifecycleStore::new(dir.join("store"));
        store.set_preview(true).unwrap();
        match target {
            LifecycleMode::Background => {
                ports.sidecar = Some(Owner::claim(&ports.home, "sidecar", SIDECAR).unwrap());
            }
            LifecycleMode::AppOnly => {
                ports.service = Some(Owner::claim(&ports.home, "service", SERVICE).unwrap());
                store.save_mode(LifecycleMode::Background).unwrap();
            }
        }
        switch(&store, &qualified(), target, ports).unwrap()
    }

    /// The crash child: runs the production switch and stops at the claim.
    #[test]
    #[ignore = "runs only as the crash child of the process-level regression"]
    fn handover_crash_child() {
        let Ok(spec) = std::env::var(CHILD_ENV) else {
            return;
        };
        let (dir, target) = spec.rsplit_once('|').unwrap();
        let dir = PathBuf::from(dir);
        let target = if target == "background" {
            LifecycleMode::Background
        } else {
            LifecycleMode::AppOnly
        };
        let mut ports = ProcessHome::new(&dir.join("home"));
        ports.block_on_claim = true;
        run_switch(&dir, target, &mut ports);
    }

    fn home_dir() -> tempfile::TempDir {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        fs::create_dir(&home).unwrap();
        // The registry refuses a home others could change.
        fs::set_permissions(&home, fs::Permissions::from_mode(0o700)).unwrap();
        dir
    }

    #[test]
    fn baseline_switches_hand_the_home_between_real_owner_processes() {
        for target in [LifecycleMode::Background, LifecycleMode::AppOnly] {
            let dir = home_dir();
            let home = dir.path().join("home");
            let mut ports = ProcessHome::new(&home);
            assert_eq!(
                run_switch(dir.path(), target, &mut ports),
                SwitchOutcome::Switched(target)
            );
            let now = owners(&home);
            assert_eq!(live(now), 1, "{target:?}");
            assert_eq!(now.service_live, target == LifecycleMode::Background);
        }
    }

    #[test]
    fn a_switch_killed_between_release_and_claim_recovers_to_exactly_one_owner() {
        for (target, name) in [
            (LifecycleMode::Background, "background"),
            (LifecycleMode::AppOnly, "app-only"),
        ] {
            let dir = home_dir();
            let home = dir.path().join("home");
            let mut child = Command::new(std::env::current_exe().unwrap())
                .args([
                    CHILD_TEST,
                    "--exact",
                    "--ignored",
                    "--nocapture",
                    "--test-threads=1",
                ])
                .env(CHILD_ENV, format!("{}|{name}", dir.path().display()))
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .unwrap();
            let reader = BufReader::new(child.stdout.take().unwrap());
            let reached = reader
                .lines()
                .map_while(Result::ok)
                .any(|line| line.contains(CLAIMING));
            assert!(reached, "the crash child never reached the claim ({name})");
            // Injected fault: the process running the production switch dies
            // after releasing the outgoing owner and before the claim.
            child.kill().unwrap();
            child.wait().unwrap();

            let store = LifecycleStore::new(dir.path().join("store"));
            let pending = store
                .journal()
                .unwrap()
                .expect("journal left by the killed switch");
            assert_eq!((pending.to, pending.phase), (target, Phase::Claiming));
            assert_eq!(live(owners(&home)), 0, "no owner between release and claim");

            // Restored: the next launch's production recovery.
            let mut ports = ProcessHome::new(&home);
            assert_eq!(
                recover(&store, &qualified(), &mut ports),
                Ok(Recovery::Completed(target))
            );
            let now = owners(&home);
            assert_eq!(live(now), 1, "{name}");
            assert_eq!(now.service_live, target == LifecycleMode::Background);
            assert!(store.journal().unwrap().is_none());
            assert_eq!(store.mode(), target);
        }
    }

    #[test]
    fn a_killed_outgoing_owner_never_blocks_recovery_or_counts_as_live() {
        let dir = home_dir();
        let home = dir.path().join("home");
        let store = LifecycleStore::new(dir.path().join("store"));
        store.set_preview(true).unwrap();
        // The sidecar dies by SIGKILL and leaves its record with a dead PID.
        let Owner(mut sidecar) = Owner::claim(&home, "sidecar", SIDECAR).unwrap();
        sidecar.kill().unwrap();
        sidecar.wait().unwrap();
        store
            .write_journal(&Handover {
                from: LifecycleMode::AppOnly,
                to: LifecycleMode::Background,
                phase: Phase::Releasing,
            })
            .unwrap();
        assert_eq!(live(owners(&home)), 0);
        let mut ports = ProcessHome::new(&home);
        assert_eq!(
            recover(&store, &qualified(), &mut ports),
            Ok(Recovery::Completed(LifecycleMode::Background))
        );
        let now = owners(&home);
        assert!(now.service_live && !now.sidecar);
    }
}
