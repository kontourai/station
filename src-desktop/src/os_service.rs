//! Operating-system supervisors for the desktop's background Station
//! (desktop host lifecycle L5, #6021).
//!
//! Policy stays in the verified host's `station service install`: the
//! `claimHostOwner` claim, manifest and rollback. This module only
//!
//! - builds that command from the host the app verified, by absolute path,
//!   with a cleared environment, never from a `station` or `node` on `PATH`;
//! - on macOS 13 and later, answers the CLI's registration call through
//!   `SMAppService` (the app is the only process that can register an agent
//!   whose property list is inside its own bundle);
//! - reports the platform gate: macOS 12 and earlier get app-only mode, and
//!   the explanation names `station service install` as the advanced route.
//!
//! Nothing here connects to the service. A Station the OS runs is reached
//! only through the pinned local listener (#6019, `pinned_local_service`),
//! and only after the person chooses it.

// The Settings, first-run and tray callers are staged separately (#6020,
// #6022); until they land, only the macOS entry points in `main.rs` and the
// tests reach this module.
#![cfg_attr(not(test), allow(dead_code))]

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// The argument the app's executable recognizes before Tauri starts.
pub(crate) const REGISTRATION_FLAG: &str = "--station-service-registration";

/// The fixed instance id of the app-managed background Station.
pub(crate) fn service_instance_id(channel: &str) -> Option<&'static str> {
    match channel {
        "stable" => Some("desktop-stable-service"),
        "nightly" => Some("desktop-nightly-service"),
        _ => None,
    }
}

/// `SMAppService.Status` plus the outcomes the CLI needs, with the exit
/// codes `service-smappservice.ts` maps (`REGISTRATION_EXIT`).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum AgentState {
    Enabled,
    Failed,
    RequiresApproval,
    NotFound,
    NotRegistered,
    Unsupported,
}

impl AgentState {
    pub(crate) fn exit_code(self) -> i32 {
        match self {
            Self::Enabled => 0,
            Self::Failed => 1,
            Self::RequiresApproval => 2,
            Self::NotFound => 3,
            Self::NotRegistered => 4,
            Self::Unsupported => 5,
        }
    }

    /// `SMAppServiceStatus` raw values: notRegistered 0, enabled 1,
    /// requiresApproval 2, notFound 3.
    pub(crate) fn from_status(raw: isize) -> Self {
        match raw {
            0 => Self::NotRegistered,
            1 => Self::Enabled,
            2 => Self::RequiresApproval,
            3 => Self::NotFound,
            _ => Self::Failed,
        }
    }

    /// What the app shows for a registered agent's state, with its remedy.
    /// `None` when there is nothing to explain.
    pub(crate) fn explanation(self) -> Option<&'static str> {
        match self {
            Self::Enabled | Self::NotRegistered => None,
            Self::RequiresApproval => Some("Station is set to keep running in the background, but macOS needs your approval. Open System Settings → General → Login Items and allow Station, or switch to “Only while the app is open”."),
            Self::NotFound => Some("This copy of the Station app does not include its background agent. Reinstall the Station app from a trusted source."),
            Self::Unsupported => Some(MACOS_12_EXPLANATION),
            Self::Failed => Some("Station could not read its background agent’s state. Try again, or switch to “Only while the app is open”."),
        }
    }
}

pub(crate) const MACOS_12_EXPLANATION: &str = "Keeping Station running after you close the app needs macOS 13 or later. On this Mac, Station runs only while the app is open. For a background Station, run `station service install` from the command line.";

/// L5's run-time gate. `major` is the running macOS major version.
pub(crate) fn macos_supports_background(major: u32) -> bool {
    major >= 13
}

/// The running macOS version's major number, from `kern.osproductversion`.
#[cfg(target_os = "macos")]
pub(crate) fn macos_major_version() -> Option<u32> {
    let mut buffer = [0u8; 32];
    let mut size = buffer.len();
    let name = c"kern.osproductversion";
    // SAFETY: the buffer and its length are valid for the duration of the call.
    let status = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            buffer.as_mut_ptr().cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if status != 0 || size == 0 || size > buffer.len() {
        return None;
    }
    parse_major(std::str::from_utf8(&buffer[..size]).ok()?)
}

pub(crate) fn parse_major(version: &str) -> Option<u32> {
    version
        .trim_end_matches('\0')
        .split('.')
        .next()?
        .parse()
        .ok()
}

