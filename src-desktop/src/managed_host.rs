//! Private bootstrap for the host-free app-only build. The JavaScript installer
//! is compiled into the desktop binary. Only the runtime digest lives in Rust.
use super::{
    apply_no_window, ensure_station_profile_store_root, validate_station_profile_store_root,
};
use ring::digest::{digest, SHA256};
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, ExitStatus, Stdio},
    time::{Duration, Instant},
};

const NODE: &str = include_str!("../../config/portable-server-node-runtime.json");
const INSTALLER: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/host-installer.cjs"));
const LIMIT: u64 = 100 * 1024 * 1024;
const STORAGE: &str = "Station could not prepare private local storage. Check folder permissions and available space.";
const NETWORK: &str = "Connect to the internet to finish local setup, then reopen Station. The required runtime could not be downloaded.";
const VERIFY: &str = "The local runtime did not pass its integrity check. Reinstall the Station app from a trusted source.";
const INSTALL: &str = "Station could not verify or install a compatible local host. Check your connection and the availability of a signed release, then try again.";
const POLICY: &str = "This computer’s update policy does not allow a public host download. Contact your administrator.";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(serde::Deserialize)]
struct Distribution {
    file: String,
    sha256: String,
}
#[derive(serde::Deserialize)]
struct Pins {
    origin: String,
    distributions: std::collections::HashMap<String, Distribution>,
}

pub(super) fn release_channel(channel: &'static str) -> &'static str {
    if channel == "dev" {
        "nightly"
    } else {
        channel
    }
}

fn pin() -> Result<(String, Distribution)> {
    let mut pins: Pins = serde_json::from_str(NODE).map_err(|_| VERIFY)?;
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        "linux" => "linux",
        _ => return Err(VERIFY),
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => return Err(VERIFY),
    };
    let dist = pins
        .distributions
        .remove(&format!("{os}-{arch}"))
        .ok_or("A verified local runtime is unavailable for this computer.")?;
    Ok((pins.origin, dist))
}

fn verify(bytes: &[u8], expected: &str) -> Result<()> {
    let actual: String = digest(&SHA256, bytes)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    if actual != expected {
        return Err(VERIFY);
    }
    Ok(())
}

fn bounded(mut input: impl Read) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    input
        .by_ref()
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| NETWORK)?;
    if bytes.len() as u64 > LIMIT {
        return Err(VERIFY);
    }
    Ok(bytes)
}

fn distribution(root: &Path, origin: &str, pin: &Distribution, online: bool) -> Result<Vec<u8>> {
    let path = root.join(&pin.file);
    if let Some(meta) = path.symlink_metadata().map(Some).or_else(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            Ok(None)
        } else {
            Err(STORAGE)
        }
    })? {
        if !meta.is_file() {
            return Err(VERIFY);
        }
        let bytes = bounded(File::open(&path).map_err(|_| STORAGE)?)?;
        verify(&bytes, &pin.sha256)?;
        return Ok(bytes);
    }
    if !online {
        return Err("Station could not find the verified runtime for this installation. Restore the local runtime before reopening Station.");
    }
    let agent = ureq::Agent::config_builder()
        .https_only(true)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(180)))
        .build()
        .new_agent();
    let mut response = agent
        .get(format!("{origin}{}", pin.file))
        .call()
        .map_err(|_| NETWORK)?;
    if response.status() != 200 {
        return Err(NETWORK);
    }
    let bytes = bounded(response.body_mut().as_reader())?;
    verify(&bytes, &pin.sha256)?;
    let pending = root.join(format!(".{}.part", uuid::Uuid::new_v4()));
    let mut file = File::create_new(&pending).map_err(|_| STORAGE)?;
    let result = file.write_all(&bytes).and_then(|_| file.sync_all());
    drop(file);
    if result.and_then(|_| fs::rename(&pending, &path)).is_err() {
        let _ = fs::remove_file(pending);
        return Err(STORAGE);
    }
    Ok(bytes)
}

fn utility() -> Result<PathBuf> {
    #[cfg(windows)]
    {
        let powershell = crate::windows_path_trust::powershell_path().map_err(|_| VERIFY)?;
        Ok(powershell.ancestors().nth(3).ok_or(VERIFY)?.join("tar.exe"))
    }
    #[cfg(not(windows))]
    Ok(PathBuf::from("/usr/bin/tar"))
}

