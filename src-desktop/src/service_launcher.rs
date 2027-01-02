//! The in-bundle launcher for the background Station (desktop host
//! lifecycle L5, #6021).
//!
//! On macOS 13 and later the app registers a LaunchAgent with `SMAppService`.
//! Its property list lives in the signed bundle and runs this executable
//! with [`LAUNCHER_FLAG`], the app identifier and the channel, so none of
//! those come from a writable file. Before exec the launcher:
//!
//! - derives the managed root (`<app data>/managed-host/<channel>`) from
//!   those arguments and reads the app's owner-only record there;
//! - applies ADR 0020 D2's launcher-protocol range check;
//! - reads the `service run` record `station service install` wrote into the
//!   Station home, and accepts only the exact Node and entry inside the
//!   host, an allow-listed set of `service run` flags whose home and
//!   instance match the app's record, a loopback host and an allow-listed
//!   environment;
//! - runs the production offline verification of the managed host (the
//!   embedded installer's tree digest, signed receipt and layout checks) and
//!   refuses unless it yields exactly the host the app recorded;
//! - execs that Node by its absolute path. It never runs a `station` or
//!   `node` found on `PATH`, and it never takes an environment variable
//!   from the record that is not on the list.
//!
//! Records and logs are opened without following a final link and checked
//! on the opened descriptor. The home's record is writable by other
//! processes of the same user, so it may choose only ports, origins and the
//! agents' `PATH` (whose entries must be absolute directories that no one
//! but their owner can change), which is what the CLI's launchd unit already
//! carries.

// The Settings, first-run and tray callers are staged separately (#6020,
// #6022); until they land, only the macOS entry points in `main.rs` and the
// tests reach this module.
#![cfg_attr(not(test), allow(dead_code))]

use serde::Deserialize;
use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};

/// The argument that selects launcher mode before Tauri starts.
pub(crate) const LAUNCHER_FLAG: &str = "--station-service-launcher";

/// The launcher protocol this app's launcher speaks. It must equal the
/// desktop host installer's `INSTALLER_LAUNCHER_PROTOCOL`, which already
/// refuses hosts whose signed range excludes it at verification.
pub(crate) const DESKTOP_LAUNCHER_PROTOCOL: u32 = 1;

pub(crate) const APP_RECORD_FILE: &str = "service-launch.json";
const RECORD_LIMIT: u64 = 64 * 1024;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
pub(crate) struct ProtocolRange {
    pub(crate) min: u32,
    pub(crate) max: u32,
}

/// Written by the app after it verified the host (D4). Never by the CLI.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AppLaunchRecord {
    pub(crate) version: u32,
    pub(crate) channel: String,
    /// The canonical `active/station` directory of the verified host. Only
    /// a binding: the launcher re-verifies the host itself before exec and
    /// refuses unless verification yields exactly this path.
    pub(crate) host: PathBuf,
    pub(crate) home: PathBuf,
    pub(crate) instance_id: String,
    pub(crate) launcher_protocol: ProtocolRange,
}

/// Written by `station service install --os-backend=smappservice`.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ServiceRunRecord {
    pub(crate) version: u32,
    pub(crate) label: String,
    pub(crate) instance_id: String,
    pub(crate) argv: Vec<String>,
    pub(crate) working_directory: PathBuf,
    pub(crate) environment: BTreeMap<String, String>,
    pub(crate) stdout_path: PathBuf,
    pub(crate) stderr_path: PathBuf,
}

/// Everything exec needs, already validated.
#[derive(Debug, Eq, PartialEq)]
pub(crate) struct LaunchPlan {
    pub(crate) program: PathBuf,
    pub(crate) args: Vec<OsString>,
    pub(crate) cwd: PathBuf,
    pub(crate) env: Vec<(String, OsString)>,
    pub(crate) stdout: PathBuf,
    pub(crate) stderr: PathBuf,
}

/// Why the launcher refused. Each is written to the agent's error log as a
/// readable line with its remedy; launchd then shows the agent as failed.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum LaunchRefusal {
    Usage,
    AppRecord,
    Protocol,
    HostChanged,
    ServiceRecord,
    Command,
    Environment,
    /// Background mode is not enabled or no longer qualifies on this device.
    NotEnabled,
}

