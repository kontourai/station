//! A desktop registers only against its verified local service. No registration
//! is created for remote connections or desktop-owned sidecars.
use serde::{Deserialize, Serialize};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use tauri::{AppHandle, Manager};

#[derive(Clone, Serialize, Deserialize)]
struct Registration {
    version: u8,
    enabled: bool,
    executable: PathBuf,
    pid: u32,
    birth: String,
    #[serde(
        default,
        rename = "pausedForService",
        skip_serializing_if = "Option::is_none"
    )]
    paused_for_service: Option<String>,
}

#[derive(Default)]
pub(crate) struct DesktopCompanion {
    registration: Mutex<Option<(PathBuf, Registration)>>,
    paused: AtomicBool,
}

pub(crate) struct BackgroundTray(pub AtomicBool);

pub(crate) fn background_arguments(args: &[String]) -> bool {
    args.iter()
        .skip(1)
        .any(|argument| argument == "--tray-only")
}

/// Early cover admission is separate from later explicit activation.
pub(crate) fn initial_cover_requested(debug: bool, background: bool) -> bool {
    !debug && !background
}

pub(crate) fn background(app: &AppHandle) -> bool {
    app.try_state::<BackgroundTray>()
        .is_some_and(|state| state.0.load(Ordering::SeqCst))
}

pub(crate) fn activate(app: &AppHandle) {
    if let Some(state) = app.try_state::<BackgroundTray>() {
        state.0.store(false, Ordering::SeqCst);
    }
}

fn write(home: &Path, registration: &Registration) -> Result<(), String> {
    // Reuse the existing same-user service boundary; never loosen its directory
    // permissions or create a companion inside an untrusted/symlinked runtime.
    let directory = home.join("runtime");
    let path = directory.join("desktop-companion.json");
    if path.exists() {
        crate::service_state::read_owner_only_file(&path, "desktop companion")
            .map_err(|error| error.to_string())?;
    } else if crate::pinned_host::has_identity(home) {
        // #6019: a home with a host identity is recognized by that identity,
        // never by the per-boot secret. The runtime directory must still be
        // this user's alone before anything is created in it.
        verify_identified_runtime(home, &directory)?;
    } else {
        crate::service_state::read_owner_only_file(
            &home.join("runtime/local-grant.secret"),
            "local service authorization",
        )
        .map_err(|error| error.to_string())?;
    }
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|error| error.to_string())?
        .as_nanos();
    let temporary = directory.join(format!(".desktop-companion-{}-{stamp}", std::process::id()));
    let result = (|| -> Result<(), String> {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options
            .open(&temporary)
            .map_err(|error| error.to_string())?;
        crate::windows_path_trust::ensure(&[(
            crate::windows_path_trust::TrustKind::File,
            &temporary,
        )])?;
        file.write_all(&serde_json::to_vec(registration).map_err(|error| error.to_string())?)
            .map_err(|error| error.to_string())?;
        file.sync_all().map_err(|error| error.to_string())?;
        drop(file);
        std::fs::rename(&temporary, &path).map_err(|error| error.to_string())?;
        crate::sync_profile_store_directory(&directory)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(temporary);
    }
    result
}

/// The first registration in a home with a host identity: the identity
/// certificate is private to this user and is one Station wrote, and the
/// runtime directory is a real directory private to this user, the same
/// ownership the per-boot secret's read checks for a home without one.
fn verify_identified_runtime(home: &Path, runtime: &Path) -> Result<(), String> {
    let pem = crate::service_state::read_owner_only_file(
        &crate::pinned_host::identity_certificate_path(home),
        "Station host identity",
    )
    .map_err(|error| error.to_string())?;
    crate::pinned_host::identity_from_pem(&pem).ok_or("Station host identity is not valid")?;
    let metadata = std::fs::symlink_metadata(runtime).map_err(|error| error.to_string())?;
    if !metadata.file_type().is_dir() {
        return Err("Station runtime directory must be a directory, not a symlink".into());
    }
    crate::windows_path_trust::verify(&[(
        crate::windows_path_trust::TrustKind::Directory,
        runtime,
    )])?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if metadata.mode() & 0o077 != 0 || metadata.uid() != unsafe { libc::geteuid() } {
            return Err(
                "Station runtime directory must be current-user owned and owner-only".into(),
            );
        }
    }
    Ok(())
}

