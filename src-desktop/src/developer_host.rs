//! Developer host selection (#6025, decision L8). A developer can run a host
//! on another channel than the app, a specific signed host version, or a host
//! built from a local checkout. None of it applies until a developer turns the
//! native gate on, and every change needs a native confirmation.
//!
//! The renderer only asks: it never supplies a path, URL or executable. A
//! local checkout comes from a native folder picker. A selection that cannot
//! start is never replaced by another host. The developer chooses a reset.
use super::managed_host::{self, InstalledHost};
use serde::Serialize;
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, &'static str>;

const FILE: &str = "developer-host.json";
const MAX_FILE: u64 = 4096;
const MAX_RECEIPT: u64 = 256 * 1024;
const STORAGE: &str = "Station could not save the developer host selection.";
const UNREADABLE: &str = "Station could not read the developer host selection. Remove developer-host.json from the app's managed-host data folder, then reopen Station.";
const GATED: &str = "Turn on developer host controls first.";
const INVALID_VERSION: &str =
    "Enter a signed release version for that channel, for example 0.13.0 or 0.13.0-nightly.5.";
const CHECKOUT: &str = "That folder has no local host build. Build one with npm run build:portable-server -- --keep-stage --allow-unverified-source, then choose the checkout again.";
const UNSAFE_CHECKOUT: &str = "Other accounts can change files in that local host build, so Station will not run it. Keep the checkout in a folder only you can write to, such as one in your user folder, and rebuild it there.";
/// Windows: the check could not confirm the build is safe. Its cause may be
/// another account's write access, a link or junction on the path, or a
/// check that did not complete, so the message names all three and repeats
/// no path or system output.
const UNVERIFIED_CHECKOUT: &str = "Station could not confirm that only you can change that local host build, so it will not run it. Keep the checkout in a folder only you can write to, with no links or junctions on its path, such as one in your user folder, then try again.";
const BUSY: &str = "A developer host change is already in progress.";
const BACKGROUND: &str =
    "A developer host runs only while the app is open. Choose Only while the app is open first.";
const EXCLUDED: &str = "Background mode is unavailable while a pinned or local developer host is selected. Reset the developer host first.";
/// The only text the in-app indicator receives. It names no path or version.
pub(super) const UNVERIFIED_LABEL: &str = "Local checkout (unverified)";
const UNSUPPORTED: &str = "That developer host action is unavailable.";
const TRIAL: &str = "A Station host update is still pending or was interrupted. Restart Station with the current host so it can finish or restore the update, then change the developer host.";
const RECOVERY: &str = "Station could not finish an interrupted local update before starting the selected host. Keep the backup and check the Station home before retrying.";
/// The newest protocols this app speaks. A test checks both against their
/// TypeScript owners so the diagnostics cannot drift.
pub(super) const APP_LAUNCHER_PROTOCOL: u64 = 1;
pub(super) const APP_CLIENT_PROTOCOL: u64 = 4;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "source", rename_all = "kebab-case")]
pub(super) enum Selection {
    Channel {
        channel: &'static str,
    },
    #[serde(rename_all = "camelCase")]
    PinnedVersion {
        channel: &'static str,
        version: String,
    },
    LocalCheckout {
        checkout: PathBuf,
    },
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub(super) struct Saved {
    enabled: bool,
    selection: Option<Selection>,
}

fn channel(value: &serde_json::Value) -> Result<&'static str> {
    match value.as_str() {
        Some("stable") => Ok("stable"),
        Some("nightly") => Ok("nightly"),
        _ => Err(UNREADABLE),
    }
}

fn numeric(part: &str) -> bool {
    !part.is_empty()
        && part.len() <= 9
        && part.bytes().all(|b| b.is_ascii_digit())
        && (part == "0" || !part.starts_with('0'))
}

/// The installer's per-channel version rule, checked natively first so a
/// malformed request never reaches the network.
pub(super) fn valid_version(channel: &str, version: &str) -> bool {
    let (core, ring) = match version.split_once('-') {
        Some((core, ring)) => (core, Some(ring)),
        None => (version, None),
    };
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 || !parts.iter().all(|p| numeric(p)) {
        return false;
    }
    match (channel, ring) {
        ("stable", None) => true,
        ("nightly", Some(ring)) => ring
            .strip_prefix("nightly.")
            .is_some_and(|n| numeric(n) && n != "0"),
        _ => false,
    }
}

fn parse(bytes: &[u8]) -> Result<Saved> {
    let value: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| UNREADABLE)?;
    let object = value.as_object().ok_or(UNREADABLE)?;
    if object.keys().any(|k| k != "enabled" && k != "selection") {
        return Err(UNREADABLE);
    }
    let enabled = object
        .get("enabled")
        .and_then(|v| v.as_bool())
        .ok_or(UNREADABLE)?;
    let selection = match object.get("selection") {
        None | Some(serde_json::Value::Null) => None,
        Some(value) => {
            let fields = value.as_object().ok_or(UNREADABLE)?;
            let exact = |names: &[&str]| {
                fields.len() == names.len() && names.iter().all(|n| fields.contains_key(*n))
            };
            match fields.get("source").and_then(|s| s.as_str()) {
                Some("channel") if exact(&["source", "channel"]) => Some(Selection::Channel {
                    channel: channel(&fields["channel"])?,
                }),
                Some("pinned-version") if exact(&["source", "channel", "version"]) => {
                    let channel = channel(&fields["channel"])?;
                    let version = fields["version"].as_str().ok_or(UNREADABLE)?;
                    if !valid_version(channel, version) {
                        return Err(UNREADABLE);
                    }
                    Some(Selection::PinnedVersion {
                        channel,
                        version: version.to_owned(),
                    })
                }
                Some("local-checkout") if exact(&["source", "checkout"]) => {
                    let checkout = PathBuf::from(fields["checkout"].as_str().ok_or(UNREADABLE)?);
                    if !checkout.is_absolute() {
                        return Err(UNREADABLE);
                    }
                    Some(Selection::LocalCheckout { checkout })
                }
                _ => return Err(UNREADABLE),
            }
        }
    };
    Ok(Saved { enabled, selection })
}

/// The saved state under `managed-host`. Absent is the normal path. A
/// present record decides whether unverified code runs, so the folder and
/// the record must be this user's alone: no links, no access for other
/// users (Windows ACLs included), checked through the shared owner-only
/// reader on the opened file.
pub(super) fn read(base: &Path) -> Result<Option<Saved>> {
    let path = base.join(FILE);
    match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Ok(meta) if meta.is_file() && meta.len() <= MAX_FILE => {}
        _ => return Err(UNREADABLE),
    }
    super::validate_station_profile_store_root(base).map_err(|_| UNREADABLE)?;
    let raw = super::service_state::read_owner_only_file(&path, "developer host selection")
        .map_err(|_| UNREADABLE)?;
    if raw.len() as u64 > MAX_FILE {
        return Err(UNREADABLE);
    }
    parse(raw.as_bytes()).map(Some)
}

