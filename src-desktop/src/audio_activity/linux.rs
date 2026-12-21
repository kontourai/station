//! Local stream metadata only. Prefer a single PipeWire graph snapshot, falling
//! back to PulseAudio on desktops without the PipeWire tools or socket.
mod pipewire;
use super::Activity;
use serde_json::{Map, Value};
use std::{
    collections::HashSet,
    ffi::OsString,
    io::Read,
    os::unix::fs::{FileTypeExt, MetadataExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

const PACTL: &str = "/usr/bin/pactl";
/// One budget for both listings, so a sample never blocks the caller longer.
const TIMEOUT: Duration = Duration::from_secs(2);
const LIMIT: u64 = 1 << 20;
const UNAVAILABLE: &str = "Activity unavailable";

/// Cheap filesystem checks only, safe on the capability-report path. A server
/// that answers badly still fails `sample`.
pub(super) fn available() -> bool {
    pipewire::available()
        || (trusted_binary(Path::new(PACTL))
            && endpoint(std::env::var_os("XDG_RUNTIME_DIR"), euid()).is_some())
}

pub(super) fn sample() -> Result<Activity, &'static str> {
    if pipewire::available() {
        return pipewire::sample();
    }
    if !trusted_binary(Path::new(PACTL)) {
        return Err(UNAVAILABLE);
    }
    let socket = endpoint(std::env::var_os("XDG_RUNTIME_DIR"), euid()).ok_or(UNAVAILABLE)?;
    let deadline = Instant::now() + TIMEOUT;
    // Streams first: a source that appears afterwards is simply unmatched.
    let outputs = list(&socket, "source-outputs", deadline)?;
    let sources = list(&socket, "sources", deadline)?;
    classify(&sources, &outputs).ok_or(UNAVAILABLE)
}

fn euid() -> u32 {
    // SAFETY: geteuid has no preconditions and cannot fail.
    unsafe { libc::geteuid() }
}

/// Root-owned regular file (not a symlink) whose ancestors only root can
/// change, so nobody else can swap the program between check and exec.
fn trusted_binary(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|file| root_program(file.file_type().is_file(), file.uid(), file.mode()))
        && root_ancestors(path)
}
fn root_program(regular: bool, uid: u32, mode: u32) -> bool {
    regular && uid == 0 && mode & 0o022 == 0 && mode & 0o111 != 0
}
fn root_ancestors(path: &Path) -> bool {
    path.ancestors().skip(1).all(|dir| {
        dir.symlink_metadata()
            .is_ok_and(|meta| meta.is_dir() && meta.uid() == 0 && meta.mode() & 0o022 == 0)
    })
}

/// The caller's own local Pulse socket. Never PULSE_SERVER, client.conf or a
/// remote server, and an explicit server disables daemon autospawn.
fn endpoint(runtime: Option<OsString>, uid: u32) -> Option<String> {
    let runtime = PathBuf::from(runtime?);
    if !runtime.is_absolute() {
        return None;
    }
    let private = |dir: &Path| {
        dir.symlink_metadata()
            .is_ok_and(|meta| meta.is_dir() && meta.uid() == uid && meta.mode() & 0o022 == 0)
    };
    let pulse = runtime.join("pulse");
    let socket = pulse.join("native");
    let owned_socket = socket
        .symlink_metadata()
        .is_ok_and(|meta| meta.file_type().is_socket() && meta.uid() == uid);
    if !private(&runtime) || !private(&pulse) || !owned_socket {
        return None;
    }
    Some(format!("unix:{}", socket.to_str()?))
}

fn list(server: &str, kind: &str, deadline: Instant) -> Result<Value, &'static str> {
    let mut command = Command::new(PACTL);
    command.args(["-s", server, "-f", "json", "list", kind]);
    let bytes = run(command, deadline, LIMIT).ok_or(UNAVAILABLE)?;
    serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)
}