fn service_birth<R: tauri::Runtime>(
    app: &AppHandle<R>,
    home: &Path,
) -> Result<Option<String>, String> {
    // The client bundle has no registry bridge. Only use the runtime
    // selected by startup after the installer verified it.
    let resource = if cfg!(feature = "managed-host") {
        app.try_state::<crate::DesktopServerState>()
            .map(|state| state.supervisor.context.launch.resource_dir.clone())
    } else {
        crate::desktop_runtime_resource_dir(app).ok()
    };
    #[cfg(all(test, not(feature = "managed-host")))]
    let resource = app
        .try_state::<tests::RegistryResources>()
        .map(|root| root.0.clone())
        .or(resource);
    let resource = resource.ok_or("Cannot read service ownership")?;
    let entries = crate::read_registry_bridge(&resource, home)
        .map_err(|_| "Cannot read service ownership")?;
    let services = entries
        .iter()
        .filter(|entry| entry.instance_type == "service" && entry.pid.is_some())
        .collect::<Vec<_>>();
    match services.as_slice() {
        [] => Ok(None),
        [entry] if entry.pid_alive == Some(true) => {
            crate::native_profile_lock_birth(app, entry.pid.unwrap())?
                .map(Some)
                .ok_or_else(|| "Cannot prove service process identity".into())
        }
        _ => Err("Service ownership is unavailable or ambiguous".into()),
    }
}

pub(crate) fn register(
    app: &AppHandle,
    service: Option<&crate::service_state::ResolvedLocalService>,
) {
    let Some(service) = service else {
        return;
    };
    let state = app.state::<DesktopCompanion>();
    if state.paused.load(Ordering::SeqCst) {
        return;
    }
    let mut saved = state
        .registration
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if state.paused.load(Ordering::SeqCst) {
        return;
    }
    if saved
        .as_ref()
        .is_some_and(|(home, _)| home == &service.base_dir)
    {
        return;
    }
    let result = (|| -> Result<Registration, String> {
        if background(app) {
            if let Ok(raw) = crate::service_state::read_owner_only_file(
                &service.base_dir.join("runtime/desktop-companion.json"),
                "desktop companion",
            ) {
                if let Ok(entry) = serde_json::from_str::<Registration>(&raw) {
                    if !entry.enabled {
                        let current = service_birth(app, &service.base_dir)?;
                        if entry.paused_for_service.is_none()
                            || current.is_none()
                            || entry.paused_for_service == current
                        {
                            return Err(
                                "Tray background startup was disabled for this service run".into(),
                            );
                        }
                    }
                }
            }
        }
        let registration = Registration {
            version: 1,
            enabled: true,
            executable: std::fs::canonicalize(
                std::env::current_exe().map_err(|error| error.to_string())?,
            )
            .map_err(|error| error.to_string())?,
            pid: std::process::id(),
            birth: crate::native_profile_lock_birth(app, std::process::id())?
                .ok_or("Cannot prove desktop process identity")?,
            paused_for_service: None,
        };
        write(&service.base_dir, &registration)?;
        Ok(registration)
    })();
    match result {
        Ok(registration) => {
            *saved = Some((service.base_dir.clone(), registration));
        }
        Err(error) => log::warn!("Could not register the desktop companion: {error}"),
    }
}

#[cfg(target_os = "macos")]
const QUIT_MENU_ID: &str = "station-desktop-quit";

/// Preserve the platform's standard menu, replacing only its native Quit
/// action: on macOS terminate: can bypass Tauri's ExitRequested callback.
#[cfg(target_os = "macos")]
fn desktop_menu<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    custom_frontend: bool,
) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu};
    fn replace<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
        menu: &Submenu<R>,
        quit_text: &str,
    ) -> tauri::Result<()> {
        for (position, item) in menu.items()?.into_iter().enumerate() {
            match item {
                MenuItemKind::Submenu(submenu) => replace(app, &submenu, quit_text)?,
                MenuItemKind::Predefined(item) if item.text()? == quit_text => {
                    let quit =
                        MenuItem::with_id(app, QUIT_MENU_ID, quit_text, true, Some("CmdOrCtrl+Q"))?;
                    menu.remove(&item)?;
                    menu.insert(&quit, position)?;
                }
                _ => {}
            }
        }
        Ok(())
    }
    let menu = Menu::default(app)?;
    let quit_text = PredefinedMenuItem::quit(app, None)?.text()?;
    for item in menu.items()? {
        if let MenuItemKind::Submenu(submenu) = item {
            replace(app, &submenu, &quit_text)?;
        }
    }
    if custom_frontend {
        add_custom_frontend_items(app, &menu)?;
    }
    Ok(menu)
}