fn write(base: &Path, saved: &Saved) -> Result<()> {
    if base.try_exists().map_err(|_| STORAGE)? {
        super::validate_station_profile_store_root(base).map_err(|_| STORAGE)?;
    } else {
        super::ensure_station_profile_store_root(base).map_err(|_| STORAGE)?;
    }
    let bytes = serde_json::to_vec(saved).map_err(|_| STORAGE)?;
    let temp = base.join(format!(".developer-host-{}", uuid::Uuid::new_v4()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&temp).map_err(|_| STORAGE)?;
    let result = file.write_all(&bytes).and_then(|_| file.sync_all());
    drop(file);
    // Windows: the record carries a current-user-only ACL before it is
    // published. A no-op elsewhere, where the 0600 mode applies.
    let protected = result.is_ok()
        && super::windows_path_trust::ensure(&[(
            super::windows_path_trust::TrustKind::File,
            temp.as_path(),
        )])
        .is_ok();
    if !protected || fs::rename(&temp, base.join(FILE)).is_err() {
        let _ = fs::remove_file(temp);
        return Err(STORAGE);
    }
    Ok(())
}

fn clear(base: &Path) -> Result<()> {
    match fs::remove_file(base.join(FILE)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(STORAGE),
        _ => Ok(()),
    }
}

/// What this launch runs. Only an enabled gate can change the default.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Plan {
    Default,
    Channel(&'static str),
    Explicit(Selection),
}

pub(super) fn plan(saved: Option<&Saved>) -> Plan {
    match saved {
        Some(Saved {
            enabled: true,
            selection: Some(selection),
        }) => match selection {
            Selection::Channel { channel } => Plan::Channel(channel),
            other => Plan::Explicit(other.clone()),
        },
        _ => Plan::Default,
    }
}

/// A channel the app's own feed does not serve still obeys the installed
/// update policy, for example a policy that excludes Nightly.
pub(super) fn host_downloads_allowed(app_online: bool, host_channel: &str) -> bool {
    use super::managed_update_policy as policy;
    app_online
        && matches!(
            policy::route(
                &policy::load_installed(std::env::var(policy::TEST_FILE_ENV).ok().as_deref()),
                host_channel,
                &[],
            ),
            policy::UpdateRoute::Default
        )
}

fn target() -> Result<String> {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        "linux" => "linux",
        _ => return Err(CHECKOUT),
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return Err(CHECKOUT),
    };
    Ok(format!("{os}-{arch}"))
}

fn regular(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|meta| meta.is_file())
}

fn private_file(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|meta| meta.is_file() && private(&meta))
}

/// Owned by this user and not writable by anyone else. Another user who can
/// replace the stage could choose the code Station runs.
#[cfg(unix)]
fn private(meta: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    super::profile_lock_owned_by_current_user(meta.uid()) && meta.mode() & 0o022 == 0
}

#[cfg(not(unix))]
fn private(_: &fs::Metadata) -> bool {
    true
}

/// Every directory from the checkout down to the stage must be private too.
fn private_dirs(checkout: &Path, layout: &Path) -> bool {
    layout
        .ancestors()
        .take_while(|dir| dir.starts_with(checkout))
        .all(|dir| {
            dir.symlink_metadata()
                .is_ok_and(|meta| meta.is_dir() && private(&meta))
        })
}

/// The kept portable stage of a local checkout, the same layout a verified
/// host has. It is unverified: nothing here checks a signature.
pub(super) fn local_layout(checkout: &Path) -> Result<PathBuf> {
    if !checkout.is_absolute() {
        return Err(CHECKOUT);
    }
    let checkout = dunce::canonicalize(checkout).map_err(|_| CHECKOUT)?;
    let package = checkout.join("package.json");
    if !regular(&package) {
        return Err(CHECKOUT);
    }
    if !private_file(&package) {
        return Err(UNSAFE_CHECKOUT);
    }
    let layout = checkout
        .join("dist-portable-server")
        .join(format!("stage-{}", target()?))
        .join("station");
    let node = if cfg!(windows) {
        "runtime/node.exe"
    } else {
        "runtime/bin/node"
    };
    let files = STAGE_FILES.map(|file| stage_path(&layout, if file == NODE { node } else { file }));
    // A missing build and an unsafe one are different problems with
    // different fixes: report which.
    if !files.iter().all(|path| regular(path)) {
        return Err(CHECKOUT);
    }
    if !files.iter().all(|path| {
        private_file(path)
            && path
                .parent()
                .is_some_and(|dir| private_dirs(&checkout, dir))
    }) {
        return Err(UNSAFE_CHECKOUT);
    }
    // Windows has no mode bits: every directory from the checkout down and
    // every file the host starts from must be owned by this user, SYSTEM or
    // Administrators, writable by no one else, and free of reparse points.
    // One verification process covers them all. A no-op elsewhere. A folder
    // that inherits write access for Authenticated Users or Users, as new
    // folders at a drive root do, is refused: another account could replace
    // the code Station runs.
    let targets = stage_trust_targets(&checkout, &layout, node);
    let borrowed: Vec<_> = targets
        .iter()
        .map(|(kind, path)| (*kind, path.as_path()))
        .collect();
    super::windows_path_trust::verify_execution_paths(&borrowed)
        .map_err(|_| UNVERIFIED_CHECKOUT)?;
    dunce::canonicalize(layout).map_err(|_| CHECKOUT)
}

/// Joins a `/`-separated stage path one component at a time, so Windows
/// receives native separators only.
fn stage_path(layout: &Path, relative: &str) -> PathBuf {
    relative
        .split('/')
        .fold(layout.to_owned(), |path, part| path.join(part))
}

const NODE: &str = "<node>";
const STAGE_FILES: [&str; 4] = [
    NODE,
    "dist-server/command-station.js",
    "dist-server/instance-registry-bridge.js",
    ".station-release.json",
];

/// Every path the Windows execution check must cover: each directory from
/// the checkout to each file's folder, then the files.
fn stage_trust_targets(
    checkout: &Path,
    layout: &Path,
    node: &str,
) -> Vec<(super::windows_path_trust::TrustKind, PathBuf)> {
    use super::windows_path_trust::TrustKind;
    let mut dirs: Vec<PathBuf> = Vec::new();
    let mut files = Vec::new();
    for file in STAGE_FILES.map(|file| if file == NODE { node } else { file }) {
        let path = stage_path(layout, file);
        for dir in path
            .ancestors()
            .skip(1)
            .take_while(|dir| dir.starts_with(checkout))
        {
            if !dirs.iter().any(|known| known == dir) {
                dirs.push(dir.to_owned());
            }
        }
        files.push((TrustKind::File, path));
    }
    dirs.sort();
    dirs.into_iter()
        .map(|dir| (TrustKind::Directory, dir))
        .chain(files)
        .collect()
}

pub(super) fn pinned_root(base: &Path, channel: &str, version: &str) -> PathBuf {
    base.join(format!("pinned-{channel}-{version}"))
}

fn acquire_pinned(host: &InstalledHost, version: &str, online: bool) -> Result<PathBuf> {
    let mode = if online { "install" } else { "offline" };
    if host.invoke(online, &["pin".as_ref(), version.as_ref(), mode.as_ref()])? != b"verified" {
        return Err("Station could not verify the selected host version.");
    }
    managed_host::verified_host_path(&host.root)
}

fn exists(path: &Path) -> Result<bool> {
    match path.symlink_metadata() {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(STORAGE),
    }
}