/// Runs without a shell on a minimal environment. Returns stdout only for a
/// successful exit within `deadline` and `limit` bytes, otherwise kills the
/// child and returns nothing.
fn run(mut command: Command, deadline: Instant, limit: u64) -> Option<Vec<u8>> {
    command.env_clear().env("LC_ALL", "C");
    // HOME and XDG_CONFIG_HOME locate the cookie. C locale keeps numbers valid JSON.
    for key in ["HOME", "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR"] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let read = stdout.take(limit + 1).read_to_end(&mut bytes);
        let _ = sender.send(read.ok().map(|_| bytes));
    });
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    let remaining = deadline.saturating_duration_since(Instant::now());
    let bytes = receiver
        .recv_timeout(remaining.max(Duration::from_millis(50)))
        .ok()??;
    (status.success() && bytes.len() as u64 <= limit).then_some(bytes)
}

fn text<'a>(object: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    object.get(key)?.as_str()
}
fn property<'a>(object: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    object.get("properties")?.as_object()?.get(key)?.as_str()
}
fn index(value: Option<&Value>) -> Option<u64> {
    match value? {
        Value::Number(number) => number.as_u64(),
        Value::String(text) => text.parse().ok(),
        _ => None,
    }
}

/// Indices of running, device-backed capture sources. Monitors, unknown
/// shapes and virtual sources without a device API are not microphones.
fn live_sources(sources: &[Value]) -> HashSet<u64> {
    sources
        .iter()
        .filter_map(Value::as_object)
        .filter(|source| {
            let monitor = match source.get("monitor_of_sink") {
                None | Some(Value::Null) => false,
                Some(Value::String(sink)) => !sink.is_empty() && sink != "n/a",
                Some(_) => true,
            };
            !monitor
                && text(source, "state").is_some_and(|state| state.eq_ignore_ascii_case("running"))
                && !text(source, "name").is_some_and(|name| name.ends_with(".monitor"))
                && property(source, "device.class") != Some("monitor")
                && property(source, "device.api").is_some_and(|api| !api.is_empty())
        })
        .filter_map(|source| index(source.get("index")))
        .collect()
}

#[derive(Debug, PartialEq)]
enum Family {
    Browser,
    Communication,
}

/// Exact executable names for the macOS families. `application.process.binary`
/// is client-reported, so treat matches as indicators, not identity.
fn family(binary: &str) -> Option<Family> {
    match binary.to_ascii_lowercase().as_str() {
        "chrome"
        | "google-chrome"
        | "google-chrome-stable"
        | "google-chrome-beta"
        | "chromium"
        | "chromium-browser"
        | "firefox"
        | "firefox-bin"
        | "firefox-esr"
        | "msedge"
        | "brave"
        | "brave-browser" => Some(Family::Browser),
        "zoom" | "teams" | "teams-for-linux" | "slack" | "discord" | "webex"
        | "ciscocollabhost" => Some(Family::Communication),
        _ => None,
    }
}