/// Whether this platform offers background mode at all, and if not, why.
pub(crate) fn platform_background_support() -> Result<(), &'static str> {
    #[cfg(target_os = "macos")]
    {
        match macos_major_version() {
            Some(major) if macos_supports_background(major) => Ok(()),
            _ => Err(MACOS_12_EXPLANATION),
        }
    }
    #[cfg(any(target_os = "windows", target_os = "linux"))]
    {
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        Err("Background mode is unavailable on this platform.")
    }
}

/// `SMAppService` through the Objective-C runtime. The class is absent before
/// macOS 13, which makes [`AgentState::Unsupported`] the only answer there.
#[cfg(target_os = "macos")]
pub(crate) mod smappservice {
    use super::AgentState;
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2_foundation::NSString;

    #[link(name = "ServiceManagement", kind = "framework")]
    extern "C" {}

    fn class() -> Option<&'static AnyClass> {
        AnyClass::get(c"SMAppService")
    }

    fn agent(label: &str) -> Option<Retained<AnyObject>> {
        let class = class()?;
        let name = NSString::from_str(&format!("{label}.plist"));
        // SAFETY: `agentServiceWithPlistName:` takes an NSString and returns
        // an autoreleased SMAppService (never nil for a well-formed name).
        unsafe { msg_send![class, agentServiceWithPlistName: &*name] }
    }

    pub(crate) fn status(label: &str) -> AgentState {
        let Some(service) = agent(label) else {
            return AgentState::Unsupported;
        };
        // SAFETY: `status` is a read-only NSInteger property.
        let raw: isize = unsafe { msg_send![&*service, status] };
        AgentState::from_status(raw)
    }

    fn call(label: &str, register: bool) -> AgentState {
        let Some(service) = agent(label) else {
            return AgentState::Unsupported;
        };
        let mut error: *mut AnyObject = std::ptr::null_mut();
        // SAFETY: both selectors take an `NSError **` and return BOOL.
        let ok: Bool = unsafe {
            if register {
                msg_send![&*service, registerAndReturnError: &mut error]
            } else {
                msg_send![&*service, unregisterAndReturnError: &mut error]
            }
        };
        if ok.as_bool() {
            return if register {
                status(label)
            } else {
                AgentState::Enabled
            };
        }
        // An already-unregistered agent is the desired end state.
        if !register && status(label) == AgentState::NotRegistered {
            return AgentState::Enabled;
        }
        match status(label) {
            AgentState::RequiresApproval => AgentState::RequiresApproval,
            AgentState::NotFound => AgentState::NotFound,
            _ => AgentState::Failed,
        }
    }

    pub(crate) fn register(label: &str) -> AgentState {
        call(label, true)
    }

    pub(crate) fn unregister(label: &str) -> AgentState {
        call(label, false)
    }

    /// Opens System Settings → Login Items for a remedy.
    pub(crate) fn open_login_items() {
        if let Some(class) = class() {
            // SAFETY: class method with no arguments and no result.
            let _: () = unsafe { msg_send![class, openSystemSettingsLoginItems] };
        }
    }

    pub(crate) fn bundle_identifier() -> Option<String> {
        let class = AnyClass::get(c"NSBundle")?;
        // SAFETY: `mainBundle` and `bundleIdentifier` are read-only.
        let bundle: Option<Retained<AnyObject>> = unsafe { msg_send![class, mainBundle] };
        let identifier: Option<Retained<NSString>> =
            unsafe { msg_send![&*bundle?, bundleIdentifier] };
        Some(identifier?.to_string())
    }
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) struct RegistrationRequest {
    pub(crate) operation: &'static str,
    pub(crate) label: String,
}

/// Parses `--station-service-registration <register|unregister|status>
/// --label=<label>`. Anything else is not a registration call.
pub(crate) fn parse_registration(args: &[OsString]) -> Option<RegistrationRequest> {
    let [flag, operation, label] = args else {
        return None;
    };
    if flag != REGISTRATION_FLAG {
        return None;
    }
    let operation = match operation.to_str()? {
        "register" => "register",
        "unregister" => "unregister",
        "status" => "status",
        _ => return None,
    };
    let label = label.to_str()?.strip_prefix("--label=")?.to_owned();
    Some(RegistrationRequest { operation, label })
}

/// The label this app may register: its own channel's service, nothing else.
pub(crate) fn expected_label(identifier: &str) -> Option<String> {
    let channel = crate::channel_ports_generated::desktop_channel_from_identifier(identifier)?;
    Some(crate::service_launcher::service_label(service_instance_id(
        channel,
    )?))
}

