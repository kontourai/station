//! The desktop owns executable selection. Only a new read-only pairing may
//! be requested here. The other app launches the stdio server itself.
use serde::Serialize;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, Manager};

#[derive(Serialize)]
pub(crate) struct Launch {
    command: PathBuf,
    script: PathBuf,
    root: PathBuf,
}

fn installed(app_executable: &Path, resources: &Path) -> Option<Launch> {
    let command = crate::desktop_node_executable(app_executable, false).ok()?;
    let script = resources.join("dist-server").join("station-mcp.js");
    for file in [&command, &script] {
        if !file.is_absolute() || !file.symlink_metadata().ok()?.is_file() {
            return None;
        }
    }
    Some(Launch {
        command,
        script,
        root: crate::service_state::resolve_station_root(),
    })
}

fn pair(
    launch: &Launch,
    origin: &str,
    name: &str,
    number: Channel<String>,
) -> Result<(), &'static str> {
    static PAIRING: Mutex<()> = Mutex::new(());
    let _guard = PAIRING.try_lock().map_err(|_| "busy")?;
    let mut command = Command::new(&launch.command);
    command
        .arg(&launch.script)
        .args(["pair", origin, name])
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env("STATION_ROOT", &launch.root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(crate::CREATE_NO_WINDOW);
    }
    let mut child = command.spawn().map_err(|_| "unavailable")?;
    let mut output = child.stdout.take().expect("piped stdout");
    let reader = std::thread::spawn(move || {
        let mut digits = [0; 6];
        output.read_exact(&mut digits).map_err(|_| "pairing")?;
        if !digits.iter().all(u8::is_ascii_digit) {
            return Err("pairing");
        }
        number
            .send(String::from_utf8_lossy(&digits).into_owned())
            .map_err(|_| "pairing")
    });
    // Give the 120s approval window time for the final keyring transaction.
    let status = crate::wait_for_registry_bridge_child(
        &mut child,
        "pair",
        Duration::from_secs(160),
        &Mutex::new(Instant::now()),
    );
    reader.join().map_err(|_| "pairing")??;
    if !status.is_ok_and(|exit| exit.success()) {
        return Err("pairing");
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn station_conversation_mcp(
    webview: tauri::Webview,
    station: String,
    profile: Option<String>,
    on_number: Option<tauri::ipc::JavaScriptChannelId>,
) -> Result<Option<Launch>, &'static str> {
    if webview.label() != "main" {
        return Err("window");
    }
    // AppImage paths point inside a temporary mount. Remote and managed
    // clients do not install a stable copy of the desktop runtime.
    if cfg!(any(
        debug_assertions,
        feature = "remote-client",
        feature = "managed-host",
        feature = "appimage-runtime"
    )) {
        return Ok(None);
    }
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let resources = crate::desktop_runtime_resource_dir(&app).map_err(|_| "unavailable")?;
        let Some(launch) = installed(
            &std::env::current_exe().map_err(|_| "unavailable")?,
            &resources,
        ) else {
            return Ok(None);
        };
        if let Some(name) = profile {
            if crate::native_active_station_origin(&app).as_deref() != Some(station.as_str())
                || crate::exact_origin(&station).as_deref() != Ok(station.as_str())
                || name.len() > 64
                || !name
                    .as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_alphanumeric)
                || !name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
            {
                return Err("invalid");
            }
            let store = crate::read_station_profile_contents(&app)
                .and_then(|contents| crate::parse_station_profile_store(&contents))
                .map_err(|_| "profiles")?;
            if store
                .profiles
                .iter()
                .any(|p| p.name.eq_ignore_ascii_case(&name))
            {
                return Err("exists");
            }
            pair(
                &launch,
                &station,
                &name,
                on_number.ok_or("invalid")?.channel_on(webview),
            )?;
        }
        Ok(Some(launch))
    })
    .await
    .map_err(|_| "unavailable")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn configuration_tracks_the_installed_app_and_requires_both_files() {
        let tmp = tempfile::tempdir().unwrap();
        let app = tmp.path().join("Station Nightly");
        let resources = tmp.path().join("Resources");
        let script = resources.join("dist-server/station-mcp.js");
        std::fs::create_dir_all(script.parent().unwrap()).unwrap();
        std::fs::write(&app, "").unwrap();
        assert!(installed(&app, &resources).is_none());
        let node = crate::desktop_node_executable(&app, false).unwrap();
        std::fs::write(&node, "").unwrap();
        assert!(installed(&app, &resources).is_none());
        std::fs::write(&script, "first").unwrap();
        let command = installed(&app, &resources).unwrap();
        assert_eq!(command.command, node);
        assert_eq!(command.script, script);
        std::fs::write(&script, "next").unwrap();
        assert_eq!(std::fs::read_to_string(command.script).unwrap(), "next");
    }

    #[cfg(unix)]
    #[test]
    fn pairing_forwards_only_the_matching_number_and_requires_success() {
        use std::sync::mpsc;
        let temp = tempfile::tempdir().unwrap();
        let launch = Launch {
            command: PathBuf::from("/bin/sh"),
            script: temp.path().join("Station fixture"),
            root: temp.path().join("custom root"),
        };
        for (output, exit, forwarded, succeeds) in [
            ("012345", 0, true, true),
            ("012345", 1, true, false),
            ("private", 0, false, false),
            ("012", 0, false, false),
        ] {
            std::fs::write(&launch.script, format!(
                r#"[ "${{STATION_ROOT##*/}}" = "custom root" ] && [ "$#" = 3 ] && [ "$1" = pair ] && [ "$2" = https://station.example ] && [ "$3" = editor ] || exit 2
echo private >&2
printf %s {output}
exit {exit}"#
            )).unwrap();
            let (tx, rx) = mpsc::channel();
            let channel = Channel::new(move |body| {
                tx.send(body).unwrap();
                Ok(())
            });
            let result = pair(&launch, "https://station.example", "editor", channel);
            assert_eq!(result.is_ok(), succeeds);
            if forwarded {
                assert!(
                    matches!(rx.try_recv(), Ok(tauri::ipc::InvokeResponseBody::Json(value)) if value == r#""012345""#)
                );
            }
            assert!(rx.try_recv().is_err());
        }
    }
}