impl LaunchRefusal {
    pub(crate) fn message(self) -> &'static str {
        match self {
            Self::Usage => "The Station background agent was started with unexpected arguments. Reinstall the Station app.",
            Self::AppRecord => "The Station app has not set up a background Station for this channel, or its record is unsafe. Open Station and choose the background option again.",
            Self::Protocol => "This host needs a different desktop launcher. Update the Station app, then open it once.",
            Self::HostChanged => "The local Station host changed since the app verified it. Open Station so it can verify or repair the host.",
            Self::ServiceRecord => "Station’s background record is missing or unsafe. Open Station and choose the background option again.",
            Self::Command => "Station’s background record names a program the app did not verify. Open Station and choose the background option again.",
            Self::Environment => "Station’s background record sets an environment the launcher does not allow. Open Station and choose the background option again.",
            Self::NotEnabled => "Keeping Station running in the background is not turned on for this copy of the app, or no longer qualifies. Open Station to choose how long it runs.",
        }
    }

    /// Distinct non-zero exits so launchd's last exit status names the cause.
    pub(crate) fn exit_code(self) -> i32 {
        match self {
            Self::Usage => 64,
            Self::AppRecord => 65,
            Self::Protocol => 66,
            Self::HostChanged => 67,
            Self::ServiceRecord => 68,
            Self::Command => 69,
            Self::Environment => 70,
            Self::NotEnabled => 71,
        }
    }
}

type Result<T> = std::result::Result<T, LaunchRefusal>;

/// D2's range check: the launcher runs a host only when the host's signed
/// range includes this launcher's protocol.
pub(crate) fn check_protocol(range: ProtocolRange) -> Result<()> {
    if range.min > range.max
        || DESKTOP_LAUNCHER_PROTOCOL < range.min
        || DESKTOP_LAUNCHER_PROTOCOL > range.max
    {
        return Err(LaunchRefusal::Protocol);
    }
    Ok(())
}

pub(crate) fn service_label(instance_id: &str) -> String {
    format!("io.kontourai.station.{instance_id}")
}

fn plain_absolute(path: &Path) -> bool {
    path.is_absolute()
        && path
            .components()
            .all(|part| !matches!(part, Component::ParentDir | Component::CurDir))
}

fn valid_instance(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn valid_port(value: &str) -> bool {
    !value.starts_with('0') && value.parse::<u16>().is_ok_and(|port| port > 0)
}

fn valid_origin(value: &str) -> bool {
    let rest = value
        .strip_prefix("http://")
        .or_else(|| value.strip_prefix("https://"));
    rest.is_some_and(|authority| {
        !authority.is_empty()
            && authority
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']'))
    })
}

fn node_path(host: &Path) -> PathBuf {
    if cfg!(windows) {
        host.join("runtime").join("node.exe")
    } else {
        host.join("runtime").join("bin").join("node")
    }
}

/// A `PATH` entry the agents may use: an absolute directory that only its
/// owner (this user or root) can change. Checked by the caller-supplied
/// probe so tests reach the same rule as exec.
pub(crate) type DirectoryProbe<'a> = &'a dyn Fn(&Path) -> bool;