fn private_command(path: &Path, cwd: &Path) -> Command {
    let mut command = Command::new(path);
    command
        .env_clear()
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    for key in ["SystemRoot", "WINDIR", "USERPROFILE", "TEMP", "TMP"] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    #[cfg(unix)]
    command.env("PATH", "/usr/bin:/bin");
    apply_no_window(&mut command);
    command
}

fn run(command: &mut Command, seconds: u64) -> Result<ExitStatus> {
    let mut child = command.spawn().map_err(|_| INSTALL)?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) if start.elapsed() < Duration::from_secs(seconds) => {
                std::thread::sleep(Duration::from_millis(40))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(INSTALL);
            }
        }
    }
}

fn extract(tmp: &Path, bytes: &[u8], pin: &Distribution) -> Result<PathBuf> {
    let archive = tmp.join(&pin.file);
    let node = tmp.join(if cfg!(windows) { "node.exe" } else { "node" });
    let dir = pin
        .file
        .strip_suffix(".tar.gz")
        .or_else(|| pin.file.strip_suffix(".zip"))
        .ok_or(VERIFY)?;
    let member = if cfg!(windows) {
        "node.exe"
    } else {
        "bin/node"
    };
    fs::write(&archive, bytes).map_err(|_| STORAGE)?;
    let output = File::create_new(&node).map_err(|_| STORAGE)?;
    let status = run(
        private_command(&utility()?, tmp)
            .arg("-xOf")
            .arg(&archive)
            .arg(format!("{dir}/{member}"))
            .stdout(output),
        60,
    )?;
    if !status.success() || node.metadata().map_err(|_| STORAGE)?.len() == 0 {
        return Err(VERIFY);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&node, fs::Permissions::from_mode(0o500)).map_err(|_| STORAGE)?;
    }
    Ok(node)
}

// Node resolves the module URL through symlinked ancestors but keeps the
// original script path in argv. Give the registry bridge one physical path
// for both, including on macOS where /var aliases /private/var.
pub(super) fn verified_host_path(root: &Path) -> Result<PathBuf> {
    let active = root.join("active");
    let dir = active.join("station");
    for path in [&active, &dir] {
        if !path.symlink_metadata().is_ok_and(|meta| meta.is_dir()) {
            return Err(INSTALL);
        }
    }
    dunce::canonicalize(dir).map_err(|_| INSTALL)
}

// Held for the lifetime of an installed app. A second process must not
// mistake a live trial for a crash and restore a home under a running host.
#[derive(Debug)]
pub(super) struct InstalledHost {
    pub(super) root: PathBuf,
    channel: String,
    _lock: File,
}

const RECOVERY: &str = "Station could not finish a local update safely. Keep the backup and check the Station home before retrying.";

fn entry_exists(root: &Path, name: &str) -> Result<bool> {
    match root.join(name).symlink_metadata() {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        _ => Err(STORAGE),
    }
}