/// #6060: the only way to choose or clear a custom frontend is from the
/// native View menu, which works even when the custom interface is blank.
#[cfg(target_os = "macos")]
fn add_custom_frontend_items<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    menu: &tauri::menu::Menu<R>,
) -> tauri::Result<()> {
    use crate::custom_frontend::{RESTORE_MENU_ID, RESTORE_MENU_TEXT, USE_MENU_ID, USE_MENU_TEXT};
    use tauri::menu::{MenuItem, MenuItemKind, PredefinedMenuItem, Submenu};
    let existing = menu.items()?.into_iter().find_map(|item| match item {
        MenuItemKind::Submenu(submenu) if submenu.text().ok().as_deref() == Some("View") => {
            Some(submenu)
        }
        _ => None,
    });
    let view = match existing {
        Some(view) => view,
        None => {
            let view = Submenu::new(app, "View", true)?;
            menu.append(&view)?;
            view
        }
    };
    view.append(&PredefinedMenuItem::separator(app)?)?;
    view.append(&MenuItem::with_id(
        app,
        USE_MENU_ID,
        USE_MENU_TEXT,
        true,
        None::<&str>,
    )?)?;
    view.append(&MenuItem::with_id(
        app,
        RESTORE_MENU_ID,
        RESTORE_MENU_TEXT,
        true,
        None::<&str>,
    )?)?;
    Ok(())
}

pub(crate) fn with_desktop_menu<R: tauri::Runtime>(
    builder: tauri::Builder<R>,
    custom_frontend: bool,
) -> tauri::Builder<R> {
    #[cfg(target_os = "macos")]
    let builder = builder
        .menu(move |app| desktop_menu(app, custom_frontend))
        .on_menu_event(|app, event| {
            if event.id().as_ref() == QUIT_MENU_ID {
                let _ = request_quit_with_notice(app);
            } else {
                crate::custom_frontend::on_menu_event(app, event.id().as_ref());
            }
        });
    #[cfg(not(target_os = "macos"))]
    let _ = custom_frontend;
    builder
}

pub(crate) fn desktop_window_action_allowed(label: &str) -> bool {
    label == "main"
        || label.starts_with("workspace-pane-pop-out-")
        || label.starts_with("browser-preview-chrome-")
}

#[tauri::command]
pub(crate) async fn station_desktop_quit<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
) -> Result<(), String> {
    if !desktop_window_action_allowed(webview.label()) {
        return Err("Quit is unavailable in this view".into());
    }
    tauri::async_runtime::spawn_blocking(move || request_quit_with_notice(webview.app_handle()))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub(crate) fn station_desktop_open_devtools(webview: tauri::Webview) -> Result<(), String> {
    #[cfg(any(debug_assertions, feature = "native-devtools"))]
    if desktop_window_action_allowed(webview.label()) {
        webview.open_devtools();
        return Ok(());
    }
    let _ = webview;
    Err("Developer tools are unavailable in this view".into())
}

fn request_quit<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    pause(app).inspect_err(|error| log::error!("Could not pause desktop companion: {error}"))?;
    app.exit(0);
    Ok(())
}

/// Every person-initiated quit (the tray, the app menu and Cmd+Q, the
/// window's Quit button) comes here once. In app-only mode with the
/// background preview on, it first says that Station stops with the app
/// (#6022 L6); otherwise it quits as before.
pub(crate) fn request_quit_with_notice<R: tauri::Runtime>(
    app: &AppHandle<R>,
) -> Result<(), String> {
    #[cfg(all(not(mobile), feature = "managed-host"))]
    if !crate::host_lifecycle::app::quit_or_confirm(app, |app| {
        let _ = request_quit_or_dialog(app);
    }) {
        return Ok(());
    }
    request_quit_or_dialog(app)
}

pub(crate) fn request_quit_or_dialog<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    request_quit(app).inspect_err(|_| {
        if let Some(dialog) = app.try_state::<tauri_plugin_dialog::Dialog<R>>() {
            dialog
                .message(
                    "Station could not save its background preference. Please try quitting again.",
                )
                .title("Could not quit Station")
                .show(|_| {});
        }
    })
}