/// Every managed root other than `launch` whose update trial is pending or
/// was interrupted. All roots share one Station home, so a trial in any of
/// them must be finished or restored before another host may run.
pub(super) fn pending_trials(
    base: &Path,
    launch: Option<&Path>,
) -> Result<Vec<(PathBuf, &'static str)>> {
    let mut pending = Vec::new();
    if !exists(base)? {
        return Ok(pending);
    }
    for entry in fs::read_dir(base).map_err(|_| STORAGE)? {
        let entry = entry.map_err(|_| STORAGE)?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let channel = match name.as_ref() {
            "stable" => "stable",
            "nightly" => "nightly",
            other if other.starts_with("pinned-stable-") => "stable",
            other if other.starts_with("pinned-nightly-") => "nightly",
            _ => continue,
        };
        let root = entry.path();
        if Some(root.as_path()) != launch && exists(&root.join("trial.json"))? {
            pending.push((root, channel));
        }
    }
    pending.sort();
    Ok(pending)
}

/// Startup after a crash: finish or restore each other root's trial under its
/// own install lock before the selected host can touch the home. A failure
/// stops startup. It never continues with the selection.
pub(super) fn recover_pending(base: &Path, launch: Option<&Path>, home: &Path) -> Result<()> {
    for (root, channel) in pending_trials(base, launch)? {
        InstalledHost::open(&root, channel)
            .and_then(|host| host.resume(home))
            .map_err(|_| RECOVERY)?;
    }
    Ok(())
}

/// The managed root a plan launches, if any. A local checkout has none.
pub(super) fn launch_root(
    base: &Path,
    channel: &str,
    explicit: Option<&Selection>,
) -> Option<PathBuf> {
    match explicit {
        None | Some(Selection::Channel { .. }) => Some(base.join(channel)),
        Some(Selection::PinnedVersion { channel, version }) => {
            Some(pinned_root(base, channel, version))
        }
        Some(Selection::LocalCheckout { .. }) => None,
    }
}

/// Whether this device chose background mode for either channel's host.
fn background_chosen(base: &Path) -> bool {
    ["stable", "nightly"].iter().any(|channel| {
        super::host_lifecycle::LifecycleStore::new(base.join(channel)).intends_background()
    })
}

/// For the lifecycle guard (#6021/#6022): why background mode must not be
/// offered or installed now. The service launcher runs the verified host of
/// the app's own channel, so any developer selection could put a service
/// beside different code. `root` is the lifecycle root,
/// `managed-host/<channel>`. Without the app's channel this is
/// conservative: every enabled selection, including a channel override,
/// refuses, and so does an unreadable record.
pub(crate) fn background_exclusion(root: &Path) -> Option<&'static str> {
    exclusion(root, None, None)
}

/// [`background_exclusion`] with the app's channel and what is running now,
/// which may differ from the saved selection until a restart. A channel
/// override for the app's own channel is the normal host and is allowed.
pub(crate) fn background_exclusion_for_app<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    root: &Path,
) -> Option<&'static str> {
    use tauri::Manager;
    let active = app.try_state::<Active>();
    exclusion(
        root,
        active.as_ref().map(|active| active.app_channel),
        active.as_ref().and_then(|active| active.running.as_ref()),
    )
}

fn exclusion(
    root: &Path,
    app_channel: Option<&str>,
    running: Option<&Running>,
) -> Option<&'static str> {
    let ours = |channel: &str| app_channel == Some(channel);
    if let Some(running) = running {
        let normal = running.source == Source::VerifiedPointer
            && running.channel.as_deref().is_some_and(ours);
        if !normal {
            return Some(EXCLUDED);
        }
    }
    let Some(base) = root.parent() else {
        return Some(EXCLUDED);
    };
    match read(base).map(|saved| plan(saved.as_ref())) {
        Ok(Plan::Default) => None,
        Ok(Plan::Channel(channel)) if ours(channel) => None,
        Ok(Plan::Channel(_) | Plan::Explicit(_)) | Err(_) => Some(EXCLUDED),
    }
}

/// The in-app indicator: a fixed label while a local checkout host is
/// running, whatever the Developer tools setting. Never a path, version,
/// control or diagnostic.
pub(super) fn unverified_indicator<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Option<&'static str> {
    use tauri::Manager;
    indicator_for(app.try_state::<Active>()?.running.as_ref())
}

fn indicator_for(running: Option<&Running>) -> Option<&'static str> {
    (running?.source == Source::LocalCheckout).then_some(UNVERIFIED_LABEL)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Source {
    VerifiedPointer,
    PinnedVersion,
    LocalCheckout,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub(super) struct Range {
    min: u64,
    max: u64,
}

/// What is running and why, read at startup.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Running {
    source: Source,
    channel: Option<String>,
    version: Option<String>,
    verified: bool,
    launcher_protocol: Option<Range>,
    min_client_protocol: Option<u64>,
}