impl InstalledHost {
    pub(super) fn open(root: &Path, channel: &str) -> Result<Self> {
        if !root.is_absolute() || !matches!(channel, "stable" | "nightly") {
            return Err(STORAGE);
        }
        if root.try_exists().map_err(|_| STORAGE)? {
            validate_station_profile_store_root(root).map_err(|_| STORAGE)?;
        } else {
            ensure_station_profile_store_root(root).map_err(|_| STORAGE)?;
        }
        let path = root.join("install.lock");
        match path.symlink_metadata() {
            Ok(meta) if meta.is_file() => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            _ => return Err(STORAGE),
        }
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)
            .map_err(|_| STORAGE)?;
        lock.try_lock()
            .map_err(|_| "Another Station app is using this host. Close it and reopen Station.")?;
        Ok(Self {
            root: root.to_owned(),
            channel: channel.to_owned(),
            _lock: lock,
        })
    }

    pub(super) fn invoke(&self, online: bool, args: &[&std::ffi::OsStr]) -> Result<Vec<u8>> {
        let tmp = self
            .root
            .join(format!(".bootstrap-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&tmp).map_err(|_| STORAGE)?;
        let out = self.run_installer(&tmp, online, args);
        let _ = fs::remove_dir_all(tmp);
        out
    }

    fn run_installer(
        &self,
        tmp: &Path,
        online: bool,
        args: &[&std::ffi::OsStr],
    ) -> Result<Vec<u8>> {
        let (origin, pin) = pin()?;
        let node = extract(tmp, &distribution(&self.root, &origin, &pin, online)?, &pin)?;
        let script = tmp.join("host-installer.cjs");
        fs::write(&script, INSTALLER).map_err(|_| STORAGE)?;
        let result = tmp.join("result");
        let status = run(
            private_command(&node, &self.root)
                .arg("--disable-sigusr1")
                .arg(script)
                .arg(&self.channel)
                .args(args)
                .stdout(File::create_new(&result).map_err(|_| STORAGE)?),
            if matches!(
                args.first().and_then(|s| s.to_str()),
                Some("recover" | "begin")
            ) {
                2400
            } else {
                600
            },
        )?;
        match status.code() {
            Some(0) => {
                let mut bytes = Vec::new();
                File::open(result)
                    .map_err(|_| STORAGE)?
                    .take(8193)
                    .read_to_end(&mut bytes)
                    .map_err(|_| STORAGE)?;
                if bytes.is_empty() || bytes.len() > 8192 {
                    return Err(INSTALL);
                }
                Ok(bytes)
            }
            Some(10) => Err("Update the Station app before installing this host."),
            Some(11) => Err("This host needs a different desktop launcher. Install a compatible Station app."),
            Some(12) => Err("Station could not verify the local host. Check the signed release and your connection, or repair the installed host before reopening Station."),
            _ => Err(INSTALL),
        }
    }

    fn verify(&self, online: bool) -> Result<PathBuf> {
        if !online && !entry_exists(&self.root, "active")? {
            return Err(POLICY);
        }
        let operation = if online { "install" } else { "offline" };
        if self.invoke(online, &[operation.as_ref()])? != b"verified" {
            return Err(INSTALL);
        }
        verified_host_path(&self.root)
    }

    pub(super) fn resume(&self, home: &Path) -> Result<PathBuf> {
        if entry_exists(&self.root, "trial.json")? {
            self.invoke(false, &["recover".as_ref(), home.as_os_str()])
                .map_err(|_| RECOVERY)?;
            if entry_exists(&self.root, "trial.json")? {
                return Err(RECOVERY);
            }
        }
        self.verify(false)
    }
}

pub(super) fn acquire(root: &Path, channel: &str, online: bool) -> Result<PathBuf> {
    InstalledHost::open(root, channel)?.verify(online)
}

/// The background Station launcher's offline verification (#6021): the same
/// embedded installer and `offline` check as an app launch, without network.
/// The open app may hold the install lock for its lifetime, so this does not
/// take it; instead it refuses while an update trial is pending, before and
/// after verifying.
pub(super) fn verify_for_launcher(root: &Path, channel: &str) -> Result<PathBuf> {
    if !root.is_absolute() || !matches!(channel, "stable" | "nightly") {
        return Err(STORAGE);
    }
    validate_station_profile_store_root(root).map_err(|_| STORAGE)?;
    if entry_exists(root, "trial.json")? {
        return Err(RECOVERY);
    }
    let unlocked = File::open(root.join("install.lock")).map_err(|_| STORAGE)?;
    let host = InstalledHost {
        root: root.to_owned(),
        channel: channel.to_owned(),
        _lock: unlocked,
    };
    let verified = host.verify(false)?;
    if entry_exists(root, "trial.json")? {
        return Err(RECOVERY);
    }
    Ok(verified)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    #[test]
    fn launch_resolves_ancestor_aliases_but_refuses_linked_install_entries() {
        use std::os::unix::fs::symlink;
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("data/nightly");
        let station = root.join("active/station");
        fs::create_dir_all(&station).unwrap();
        let alias = tmp.path().join("alias");
        symlink(tmp.path().join("data"), &alias).unwrap();
        let channel = alias.join("nightly");
        assert_eq!(
            verified_host_path(&channel).unwrap(),
            station.canonicalize().unwrap()
        );
        fs::rename(&station, root.join("moved")).unwrap();
        symlink(root.join("moved"), &station).unwrap();
        assert_eq!(verified_host_path(&channel), Err(INSTALL));
        fs::remove_file(&station).unwrap();
        fs::rename(root.join("moved"), &station).unwrap();
        fs::rename(root.join("active"), root.join("redirect")).unwrap();
        symlink(root.join("redirect"), root.join("active")).unwrap();
        assert_eq!(verified_host_path(&channel), Err(INSTALL));
    }

    fn setup(root: &Path, channel: &'static str) -> Setup {
        Setup {
            root: root.join(channel),
            channel,
            online: true,
            operation: std::sync::Mutex::new(false),
        }
    }

    fn preference(setup: &Setup, action: &str) -> Result<&'static str> {
        setup.act(
            action,
            || panic!("unexpected prompt"),
            || panic!("unexpected installation"),
            || panic!("unexpected restart"),
        )
    }

    #[test]
    fn first_run_is_local_to_each_channel_and_skip_does_not_install() {
        let temp = tempfile::tempdir().unwrap();
        let stable = setup(temp.path(), "stable");
        let nightly = setup(temp.path(), "nightly");
        assert_eq!(preference(&stable, "status"), Ok("disabled"));
        assert_eq!(preference(&stable, "install"), Err(UNAVAILABLE));
        assert_eq!(preference(&nightly, "status"), Ok("welcome"));
        assert!(!nightly.root.exists());
        assert_eq!(preference(&nightly, "skip"), Ok("skipped"));
        assert_eq!(
            preference(&setup(temp.path(), "nightly"), "status"),
            Ok("skipped")
        );
        assert!(!nightly.root.join("active").exists());
        assert_eq!(preference(&stable, "enable"), Ok("welcome"));
        assert_eq!(preference(&stable, "disable"), Ok("disabled"));
        assert_eq!(
            preference(&setup(temp.path(), "stable"), "status"),
            Ok("disabled")
        );
    }

    #[test]
    fn setup_requires_consent_policy_and_verified_completion_before_restart() {
        let temp = tempfile::tempdir().unwrap();
        let mut local = setup(temp.path(), "nightly");
        local.online = false;
        assert_eq!(preference(&local, "install"), Err(POLICY));
        local.online = true;
        assert_eq!(
            local.act("install", || false, || panic!(), || panic!()),
            Ok("welcome")
        );
        assert_eq!(
            local.act("install", || true, || Err(INSTALL), || panic!()),
            Err(INSTALL)
        );
        assert_eq!(preference(&local, "restart"), Err(UNAVAILABLE));
        assert_eq!(preference(&local, "skip"), Ok("skipped"));
        assert_eq!(
            local.act(
                "install",
                || {
                    assert_eq!(preference(&local, "install"), Err(BUSY));
                    true
                },
                || Ok(local.root.join("active/station")),
                || panic!()
            ),
            Ok("ready")
        );
        let mut restarted = false;
        assert_eq!(
            local.act("restart", || panic!(), || panic!(), || restarted = true),
            Ok("ready")
        );
        assert!(restarted);
    }

    #[test]
    fn development_downloads_obey_a_nightly_restriction() {
        use crate::managed_update_policy::{route, InstalledPolicy, UpdateRoute, UpdatesLimit};
        let policy = InstalledPolicy::Limited(UpdatesLimit {
            off: false,
            feed_url: None,
            allow_nightly: false,
        });
        for channel in ["dev", "nightly"] {
            assert!(matches!(
                route(&policy, release_channel(channel), &[]),
                UpdateRoute::Refused(_)
            ));
        }
        assert_eq!(
            route(&policy, release_channel("stable"), &[]),
            UpdateRoute::Default
        );
    }

    #[test]
    fn a_corrupt_cached_node_distribution_never_executes() {
        let root = tempfile::tempdir().unwrap();
        let (origin, pin) = pin().unwrap();
        fs::write(root.path().join(&pin.file), b"invalid").unwrap();
        assert_eq!(
            distribution(root.path(), &origin, &pin, true).unwrap_err(),
            VERIFY
        );
    }
    #[test]
    #[ignore = "requires the pinned runtime distribution in the Station build cache"]
    fn embedded_installer_rejects_an_invalid_offline_receipt() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("private");
        ensure_station_profile_store_root(&dir).unwrap();
        fs::create_dir(dir.join("active")).unwrap();
        fs::write(dir.join("active/receipt.json"), b"{}").unwrap();
        let (_, pin) = pin().unwrap();
        let cached = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../node_modules/.cache/station-node")
            .join(&pin.file);
        fs::copy(cached, dir.join(&pin.file)).unwrap();
        assert!(acquire(&dir, "nightly", false)
            .unwrap_err()
            .starts_with("Station could not verify the local host."));
        assert!(!dir.join("active/station").exists());
        assert!(fs::read_dir(dir).unwrap().all(|entry| !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".bootstrap-")));
    }

    #[test]
    fn second_desktop_cannot_recover_an_in_progress_trial() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("private");
        let first = InstalledHost::open(&root, "nightly").unwrap();
        fs::write(root.join("trial.json"), b"{}").unwrap();
        assert!(InstalledHost::open(&root, "nightly")
            .unwrap_err()
            .contains("Another Station app"));
        drop(first);
        let restarted = InstalledHost::open(&root, "nightly").unwrap();
        assert_eq!(restarted.resume(temp.path()).unwrap_err(), RECOVERY);
        assert!(root.join("trial.json").exists());
        assert!(!root.join("active").exists());
    }
    #[test]
    fn managed_policy_refuses_first_install_before_download() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("private");
        assert_eq!(acquire(&dir, "stable", false).unwrap_err(), POLICY);
        assert!(!dir.join("active").exists());
    }
}

