//! Desktop-only destinations for a local chat checkout. The renderer supplies
//! neither a program path nor launch arguments. Confirm the folder natively.
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Request {
    List {
        station: String,
    },
    Open {
        station: String,
        folder: String,
        target: String,
    },
}

#[derive(Serialize)]
pub(crate) struct Destination {
    id: &'static str,
    label: &'static str,
    #[serde(skip)]
    program: PathBuf,
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Reply {
    Choices(Vec<Destination>),
    Opened(bool),
}

fn local_station(app: &tauri::AppHandle, station: &str) -> bool {
    let status = crate::unified_server_status(app);
    let Some(local) = status.api_base else {
        return false;
    };
    matches!(
        status.phase,
        crate::bundled_server_state::ServerPhase::Running
    ) && crate::exact_origin(&local).is_ok_and(|origin| {
        station == origin && crate::native_active_station_origin(app).as_deref() == Some(&origin)
    })
}

fn destinations() -> Vec<Destination> {
    let mut choices = Vec::new();
    let mut add = |id, label, program: PathBuf| {
        if !program.is_absolute() || choices.iter().any(|d: &Destination| d.id == id) {
            return;
        }
        #[cfg(target_os = "macos")]
        let installed = program.is_dir();
        #[cfg(target_os = "linux")]
        let installed = {
            use std::os::unix::fs::PermissionsExt;
            program
                .metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        };
        #[cfg(windows)]
        let installed = program.is_file();
        if installed {
            choices.push(Destination { id, label, program });
        }
    };
    #[cfg(target_os = "macos")]
    {
        add(
            "files",
            "Finder",
            "/System/Library/CoreServices/Finder.app".into(),
        );
        let mut roots = vec![PathBuf::from("/Applications")];
        if let Some(home) = std::env::var_os("HOME") {
            roots.push(PathBuf::from(home).join("Applications"));
        }
        for root in roots {
            for (id, label) in [
                ("code", "Visual Studio Code"),
                ("cursor", "Cursor"),
                ("zed", "Zed"),
                ("kiro", "Kiro"),
                ("windsurf", "Windsurf"),
                ("sublime", "Sublime Text"),
            ] {
                add(id, label, root.join(format!("{label}.app")));
            }
        }
    }
    #[cfg(target_os = "linux")]
    {
        add("files", "File manager", "/usr/bin/xdg-open".into());
        for root in ["/usr/bin", "/usr/local/bin", "/snap/bin"] {
            for (id, label) in [
                ("code", "Visual Studio Code"),
                ("cursor", "Cursor"),
                ("zed", "Zed"),
                ("kiro", "Kiro"),
                ("windsurf", "Windsurf"),
                ("subl", "Sublime Text"),
            ] {
                add(id, label, Path::new(root).join(id));
            }
        }
    }
    #[cfg(windows)]
    {
        if let Some(root) = std::env::var_os("SystemRoot") {
            add(
                "files",
                "File Explorer",
                PathBuf::from(root).join("explorer.exe"),
            );
        }
        for root in [
            std::env::var_os("ProgramFiles").map(PathBuf::from),
            std::env::var_os("LOCALAPPDATA").map(|path| PathBuf::from(path).join("Programs")),
        ]
        .into_iter()
        .flatten()
        {
            for (id, label, path) in [
                ("code", "Visual Studio Code", "Microsoft VS Code/Code.exe"),
                ("cursor", "Cursor", "cursor/Cursor.exe"),
                ("zed", "Zed", "Zed/Zed.exe"),
                ("kiro", "Kiro", "Kiro/Kiro.exe"),
                ("windsurf", "Windsurf", "Windsurf/Windsurf.exe"),
                ("sublime", "Sublime Text", "Sublime Text/sublime_text.exe"),
            ] {
                add(id, label, root.join(path));
            }
        }
    }
    choices
}

fn valid_folder(folder: &str) -> bool {
    let path = Path::new(folder);
    #[cfg(windows)]
    if !matches!(path.components().next(),Some(std::path::Component::Prefix(prefix)) if matches!(prefix.kind(),std::path::Prefix::Disk(_)))
    {
        return false;
    }
    path.is_absolute()
        && path.parent().is_some()
        && folder.len() <= 1024
        && !folder.starts_with("//")
        && !path
            .components()
            .any(|part| part == std::path::Component::ParentDir)
        && !folder.chars().any(|c| {
            c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
}

fn launch(target: &Destination, folder: &Path) -> Result<(), &'static str> {
    #[cfg(target_os = "macos")]
    let mut command = {
        let mut open = Command::new("/usr/bin/open");
        open.arg("-a").arg(&target.program);
        open
    };
    #[cfg(not(target_os = "macos"))]
    let mut command = Command::new(&target.program);
    crate::apply_no_window(&mut command);
    #[cfg(windows)]
    crate::desktop_update::give_own_temp(&mut command);
    let mut child = command
        .arg(folder)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Could not launch the application")?;
    // macOS open exits after Launch Services accepts or rejects the request.
    #[cfg(target_os = "macos")]
    if !child.wait().is_ok_and(|status| status.success()) {
        return Err("Application refused to open the folder");
    }
    // Editors on other systems may stay running for the entire session.
    #[cfg(not(target_os = "macos"))]
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[tauri::command]
pub(crate) async fn station_checkout_open(
    webview: tauri::Webview,
    request: Request,
) -> Result<Reply, &'static str> {
    if webview.label() != "main" {
        return Err("Main window required");
    }
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let station = match &request {
            Request::List { station } | Request::Open { station, .. } => station,
        };
        if !local_station(&app, station) {
            return Err("Local Station required");
        }
        let choices = destinations();
        let Request::Open {
            ref target,
            ref folder,
            ..
        } = request
        else {
            return Ok(Reply::Choices(choices));
        };
        let choice = choices
            .iter()
            .find(|entry| entry.id == target)
            .ok_or("Application unavailable")?;
        if !valid_folder(folder) {
            return Err("Invalid folder");
        }
        let accepted = app
            .dialog()
            .message(format!(
                "Open this local folder in {}?\n\n{}",
                choice.label, folder
            ))
            .title("Open checkout")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Open".into(),
                "Cancel".into(),
            ))
            .blocking_show();
        if !accepted {
            return Ok(Reply::Opened(false));
        }
        let path = Path::new(folder);
        if !local_station(&app, station) || !path.is_dir() {
            return Err("Local checkout unavailable");
        }
        launch(choice, path)?;
        Ok(Reply::Opened(true))
    })
    .await
    .map_err(|_| "Checkout operation interrupted")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checkout_open_rejects_ambiguous_paths_and_extra_arguments() {
        for folder in [
            ".",
            "..",
            "/",
            "--help",
            "//host/path",
            "/tmp/../folder",
            "/tmp/a\nb",
            "/tmp/a\u{202e}b",
            r"\\server\share\path",
        ] {
            assert!(!valid_folder(folder), "{folder:?}");
        }
        assert!(valid_folder(env!("CARGO_MANIFEST_DIR")));
        assert!(serde_json::from_value::<Request>(serde_json::json!({"action":"open","folder":"example","target":"code","station":"localhost","args":["test"]})).is_err());
    }
    #[test]
    fn checkout_open_reports_only_fixed_names_without_paths() {
        let choices = destinations();
        for item in &choices {
            assert!(item.program.is_absolute());
            let value = serde_json::to_value(item).unwrap();
            assert_eq!(value, serde_json::json!({"id":item.id,"label":item.label}));
        }
    }
}
