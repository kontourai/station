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
        return Err(POLICY);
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

fn install(root: &Path, tmp: &Path, channel: &str, online: bool) -> Result<PathBuf> {
    let (origin, pin) = pin()?;
    let node = extract(tmp, &distribution(root, &origin, &pin, online)?, &pin)?;
    let script = tmp.join("host-installer.cjs");
    fs::write(&script, INSTALLER).map_err(|_| STORAGE)?;
    let confirmation = tmp.join("verified");
    let status = run(
        private_command(&node, root)
            .arg("--disable-sigusr1")
            .arg(script)
            .arg(channel)
            .arg(if online { "install" } else { "offline" })
            .stdout(File::create_new(&confirmation).map_err(|_| STORAGE)?),
        600,
    )?;
    match status.code() {
        Some(0) if fs::read(&confirmation).as_deref().ok() == Some(b"verified") => {
            let dir = root.join("active").join("station");
            if !dir.symlink_metadata().is_ok_and(|meta| meta.is_dir()) {
                return Err(INSTALL);
            }
            Ok(dir)
        }
        Some(10) => Err("Update the Station app before installing this host."),
        Some(11) => {
            Err("This host needs a different desktop launcher. Install a compatible Station app.")
        }
        Some(12) => Err("Station could not verify the local host. Check the signed release and your connection, or repair the installed host before reopening Station."),
        _ => Err(INSTALL),
    }
}

pub(super) fn acquire(root: &Path, channel: &str, online: bool) -> Result<PathBuf> {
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
    lock.try_lock().map_err(|_| {
        "Another Station app is setting up this host. Wait for it to finish and reopen Station."
    })?;
    if !online && !root.join("active").exists() {
        return Err(POLICY);
    }
    let tmp = root.join(format!(".bootstrap-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&tmp).map_err(|_| STORAGE)?;
    let out = install(root, &tmp, channel, online);
    let _ = fs::remove_dir_all(tmp);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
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
    fn managed_policy_refuses_first_install_before_download() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("private");
        assert_eq!(acquire(&dir, "stable", false).unwrap_err(), POLICY);
        assert!(!dir.join("active").exists());
    }
}

// The renderer can bootstrap while the user is still reading the download
// prompt. Keep its first profile and status reads behind native setup.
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
    finish: impl FnOnce(&tauri::AppHandle, PathBuf) -> std::result::Result<(), Box<dyn std::error::Error>>
        + Send
        + 'static,
) {
    use tauri::Manager;
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
    let gate = std::sync::Arc::new(tauri::async_runtime::Mutex::new(()));
    let pending = gate.clone().try_lock_owned().expect("fresh startup gate");
    app.manage(StartupGate(gate));
    let Ok(data) = app.path().app_local_data_dir() else {
        refuse(&app, STORAGE);
        return;
    };
    let root = dunce::simplified(&data).join("managed-host").join(channel);
    let installed =
        root.join("active").exists() && pin().is_ok_and(|(_, pin)| root.join(pin.file).exists());
    let handle = app.clone();
    let launch = move |approved: bool| {
        if !approved {
            handle.exit(0);
            return;
        }
        tauri::async_runtime::spawn_blocking(move || {
            let result = acquire(&root, channel, online);
            let main = handle.clone();
            if handle
                .run_on_main_thread(move || {
                    let _pending = pending;
                    match result {
                        Err(reason) => refuse(&main, reason),
                        Ok(path) => {
                            if let Err(error) = finish(&main, path) {
                                log::error!("Local Station startup failed: {error}");
                                refuse(&main, "Check the desktop logs and reopen Station.");
                            }
                        }
                    }
                })
                .is_err()
            {
                handle.exit(1);
            }
        });
    };
    if installed || !online {
        launch(true);
    } else {
        app.dialog()
            .message(concat!(
                "Download a verified Station host for this computer? ",
                "Station will run only while the app is open. ",
                "The first download can take a few minutes."
            ))
            .title("Set up a local Station")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Download and start".into(),
                "Quit".into(),
            ))
            .show(launch);
    }
}
fn refuse(app: &tauri::AppHandle, reason: &str) {
    super::exit_desktop_home_preparation_failure(
        app,
        "Station couldn’t start the local host",
        "Local setup stopped safely.",
        reason,
    );
}