fn bounded_json(path: &Path, limit: u64) -> Option<serde_json::Value> {
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > limit {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(path)
        .ok()?
        .take(limit)
        .read_to_end(&mut bytes)
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Display only: the installer verified this receipt before the host ran.
fn verified_running(root: &Path, source: Source) -> Running {
    let receipt = bounded_json(&root.join("active").join("receipt.json"), MAX_RECEIPT);
    let host = receipt.as_ref().map(|r| &r["host"]["payload"]);
    let text = |key: &str| host.and_then(|h| h[key].as_str()).map(str::to_owned);
    let launcher_protocol = host.and_then(|h| {
        Some(Range {
            min: h["launcherProtocol"]["min"].as_u64()?,
            max: h["launcherProtocol"]["max"].as_u64()?,
        })
    });
    Running {
        source,
        channel: text("channel"),
        version: text("version"),
        verified: true,
        launcher_protocol,
        min_client_protocol: receipt
            .as_ref()
            .and_then(|r| r["client"]["payload"]["minClientProtocol"].as_u64()),
    }
}

fn local_running(layout: &Path) -> Running {
    let release = bounded_json(&layout.join(".station-release.json"), MAX_FILE);
    let text = |key: &str| {
        release
            .as_ref()
            .and_then(|r| r[key].as_str())
            .map(str::to_owned)
    };
    Running {
        source: Source::LocalCheckout,
        channel: text("releaseChannel"),
        version: text("version").or_else(|| text("ref")),
        verified: false,
        launcher_protocol: None,
        min_client_protocol: None,
    }
}

/// The host a selection runs: what "Restart to apply" compares. No
/// selection is the app's own channel, as a channel selection for that
/// channel is.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Target {
    Channel(String),
    Pinned { channel: String, version: String },
    Local(PathBuf),
}

fn target_of(app_channel: &str, selection: Option<&Selection>) -> Target {
    match selection {
        None => Target::Channel(app_channel.to_owned()),
        Some(Selection::Channel { channel }) => Target::Channel((*channel).to_owned()),
        Some(Selection::PinnedVersion { channel, version }) => Target::Pinned {
            channel: (*channel).to_owned(),
            version: version.clone(),
        },
        Some(Selection::LocalCheckout { checkout }) => Target::Local(checkout.clone()),
    }
}

/// Managed for every managed-host launch, so diagnostics and labels read one
/// startup fact. A pinned host keeps its install lock here, never in
/// `InstalledHost` state, so the update supervisor cannot stage over it.
pub(super) struct Active {
    base: PathBuf,
    app_channel: &'static str,
    /// What this launch applied, recorded at startup: never re-read from a
    /// later saved choice.
    applied: Target,
    running: Option<Running>,
    _pinned: Option<InstalledHost>,
    operation: std::sync::Mutex<()>,
}

impl Active {
    /// The app's own channel and no running host until a launch says
    /// otherwise. Reads nothing.
    pub(super) fn new(base: PathBuf, app_channel: &'static str) -> Self {
        Self {
            applied: Target::Channel(app_channel.to_owned()),
            base,
            app_channel,
            running: None,
            _pinned: None,
            operation: std::sync::Mutex::new(()),
        }
    }

    /// A launch with no host yet (local setup not done) for the channel
    /// startup already chose, which a saved channel override may make
    /// another than the app's. Reads nothing.
    pub(super) fn without_host(mut self, channel: &'static str) -> Self {
        self.applied = Target::Channel(channel.to_owned());
        self
    }

    /// The explicit selection this launch prepared.
    fn applying(mut self, selection: &Selection) -> Self {
        self.applied = target_of(self.app_channel, Some(selection));
        self
    }

    /// The verified host this launch runs, from its own root.
    pub(super) fn verified(mut self, root: &Path) -> Self {
        if let Some(channel) = root.file_name().and_then(|name| name.to_str()) {
            self.applied = Target::Channel(channel.to_owned());
        }
        self.running = Some(verified_running(root, Source::VerifiedPointer));
        self
    }
}

/// Prepare an explicit selection off the main thread. Failure never falls
/// back to the channel host.
pub(super) fn prepare(
    base: &Path,
    app_channel: &'static str,
    selection: &Selection,
) -> Result<(PathBuf, Active)> {
    // A service may own this home with the channel host. Never start other
    // code beside it.
    if background_chosen(base) {
        return Err(BACKGROUND);
    }
    // The selection this launch runs, whatever the record says later.
    let mut active = Active::new(base.to_owned(), app_channel).applying(selection);
    match selection {
        Selection::PinnedVersion { channel, version } => {
            let root = pinned_root(base, channel, version);
            let host = InstalledHost::open(&root, channel)?;
            // Startup never downloads. The developer action installed it.
            let path = acquire_pinned(&host, version, false).map_err(|_| {
                "The selected host version is not installed or failed verification."
            })?;
            active.running = Some(verified_running(&root, Source::PinnedVersion));
            active._pinned = Some(host);
            Ok((path, active))
        }
        Selection::LocalCheckout { checkout } => {
            let layout = local_layout(checkout)?;
            active.running = Some(local_running(&layout));
            Ok((layout, active))
        }
        Selection::Channel { .. } => Err(UNREADABLE),
    }
}

/// Ask whether to reset an explicit selection that cannot start. Runs off the
/// main thread. `None` means the selection was reset and the app is
/// restarting. Otherwise startup must refuse with the returned reason.
pub(super) fn offer_reset(
    app: &tauri::AppHandle,
    base: &Path,
    reason: &'static str,
) -> Option<&'static str> {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    let reset = app
        .dialog()
        .message(format!(
            "{reason}\n\nStation will not start another host in its place. Use the verified host for this app's channel instead?"
        ))
        .title("The selected developer host can't start")
        .buttons(MessageDialogButtons::OkCancelCustom(
            "Use the verified host".into(),
            "Quit".into(),
        ))
        .blocking_show();
    if !reset {
        return Some(reason);
    }
    // A failed reset must not look like a restart: report it instead.
    reset_selection(base).err().or_else(|| {
        app.request_restart();
        None
    })
}

fn reset_selection(base: &Path) -> Result<()> {
    match read(base) {
        Ok(Some(saved)) => write(
            base,
            &Saved {
                enabled: saved.enabled,
                selection: None,
            },
        ),
        Ok(None) => Ok(()),
        Err(_) => clear(base),
    }
}

/// The home refused an older host. ADR 0020 keeps that guard: the developer
/// restores a backup or starts fresh, never bypasses it.
pub(super) fn schema_refusal<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<&'static str> {
    use tauri::Manager;
    let active = app.try_state::<Active>()?;
    let running = active.running.as_ref()?;
    let changed = running.source != Source::VerifiedPointer
        || running.channel.as_deref() != Some(active.app_channel);
    changed.then_some(
        "This Station home was written by a newer host than the one selected. Station never downgrades a home. Restore a backup taken at or before this host's version, start fresh in a new Station home, or reset the developer host selection.",
    )
}

/// A label for the tray whenever a developer selection is running. An
/// unverified local checkout always says so.
pub(super) fn tray_label<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Option<String> {
    use tauri::Manager;
    let active = app.try_state::<Active>()?;
    label(active.app_channel, active.running.as_ref()?)
}

fn label(app_channel: &str, running: &Running) -> Option<String> {
    let version = running.version.as_deref().unwrap_or("unknown version");
    match running.source {
        Source::LocalCheckout => Some(format!(
            "Developer host · Local checkout {version} (unverified)"
        )),
        Source::PinnedVersion => Some(format!("Developer host · Pinned {version}")),
        Source::VerifiedPointer if running.channel.as_deref() != Some(app_channel) => {
            Some(format!(
                "Developer host · {} channel {version}",
                running.channel.as_deref().unwrap_or("other")
            ))
        }
        Source::VerifiedPointer => None,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct View {
    enabled: bool,
    selection: Option<Selection>,
    running: Option<Running>,
    label: Option<String>,
    app_channel: &'static str,
    supervisor: &'static str,
    app_launcher_protocol: u64,
    app_client_protocol: u64,
    restart_required: bool,
}

fn supervisor<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> &'static str {
    use tauri::Manager;
    let Some(state) = app.try_state::<super::DesktopServerState>() else {
        return "none";
    };
    let owner = state
        .owner
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    match owner {
        super::DesktopOwner::Sidecar => "app",
        super::DesktopOwner::Service { .. } => "service",
        _ => "none",
    }
}

/// Whether the saved choice names another host than this launch runs:
/// another checkout, version or channel, including a reset to the app's
/// channel from another one.
fn restart_required(active: &Active, selection: Option<&Selection>) -> bool {
    target_of(active.app_channel, selection) != active.applied
}

fn view<R: tauri::Runtime>(app: &tauri::AppHandle<R>, active: &Active, saved: Saved) -> View {
    let selection = saved.enabled.then_some(saved.selection).flatten();
    View {
        enabled: saved.enabled,
        restart_required: restart_required(active, selection.as_ref()),
        selection,
        label: active
            .running
            .as_ref()
            .and_then(|running| label(active.app_channel, running)),
        running: active.running.clone(),
        app_channel: active.app_channel,
        supervisor: supervisor(app),
        app_launcher_protocol: APP_LAUNCHER_PROTOCOL,
        app_client_protocol: APP_CLIENT_PROTOCOL,
    }
}

fn confirm(app: &tauri::AppHandle, title: &str, message: &str, ok: &str) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    app.dialog()
        .message(message)
        .title(title)
        .buttons(MessageDialogButtons::OkCancelCustom(
            ok.into(),
            "Cancel".into(),
        ))
        .blocking_show()
}