// The renderer can mount while a previously installed host is being checked.
// Keep the first profile and status reads behind native setup.
struct StartupGate(std::sync::Arc<tauri::async_runtime::Mutex<()>>);

pub(super) async fn wait(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(gate) = app.try_state::<StartupGate>() {
        drop(gate.0.lock().await);
    }
}

/// Complete desktop ownership setup on the main thread only after the
/// downloads, archive verification and subprocess probes have finished.
pub(super) fn start(
    app: tauri::AppHandle,
    channel: &'static str,
    online: bool,
    home: PathBuf,
    finish: impl FnOnce(&tauri::AppHandle, PathBuf) -> std::result::Result<(), Box<dyn std::error::Error>>
        + Send
        + 'static,
) {
    use tauri::Manager;
    let Ok(data) = app.path().app_local_data_dir() else {
        refuse(&app, STORAGE);
        return;
    };
    let base = dunce::simplified(&data).join("managed-host");
    let app_channel = channel;
    // Developer host selection (#6025) applies only behind its native gate.
    // An explicit selection never falls back to the channel host.
    use super::developer_host::{self as developer, Plan};
    let (channel, online, explicit) = match developer::read(&base)
        .map(|s| developer::plan(s.as_ref()))
    {
        Err(reason) => return refuse(&app, reason),
        Ok(Plan::Default) => (channel, online, None),
        Ok(Plan::Channel(host)) => (host, developer::host_downloads_allowed(online, host), None),
        Ok(Plan::Explicit(selection)) => (channel, online, Some(selection)),
    };
    let root = base.join(channel);
    let installed = match entry_exists(&root, "active")
        .and_then(|active| Ok(active || entry_exists(&root, "trial.json")?))
    {
        Ok(found) => found,
        Err(_) => return refuse(&app, STORAGE),
    };
    let pending = match developer::pending_trials(
        &base,
        developer::launch_root(&base, channel, explicit.as_ref()).as_deref(),
    ) {
        Ok(pending) => !pending.is_empty(),
        Err(reason) => return refuse(&app, reason),
    };
    if !installed && explicit.is_none() && !pending {
        app.manage(developer::Active::new(base.clone(), app_channel).without_host(channel));
        // #6022: the same lifetime contract before first setup; with no
        // verified host every switch refuses.
        app.manage(super::host_lifecycle::app::LifecycleState::new(
            &app, &root, channel, &home, None,
        ));
        // Keep the shared profile store available without claiming a home,
        // creating a service, contacting a release feed or requesting consent.
        app.manage(Setup {
            root,
            channel,
            online,
            operation: std::sync::Mutex::new(false),
        });
        if let Err(error) = finish(&app, PathBuf::new()) {
            log::error!("Station client startup failed: {error}");
            refuse(&app, "Check the desktop logs and reopen Station.");
        }
        return;
    }
    let gate = std::sync::Arc::new(tauri::async_runtime::Mutex::new(()));
    let pending = gate.clone().try_lock_owned().expect("fresh startup gate");
    app.manage(StartupGate(gate));
    tauri::async_runtime::spawn_blocking(move || {
        // Every root shares this home. Another root's interrupted trial is
        // finished or restored before any host, including this one, runs.
        let launch_root = developer::launch_root(&base, channel, explicit.as_ref());
        let launch = match developer::recover_pending(&base, launch_root.as_deref(), &home) {
            Err(reason) => Err(reason),
            Ok(()) if !installed && explicit.is_none() => Ok(Launch::Client),
            Ok(()) => match explicit {
                Some(selection) => match developer::prepare(&base, app_channel, &selection) {
                    Ok(prepared) => Ok(Launch::Developer(prepared)),
                    // The developer chooses a reset. Station never substitutes.
                    Err(reason) => match developer::offer_reset(&app, &base, reason) {
                        None => return,
                        Some(reason) => Err(reason),
                    },
                },
                // An existing installation is never permission to download code.
                None => InstalledHost::open(&root, channel).and_then(|host| {
                    let path = host.resume(&home)?;
                    // #6022: settle an interrupted lifetime switch before any
                    // owner starts, so exactly one claims the home.
                    // A developer channel selection runs another channel's
                    // host: it never gets this app's background service.
                    if channel == app_channel {
                        let lifecycle = super::host_lifecycle::app::LifecycleState::new(
                            &app,
                            &host.root,
                            channel,
                            &home,
                            Some(&path),
                        );
                        super::host_lifecycle::app::recover_at_startup(&lifecycle)?;
                        // A background Station the person stopped starts
                        // again here, before the sidecar could claim its home.
                        super::host_lifecycle::app::resume_at_startup(&lifecycle);
                    }
                    Ok(Launch::Managed(host, path))
                }),
            },
        };
        let main = app.clone();
        if app
            .run_on_main_thread(move || {
                let _pending = pending;
                let path = match launch {
                    Err(reason) => return refuse(&main, reason),
                    // Another root's trial is settled and no host is installed
                    // here: continue as the client-only session would have.
                    Ok(Launch::Client) => {
                        main.manage(
                            developer::Active::new(base, app_channel).without_host(channel),
                        );
                        // #6022: the same lifetime contract before first
                        // setup; with no verified host every switch refuses.
                        main.manage(super::host_lifecycle::app::LifecycleState::new(
                            &main, &root, channel, &home, None,
                        ));
                        main.manage(Setup {
                            root,
                            channel,
                            online,
                            operation: std::sync::Mutex::new(false),
                        });
                        if let Err(error) = finish(&main, PathBuf::new()) {
                            log::error!("Station client startup failed: {error}");
                            refuse(&main, "Check the desktop logs and reopen Station.");
                        }
                        return;
                    }
                    Ok(Launch::Managed(host, path)) => {
                        let app_root = base.join(app_channel);
                        main.manage(developer::Active::new(base, app_channel).verified(&host.root));
                        main.manage(super::managed_update::Updates::new(&host.root, online));
                        main.manage(if channel == app_channel {
                            super::host_lifecycle::app::LifecycleState::new(
                                &main,
                                &host.root,
                                channel,
                                &home,
                                Some(&path),
                            )
                        } else {
                            super::host_lifecycle::app::LifecycleState::developer(
                                &main,
                                &app_root,
                                app_channel,
                                &home,
                            )
                        });
                        main.manage(host);
                        path
                    }
                    // A pinned or local host has no update supervisor and is
                    // not an `InstalledHost`, so nothing can stage over it.
                    Ok(Launch::Developer((path, active))) => {
                        main.manage(active);
                        // #6022: background mode runs only the managed host;
                        // this session reports why and refuses every switch.
                        main.manage(super::host_lifecycle::app::LifecycleState::developer(
                            &main, &root, channel, &home,
                        ));
                        path
                    }
                };
                if let Err(error) = finish(&main, path) {
                    log::error!("Local Station startup failed: {error}");
                    refuse(&main, "Check the desktop logs and reopen Station.");
                }
            })
            .is_err()
        {
            app.exit(1);
        }
    });
}