/// Validates both records and builds the exec plan. `verified_host` is the
/// canonical host path the production installer's offline verification
/// returned for the managed root, or `None` when verification refused.
pub(crate) fn plan(
    app: &AppLaunchRecord,
    verified_host: Option<&Path>,
    record: &ServiceRunRecord,
    home_env: Option<OsString>,
    safe_directory: DirectoryProbe<'_>,
) -> Result<LaunchPlan> {
    if app.version != 1
        || !matches!(app.channel.as_str(), "stable" | "nightly")
        || !plain_absolute(&app.host)
        || !plain_absolute(&app.home)
        || !valid_instance(&app.instance_id)
    {
        return Err(LaunchRefusal::AppRecord);
    }
    check_protocol(app.launcher_protocol)?;
    if verified_host != Some(app.host.as_path()) {
        return Err(LaunchRefusal::HostChanged);
    }
    if record.version != 1
        || record.instance_id != app.instance_id
        || record.label != service_label(&app.instance_id)
    {
        return Err(LaunchRefusal::ServiceRecord);
    }

    let node = node_path(&app.host);
    let entry = app.host.join("bin").join("station.mjs");
    let mut argv = record.argv.iter();
    let expected_head = [
        node.to_string_lossy().into_owned(),
        entry.to_string_lossy().into_owned(),
        "service".to_owned(),
        "run".to_owned(),
    ];
    for expected in &expected_head {
        if argv.next() != Some(expected) {
            return Err(LaunchRefusal::Command);
        }
    }
    let base_flag = format!("--base={}", app.home.to_string_lossy());
    let instance_flag = format!("--instance={}", app.instance_id);
    let (mut base, mut instance, mut port, mut ui_port, mut host) =
        (false, false, false, false, false);
    let mut args: Vec<OsString> = vec![entry.into_os_string(), "service".into(), "run".into()];
    for arg in argv {
        let once = |seen: &mut bool| -> Result<()> {
            if std::mem::replace(seen, true) {
                Err(LaunchRefusal::Command)
            } else {
                Ok(())
            }
        };
        if *arg == base_flag {
            once(&mut base)?;
        } else if *arg == instance_flag {
            once(&mut instance)?;
        } else if let Some(value) = arg.strip_prefix("--port=") {
            once(&mut port)?;
            if !valid_port(value) {
                return Err(LaunchRefusal::Command);
            }
        } else if let Some(value) = arg.strip_prefix("--ui-port=") {
            once(&mut ui_port)?;
            if !valid_port(value) {
                return Err(LaunchRefusal::Command);
            }
        } else if arg == "--host=127.0.0.1" {
            once(&mut host)?;
        } else if let Some(origin) = arg.strip_prefix("--allowed-origin=") {
            if !valid_origin(origin) {
                return Err(LaunchRefusal::Command);
            }
        } else {
            return Err(LaunchRefusal::Command);
        }
        args.push(arg.into());
    }
    if !(base && instance) {
        return Err(LaunchRefusal::Command);
    }
    if record.working_directory != app.host {
        return Err(LaunchRefusal::Command);
    }

    let logs = app.home.join("logs");
    if record.stdout_path != logs.join(format!("{}-service.out.log", app.instance_id))
        || record.stderr_path != logs.join(format!("{}-service.err.log", app.instance_id))
    {
        return Err(LaunchRefusal::ServiceRecord);
    }

    let mut env: Vec<(String, OsString)> = Vec::new();
    if let Some(home) = home_env {
        env.push(("HOME".to_owned(), home));
    }
    let mut managed = false;
    for (key, value) in &record.environment {
        match key.as_str() {
            "STATION_SERVICE_MANAGED" if value == "1" => managed = true,
            "STATION_ROOT" if plain_absolute(Path::new(value)) => {}
            "PATH" => {
                let separator = if cfg!(windows) { ';' } else { ':' };
                if value.is_empty()
                    || !value.split(separator).all(|entry| {
                        let entry = Path::new(entry);
                        plain_absolute(entry) && safe_directory(entry)
                    })
                {
                    return Err(LaunchRefusal::Environment);
                }
            }
            _ => return Err(LaunchRefusal::Environment),
        }
        env.push((key.clone(), value.into()));
    }
    if !managed {
        return Err(LaunchRefusal::Environment);
    }
    Ok(LaunchPlan {
        program: node,
        args,
        cwd: app.host.clone(),
        env,
        stdout: record.stdout_path.clone(),
        stderr: record.stderr_path.clone(),
    })
}