/// One developer action. `status` never changes anything. Every change
/// needs the native gate (except turning it on) and a native confirmation.
pub(super) fn act(
    app: &tauri::AppHandle,
    action: &str,
    channel_arg: Option<&str>,
    version_arg: Option<&str>,
) -> Result<Option<View>> {
    use tauri::Manager;
    let Some(active) = app.try_state::<Active>() else {
        return Ok(None);
    };
    let _busy = active.operation.try_lock().map_err(|_| BUSY)?;
    let base = active.base.clone();
    let saved = read(&base)?.unwrap_or_default();
    let changed = |selection: Option<Selection>| -> Result<()> {
        write(
            &base,
            &Saved {
                enabled: true,
                selection,
            },
        )
    };
    let blocked = match action {
        "channel" | "version" | "local-checkout" => {
            super::host_lifecycle::app::blocks_developer_selection(app)
                .or_else(|| background_chosen(&base).then_some(BACKGROUND))
        }
        _ => None,
    };
    match action {
        "status" => {}
        "enable" if !saved.enabled => {
            if confirm(app, "Turn on developer host controls?", "Developer host controls can run a host from another channel, a specific version, or a local checkout. Choices apply only after a restart.", "Turn on") {
                changed(None)?;
            }
        }
        "enable" => {}
        "disable" if !pending_trials(&base, None)?.is_empty() => return Err(TRIAL),
        "disable" => {
            if confirm(app, "Turn off developer host controls?", "Station forgets the developer host choice and uses the verified host for this app's channel after a restart.", "Turn off") {
                clear(&base)?;
            }
        }
        // Also applies a turn-off. It changes no selection.
        "restart" => {
            if confirm(app, "Restart Station?", "Station restarts now to use the selected host. Running agent turns stop.", "Restart") {
                app.request_restart();
            }
        }
        _ if !saved.enabled => return Err(GATED),
        // A host change during a live or interrupted trial could start
        // another host on a half-updated home.
        "channel" | "version" | "local-checkout" | "reset"
            if !pending_trials(&base, None)?.is_empty() =>
        {
            return Err(TRIAL)
        }
        // Background chosen or a hand-over pending (the lifecycle lane's
        // guard), or this device's saved mode for either channel, which also
        // holds while no lifecycle state is managed. Reset and turning the
        // gate off stay available: they lead back to the verified host.
        _ if blocked.is_some() => return Err(blocked.unwrap_or(BACKGROUND)),
        "channel" => {
            let channel = match channel_arg {
                Some("stable") => "stable",
                Some("nightly") => "nightly",
                _ => return Err(UNSUPPORTED),
            };
            let message = format!("Station uses the verified {channel} host after a restart. If it isn't installed yet, Station downloads and verifies it now.");
            if confirm(app, &format!("Use the {channel} host?"), &message, "Use host") {
                let running = active.running.as_ref().and_then(|r| r.channel.as_deref());
                let ours = running == Some(channel)
                    && active
                        .running
                        .as_ref()
                        .is_some_and(|r| r.source == Source::VerifiedPointer);
                if !ours {
                    // An installed host verifies offline. A download obeys
                    // the policy for the host's channel, not the app's.
                    managed_host::acquire(
                        &base.join(channel),
                        channel,
                        host_downloads_allowed(true, channel),
                    )?;
                }
                changed(Some(Selection::Channel { channel }))?;
            }
        }
        "version" => {
            let channel = match channel_arg {
                Some("stable") => "stable",
                Some("nightly") => "nightly",
                _ => return Err(INVALID_VERSION),
            };
            let version = version_arg.filter(|v| valid_version(channel, v)).ok_or(INVALID_VERSION)?;
            let message = format!("Station downloads the signed {channel} host {version}, verifies it and runs it after a restart. It never updates. If this Station home was written by a newer host, Station refuses to start it.");
            if confirm(app, &format!("Use host {version}?"), &message, "Download") {
                if !host_downloads_allowed(true, channel) {
                    return Err("This computer’s update policy does not allow that host download.");
                }
                let root = pinned_root(&base, channel, version);
                acquire_pinned(&InstalledHost::open(&root, channel)?, version, true)?;
                changed(Some(Selection::PinnedVersion {
                    channel,
                    version: version.to_owned(),
                }))?;
            }
        }
        "local-checkout" => {
            use tauri_plugin_dialog::DialogExt;
            let Some(picked) = app
                .dialog()
                .file()
                .set_title("Choose a Station checkout with a local host build")
                .blocking_pick_folder()
            else {
                return Ok(Some(view(app, &active, saved)));
            };
            let checkout = picked.into_path().map_err(|_| CHECKOUT)?;
            local_layout(&checkout)?;
            if confirm(app, "Run unverified code?", "A local checkout host is not signed or verified. Station runs it only because you chose it, labels it in the app and tray, and never uses it in place of another host.", "Run local host") {
                changed(Some(Selection::LocalCheckout {
                    checkout: dunce::canonicalize(&checkout).map_err(|_| CHECKOUT)?,
                }))?;
            }
        }
        "reset" => {
            if confirm(app, "Use the verified host?", "Station uses the verified host for this app's channel after a restart.", "Reset") {
                changed(None)?;
            }
        }
        _ => return Err(UNSUPPORTED),
    }
    let saved = read(&base)?.unwrap_or_default();
    Ok(Some(view(app, &active, saved)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions_follow_each_channel_signing_rule() {
        assert!(valid_version("stable", "0.13.0"));
        assert!(valid_version("nightly", "0.13.0-nightly.5"));
        for (channel, version) in [
            ("stable", "0.13.0-nightly.5"),
            ("nightly", "0.13.0"),
            ("nightly", "0.13.0-nightly.0"),
            ("nightly", "0.13.0-nightly.05"),
            ("stable", "01.2.3"),
            ("stable", "1.2"),
            ("stable", "1.2.3/../x"),
            ("beta", "1.2.3"),
        ] {
            assert!(!valid_version(channel, version), "{channel} {version}");
        }
    }

    #[test]
    fn the_gate_alone_decides_whether_a_selection_applies() {
        let local = Selection::LocalCheckout {
            checkout: std::env::temp_dir(),
        };
        assert_eq!(plan(None), Plan::Default);
        assert_eq!(
            plan(Some(&Saved {
                enabled: false,
                selection: Some(local.clone()),
            })),
            Plan::Default
        );
        assert_eq!(
            plan(Some(&Saved {
                enabled: true,
                selection: None,
            })),
            Plan::Default
        );
        assert_eq!(
            plan(Some(&Saved {
                enabled: true,
                selection: Some(Selection::Channel { channel: "nightly" }),
            })),
            Plan::Channel("nightly")
        );
        assert_eq!(
            plan(Some(&Saved {
                enabled: true,
                selection: Some(local.clone()),
            })),
            Plan::Explicit(local)
        );
    }

    #[test]
    fn saved_state_round_trips_and_refuses_anything_unexpected() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().join("managed-host");
        assert_eq!(read(&base), Ok(None));
        for selection in [
            Selection::Channel { channel: "nightly" },
            Selection::PinnedVersion {
                channel: "stable",
                version: "0.12.1".into(),
            },
            Selection::LocalCheckout {
                checkout: temp.path().to_owned(),
            },
        ] {
            let saved = Saved {
                enabled: true,
                selection: Some(selection),
            };
            write(&base, &saved).unwrap();
            assert_eq!(read(&base), Ok(Some(saved)));
        }
        for bad in [
            &br#"{"enabled":true,"selection":null,"extra":1}"#[..],
            br#"{"enabled":"yes"}"#,
            br#"{"enabled":true,"selection":{"source":"channel","channel":"beta"}}"#,
            br#"{"enabled":true,"selection":{"source":"channel","channel":"nightly","url":"x"}}"#,
            br#"{"enabled":true,"selection":{"source":"pinned-version","channel":"stable","version":"0.1.0-nightly.1"}}"#,
            br#"{"enabled":true,"selection":{"source":"local-checkout","checkout":"relative/path"}}"#,
            br#"{"enabled":true,"selection":{"source":"path","path":"/bin"}}"#,
        ] {
            fs::write(base.join(FILE), bad).unwrap();
            assert_eq!(read(&base), Err(UNREADABLE), "{}", String::from_utf8_lossy(bad));
        }
        fs::write(base.join(FILE), vec![b' '; MAX_FILE as usize + 1]).unwrap();
        assert_eq!(read(&base), Err(UNREADABLE));
        clear(&base).unwrap();
        assert_eq!(read(&base), Ok(None));
        clear(&base).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn an_unsafe_selection_record_or_stage_refuses_to_run_code() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().join("managed-host");
        let checkout = temp.path().join("checkout");
        fs::create_dir(&checkout).unwrap();
        fs::write(checkout.join("package.json"), b"{}").unwrap();
        let stage = layout(&checkout);
        let saved = Saved {
            enabled: true,
            selection: Some(Selection::LocalCheckout {
                checkout: checkout.clone(),
            }),
        };
        // First launch with no file stays the normal path.
        assert_eq!(read(&base), Ok(None));
        write(&base, &saved).unwrap();
        let mode = |path: &Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&base.join(FILE)), 0o600);
        assert_eq!(read(&base), Ok(Some(saved.clone())));
        // A record other users can write never selects a host.
        fs::set_permissions(base.join(FILE), fs::Permissions::from_mode(0o622)).unwrap();
        assert_eq!(read(&base), Err(UNREADABLE));
        assert_eq!(
            plan(read(&base).ok().flatten().as_ref()),
            Plan::Default,
            "an unreadable record is refused by startup, never applied"
        );
        fs::set_permissions(base.join(FILE), fs::Permissions::from_mode(0o600)).unwrap();
        // A folder other users can enter or a linked record is refused.
        fs::set_permissions(&base, fs::Permissions::from_mode(0o755)).unwrap();
        assert_eq!(read(&base), Err(UNREADABLE));
        fs::set_permissions(&base, fs::Permissions::from_mode(0o700)).unwrap();
        let elsewhere = temp.path().join("planted.json");
        fs::rename(base.join(FILE), &elsewhere).unwrap();
        symlink(&elsewhere, base.join(FILE)).unwrap();
        assert_eq!(read(&base), Err(UNREADABLE));
        fs::remove_file(base.join(FILE)).unwrap();
        // A stage another user can rewrite never runs.
        assert!(local_layout(&checkout).is_ok());
        // Nor does a checkout whose package.json another user can rewrite.
        fs::set_permissions(
            checkout.join("package.json"),
            fs::Permissions::from_mode(0o666),
        )
        .unwrap();
        assert_eq!(local_layout(&checkout), Err(UNSAFE_CHECKOUT));
        fs::set_permissions(
            checkout.join("package.json"),
            fs::Permissions::from_mode(0o644),
        )
        .unwrap();
        assert!(local_layout(&checkout).is_ok());
        fs::set_permissions(stage.join("dist-server"), fs::Permissions::from_mode(0o777)).unwrap();
        assert_eq!(local_layout(&checkout), Err(UNSAFE_CHECKOUT));
        fs::set_permissions(stage.join("dist-server"), fs::Permissions::from_mode(0o755)).unwrap();
        fs::set_permissions(
            stage.join("dist-server/command-station.js"),
            fs::Permissions::from_mode(0o666),
        )
        .unwrap();
        assert_eq!(
            prepare(&base, "stable", saved.selection.as_ref().unwrap()).err(),
            Some(UNSAFE_CHECKOUT)
        );
    }

    #[test]
    fn windows_verification_covers_every_stage_folder_and_file_and_nothing_outside() {
        use crate::windows_path_trust::TrustKind;
        let checkout = &std::env::temp_dir().join("work").join("station");
        let layout = stage_path(checkout, "dist-portable-server/stage-x/station");
        let targets = stage_trust_targets(checkout, &layout, "runtime/bin/node");
        let dirs: Vec<_> = targets
            .iter()
            .filter(|(kind, _)| *kind == TrustKind::Directory)
            .map(|(_, path)| path.clone())
            .collect();
        let files: Vec<_> = targets
            .iter()
            .filter(|(kind, _)| *kind == TrustKind::File)
            .map(|(_, path)| path.clone())
            .collect();
        // Folders first, so one process checks parents before contents.
        assert!(targets[..dirs.len()]
            .iter()
            .all(|(kind, _)| *kind == TrustKind::Directory));
        for dir in [
            checkout.to_owned(),
            checkout.join("dist-portable-server"),
            checkout.join("dist-portable-server/stage-x"),
            layout.clone(),
            layout.join("runtime"),
            layout.join("runtime/bin"),
            layout.join("dist-server"),
        ] {
            assert_eq!(
                dirs.iter().filter(|known| **known == dir).count(),
                1,
                "{dir:?}"
            );
        }
        assert_eq!(dirs.len(), 7);
        assert!(dirs.iter().all(|dir| dir.starts_with(checkout)));
        assert_eq!(
            files,
            [
                "runtime/bin/node",
                "dist-server/command-station.js",
                "dist-server/instance-registry-bridge.js",
                ".station-release.json",
            ]
            .map(|file| stage_path(&layout, file))
        );
        // Only native separators reach the Windows check.
        let foreign = if cfg!(windows) { '/' } else { '\\' };
        for (_, path) in &targets {
            assert!(!path.to_string_lossy().contains(foreign), "{path:?}");
        }
    }

    fn choose_background(base: &Path, channel: &str) {
        let store = crate::host_lifecycle::LifecycleStore::new(base.join(channel));
        store.set_preview(true).unwrap();
        // The lifecycle lane's saved-mode file, as its switch writes it.
        fs::write(base.join(channel).join("lifecycle-mode"), b"background").unwrap();
        assert!(store.intends_background());
    }

    #[test]
    fn background_mode_and_a_pinned_or_local_host_exclude_each_other() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().join("managed-host");
        let root = base.join("stable");
        // Nothing saved: background stays available.
        assert_eq!(background_exclusion(&root), None);
        assert_eq!(exclusion(&root, Some("stable"), None), None);
        // A Nightly host chosen under a Stable app never gets a service. Only
        // an override for the app's own channel is the normal host.
        write(
            &base,
            &Saved {
                enabled: true,
                selection: Some(Selection::Channel { channel: "nightly" }),
            },
        )
        .unwrap();
        assert_eq!(background_exclusion(&root), Some(EXCLUDED));
        assert_eq!(exclusion(&root, Some("stable"), None), Some(EXCLUDED));
        assert_eq!(exclusion(&root, Some("nightly"), None), None);
        // What runs counts too, before a restart applies a change.
        let running = |source, channel: &str| Running {
            source,
            channel: Some(channel.into()),
            version: None,
            verified: true,
            launcher_protocol: None,
            min_client_protocol: None,
        };
        clear(&base).unwrap();
        for (source, channel) in [
            (Source::VerifiedPointer, "nightly"),
            (Source::PinnedVersion, "stable"),
            (Source::LocalCheckout, "stable"),
        ] {
            assert_eq!(
                exclusion(&root, Some("stable"), Some(&running(source, channel))),
                Some(EXCLUDED),
                "{source:?} {channel}"
            );
        }
        assert_eq!(
            exclusion(
                &root,
                Some("stable"),
                Some(&running(Source::VerifiedPointer, "stable"))
            ),
            None
        );
        // A pinned or local selection, or an unreadable record, refuses.
        let checkout = temp.path().join("checkout");
        fs::create_dir(&checkout).unwrap();
        fs::write(checkout.join("package.json"), b"{}").unwrap();
        layout(&checkout);
        let local = Selection::LocalCheckout { checkout };
        for selection in [
            local.clone(),
            Selection::PinnedVersion {
                channel: "stable",
                version: "0.12.0".into(),
            },
        ] {
            write(
                &base,
                &Saved {
                    enabled: true,
                    selection: Some(selection),
                },
            )
            .unwrap();
            assert_eq!(background_exclusion(&root), Some(EXCLUDED));
        }
        // A disabled gate means nothing applies.
        write(
            &base,
            &Saved {
                enabled: false,
                selection: Some(local.clone()),
            },
        )
        .unwrap();
        assert_eq!(background_exclusion(&root), None);
        fs::write(base.join(FILE), b"not json").unwrap();
        assert_eq!(background_exclusion(&root), Some(EXCLUDED));
        // Once background is chosen for either channel, a local or pinned
        // host never starts beside the service.
        clear(&base).unwrap();
        assert!(prepare(&base, "stable", &local).is_ok());
        choose_background(&base, "nightly");
        assert_eq!(prepare(&base, "stable", &local).err(), Some(BACKGROUND));
    }

    #[test]
    fn the_indicator_names_only_a_running_local_checkout() {
        let running = |source| Running {
            source,
            channel: Some("nightly".into()),
            version: Some("0.14.0-nightly.2".into()),
            verified: source != Source::LocalCheckout,
            launcher_protocol: None,
            min_client_protocol: None,
        };
        assert_eq!(indicator_for(None), None);
        assert_eq!(indicator_for(Some(&running(Source::VerifiedPointer))), None);
        assert_eq!(indicator_for(Some(&running(Source::PinnedVersion))), None);
        assert_eq!(
            indicator_for(Some(&running(Source::LocalCheckout))),
            Some("Local checkout (unverified)")
        );
    }

    #[test]
    fn reset_keeps_the_gate_and_drops_only_the_selection() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().join("managed-host");
        write(
            &base,
            &Saved {
                enabled: true,
                selection: Some(Selection::Channel { channel: "stable" }),
            },
        )
        .unwrap();
        reset_selection(&base).unwrap();
        assert_eq!(
            read(&base),
            Ok(Some(Saved {
                enabled: true,
                selection: None,
            }))
        );
        fs::write(base.join(FILE), b"not json").unwrap();
        reset_selection(&base).unwrap();
        assert_eq!(read(&base), Ok(None));
    }

    /// A kept stage as the portable build leaves it. On Windows the checkout
    /// first gets a current-user-only ACL that its new folders and files
    /// inherit, as a checkout in the user's own folder has. The temporary
    /// directory may otherwise inherit write access for other accounts,
    /// which the stage check rightly refuses. A no-op elsewhere.
    fn layout(checkout: &Path) -> PathBuf {
        crate::windows_path_trust::ensure(&[(
            crate::windows_path_trust::TrustKind::Directory,
            checkout,
        )])
        .unwrap();
        let layout = checkout
            .join("dist-portable-server")
            .join(format!("stage-{}", target().unwrap()))
            .join("station");
        let node = if cfg!(windows) {
            "runtime/node.exe"
        } else {
            "runtime/bin/node"
        };
        for file in [
            node,
            "dist-server/command-station.js",
            "dist-server/instance-registry-bridge.js",
        ] {
            fs::create_dir_all(layout.join(file).parent().unwrap()).unwrap();
            fs::write(layout.join(file), b"").unwrap();
        }
        fs::write(
            layout.join(".station-release.json"),
            br#"{"schemaVersion":3,"version":"0.14.0-nightly.2","releaseChannel":"nightly"}"#,
        )
        .unwrap();
        layout
    }

    #[test]
    fn a_local_checkout_needs_its_complete_kept_stage() {
        let temp = tempfile::tempdir().unwrap();
        let checkout = temp.path().join("checkout");
        fs::create_dir(&checkout).unwrap();
        assert_eq!(local_layout(&checkout), Err(CHECKOUT));
        fs::write(checkout.join("package.json"), b"{}").unwrap();
        assert_eq!(local_layout(&checkout), Err(CHECKOUT));
        let stage = layout(&checkout);
        assert_eq!(
            local_layout(&checkout),
            Ok(dunce::canonicalize(&stage).unwrap())
        );
        assert_eq!(local_layout(Path::new("relative")), Err(CHECKOUT));
        fs::remove_file(stage.join("dist-server/instance-registry-bridge.js")).unwrap();
        assert_eq!(local_layout(&checkout), Err(CHECKOUT));
    }

    #[test]
    fn a_missing_explicit_selection_refuses_instead_of_using_another_host() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().join("managed-host");
        // A verified channel host is installed, and must not stand in.
        fs::create_dir_all(base.join("stable/active/station")).unwrap();
        let checkout = temp.path().join("gone");
        assert_eq!(
            prepare(&base, "stable", &Selection::LocalCheckout { checkout },).err(),
            Some(CHECKOUT)
        );
        assert!(prepare(
            &base,
            "stable",
            &Selection::PinnedVersion {
                channel: "stable",
                version: "0.12.0".into()
            },
        )
        .is_err());
    }

    #[test]
    fn a_pending_trial_blocks_every_other_host_until_it_is_recovered() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().join("managed-host");
        let home = temp.path().join("home");
        fs::create_dir_all(&home).unwrap();
        let stable = base.join("stable");
        // The real installer would hold this lock, then crash mid-trial.
        let host = InstalledHost::open(&stable, "stable").unwrap();
        fs::write(
            stable.join("trial.json"),
            br#"{"phase":"trial","id":"00000000-0000-4000-8000-000000000000"}"#,
        )
        .unwrap();
        drop(host);
        let checkout = temp.path().join("checkout");
        fs::create_dir(&checkout).unwrap();
        fs::write(checkout.join("package.json"), b"{}").unwrap();
        layout(&checkout);
        for explicit in [
            Some(Selection::LocalCheckout {
                checkout: checkout.clone(),
            }),
            Some(Selection::PinnedVersion {
                channel: "nightly",
                version: "0.14.0-nightly.1".into(),
            }),
            Some(Selection::Channel { channel: "nightly" }),
        ] {
            let channel = match &explicit {
                Some(Selection::Channel { channel }) => *channel,
                _ => "stable",
            };
            let launch = launch_root(&base, channel, explicit.as_ref());
            assert_eq!(
                pending_trials(&base, launch.as_deref()),
                Ok(vec![(stable.clone(), "stable")])
            );
            // The trial cannot be restored here (no verified runtime), so the
            // selection must not start and the marker must survive.
            assert_eq!(
                recover_pending(&base, launch.as_deref(), &home),
                Err(RECOVERY)
            );
            assert!(stable.join("trial.json").exists());
        }
        // The root that owns the trial recovers it itself on its own launch.
        assert_eq!(pending_trials(&base, Some(&stable)), Ok(vec![]));
        // Command acceptance sees every pending root.
        assert_eq!(pending_trials(&base, None).unwrap().len(), 1);
        fs::remove_file(stable.join("trial.json")).unwrap();
        assert_eq!(recover_pending(&base, None, &home), Ok(()));
    }

    #[test]
    fn local_checkout_diagnostics_say_unverified_and_labels_name_the_source() {
        let temp = tempfile::tempdir().unwrap();
        let checkout = temp.path().join("checkout");
        fs::create_dir(&checkout).unwrap();
        fs::write(checkout.join("package.json"), b"{}").unwrap();
        let running = local_running(&layout(&checkout));
        assert!(!running.verified);
        assert_eq!(running.source, Source::LocalCheckout);
        assert_eq!(running.version.as_deref(), Some("0.14.0-nightly.2"));
        assert_eq!(
            label("stable", &running).as_deref(),
            Some("Developer host · Local checkout 0.14.0-nightly.2 (unverified)")
        );
        let normal = Running {
            source: Source::VerifiedPointer,
            channel: Some("stable".into()),
            version: Some("0.13.0".into()),
            verified: true,
            launcher_protocol: None,
            min_client_protocol: None,
        };
        assert_eq!(label("stable", &normal), None);
        assert_eq!(
            label("nightly", &normal).as_deref(),
            Some("Developer host · stable channel 0.13.0")
        );
    }

    #[test]
    fn verified_diagnostics_come_from_the_signed_receipt() {
        let temp = tempfile::tempdir().unwrap();
        fs::create_dir_all(temp.path().join("active")).unwrap();
        fs::write(
            temp.path().join("active/receipt.json"),
            br#"{"host":{"payload":{"version":"0.14.0-nightly.3","channel":"nightly","launcherProtocol":{"min":1,"max":2}}},"client":{"payload":{"minClientProtocol":3}},"digest":"x"}"#,
        )
        .unwrap();
        let running = verified_running(temp.path(), Source::PinnedVersion);
        assert_eq!(
            running,
            Running {
                source: Source::PinnedVersion,
                channel: Some("nightly".into()),
                version: Some("0.14.0-nightly.3".into()),
                verified: true,
                launcher_protocol: Some(Range { min: 1, max: 2 }),
                min_client_protocol: Some(3),
            }
        );
    }

    #[test]
    fn restart_is_required_exactly_when_the_saved_choice_names_another_host() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().join("managed-host");
        let checkout = |name: &str| {
            let dir = temp.path().join(name);
            fs::create_dir(&dir).unwrap();
            fs::write(dir.join("package.json"), b"{}").unwrap();
            layout(&dir);
            dunce::canonicalize(dir).unwrap()
        };
        let (a, b) = (checkout("a"), checkout("b"));
        let local = |checkout: &PathBuf| Selection::LocalCheckout {
            checkout: checkout.clone(),
        };
        let channel = |channel| Selection::Channel { channel };
        let pinned = |version: &str| Selection::PinnedVersion {
            channel: "stable",
            version: version.into(),
        };

        // A launch of checkout A, through the production startup path.
        let (_, running_a) = prepare(&base, "stable", &local(&a)).unwrap();
        assert!(!restart_required(&running_a, Some(&local(&a))));
        assert!(restart_required(&running_a, Some(&local(&b))));
        assert!(restart_required(&running_a, None));
        assert!(restart_required(&running_a, Some(&channel("stable"))));

        // A launch of the verified Stable host (the app's channel).
        let stable = Active::new(base.clone(), "stable").verified(&base.join("stable"));
        assert!(!restart_required(&stable, None));
        assert!(!restart_required(&stable, Some(&channel("stable"))));
        assert!(restart_required(&stable, Some(&channel("nightly"))));
        assert!(restart_required(&stable, Some(&local(&a))));
        assert!(restart_required(&stable, Some(&pinned("0.12.0"))));

        // A launch of the Nightly host under a Stable app: a reset to the
        // app's own channel still needs a restart.
        let nightly = Active::new(base.clone(), "stable").verified(&base.join("nightly"));
        assert!(restart_required(&nightly, None));
        assert!(restart_required(&nightly, Some(&channel("stable"))));
        assert!(!restart_required(&nightly, Some(&channel("nightly"))));

        // A pinned launch, as `prepare` records it once the pinned host
        // verified (which needs an installed release, not available here).
        let pinned_launch = Active::new(base.clone(), "stable").applying(&pinned("0.12.0"));
        assert!(!restart_required(&pinned_launch, Some(&pinned("0.12.0"))));
        assert!(restart_required(&pinned_launch, Some(&pinned("0.12.1"))));
        assert!(restart_required(&pinned_launch, None));

        // A launch with no host (local setup not done): the channel startup
        // chose, the app's own unless a saved override picked another.
        let client = Active::new(base.clone(), "stable").without_host("stable");
        assert!(!restart_required(&client, None));
        assert!(!restart_required(&client, Some(&channel("stable"))));
        assert!(restart_required(&client, Some(&channel("nightly"))));
        // A saved Nightly override under a Stable app: keeping it needs no
        // restart, and a reset to the app's channel does.
        let overridden = Active::new(base.clone(), "stable").without_host("nightly");
        assert!(!restart_required(&overridden, Some(&channel("nightly"))));
        assert!(restart_required(&overridden, None));
        assert!(restart_required(&overridden, Some(&channel("stable"))));
    }

    #[test]
    fn app_protocols_match_their_typescript_owners() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let contracts =
            fs::read_to_string(root.join("packages/contracts/src/environment-security.ts"))
                .unwrap();
        assert!(contracts.contains(&format!(
            "export const STATION_COMPAT_PROTOCOL_VERSION = {APP_CLIENT_PROTOCOL};"
        )));
        let installer =
            fs::read_to_string(root.join("packages/shared/src/installer/install.ts")).unwrap();
        assert!(installer.contains(&format!(
            "export const INSTALLER_LAUNCHER_PROTOCOL = {APP_LAUNCHER_PROTOCOL};"
        )));
    }
}