/// Pause restoration for this service run. A new service process (including
/// after login) may restore the tray again; manual app opening also resumes it.
pub(crate) fn pause<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let state = app.state::<DesktopCompanion>();
    if state.paused.load(Ordering::SeqCst) {
        return Ok(());
    }
    let saved = state
        .registration
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((home, registration)) = saved.as_ref() {
        if home.join("runtime/desktop-companion.json").exists() {
            if let Some(birth) = service_birth(app, home)? {
                let mut registration = registration.clone();
                registration.enabled = false;
                registration.paused_for_service = Some(birth);
                write(home, &registration)?;
            }
        }
    }
    state.paused.store(true, Ordering::SeqCst);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(not(feature = "managed-host"))]
    pub(super) struct RegistryResources(pub(super) PathBuf);

    #[cfg(any(target_os = "windows", target_os = "linux"))]
    #[test]
    fn desktop_starts_without_an_app_menu() {
        let app = with_desktop_menu(tauri::test::mock_builder(), true)
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        assert!(app.menu().is_none());
    }

    #[test]
    fn quit_ipc_refuses_to_exit_when_the_service_pause_cannot_be_saved() {
        let home = tempfile::tempdir().unwrap();
        std::fs::write(home.path().join("instances.json"), "invalid registry").unwrap();
        let runtime = home.path().join("runtime");
        std::fs::create_dir(&runtime).unwrap();
        let registration_path = runtime.join("desktop-companion.json");
        let registration = Registration {
            version: 1,
            enabled: true,
            executable: PathBuf::from("test-app"),
            pid: 42,
            birth: "test-birth".into(),
            paused_for_service: None,
        };
        std::fs::write(
            &registration_path,
            serde_json::to_vec(&registration).unwrap(),
        )
        .unwrap();
        let companion = DesktopCompanion::default();
        *companion.registration.lock().unwrap() = Some((home.path().into(), registration));
        // A cargo test binary has no macOS bundle. Record the actual bridge
        // request so a missing executable or resource cannot pass this test.
        let resources = tempfile::tempdir().unwrap();
        crate::tests::stage_fixture_node(resources.path());
        std::fs::create_dir(resources.path().join("dist-server")).unwrap();
        std::fs::write(
            crate::registry_bridge_script_path(resources.path()),
            r#"
              const fs = require('node:fs');
              const path = require('node:path');
              const { home } = JSON.parse(fs.readFileSync(0, 'utf8'));
              if (process.argv[2] !== 'read') throw Error('unexpected operation');
              const contents = fs.readFileSync(path.join(home, 'instances.json'));
              fs.writeFileSync(path.join(home, 'bridge-read'), contents);
              process.stdout.write(JSON.stringify({ok:false,error:{code:'REGISTRY_UNTRUSTED'}}));
            "#,
        )
        .unwrap();
        let builder = tauri::test::mock_builder().manage(companion);
        #[cfg(feature = "managed-host")]
        let builder = builder.manage(crate::tests::sidecar_state_fixture(resources.path()));
        #[cfg(not(feature = "managed-host"))]
        let builder = builder.manage(RegistryResources(resources.path().to_owned()));
        let app = builder
            .invoke_handler(tauri::generate_handler![station_desktop_quit])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let response = tauri::test::get_ipc_response(
            &window,
            tauri::webview::InvokeRequest {
                cmd: "station_desktop_quit".into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: if cfg!(windows) {
                    "http://tauri.localhost"
                } else {
                    "tauri://localhost"
                }
                .parse()
                .unwrap(),
                body: tauri::ipc::InvokeBody::default(),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.to_string(),
            },
        );
        assert_eq!(response.unwrap_err(), "Cannot read service ownership");
        assert_eq!(
            std::fs::read_to_string(home.path().join("bridge-read")).unwrap(),
            "invalid registry"
        );
        let saved: Registration =
            serde_json::from_slice(&std::fs::read(registration_path).unwrap()).unwrap();
        assert!(saved.enabled);
        assert!(!app
            .state::<DesktopCompanion>()
            .paused
            .load(Ordering::SeqCst));
    }
    #[cfg(unix)]
    #[test]
    fn registration_is_private_atomic_and_preserves_explicit_quit() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let runtime = home.path().join("runtime");
        std::fs::create_dir(&runtime).unwrap();
        std::fs::set_permissions(&runtime, std::fs::Permissions::from_mode(0o700)).unwrap();
        let secret = runtime.join("local-grant.secret");
        std::fs::write(&secret, "test-only").unwrap();
        std::fs::set_permissions(&secret, std::fs::Permissions::from_mode(0o600)).unwrap();
        let mut registration = Registration {
            version: 1,
            enabled: true,
            executable: PathBuf::from("/test/app"),
            pid: 42,
            birth: "test-birth".into(),
            paused_for_service: None,
        };
        write(home.path(), &registration).unwrap();
        let path = runtime.join("desktop-companion.json");
        let raw = crate::service_state::read_owner_only_file(&path, "test companion").unwrap();
        let value: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(
            value,
            serde_json::json!({"version":1,"enabled":true,"executable":"/test/app","pid":42,"birth":"test-birth"})
        );
        registration.enabled = false;
        registration.paused_for_service = Some("service-birth".into());
        write(home.path(), &registration).unwrap();
        assert!(
            !serde_json::from_str::<Registration>(&std::fs::read_to_string(&path).unwrap())
                .unwrap()
                .enabled
        );
        std::fs::remove_file(&path).unwrap();
        let other = home.path().join("other");
        std::fs::write(&other, "untouched").unwrap();
        std::os::unix::fs::symlink(&other, &path).unwrap();
        assert!(write(home.path(), &registration).is_err());
        assert_eq!(std::fs::read_to_string(&other).unwrap(), "untouched");

        // Once anything is at the host identity path, the secret beside it
        // no longer admits a first registration: an identity that cannot be
        // read refuses it.
        std::fs::remove_file(&path).unwrap();
        assert!(secret.exists());
        let security = home.path().join("security");
        std::fs::create_dir(&security).unwrap();
        std::fs::set_permissions(&security, std::fs::Permissions::from_mode(0o700)).unwrap();
        std::os::unix::fs::symlink(
            &other,
            crate::pinned_host::identity_certificate_path(home.path()),
        )
        .unwrap();
        assert!(write(home.path(), &registration).is_err());
        assert!(!path.exists());
    }

    /// A home a real Station gave a host identity has no need of the
    /// per-boot secret for the first registration; its identity and a
    /// private runtime directory are what admit it.
    #[cfg(unix)]
    #[test]
    fn a_home_with_a_host_identity_is_recognized_by_that_identity() {
        use std::os::unix::fs::PermissionsExt;
        let home = crate::pinned_host::tests::station_home();
        crate::pinned_host::tests::Station::start(home.path()).stop();
        let runtime = home.path().join("runtime");
        std::fs::set_permissions(&runtime, std::fs::Permissions::from_mode(0o700)).unwrap();
        let registration = Registration {
            version: 1,
            enabled: true,
            executable: PathBuf::from("/test/app"),
            pid: 42,
            birth: "test-birth".into(),
            paused_for_service: None,
        };
        let path = runtime.join("desktop-companion.json");
        let refuses = |change: &dyn Fn()| {
            change();
            assert!(write(home.path(), &registration).is_err());
            assert!(!path.exists());
        };

        // A runtime directory other users can enter.
        refuses(&|| {
            std::fs::set_permissions(&runtime, std::fs::Permissions::from_mode(0o755)).unwrap()
        });
        std::fs::set_permissions(&runtime, std::fs::Permissions::from_mode(0o700)).unwrap();
        // An identity other users can read.
        let identity = crate::pinned_host::identity_certificate_path(home.path());
        refuses(&|| {
            std::fs::set_permissions(&identity, std::fs::Permissions::from_mode(0o644)).unwrap()
        });
        std::fs::set_permissions(&identity, std::fs::Permissions::from_mode(0o600)).unwrap();
        // A file at the identity path that is not a certificate.
        let pem = std::fs::read_to_string(&identity).unwrap();
        refuses(&|| std::fs::write(&identity, "not a certificate").unwrap());
        std::fs::write(&identity, &pem).unwrap();

        write(home.path(), &registration).unwrap();
        let raw = crate::service_state::read_owner_only_file(&path, "test companion").unwrap();
        assert_eq!(serde_json::from_str::<Registration>(&raw).unwrap().pid, 42);
    }

    #[test]
    fn early_cover_respects_launch_mode_and_build() {
        for (args, release_cover) in [
            (vec!["station".into()], true),
            (vec!["station".into(), "--tray-only".into()], false),
            (vec!["station".into(), "--tray-only=false".into()], true),
            (vec!["station".into(), "station-stable://pair".into()], true),
        ] {
            let background = background_arguments(&args);
            assert_eq!(initial_cover_requested(false, background), release_cover);
            assert!(!initial_cover_requested(true, background));
        }
    }

    #[test]
    fn only_explicit_background_launch_suppresses_activation() {
        assert!(background_arguments(&[
            "station".into(),
            "--tray-only".into()
        ]));
        assert!(!background_arguments(&[
            "station".into(),
            "station-stable://pair".into()
        ]));
        assert!(!background_arguments(&[
            "station".into(),
            "--tray-only=false".into()
        ]));
    }
}