/// `None` means the listings are not the expected JSON arrays.
fn classify(sources: &Value, outputs: &Value) -> Option<Activity> {
    let live = live_sources(sources.as_array()?);
    let mut result = Activity::default();
    for output in outputs.as_array()?.iter().filter_map(Value::as_object) {
        let flag = |key: &str| property(output, key) == Some("true");
        let capturing = output.get("corked") == Some(&Value::Bool(false))
            && index(output.get("source")).is_some_and(|source| live.contains(&source))
            && !text(output, "driver")
                .is_some_and(|driver| driver.to_ascii_lowercase().contains("loopback"))
            && !flag("stream.monitor")
            && !flag("stream.capture.sink")
            && !flag("node.loopback");
        if !capturing {
            continue;
        }
        match property(output, "application.process.binary").and_then(family) {
            Some(Family::Browser) => result.browser = true,
            Some(Family::Communication) => result.communication = true,
            None => {}
        }
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::os::unix::{fs::PermissionsExt, net::UnixListener};

    fn mic(index: u64) -> Value {
        json!({"index": index, "state": "RUNNING", "name": "alsa_input.usb-mic",
            "monitor_of_sink": null, "properties": {"device.api": "alsa", "device.class": "sound"}})
    }
    fn stream(source: u64, binary: &str) -> Value {
        json!({"index": 90, "driver": "protocol-native.c", "source": source, "corked": false,
            "properties": {"application.process.binary": binary, "application.process.id": "4242"}})
    }
    fn activity(sources: Value, outputs: Value) -> Activity {
        classify(&sources, &outputs).expect("well-formed listings")
    }
    fn both() -> Activity {
        let mut both = Activity::default();
        both.browser = true;
        both.communication = true;
        both
    }

    #[test]
    fn live_uncorked_known_clients_set_only_their_family() {
        let found = activity(
            json!([mic(1)]),
            json!([stream(1, "firefox"), stream(1, "Slack")]),
        );
        assert_eq!(found, both());
        let browser = activity(json!([mic(1)]), json!([stream(1, "chrome")]));
        assert!(browser.browser && !browser.communication);
    }

    #[test]
    fn unknown_lookalike_and_station_clients_are_ignored() {
        let outputs = json!([stream(1, "station"), stream(1, "firefox-fake"), stream(1, "/usr/bin/zoom"),
            stream(1, "rogue-slack"), {"index": 3, "source": 1, "corked": false, "properties": {}}]);
        assert_eq!(activity(json!([mic(1)]), outputs), Activity::default());
    }

    #[test]
    fn corked_monitor_loopback_idle_and_virtual_inputs_are_excluded() {
        let mut corked = stream(1, "firefox");
        corked["corked"] = json!(true);
        let mut missing_cork = stream(1, "firefox");
        missing_cork.as_object_mut().unwrap().remove("corked");
        let mut loopback = stream(1, "zoom");
        loopback["driver"] = json!("module-loopback.c");
        let mut capture_sink = stream(1, "zoom");
        capture_sink["properties"]["stream.capture.sink"] = json!("true");
        let mut node_loopback = stream(1, "zoom");
        node_loopback["properties"]["node.loopback"] = json!("true");
        let outputs = json!([corked, missing_cork, loopback, capture_sink, node_loopback]);
        assert_eq!(activity(json!([mic(1)]), outputs), Activity::default());

        let mut monitor = mic(2);
        monitor["monitor_of_sink"] = json!("alsa_output.speakers");
        let mut named_monitor = mic(3);
        named_monitor["name"] = json!("alsa_output.speakers.monitor");
        let mut class_monitor = mic(4);
        class_monitor["properties"]["device.class"] = json!("monitor");
        let mut idle = mic(5);
        idle["state"] = json!("SUSPENDED");
        let mut virtual_source = mic(6);
        virtual_source["properties"] = json!({"device.class": "filter"});
        let sources = json!([monitor, named_monitor, class_monitor, idle, virtual_source]);
        let outputs: Vec<Value> = (2..=7).map(|source| stream(source, "firefox")).collect();
        assert_eq!(
            activity(sources, Value::Array(outputs)),
            Activity::default()
        );
    }

    #[test]
    fn pactl_text_monitor_marker_and_string_indices_are_understood() {
        let mut source = mic(7);
        source["monitor_of_sink"] = json!("n/a");
        source["index"] = json!("7");
        let found = activity(
            json!([source]),
            json!([stream(7, "discord"), stream(7, "msedge")]),
        );
        assert_eq!(found, both());
    }

    #[test]
    fn unexpected_listing_shapes_are_unavailable_not_inactive() {
        assert!(classify(&json!({"sources": []}), &json!([])).is_none());
        assert!(classify(&json!([]), &json!("source-outputs")).is_none());
        assert_eq!(classify(&json!([]), &json!([])), Some(Activity::default()));
    }

    #[test]
    fn only_root_owned_unwritable_regular_binaries_are_trusted() {
        assert!(root_program(true, 0, 0o100755));
        assert!(!root_program(false, 0, 0o040755), "symlink or directory");
        assert!(!root_program(true, 1000, 0o100755), "not root-owned");
        assert!(!root_program(true, 0, 0o100775), "group-writable");
        assert!(!root_program(true, 0, 0o100757), "world-writable");
        assert!(!root_program(true, 0, 0o100644), "not executable");

        let system = Path::new("/usr/bin/env");
        if system.symlink_metadata().is_ok_and(|meta| meta.is_file()) {
            assert!(root_ancestors(system) && trusted_binary(system));
        }
        let dir = tempfile::tempdir().unwrap();
        // Canonical, so a symlinked temp root (macOS /var) cannot mask the owner check.
        let own = dir.path().canonicalize().unwrap().join("pactl");
        std::fs::write(&own, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&own, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(
            !root_ancestors(&own),
            "a user-owned directory can swap the program"
        );
        assert!(!trusted_binary(&own));
        let link = dir.path().join("link");
        std::os::unix::fs::symlink("/usr/bin/env", &link).unwrap();
        assert!(!trusted_binary(&link), "a symlink must not be trusted");
        assert!(!trusted_binary(Path::new("/nonexistent/pactl")));
    }

    #[test]
    fn endpoint_requires_a_private_owned_local_socket() {
        let uid = euid();
        let runtime = tempfile::tempdir().unwrap();
        let root = runtime.path();
        std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o700)).unwrap();
        let runtime_var = Some(root.as_os_str().to_owned());
        assert_eq!(endpoint(runtime_var.clone(), uid), None, "no socket yet");
        let pulse = root.join("pulse");
        std::fs::create_dir(&pulse).unwrap();
        std::fs::set_permissions(&pulse, std::fs::Permissions::from_mode(0o700)).unwrap();
        std::fs::write(pulse.join("native"), "").unwrap();
        assert_eq!(
            endpoint(runtime_var.clone(), uid),
            None,
            "regular file is not a socket"
        );
        std::fs::remove_file(pulse.join("native")).unwrap();
        let _listener = UnixListener::bind(pulse.join("native")).unwrap();
        let expected = format!("unix:{}", pulse.join("native").display());
        assert_eq!(endpoint(runtime_var.clone(), uid), Some(expected));
        assert_eq!(
            endpoint(runtime_var.clone(), uid.wrapping_add(1)),
            None,
            "foreign owner"
        );
        std::fs::set_permissions(&pulse, std::fs::Permissions::from_mode(0o777)).unwrap();
        assert_eq!(
            endpoint(runtime_var, uid),
            None,
            "shared writable directory"
        );
        assert_eq!(endpoint(Some("relative/run".into()), uid), None);
        assert_eq!(endpoint(None, uid), None);
    }

    fn shell(script: &str) -> Command {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", script]);
        command
    }
    fn soon() -> Instant {
        Instant::now() + Duration::from_secs(5)
    }

    #[test]
    fn runner_returns_bounded_output_of_successful_exits_only() {
        assert_eq!(
            run(shell("printf '[]'"), soon(), 16).as_deref(),
            Some(&b"[]"[..])
        );
        assert_eq!(run(shell("printf '[]'; exit 1"), soon(), 16), None);
        assert_eq!(run(shell("head -c 4096 /dev/zero"), soon(), 16), None);
        assert_eq!(run(Command::new("/nonexistent/pactl"), soon(), 16), None);
    }

    #[test]
    fn runner_kills_a_stalled_child_at_the_deadline() {
        let started = Instant::now();
        let deadline = started + Duration::from_millis(200);
        assert_eq!(run(shell("exec sleep 30"), deadline, 16), None);
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "stalled child must not block sampling"
        );
    }

    #[test]
    fn runner_passes_only_the_minimal_environment() {
        // Shells synthesize PATH, PWD and similar, so probe an ordinary inherited name.
        let shell_managed = [
            "HOME",
            "XDG_CONFIG_HOME",
            "XDG_RUNTIME_DIR",
            "LC_ALL",
            "PATH",
            "PWD",
            "OLDPWD",
            "SHLVL",
            "_",
        ];
        let inherited = std::env::vars().map(|(key, _)| key).find(|key| {
            !shell_managed.contains(&key.as_str())
                && key
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
                && !key.starts_with(|first: char| first.is_ascii_digit())
        });
        let Some(key) = inherited else { return };
        let script = format!("printf '%s|%s' \"$LC_ALL\" \"${{{key}-unset}}\"");
        assert_eq!(
            run(shell(&script), soon(), 256).as_deref(),
            Some(&b"C|unset"[..]),
            "{key} leaked"
        );
    }

    #[test]
    fn availability_and_sampling_agree_without_panicking() {
        if !available() {
            assert_eq!(sample().err(), Some(UNAVAILABLE));
        }
    }
}