/// Decides a registration call. `preview_enabled` is the desktop-shell
/// lifecycle preview for this app's channel: registering requires it, while
/// status and unregister stay available so a person can always undo.
pub(crate) fn decide_registration(
    request: &RegistrationRequest,
    expected: Option<&str>,
    preview_enabled: bool,
    supported: bool,
) -> Result<&'static str, AgentState> {
    if expected != Some(request.label.as_str()) {
        return Err(AgentState::NotFound);
    }
    if !supported {
        return Err(AgentState::Unsupported);
    }
    if request.operation == "register" && !preview_enabled {
        return Err(AgentState::Unsupported);
    }
    Ok(request.operation)
}

/// Registration-call entry point. `None` when the process was not started
/// for a registration call.
#[cfg(target_os = "macos")]
pub(crate) fn run_registration_if_requested(args: &[OsString]) -> Option<i32> {
    if args.first().map(|a| a.as_os_str()) != Some(std::ffi::OsStr::new(REGISTRATION_FLAG)) {
        return None;
    }
    let Some(request) = parse_registration(args) else {
        return Some(AgentState::Failed.exit_code());
    };
    let identifier = smappservice::bundle_identifier();
    let expected = identifier.as_deref().and_then(expected_label);
    // Registering needs the device preview and the #6019 trust evidence.
    let preview = identifier
        .as_deref()
        .is_some_and(crate::host_lifecycle::registration_enabled_for);
    // Only the app-only build installs a host the agent could run.
    let supported = cfg!(feature = "managed-host") && platform_background_support().is_ok();
    let state = match decide_registration(&request, expected.as_deref(), preview, supported) {
        Err(state) => state,
        Ok("register") => smappservice::register(&request.label),
        Ok("unregister") => smappservice::unregister(&request.label),
        Ok(_) => smappservice::status(&request.label),
    };
    Some(state.exit_code())
}

/// One `station service` action, run by the verified host's own Node.
#[derive(Debug, Eq, PartialEq)]
pub(crate) struct HostServiceCommand {
    pub(crate) program: PathBuf,
    pub(crate) args: Vec<OsString>,
    pub(crate) cwd: PathBuf,
    pub(crate) env: Vec<(String, OsString)>,
}

/// The environment `station service` needs to reach the user's supervisor
/// and login shell, and nothing else. No `NODE_*`, no credentials.
const ENV_ALLOW: &[&str] = &[
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "TMPDIR",
    "LANG",
    // systemd --user needs both to reach the user manager.
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    // Task Scheduler and per-user paths on Windows.
    "USERPROFILE",
    "USERNAME",
    "USERDOMAIN",
    "APPDATA",
    "LOCALAPPDATA",
    "SystemRoot",
    "WINDIR",
    "TEMP",
    "TMP",
    "ComSpec",
];

pub(crate) struct HostServiceSpec<'a> {
    /// Canonical `active/station` of the verified host.
    pub(crate) host: &'a Path,
    pub(crate) home: &'a Path,
    pub(crate) channel: &'a str,
    pub(crate) action: &'a str,
    pub(crate) port: u16,
    pub(crate) ui_port: u16,
    /// The app's own executable; set only for the macOS app-owned backend.
    pub(crate) registration_helper: Option<&'a Path>,
}

/// Builds `station service <action>` for the verified host. Refuses a
/// relative host or home, and any action outside the lifecycle's own.
pub(crate) fn host_service_command(
    spec: &HostServiceSpec<'_>,
    inherited: impl Fn(&str) -> Option<OsString>,
) -> Result<HostServiceCommand, &'static str> {
    const REFUSED: &str = "Station could not prepare the background service command.";
    if !spec.host.is_absolute()
        || !spec.home.is_absolute()
        || !matches!(
            spec.action,
            "install" | "uninstall" | "status" | "stop" | "start"
        )
    {
        return Err(REFUSED);
    }
    let instance = service_instance_id(spec.channel).ok_or(REFUSED)?;
    let program = if cfg!(windows) {
        spec.host.join("runtime").join("node.exe")
    } else {
        spec.host.join("runtime").join("bin").join("node")
    };
    let mut args: Vec<OsString> = vec![
        spec.host.join("bin").join("station.mjs").into_os_string(),
        "service".into(),
        spec.action.into(),
        format!("--instance={instance}").into(),
        {
            let mut base = OsString::from("--base=");
            base.push(spec.home.as_os_str());
            base
        },
    ];
    if spec.action == "install" {
        args.push(format!("--port={}", spec.port).into());
        args.push(format!("--ui-port={}", spec.ui_port).into());
    }
    if let Some(helper) = spec.registration_helper {
        if !helper.is_absolute() {
            return Err(REFUSED);
        }
        args.push("--os-backend=smappservice".into());
        let mut flag = OsString::from("--registration-helper=");
        flag.push(helper.as_os_str());
        args.push(flag);
    }
    let mut env: Vec<(String, OsString)> = ENV_ALLOW
        .iter()
        .filter_map(|key| inherited(key).map(|value| ((*key).to_owned(), value)))
        .collect();
    // The CLI runs subprocesses (launchctl, systemctl, schtasks, plutil) by
    // name; give it only the system directories, never the user's PATH.
    env.push((
        "PATH".to_owned(),
        if cfg!(windows) {
            let root = inherited("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
            let mut path = root.clone();
            path.push("\\System32;");
            path.push(&root);
            path
        } else {
            "/usr/bin:/bin:/usr/sbin:/sbin".into()
        },
    ));
    Ok(HostServiceCommand {
        program,
        args,
        cwd: spec.host.to_owned(),
        env,
    })
}