enum Launch {
    Client,
    Managed(InstalledHost, PathBuf),
    Developer((PathBuf, super::developer_host::Active)),
}

// Exists only for the client session that started without a local host.
// The webview never chooses a path, release, policy or executable.
pub(super) struct Setup {
    root: PathBuf,
    channel: &'static str,
    online: bool,
    // A completed installation can restart only this process. Concurrent
    // actions cannot open a second prompt or change the preview mid-install.
    operation: std::sync::Mutex<bool>,
}

const BUSY: &str = "Local setup is already in progress.";
const UNAVAILABLE: &str = "Local setup is unavailable.";

impl Setup {
    fn choice(&self) -> Result<&'static str> {
        let path = self.root.join("setup-choice");
        match path.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Ok(if self.channel == "nightly" {
                    "welcome"
                } else {
                    "disabled"
                })
            }
            Ok(meta) if meta.is_file() && meta.len() <= 16 => {}
            _ => return Err(STORAGE),
        }
        match fs::read(&path).map_err(|_| STORAGE)?.as_slice() {
            b"welcome" => Ok("welcome"),
            b"skipped" => Ok("skipped"),
            b"disabled" => Ok("disabled"),
            _ => Err(STORAGE),
        }
    }

    fn save(&self, choice: &'static str) -> Result<&'static str> {
        if self.root.try_exists().map_err(|_| STORAGE)? {
            validate_station_profile_store_root(&self.root).map_err(|_| STORAGE)?;
        } else {
            ensure_station_profile_store_root(&self.root).map_err(|_| STORAGE)?;
        }
        let temp = self.root.join(format!(".choice-{}", uuid::Uuid::new_v4()));
        let mut file = File::create_new(&temp).map_err(|_| STORAGE)?;
        let write = file
            .write_all(choice.as_bytes())
            .and_then(|_| file.sync_all());
        drop(file);
        if write
            .and_then(|_| fs::rename(&temp, self.root.join("setup-choice")))
            .is_err()
        {
            let _ = fs::remove_file(temp);
            return Err(STORAGE);
        }
        Ok(choice)
    }

    fn act(
        &self,
        action: &str,
        confirm: impl FnOnce() -> bool,
        install: impl FnOnce() -> Result<PathBuf>,
        restart: impl FnOnce(),
    ) -> Result<&'static str> {
        let mut ready = self.operation.try_lock().map_err(|_| BUSY)?;
        if *ready {
            if action == "restart" {
                restart();
            }
            return Ok("ready");
        }
        let choice = self.choice()?;
        match action {
            "status" => Ok(choice),
            "enable" => self.save("welcome"),
            "disable" => self.save("disabled"),
            "skip" if choice != "disabled" => self.save("skipped"),
            "install" if choice != "disabled" => {
                if !self.online {
                    return Err(POLICY);
                }
                if !confirm() {
                    return Ok(choice);
                }
                install()?;
                *ready = true;
                Ok("ready")
            }
            _ => Err(UNAVAILABLE),
        }
    }
}

pub(super) async fn handle(app: tauri::AppHandle, action: String) -> Result<&'static str> {
    use tauri::Manager;
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    tauri::async_runtime::spawn_blocking(move || {
        let Some(setup) = app.try_state::<Setup>() else { return Ok("unavailable"); };
        setup.act(&action, || app.dialog()
            .message("Station will download a verified local host and run it only while the app is open. The first download may take a few minutes.")
            .title("Set up Station on this computer?")
            .buttons(MessageDialogButtons::OkCancelCustom("Download".into(), "Cancel".into()))
            .blocking_show(),
            || acquire(&setup.root, setup.channel, setup.online),
            || app.request_restart())
    }).await.map_err(|_| INSTALL)?
}

fn refuse(app: &tauri::AppHandle, reason: &str) {
    super::exit_desktop_home_preparation_failure(
        app,
        "Station couldn’t start the local host",
        "Local setup stopped safely.",
        reason,
    );
}