/// Opens a file without following a final symbolic link and checks the
/// opened descriptor itself: a regular file owned by this user with no
/// group or world access. The parent must be a real directory owned by this
/// user that no one else can write, so no one else can swap the entry.
#[cfg(unix)]
pub(crate) fn open_private(path: &Path, create: bool) -> Option<std::fs::File> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let uid = unsafe { libc::geteuid() };
    let parent = path.parent()?.symlink_metadata().ok()?;
    if !parent.is_dir() || parent.uid() != uid || parent.mode() & 0o022 != 0 {
        return None;
    }
    let mut options = std::fs::OpenOptions::new();
    if create {
        options.create(true).append(true).mode(0o600);
    } else {
        options.read(true);
    }
    let file = options
        .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    (meta.is_file() && meta.uid() == uid && meta.mode() & 0o077 == 0).then_some(file)
}

/// Reads a small owner-only JSON record through [`open_private`].
#[cfg(unix)]
pub(crate) fn read_private_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    use std::io::Read;
    let file = open_private(path, false)?;
    if file.metadata().ok()?.len() > RECORD_LIMIT {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(RECORD_LIMIT + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > RECORD_LIMIT {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

#[cfg(unix)]
pub(crate) fn safe_directory(path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let uid = unsafe { libc::geteuid() };
    std::fs::metadata(path).is_ok_and(|meta| {
        meta.is_dir() && (meta.uid() == uid || meta.uid() == 0) && meta.mode() & 0o022 == 0
    })
}

/// The managed root for a channel, under the app's own data directory: the
/// same `managed-host/<channel>` the app installs into. Derived here from
/// the bundled arguments, never read from a record.
#[cfg(target_os = "macos")]
fn managed_root(identifier: &str, channel: &str) -> Option<PathBuf> {
    if !crate::native_proof_key_core::valid_app_identifier(identifier)
        || !matches!(channel, "stable" | "nightly")
    {
        return None;
    }
    let home = std::env::var_os("HOME").map(PathBuf::from)?;
    plain_absolute(&home).then(|| {
        home.join("Library/Application Support")
            .join(identifier)
            .join("managed-host")
            .join(channel)
    })
}

/// The bundled arguments must name this very app: the identifier of the
/// signed bundle that is running, its channel, and that channel's service.
/// The overlay ships both channels' agents, so an agent of the other channel
/// can never start this app's host.
pub(crate) fn bind_to_bundle(
    bundle_identifier: Option<&str>,
    argument_identifier: &str,
    argument_channel: &str,
) -> Result<&'static str> {
    let bundle = bundle_identifier.ok_or(LaunchRefusal::Usage)?;
    if bundle != argument_identifier {
        return Err(LaunchRefusal::Usage);
    }
    match crate::channel_ports_generated::desktop_channel_from_identifier(bundle) {
        Some(channel) if channel == argument_channel => Ok(channel),
        _ => Err(LaunchRefusal::Usage),
    }
}

/// Exec-time gates, re-read from the app's own store and the home: the
/// device preview with background chosen (saved, or a hand-over toward it)
/// and no developer host selected, and the #6019 trust evidence.
pub(crate) fn check_enabled(
    intends_background: bool,
    trust: crate::host_lifecycle::TrustEvidence,
) -> Result<()> {
    if intends_background && trust.cutover_verified && trust.trust_qualified {
        Ok(())
    } else {
        Err(LaunchRefusal::NotEnabled)
    }
}

/// Parses `--station-service-launcher --app-id=<id> --channel=<channel>`.
pub(crate) fn parse_args(args: &[OsString]) -> Option<(String, String)> {
    let [flag, app_id, channel] = args else {
        return None;
    };
    if flag != LAUNCHER_FLAG {
        return None;
    }
    let app_id = app_id.to_str()?.strip_prefix("--app-id=")?.to_owned();
    let channel = channel.to_str()?.strip_prefix("--channel=")?.to_owned();
    Some((app_id, channel))
}

/// Launcher mode entry point. Returns `None` when the process was not
/// started as the launcher, so the caller continues to the app. On success
/// it does not return: the process becomes the host.
#[cfg(target_os = "macos")]
pub(crate) fn run_if_requested(args: &[OsString]) -> Option<i32> {
    if args.first().map(|a| a.as_os_str()) != Some(std::ffi::OsStr::new(LAUNCHER_FLAG)) {
        return None;
    }
    Some(match launch(args) {
        Ok(never) => match never {},
        Err(refusal) => {
            eprintln!("Station background agent: {}", refusal.message());
            refusal.exit_code()
        }
    })
}

/// The production offline verification of the managed host: the embedded
/// installer recomputes the tree digest, checks the signed receipt and the
/// layout, and refuses while an update trial is pending. Only the app-only
/// (`managed-host`) build installs a host, so any other build refuses.
#[cfg(target_os = "macos")]
fn verify_managed_host(root: &Path, channel: &'static str) -> Option<PathBuf> {
    #[cfg(feature = "managed-host")]
    {
        crate::managed_host::verify_for_launcher(root, channel).ok()
    }
    #[cfg(not(feature = "managed-host"))]
    {
        let _ = (root, channel);
        None
    }
}

#[cfg(target_os = "macos")]
fn launch(args: &[OsString]) -> Result<std::convert::Infallible> {
    use std::os::unix::process::CommandExt;
    // Only the app-only build installs a host to run.
    if !cfg!(feature = "managed-host") {
        return Err(LaunchRefusal::NotEnabled);
    }
    let (identifier, channel) = parse_args(args).ok_or(LaunchRefusal::Usage)?;
    let bundle = crate::os_service::smappservice::bundle_identifier();
    let channel = bind_to_bundle(bundle.as_deref(), &identifier, &channel)?;
    let root = managed_root(&identifier, channel).ok_or(LaunchRefusal::Usage)?;
    let app: AppLaunchRecord =
        read_private_json(&root.join(APP_RECORD_FILE)).ok_or(LaunchRefusal::AppRecord)?;
    if app.channel != channel
        || Some(app.instance_id.as_str()) != crate::os_service::service_instance_id(channel)
    {
        return Err(LaunchRefusal::AppRecord);
    }
    check_protocol(app.launcher_protocol)?;
    let store = crate::host_lifecycle::LifecycleStore::new(root.clone());
    // A saved or pending developer host selection (#6025) excludes the
    // service: it would hold the home with different code.
    #[cfg(feature = "managed-host")]
    let developer = crate::developer_host::background_exclusion(&root).is_some();
    #[cfg(not(feature = "managed-host"))]
    let developer = true;
    check_enabled(
        store.intends_background() && !developer,
        crate::host_lifecycle::trust_evidence(&app.home),
    )?;
    let record_path = app.home.join("service").join(format!(
        "{}.desktop-launch.json",
        service_label(&app.instance_id)
    ));
    let record: ServiceRunRecord =
        read_private_json(&record_path).ok_or(LaunchRefusal::ServiceRecord)?;
    // Verify last, immediately before exec: it is the slowest check.
    let verified = verify_managed_host(&root, channel);
    let plan = plan(
        &app,
        verified.as_deref(),
        &record,
        std::env::var_os("HOME"),
        &safe_directory,
    )?;
    let stdout = open_private(&plan.stdout, true).ok_or(LaunchRefusal::ServiceRecord)?;
    let stderr = open_private(&plan.stderr, true).ok_or(LaunchRefusal::ServiceRecord)?;
    let error = std::process::Command::new(&plan.program)
        .args(&plan.args)
        .current_dir(&plan.cwd)
        .env_clear()
        .envs(plan.env.iter().map(|(k, v)| (k.as_str(), v.as_os_str())))
        .stdin(std::process::Stdio::null())
        .stdout(stdout)
        .stderr(stderr)
        .exec();
    eprintln!("Station background agent could not start the host: {error}");
    Err(LaunchRefusal::HostChanged)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An absolute path on this platform: `/a/b` on Unix, `C:\a\b` on
    /// Windows, where a path without a drive is not absolute.
    fn root(path: &str) -> PathBuf {
        if cfg!(windows) {
            PathBuf::from(format!("C:{}", path.replace('/', "\\")))
        } else {
            PathBuf::from(path)
        }
    }

    /// A `PATH` value in this platform's spelling.
    fn path_list(entries: &[&str]) -> String {
        let separator = if cfg!(windows) { ";" } else { ":" };
        entries
            .iter()
            .map(|entry| {
                if entry.starts_with('/') {
                    root(entry).to_string_lossy().into_owned()
                } else {
                    (*entry).to_owned()
                }
            })
            .collect::<Vec<_>>()
            .join(separator)
    }

    fn app() -> AppLaunchRecord {
        AppLaunchRecord {
            version: 1,
            channel: "nightly".into(),
            host: root("/data/managed-host/nightly/active/station"),
            home: root("/home/me/.station-nightly"),
            instance_id: "desktop-nightly-service".into(),
            launcher_protocol: ProtocolRange { min: 1, max: 1 },
        }
    }

    fn record(app: &AppLaunchRecord) -> ServiceRunRecord {
        let home = app.home.to_string_lossy();
        let logs = app.home.join("logs");
        ServiceRunRecord {
            version: 1,
            label: "io.kontourai.station.desktop-nightly-service".into(),
            instance_id: app.instance_id.clone(),
            argv: vec![
                node_path(&app.host).to_string_lossy().into_owned(),
                app.host
                    .join("bin")
                    .join("station.mjs")
                    .to_string_lossy()
                    .into_owned(),
                "service".into(),
                "run".into(),
                format!("--instance={}", app.instance_id),
                format!("--base={home}"),
                "--port=3242".into(),
                "--ui-port=5274".into(),
                "--host=127.0.0.1".into(),
                "--allowed-origin=https://station.example".into(),
            ],
            working_directory: app.host.clone(),
            environment: BTreeMap::from([
                ("PATH".into(), path_list(&["/usr/bin", "/bin"])),
                ("STATION_SERVICE_MANAGED".into(), "1".into()),
            ]),
            stdout_path: logs.join("desktop-nightly-service-service.out.log"),
            stderr_path: logs.join("desktop-nightly-service-service.err.log"),
        }
    }

    fn safe(_: &Path) -> bool {
        true
    }

    fn check(app: &AppLaunchRecord, record: &ServiceRunRecord) -> Result<LaunchPlan> {
        plan(
            app,
            Some(&app.host),
            record,
            Some(root("/home/me").into_os_string()),
            &safe,
        )
    }

    #[test]
    fn a_verified_record_execs_the_host_node_by_absolute_path_with_an_allow_listed_environment() {
        let app = app();
        let plan = check(&app, &record(&app)).unwrap();
        assert_eq!(plan.program, node_path(&app.host));
        assert!(plan.program.is_absolute());
        assert_eq!(plan.cwd, app.host);
        assert_eq!(plan.args[1], OsString::from("service"));
        let keys: Vec<_> = plan.env.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(keys, ["HOME", "PATH", "STATION_SERVICE_MANAGED"]);
    }

    #[test]
    fn an_out_of_range_launcher_protocol_refuses_before_exec() {
        let mut app = app();
        for range in [
            ProtocolRange { min: 2, max: 3 },
            ProtocolRange { min: 0, max: 0 },
            ProtocolRange { min: 1, max: 0 },
        ] {
            app.launcher_protocol = range;
            assert_eq!(check(&app, &record(&app)), Err(LaunchRefusal::Protocol));
        }
        assert!(LaunchRefusal::Protocol
            .message()
            .contains("Update the Station app"));
        app.launcher_protocol = ProtocolRange { min: 0, max: 4 };
        assert!(check(&app, &record(&app)).is_ok());
    }

    #[test]
    fn a_host_that_failed_or_moved_from_production_verification_refuses() {
        let app = app();
        let elsewhere = root("/tmp/planted/active/station");
        for verified in [None, Some(elsewhere.as_path())] {
            assert_eq!(
                plan(&app, verified, &record(&app), None, &safe),
                Err(LaunchRefusal::HostChanged)
            );
        }
    }

    #[test]
    fn a_tampered_home_record_cannot_choose_the_program_home_instance_or_flags() {
        let app = app();
        let other_home = format!("--base={}", root("/tmp/other-home").display());
        let cases: Vec<Box<dyn Fn(&mut ServiceRunRecord)>> = vec![
            Box::new(|r| r.argv[0] = "node".into()),
            Box::new(|r| r.argv[0] = root("/usr/local/bin/node").display().to_string()),
            Box::new(|r| r.argv[1] = root("/tmp/evil.mjs").display().to_string()),
            Box::new(|r| r.argv[2] = "start".into()),
            Box::new(|r| r.argv[4] = "--instance=other".into()),
            Box::new(move |r| r.argv[5] = other_home.clone()),
            Box::new(|r| r.argv[8] = "--host=0.0.0.0".into()),
            Box::new(|r| r.argv[6] = "--port=0".into()),
            Box::new(|r| r.argv[9] = "--allowed-origin=javascript:alert(1)".into()),
            Box::new(|r| r.argv.push("--import=/tmp/evil.mjs".into())),
            Box::new(|r| r.argv.push("--port=4000".into())),
            Box::new(|r| {
                r.argv.retain(|a| !a.starts_with("--base="));
            }),
            Box::new(|r| r.working_directory = root("/tmp")),
        ];
        for (index, tamper) in cases.iter().enumerate() {
            let mut tampered = record(&app);
            tamper(&mut tampered);
            assert_eq!(
                check(&app, &tampered),
                Err(LaunchRefusal::Command),
                "case {index}"
            );
        }
        let mut relabeled = record(&app);
        relabeled.label = "io.kontourai.station.other".into();
        assert_eq!(check(&app, &relabeled), Err(LaunchRefusal::ServiceRecord));
        let mut logs = record(&app);
        logs.stderr_path = root("/Users/me/.zshrc");
        assert_eq!(check(&app, &logs), Err(LaunchRefusal::ServiceRecord));
    }

    #[test]
    fn the_home_record_cannot_inject_environment_or_a_writable_path_entry() {
        let app = app();
        for (key, value) in [
            ("NODE_OPTIONS", "--require=/tmp/evil.js".to_owned()),
            ("DYLD_INSERT_LIBRARIES", "/tmp/evil.dylib".to_owned()),
            ("STATION_ROOT", "relative/root".to_owned()),
            ("PATH", String::new()),
            ("PATH", path_list(&["relative/bin", "/usr/bin"])),
            ("PATH", path_list(&["/usr/bin", "/opt/../tmp"])),
            ("STATION_SERVICE_MANAGED", "0".to_owned()),
        ] {
            let mut tampered = record(&app);
            tampered.environment.insert(key.into(), value.clone());
            assert_eq!(
                check(&app, &tampered),
                Err(LaunchRefusal::Environment),
                "{key}={value}"
            );
        }
        let shared_dir = root("/tmp/shared");
        let writable = |path: &Path| path != shared_dir;
        let mut shared = record(&app);
        shared
            .environment
            .insert("PATH".into(), path_list(&["/tmp/shared", "/usr/bin"]));
        assert_eq!(
            plan(&app, Some(&app.host), &shared, None, &writable),
            Err(LaunchRefusal::Environment)
        );
    }

    #[test]
    fn an_unsafe_app_record_refuses() {
        let mut bad = app();
        bad.host = "relative/station".into();
        assert_eq!(check(&bad, &record(&app())), Err(LaunchRefusal::AppRecord));
        let mut bad = app();
        bad.channel = "dev".into();
        assert_eq!(check(&bad, &record(&app())), Err(LaunchRefusal::AppRecord));
        let mut bad = app();
        bad.instance_id = "../x".into();
        assert_eq!(check(&bad, &record(&app())), Err(LaunchRefusal::AppRecord));
    }

    #[test]
    fn the_agent_must_name_the_running_bundle_and_its_own_channel() {
        assert_eq!(
            bind_to_bundle(
                Some("io.kontourai.station.nightly"),
                "io.kontourai.station.nightly",
                "nightly"
            ),
            Ok("nightly")
        );
        for (bundle, identifier, channel) in [
            // The stable agent shipped in the nightly app.
            (
                Some("io.kontourai.station.nightly"),
                "io.kontourai.station",
                "stable",
            ),
            (
                Some("io.kontourai.station.nightly"),
                "io.kontourai.station.nightly",
                "stable",
            ),
            (
                Some("io.kontourai.station"),
                "io.kontourai.station",
                "nightly",
            ),
            (Some("com.example.other"), "com.example.other", "nightly"),
            (None, "io.kontourai.station", "stable"),
        ] {
            assert_eq!(
                bind_to_bundle(bundle, identifier, channel),
                Err(LaunchRefusal::Usage),
                "{bundle:?} {identifier} {channel}"
            );
        }
    }

    #[test]
    fn exec_rechecks_the_preview_mode_and_trust_evidence() {
        use crate::host_lifecycle::TrustEvidence;
        let qualified = TrustEvidence {
            cutover_verified: true,
            trust_qualified: true,
        };
        assert_eq!(check_enabled(true, qualified), Ok(()));
        for (intends, trust) in [
            (false, qualified),
            (true, TrustEvidence::default()),
            (
                true,
                TrustEvidence {
                    cutover_verified: true,
                    trust_qualified: false,
                },
            ),
        ] {
            assert_eq!(
                check_enabled(intends, trust),
                Err(LaunchRefusal::NotEnabled)
            );
        }
        // Today's default: the owner has not qualified #6019, so no launch
        // passes this gate anywhere.
        assert_eq!(
            check_enabled(
                true,
                TrustEvidence {
                    cutover_verified: true,
                    trust_qualified: crate::host_lifecycle::TRUST_QUALIFIED,
                }
            ),
            Err(LaunchRefusal::NotEnabled)
        );
    }

    #[test]
    fn launcher_arguments_come_only_from_the_bundled_property_list_shape() {
        let args = |list: &[&str]| list.iter().map(OsString::from).collect::<Vec<_>>();
        assert_eq!(
            parse_args(&args(&[
                LAUNCHER_FLAG,
                "--app-id=io.kontourai.station.nightly",
                "--channel=nightly"
            ])),
            Some(("io.kontourai.station.nightly".into(), "nightly".into()))
        );
        assert_eq!(parse_args(&args(&[LAUNCHER_FLAG])), None);
        assert_eq!(
            parse_args(&args(&[LAUNCHER_FLAG, "--channel=nightly", "--app-id=x"])),
            None
        );
    }

    #[cfg(unix)]
    #[test]
    fn private_records_must_be_owner_only_regular_files() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let path = dir.path().join("record.json");
        std::fs::write(&path, br#"{"digest":"x"}"#).unwrap();
        #[derive(Deserialize)]
        struct R {
            digest: String,
        }
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(read_private_json::<R>(&path).is_none());
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(read_private_json::<R>(&path).unwrap().digest, "x");
        let link = dir.path().join("link.json");
        symlink(&path, &link).unwrap();
        assert!(read_private_json::<R>(&link).is_none());
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o777)).unwrap();
        assert!(read_private_json::<R>(&path).is_none());
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        std::fs::write(dir.path().join("big.json"), vec![b' '; 70 * 1024]).unwrap();
        std::fs::set_permissions(
            dir.path().join("big.json"),
            std::fs::Permissions::from_mode(0o600),
        )
        .unwrap();
        assert!(read_private_json::<R>(&dir.path().join("big.json")).is_none());
        assert!(read_private_json::<R>(dir.path()).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn log_files_are_created_owner_only_and_a_planted_link_is_never_followed() {
        use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let logs = dir.path().join("logs");
        std::fs::create_dir(&logs).unwrap();
        std::fs::set_permissions(&logs, std::fs::Permissions::from_mode(0o700)).unwrap();
        let log = logs.join("desktop-nightly-service-service.err.log");
        assert!(open_private(&log, true).is_some());
        assert_eq!(std::fs::metadata(&log).unwrap().mode() & 0o777, 0o600);
        let target = dir.path().join("victim");
        std::fs::write(&target, b"keep").unwrap();
        let planted = logs.join("desktop-nightly-service-service.out.log");
        symlink(&target, &planted).unwrap();
        assert!(open_private(&planted, true).is_none());
        assert_eq!(std::fs::read(&target).unwrap(), b"keep");
        std::fs::set_permissions(&logs, std::fs::Permissions::from_mode(0o770)).unwrap();
        assert!(open_private(&log, true).is_none());
        std::fs::set_permissions(&logs, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
}