/// Runs a prepared command with a deadline and returns its exit status.
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub(crate) fn run_host_service(
    command: &HostServiceCommand,
    seconds: u64,
) -> Result<(), &'static str> {
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    const FAILED: &str = "Station could not change its background service. Check the desktop logs, then try again or keep Station running only while the app is open.";
    let mut process = Command::new(&command.program);
    process
        .args(&command.args)
        .current_dir(&command.cwd)
        .env_clear()
        .envs(command.env.iter().map(|(k, v)| (k.as_str(), v.as_os_str())))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    crate::apply_no_window(&mut process);
    let mut child = process.spawn().map_err(|_| FAILED)?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(_)) => return Err(FAILED),
            Ok(None) if start.elapsed() < Duration::from_secs(seconds) => {
                std::thread::sleep(Duration::from_millis(50))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(FAILED);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_macos_version_gate_offers_background_only_on_13_and_later() {
        assert!(!macos_supports_background(11));
        assert!(!macos_supports_background(12));
        assert!(macos_supports_background(13));
        assert!(macos_supports_background(26));
        assert_eq!(parse_major("12.7.6\0"), Some(12));
        assert_eq!(parse_major("26.2"), Some(26));
        assert_eq!(parse_major("garbage"), None);
        assert!(MACOS_12_EXPLANATION.contains("station service install"));
        assert_eq!(
            AgentState::Unsupported.explanation(),
            Some(MACOS_12_EXPLANATION)
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_real_version_gate_reads_this_mac() {
        // A simulated macOS 12 is the pure gate above; this reaches the
        // sysctl the app uses at run time.
        let major = macos_major_version().expect("kern.osproductversion");
        assert!(major >= 10);
        assert_eq!(
            platform_background_support().is_ok(),
            macos_supports_background(major)
        );
    }

    #[test]
    fn each_bundled_agent_runs_only_the_launcher_for_its_own_app_and_channel() {
        for (identifier, channel, plist) in [
            (
                "io.kontourai.station",
                "stable",
                include_str!("../launch-agents/io.kontourai.station.desktop-stable-service.plist"),
            ),
            (
                "io.kontourai.station.nightly",
                "nightly",
                include_str!("../launch-agents/io.kontourai.station.desktop-nightly-service.plist"),
            ),
        ] {
            let label = expected_label(identifier).unwrap();
            assert!(plist.contains(&format!("<key>Label</key><string>{label}</string>")));
            for argument in [
                crate::service_launcher::LAUNCHER_FLAG.to_owned(),
                format!("--app-id={identifier}"),
                format!("--channel={channel}"),
            ] {
                assert!(
                    plist.contains(&format!("<string>{argument}</string>")),
                    "{argument}"
                );
            }
            // No environment, working directory or program path from the
            // plist: the launcher builds those from verified records.
            assert!(!plist.contains("EnvironmentVariables"));
            assert!(!plist.contains("<key>Program</key>"));
        }
    }

    #[test]
    fn exit_codes_match_the_cli_mapping() {
        // packages/cli/src/commands/service-smappservice.ts REGISTRATION_EXIT
        let source = include_str!("../../packages/cli/src/commands/service-smappservice.ts");
        for (state, name) in [
            (AgentState::Enabled, "enabled"),
            (AgentState::Failed, "failed"),
            (AgentState::RequiresApproval, "requiresApproval"),
            (AgentState::NotFound, "notFound"),
            (AgentState::NotRegistered, "notRegistered"),
            (AgentState::Unsupported, "unsupported"),
        ] {
            assert!(
                source.contains(&format!("{name}: {},", state.exit_code())),
                "{name}"
            );
        }
        assert!(source.contains(&format!("'{REGISTRATION_FLAG}'")));
        assert_eq!(AgentState::from_status(2), AgentState::RequiresApproval);
        assert!(AgentState::RequiresApproval
            .explanation()
            .unwrap()
            .contains("Login Items"));
    }

    #[test]
    fn registration_calls_accept_only_this_apps_label_and_need_the_preview_to_register() {
        let args = |list: &[&str]| list.iter().map(OsString::from).collect::<Vec<_>>();
        let request = parse_registration(&args(&[
            REGISTRATION_FLAG,
            "register",
            "--label=io.kontourai.station.desktop-nightly-service",
        ]))
        .unwrap();
        let expected = expected_label("io.kontourai.station.nightly");
        assert_eq!(
            expected.as_deref(),
            Some("io.kontourai.station.desktop-nightly-service")
        );
        assert_eq!(
            decide_registration(&request, expected.as_deref(), true, true),
            Ok("register")
        );
        assert_eq!(
            decide_registration(&request, expected.as_deref(), false, true),
            Err(AgentState::Unsupported)
        );
        assert_eq!(
            decide_registration(&request, expected.as_deref(), true, false),
            Err(AgentState::Unsupported)
        );
        // The stable app cannot register the nightly agent, or any other.
        assert_eq!(
            decide_registration(
                &request,
                expected_label("io.kontourai.station").as_deref(),
                true,
                true
            ),
            Err(AgentState::NotFound)
        );
        let undo = RegistrationRequest {
            operation: "unregister",
            label: request.label.clone(),
        };
        assert_eq!(
            decide_registration(&undo, expected.as_deref(), false, true),
            Ok("unregister")
        );
        assert!(
            parse_registration(&args(&[REGISTRATION_FLAG, "kickstart", "--label=x"])).is_none()
        );
        assert!(parse_registration(&args(&[REGISTRATION_FLAG, "register"])).is_none());
    }

    #[test]
    fn the_host_command_runs_the_verified_node_by_absolute_path_with_an_allow_listed_environment() {
        let root = if cfg!(windows) { "C:\\data" } else { "/data" };
        let host = Path::new(root).join("managed-host/nightly/active/station");
        let home = Path::new(root).join("home");
        let helper = Path::new(root).join("Station.app/Contents/MacOS/station");
        let inherited = |key: &str| match key {
            "HOME" => Some(OsString::from("/Users/me")),
            "XDG_RUNTIME_DIR" => Some(OsString::from("/run/user/501")),
            "NODE_OPTIONS" | "PATH" | "STATION_TOKEN" => Some(OsString::from("evil")),
            _ => None,
        };
        let command = host_service_command(
            &HostServiceSpec {
                host: &host,
                home: &home,
                channel: "nightly",
                action: "install",
                port: 38141,
                ui_port: 38000,
                registration_helper: Some(&helper),
            },
            inherited,
        )
        .unwrap();
        assert!(command.program.is_absolute());
        assert!(command.program.starts_with(&host));
        assert_eq!(command.cwd, host);
        let args: Vec<String> = command
            .args
            .iter()
            .map(|a| a.to_string_lossy().into_owned())
            .collect();
        assert_eq!(args[1..3], ["service", "install"]);
        assert!(args.contains(&"--instance=desktop-nightly-service".to_owned()));
        assert!(args.contains(&"--os-backend=smappservice".to_owned()));
        assert!(args.iter().any(|a| a.starts_with("--registration-helper=")));
        let keys: Vec<_> = command.env.iter().map(|(k, _)| k.as_str()).collect();
        assert!(keys.contains(&"HOME") && keys.contains(&"XDG_RUNTIME_DIR"));
        assert!(!keys.contains(&"NODE_OPTIONS") && !keys.contains(&"STATION_TOKEN"));
        let path = &command.env.iter().find(|(k, _)| k == "PATH").unwrap().1;
        assert_ne!(path, &OsString::from("evil"));

        for bad in [
            HostServiceSpec {
                host: Path::new("relative"),
                home: &home,
                channel: "nightly",
                action: "install",
                port: 1,
                ui_port: 2,
                registration_helper: None,
            },
            HostServiceSpec {
                host: &host,
                home: &home,
                channel: "nightly",
                action: "run",
                port: 1,
                ui_port: 2,
                registration_helper: None,
            },
            HostServiceSpec {
                host: &host,
                home: &home,
                channel: "dev",
                action: "status",
                port: 1,
                ui_port: 2,
                registration_helper: None,
            },
        ] {
            assert!(host_service_command(&bad, |_| None).is_err());
        }
    }
}
