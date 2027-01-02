//! Native desktop tray for the selected Station sidecar or attached service.

use crate::bundled_server_state::ServerPhase;
use crate::service_state::{
    discover_manifest_for_runtime, probe_service_with_local_proof,
    resolve_station_home_for_channel, service_action, service_command_is_trusted,
    ResolvedLocalService, ServiceAction, ServiceHealth, ServiceManifest,
};
use crate::{BundledServerStatus, DesktopOwnerSnapshot, ServerOwnership};
use serde::Deserialize;
use std::fmt::Display;
use std::fs::{read_to_string, symlink_metadata};
use std::io::Read;
use std::net::IpAddr;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::image::Image;
use tauri::menu::{Menu, MenuBuilder, MenuItem, SubmenuBuilder};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Emitter, Manager, Runtime, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_opener::OpenerExt;

const STATION_TRAY_ICON: &[u8] = include_bytes!("../icons/64x64.png");
const NIGHTLY_TRAY_ICON: &[u8] = include_bytes!("../icons/nightly/64x64.png");
const DEV_TRAY_ICON: &[u8] = include_bytes!("../icons/dev/64x64.png");
/// The installed-service browser opens the service's own fixed
/// settings destination; the renderer destinations are closed enum members
/// and never build URLs here.
const CORE_UPDATE_SETTINGS_PATH: &str =
    "/settings?view=system&highlight=core-app-updates&stationTarget=local";
const TRAY_NAVIGATION_EVENT: &str = "station://tray-navigation";
const TRAY_NAVIGATION_TTL: Duration = Duration::from_secs(30);
const DESKTOP_UPDATE_SETTINGS_ID: &str = "tray-desktop-updates";
const DESKTOP_UPDATE_SETTINGS_LABEL: &str = "Desktop app updates…";
const SERVER_UPDATE_SETTINGS_ID: &str = "tray-server-updates";
const SERVER_UPDATE_SETTINGS_LABEL: &str = "Connected server updates…";
const SERVICE_UPDATE_LABEL: &str = "Installed service updates…";

#[derive(Clone)]
struct TrayState {
    #[cfg(any(target_os = "linux", test))]
    actions_enabled: Arc<AtomicBool>,
    identity_text: String,
    icon_bytes: &'static [u8],
    badge: Arc<Mutex<Option<ServiceHealth>>>,
    control: Arc<Mutex<ControlState>>,
    menu: Arc<TrayMenu<Wry>>,
    tray: TrayIcon<Wry>,
    connected_clients_in_flight: Arc<AtomicBool>,
    connected_clients_generation: Arc<AtomicU64>,
}

#[derive(Clone, Copy, Debug)]
struct PendingTrayNavigationEntry {
    id: u64,
    destination: TrayNavigationDestination,
    queued_at: Instant,
}

#[derive(Default)]
struct PendingTrayNavigationState {
    next_id: u64,
    pending: Option<PendingTrayNavigationEntry>,
    leased_to: Option<u64>,
}

impl PendingTrayNavigationState {
    fn queue(
        &mut self,
        destination: TrayNavigationDestination,
        now: Instant,
    ) -> Option<PendingTrayNavigationEntry> {
        self.next_id = self.next_id.wrapping_add(1).max(1);
        self.leased_to = None;
        self.pending.replace(PendingTrayNavigationEntry {
            id: self.next_id,
            destination,
            queued_at: now,
        })
    }

    fn take_lease(&mut self, now: Instant) -> Option<PendingTrayNavigationReplay> {
        let pending = self.pending?;
        if now.saturating_duration_since(pending.queued_at) >= TRAY_NAVIGATION_TTL {
            self.pending = None;
            self.leased_to = None;
            return None;
        }
        if self.leased_to.is_some() {
            return None;
        }
        self.leased_to = Some(pending.id);
        Some(PendingTrayNavigationReplay {
            id: pending.id,
            destination: pending.destination,
        })
    }

    fn acknowledge(&mut self, id: u64) -> bool {
        if self.pending.is_some_and(|pending| pending.id == id) && self.leased_to == Some(id) {
            self.pending = None;
            self.leased_to = None;
            true
        } else {
            false
        }
    }

    fn release_lease(&mut self) -> bool {
        self.leased_to.take().is_some()
    }

    fn invalidate(&mut self) -> bool {
        self.leased_to = None;
        self.pending.take().is_some()
    }
}

#[derive(Default)]
struct PendingTrayNavigation(Mutex<PendingTrayNavigationState>);

/// Supervisor transitions wake this receiver; they never write a webview
/// event themselves. This keeps the tray poll as the sole event writer.
///
/// The sender and worker handle are managed by Tauri for the entire primary
/// app lifetime. A detached worker whose last sender was accidentally dropped
/// used to exit after its first update and leave the native menu at its setup
/// placeholders without any diagnostic.
struct TrayPoll {
    wake: Sender<TrayWake>,
    shutting_down: Arc<AtomicBool>,
    worker: Mutex<Option<thread::JoinHandle<()>>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TrayWake {
    Kick,
    Shutdown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TrayPollExit {
    Shutdown,
    WakeChannelDisconnected,
}

pub(crate) fn kick(app: &AppHandle) {
    if let Some(poll) = app.try_state::<TrayPoll>() {
        let _ = poll.wake.send(TrayWake::Kick);
    }
}

/// Stops and joins the app-owned tray poll during native teardown. A missing
/// poll is deliberately harmless: setup can fail before tray initialization.
pub(crate) fn shutdown(app: &AppHandle) {
    let Some(poll) = app.try_state::<TrayPoll>() else {
        return;
    };
    if poll.shutting_down.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = poll.wake.send(TrayWake::Shutdown);
    let worker = {
        let mut worker = poll
            .worker
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        worker.take()
    };
    if let Some(worker) = worker {
        let _ = worker.join();
    }
}

#[cfg(any(target_os = "linux", test))]
#[tauri::command]
pub(crate) fn station_linux_tray_actions(
    webview: tauri::Webview,
    enabled: bool,
) -> Result<(), String> {
    if webview.label() != "main" {
        return Err("Only the main window can change tray actions".into());
    }
    let state = webview.try_state::<TrayState>().ok_or("Tray unavailable")?;
    if state.actions_enabled.swap(enabled, Ordering::SeqCst) != enabled {
        kick(webview.app_handle());
    }
    Ok(())
}

#[cfg(any(target_os = "linux", test))]
fn activates_station(
    enabled: bool,
    button: tauri::tray::MouseButton,
    state: tauri::tray::MouseButtonState,
) -> bool {
    enabled
        && button == tauri::tray::MouseButton::Left
        && state == tauri::tray::MouseButtonState::Up
}

#[cfg(any(target_os = "linux", test))]
fn linux_tooltip(health: String, pending: Option<usize>) -> String {
    match pending {
        Some(count) => format!("{health}\nPending access requests: {count}"),
        None => health,
    }
}

struct TrayMenu<R: Runtime> {
    root: Menu<R>,
    client_only: bool,
    api_docs: MenuItem<R>,
    backend: MenuItem<R>,
    connections: MenuItem<R>,
    connected_clients: MenuItem<R>,
    manage: MenuItem<R>,
    access_requests: MenuItem<R>,
    desktop_updates: MenuItem<R>,
    server_updates: MenuItem<R>,
    open_ui: MenuItem<R>,
    service_action: MenuItem<R>,
    status: MenuItem<R>,
}

impl<R: Runtime> TrayMenu<R> {
    // Linux indicators retain their original menu. Change only rows whose
    // availability changed, keeping the same menu and native action IDs.
    fn show_before(&self, item: &MenuItem<R>, visible: bool, anchor: &str) -> tauri::Result<()> {
        if self.client_only || self.root.get(item.id().as_ref()).is_some() == visible {
            return Ok(());
        }
        if visible {
            let index = self
                .root
                .items()?
                .iter()
                .position(|row| row.id().as_ref() == anchor)
                .ok_or_else(|| std::io::Error::other("Missing Station tray action"))?;
            self.root.insert(item, index)
        } else {
            self.root.remove(item)
        }
    }

    fn show_requests(&self, count: usize) -> tauri::Result<()> {
        if count > 0 {
            self.access_requests.set_text(match count {
                1 => "Review access request…".into(),
                _ => format!("Review access requests ({count})…"),
            })?;
        }
        self.access_requests.set_enabled(count > 0)?;
        self.show_before(&self.access_requests, count > 0, "tray-manage")
    }

    fn show_control(&self, control: Option<&ServerControl>) -> tauri::Result<()> {
        if let Some(control) = control {
            self.service_action.set_text(control.label())?;
        }
        self.service_action.set_enabled(control.is_some())?;
        self.show_before(&self.service_action, control.is_some(), "tray-updates")
    }
}

fn build_tray_menu<R: Runtime>(
    app: &AppHandle<R>,
    product_name: &str,
    identity_text: &str,
    build_text: String,
    client_only: bool,
) -> tauri::Result<TrayMenu<R>> {
    let identity = MenuItem::with_id(app, "tray-identity", identity_text, false, None::<&str>)?;
    let backend = MenuItem::with_id(
        app,
        "tray-backend",
        "Local server: unavailable",
        false,
        None::<&str>,
    )?;
    let build = MenuItem::with_id(app, "tray-build", build_text, false, None::<&str>)?;
    let status = MenuItem::with_id(
        app,
        "tray-status",
        if client_only {
            "Remote Station client"
        } else {
            "Local server · Checking…"
        },
        false,
        None::<&str>,
    )?;
    let open_ui = MenuItem::with_id(app, "tray-open-ui", "Open Station", false, None::<&str>)?;
    let api_docs = MenuItem::with_id(
        app,
        "tray-open-api-docs",
        "API docs unavailable",
        false,
        None::<&str>,
    )?;
    let connections =
        MenuItem::with_id(app, "tray-connections", "Customize…", false, None::<&str>)?;
    let manage = MenuItem::with_id(app, "tray-manage", "Manage Station…", false, None::<&str>)?;
    let connected_clients = MenuItem::with_id(
        app,
        "tray-connected-clients",
        "Devices with access: unavailable",
        false,
        None::<&str>,
    )?;
    let access_requests = MenuItem::with_id(
        app,
        "tray-access-requests",
        "Review access request…",
        false,
        None::<&str>,
    )?;
    let desktop_updates = update_settings_menu_item(app, TrayUpdateMenuItem::Desktop)?;
    let server_updates = update_settings_menu_item(app, TrayUpdateMenuItem::Server)?;
    let service_action = MenuItem::with_id(
        app,
        "tray-service-action",
        "Service unavailable",
        false,
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(
        app,
        "tray-quit",
        quit_label(product_name),
        true,
        None::<&str>,
    )?;
    let refresh = MenuItem::with_id(
        app,
        "tray-refresh",
        "Refresh server status",
        true,
        None::<&str>,
    )?;
    let menu = MenuBuilder::new(app).item(&status);
    // A developer-selected host is always labelled, an unverified local
    // checkout most of all (#6025). The normal path adds nothing.
    #[cfg(feature = "managed-host")]
    let menu = match crate::developer_host::tray_label(app) {
        Some(label) => menu.item(&MenuItem::with_id(
            app,
            "tray-developer-host",
            label,
            false,
            None::<&str>,
        )?),
        None => menu,
    };
    let menu = menu.separator().item(&open_ui);
    let menu = if client_only {
        #[cfg(feature = "managed-host")]
        let menu = menu.item(&MenuItem::with_id(
            app,
            "tray-desktop-setup",
            "Set up on this computer…",
            true,
            None::<&str>,
        )?);
        menu.item(&desktop_updates)
    } else {
        let updates = SubmenuBuilder::with_id(app, "tray-updates", "Updates")
            .item(&server_updates)
            .item(&desktop_updates)
            .build()?;
        let more = SubmenuBuilder::with_id(app, "tray-more", "More")
            .item(&connected_clients)
            .item(&connections)
            .separator()
            .item(&refresh)
            .item(&api_docs)
            .separator()
            .item(&backend)
            .item(&identity)
            .item(&build)
            .build()?;
        menu.item(&manage).item(&updates).item(&more)
    };
    let root = menu.separator().item(&quit).build()?;
    Ok(TrayMenu {
        root,
        client_only,
        api_docs,
        backend,
        connections,
        connected_clients,
        manage,
        access_requests,
        desktop_updates,
        server_updates,
        open_ui,
        service_action,
        status,
    })
}

pub fn init(app: &AppHandle) -> tauri::Result<()> {
    let product_name = tray_product_name(app);
    let identity_text = tray_identity(app, &product_name);
    let build_text = local_client_build_label(app)
        .map(|built_at| format!("Desktop app build: {built_at}"))
        .unwrap_or_else(|| "Desktop app build: unavailable".into());
    let icon_bytes = tray_icon_bytes(packaged_channel(app));
    app.manage(crate::local_access_watch::LocalAccessWatch::default());
    let menu = Arc::new(build_tray_menu(
        app,
        &product_name,
        &identity_text,
        build_text,
        crate::desktop_client_only(app),
    )?);
    // L6 (#6022): the local Station's status line and Stop Station, only for
    // a verified local host with the background preview on.
    #[cfg(feature = "managed-host")]
    crate::host_lifecycle::app::attach_tray_rows(app, &menu.root)?;
    let icon = tray_icon(icon_bytes)?;
    let builder = TrayIconBuilder::with_id("station-service-tray");
    #[cfg(target_os = "linux")]
    let builder = builder.on_tray_icon_event(|tray, event| {
        if let tauri::tray::TrayIconEvent::Click {
            button,
            button_state,
            ..
        } = event
        {
            let app = tray.app_handle();
            let enabled = app
                .try_state::<TrayState>()
                .is_some_and(|state| state.actions_enabled.load(Ordering::SeqCst));
            if activates_station(enabled, button, button_state) {
                open_station_ui(app);
            }
        }
    });
    let tray = builder
        .menu(&menu.root)
        .icon(icon)
        .tooltip("Station service: checking…")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-open-ui" => open_station_ui(app),
            #[cfg(feature = "managed-host")]
            "tray-desktop-setup" if crate::desktop_client_only(app) => {
                navigate_native_renderer(app, TrayNavigationDestination::DesktopSetup)
            }
            "tray-open-api-docs" => open_station_api_docs(app),
            "tray-connections" => open_station_connections(app),
            "tray-manage" => open_station_destination(
                app,
                TrayNavigationDestination::StationOverview,
                station_overview_url,
            ),
            "tray-connected-clients" => open_paired_devices(app),
            "tray-access-requests" => crate::local_access_watch::review_next(app),
            DESKTOP_UPDATE_SETTINGS_ID => open_desktop_update_settings(app),
            SERVER_UPDATE_SETTINGS_ID => open_server_update_settings(app),
            "tray-refresh" => {
                crate::invalidate_home_ownership(app);
                kick(app);
            }
            "tray-service-action" => request_server_control(app),
            #[cfg(feature = "managed-host")]
            crate::host_lifecycle::app::TRAY_STOP_ID => crate::host_lifecycle::app::tray_stop(app),
            "tray-quit" => {
                // The durable per-user service intentionally outlives Desktop.
                // A desktop-owned sidecar does not: its teardown is idempotent
                // and deliberately has no service-control path.
                let _ = crate::desktop_companion::request_quit_with_notice(app);
            }
            _ => {}
        })
        .build(app)?;
    if !app.manage(TrayState {
        #[cfg(any(target_os = "linux", test))]
        actions_enabled: Arc::new(AtomicBool::new(false)),
        identity_text,
        icon_bytes,
        badge: Arc::default(),
        control: Arc::default(),
        menu,
        tray,
        connected_clients_in_flight: Arc::new(AtomicBool::new(false)),
        connected_clients_generation: Arc::new(AtomicU64::new(0)),
    }) {
        return Err(std::io::Error::other("Station tray state was already initialized").into());
    }
    if !app.manage(PendingTrayNavigation::default()) {
        return Err(
            std::io::Error::other("Station tray navigation state was already initialized").into(),
        );
    }
    let (wake, receiver) = channel();
    let shutting_down = Arc::new(AtomicBool::new(false));
    if !app.manage(TrayPoll {
        wake,
        shutting_down: shutting_down.clone(),
        worker: Mutex::new(None),
    }) {
        return Err(
            std::io::Error::other("Station tray poll state was already initialized").into(),
        );
    }
    let worker = spawn_poll_thread(app.clone(), receiver, shutting_down)?;
    *app.state::<TrayPoll>()
        .worker
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(worker);
    {
        use tauri_plugin_deep_link::DeepLinkExt;
        if let Ok(Some(urls)) = app.deep_link().get_current() {
            for url in urls {
                handle_browser_open_link(app, url.as_str());
            }
        }
    }
    log::info!("Station tray initialized");
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct UpdateMenuItemSpec {
    id: &'static str,
    label: &'static str,
    enabled: bool,
}

/// The closed set of update items the tray can construct. Menu code selects a
/// member; no caller can supply an arbitrary id, label, or destination.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TrayUpdateMenuItem {
    Desktop,
    Server,
}

impl TrayUpdateMenuItem {
    fn spec(self) -> UpdateMenuItemSpec {
        match self {
            Self::Desktop => UpdateMenuItemSpec {
                id: DESKTOP_UPDATE_SETTINGS_ID,
                label: DESKTOP_UPDATE_SETTINGS_LABEL,
                enabled: false,
            },
            Self::Server => UpdateMenuItemSpec {
                id: SERVER_UPDATE_SETTINGS_ID,
                label: SERVER_UPDATE_SETTINGS_LABEL,
                enabled: false,
            },
        }
    }
}

fn update_settings_menu_item<R: Runtime, M: Manager<R>>(
    manager: &M,
    item: TrayUpdateMenuItem,
) -> tauri::Result<MenuItem<R>> {
    let spec = item.spec();
    MenuItem::with_id(manager, spec.id, spec.label, spec.enabled, None::<&str>)
}

fn spawn_poll_thread(
    app: AppHandle,
    wakes: Receiver<TrayWake>,
    shutting_down: Arc<AtomicBool>,
) -> std::io::Result<thread::JoinHandle<()>> {
    thread::Builder::new()
        .name("station-service-tray-poll".into())
        .spawn(move || {
            // Keep the Rust tray and the Desktop webview on the same polling
            // path. In particular, an external service crash or recovery must
            // emit the status event even though no tray action was clicked.
            let result = catch_unwind(AssertUnwindSafe(|| {
                let mut update = || update_once(&app);
                run_poll_loop(&wakes, &mut update)
            }));
            match result {
                Ok(TrayPollExit::Shutdown) if shutting_down.load(Ordering::SeqCst) => {
                    log::debug!("Station tray poll stopped during desktop teardown");
                }
                Ok(TrayPollExit::Shutdown) => {
                    log::error!("Station tray poll received shutdown outside desktop teardown");
                    apply_poller_failure(&app);
                }
                Ok(TrayPollExit::WakeChannelDisconnected) => {
                    log::error!("Station tray poll wake channel disconnected unexpectedly");
                    apply_poller_failure(&app);
                }
                Err(_) => {
                    log::error!("Station tray poll panicked; marking native tray unavailable");
                    apply_poller_failure(&app);
                }
            }
        })
}

fn run_poll_loop<F>(wakes: &Receiver<TrayWake>, update: &mut F) -> TrayPollExit
where
    F: FnMut() -> ServiceHealth,
{
    loop {
        match poll_step(wakes, update) {
            TrayPollStep::Continue => {}
            TrayPollStep::Shutdown => return TrayPollExit::Shutdown,
            TrayPollStep::WakeChannelDisconnected => return TrayPollExit::WakeChannelDisconnected,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TrayPollStep {
    Continue,
    Shutdown,
    WakeChannelDisconnected,
}

/// Run one tray/webview convergence update and wait for either its normal
/// cadence or a supervisor kick. The managed sender stays alive until explicit
/// desktop teardown, so a disconnected channel is an observable fault rather
/// than an implied teardown.
fn poll_step<F>(wakes: &Receiver<TrayWake>, update: &mut F) -> TrayPollStep
where
    F: FnMut() -> ServiceHealth,
{
    let health = update();
    match wakes.recv_timeout(health.poll_interval()) {
        Ok(TrayWake::Kick) | Err(RecvTimeoutError::Timeout) => TrayPollStep::Continue,
        Ok(TrayWake::Shutdown) => TrayPollStep::Shutdown,
        Err(RecvTimeoutError::Disconnected) => TrayPollStep::WakeChannelDisconnected,
    }
}

fn packaged_channel(app: &AppHandle) -> Option<&'static str> {
    if cfg!(debug_assertions) {
        None
    } else {
        crate::channel_ports_generated::desktop_channel_from_identifier(&app.config().identifier)
    }
}

fn station_home(app: &AppHandle) -> std::path::PathBuf {
    resolve_station_home_for_channel(packaged_channel(app).map(std::ffi::OsStr::new))
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct PrimaryHealthModel {
    status_text: String,
    backend_text: String,
    ui_text: String,
    ui_enabled: bool,
    api_docs_text: String,
    api_docs_enabled: bool,
    navigation_enabled: bool,
    manage_text: String,
    desktop_updates_enabled: bool,
    server_updates_text: String,
    server_updates_enabled: bool,
    control: Option<ServerControl>,
    badge: Option<ServiceHealth>,
    tooltip: String,
}

trait PrimaryHealthTarget {
    fn apply(&self, model: PrimaryHealthModel);
}

struct NativePrimaryHealthTarget<'a>(&'a TrayState);

impl PrimaryHealthTarget for NativePrimaryHealthTarget<'_> {
    fn apply(&self, model: PrimaryHealthModel) {
        let state = self.0;
        let menu = &state.menu;
        if menu.client_only {
            let app = state.tray.app_handle();
            let can_open = cfg!(target_os = "macos") || app.get_webview_window("main").is_some();
            set_menu_item_enabled(&menu.open_ui, "Open Station", can_open);
            set_menu_item_enabled(
                &menu.desktop_updates,
                "Desktop app updates",
                model.desktop_updates_enabled,
            );
            let _ = state.tray.set_tooltip(Some(format!(
                "{}\nRemote Station client",
                state.identity_text
            )));
            return;
        }
        let pending = crate::local_access_watch::pending_count(state.tray.app_handle());
        if let Err(error) = menu.show_requests(pending) {
            log::error!("Station tray could not update access requests: {error}");
        }
        let _ = menu.status.set_text(model.status_text);
        let _ = menu.backend.set_text(model.backend_text);
        let _ = menu.open_ui.set_text(model.ui_text);
        set_menu_item_enabled(&menu.open_ui, "Open Station UI", model.ui_enabled);
        let _ = menu.api_docs.set_text(model.api_docs_text);
        set_menu_item_enabled(&menu.api_docs, "Open API docs", model.api_docs_enabled);
        set_menu_item_enabled(&menu.connections, "Customize", model.navigation_enabled);
        let _ = menu.manage.set_text(model.manage_text);
        set_menu_item_enabled(&menu.manage, "Manage Station", model.navigation_enabled);
        set_menu_item_enabled(
            &menu.connected_clients,
            "Devices with access",
            model.navigation_enabled,
        );
        set_menu_item_enabled(
            &menu.desktop_updates,
            "Desktop app updates",
            model.desktop_updates_enabled,
        );
        let _ = menu.server_updates.set_text(model.server_updates_text);
        set_menu_item_enabled(
            &menu.server_updates,
            "Connected server updates",
            model.server_updates_enabled,
        );
        let mut control = state.control.lock().unwrap_or_else(|e| e.into_inner());
        if !control.pending {
            control.offered = model.control;
            if let Err(error) = menu.show_control(control.offered.as_ref()) {
                control.offered = None;
                set_menu_item_enabled(&menu.service_action, "Service action", false);
                log::error!("Station tray could not update the server action: {error}");
            }
        }
        drop(control);
        #[cfg(target_os = "linux")]
        let tooltip = linux_tooltip(
            model.tooltip,
            state
                .actions_enabled
                .load(Ordering::SeqCst)
                .then_some(pending),
        );
        #[cfg(not(target_os = "linux"))]
        let tooltip = model.tooltip;
        let _ = state.tray.set_tooltip(Some(tooltip));
        update_tray_icon(state, model.badge);
    }
}

fn apply_primary_health(
    target: &impl PrimaryHealthTarget,
    identity_text: &str,
    snapshot: TrayBackendSnapshot,
    main_window_available: bool,
    main_window_ready: bool,
) {
    let destinations = tray_destination_availability(
        &snapshot,
        main_window_available,
        main_window_ready,
        cfg!(target_os = "macos"),
    );
    // Update enablement is its own derivation: the desktop item follows the
    // renderer's startup-readiness admission, never backend reachability.
    // TWIN of the click-time admission re-derivation in
    // `native_renderer_admitted`: keep the predicates identical — a divergence
    // makes the item clickable while the click no-ops.
    let renderer_admitted = main_window_available && main_window_ready;
    let desktop_route = desktop_update_route(renderer_admitted);
    let server_route = server_update_route(renderer_admitted, &snapshot);
    let status = snapshot.status();
    target.apply(PrimaryHealthModel {
        status_text: match snapshot.kind {
            TrayBackendKind::Sidecar => format!("Built-in server · {status}"),
            TrayBackendKind::Service => format!("Installed service · {status}"),
            TrayBackendKind::Unavailable => "Local server · Unavailable".into(),
        },
        badge: snapshot.badge(),
        control: snapshot.control,
        backend_text: snapshot.label.clone(),
        ui_text: snapshot.ui_label,
        ui_enabled: destinations.open_ui,
        api_docs_text: snapshot.api_docs_label,
        api_docs_enabled: destinations.api_docs,
        navigation_enabled: destinations.navigation,
        manage_text: match snapshot.kind {
            TrayBackendKind::Service => "Manage local Station…",
            TrayBackendKind::Sidecar => "Manage selected Station…",
            TrayBackendKind::Unavailable => "Manage Station…",
        }
        .into(),
        desktop_updates_enabled: desktop_route == TrayUpdateRoute::NativeRenderer,
        server_updates_text: server_updates_label(server_route).into(),
        server_updates_enabled: server_route != TrayUpdateRoute::Unavailable,
        tooltip: tray_tooltip(identity_text, &snapshot.label, status),
    });
}

fn set_menu_item_enabled(item: &MenuItem<Wry>, destination: &str, enabled: bool) {
    if let Err(error) = item.set_enabled(enabled) {
        log::error!("Station tray could not set {destination} enabled state to {enabled}: {error}");
    }
}

fn apply_connected_clients(state: &TrayState, connected_clients: String) {
    let _ = state.menu.connected_clients.set_text(connected_clients);
}

/// A tray poll fault must not leave a healthy-looking but indefinitely stale
/// menu. This disables native actions without changing service ownership or
/// issuing any service command.
fn apply_poller_failure_ui(state: &TrayState) {
    state
        .control
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .offered = None;
    let menu = &state.menu;
    if menu.client_only {
        set_menu_item_enabled(&menu.desktop_updates, "Desktop app updates", false);
        return;
    }
    update_tray_icon(state, Some(ServiceHealth::Unhealthy));
    let _ = menu.show_requests(0);
    let _ = menu.show_control(None);
    let _ = menu.status.set_text("Local server · Unavailable");
    let _ = menu.backend.set_text("Local server: unavailable");
    let _ = menu.open_ui.set_text("Open Station");
    set_menu_item_enabled(&menu.open_ui, "Open Station UI", false);
    let _ = menu.api_docs.set_text("API docs unavailable");
    set_menu_item_enabled(&menu.api_docs, "Open API docs", false);
    set_menu_item_enabled(&menu.connections, "Customize", false);
    set_menu_item_enabled(&menu.manage, "Manage Station", false);
    let _ = menu
        .connected_clients
        .set_text("Devices with access: unavailable");
    set_menu_item_enabled(&menu.connected_clients, "Devices with access", false);
    set_menu_item_enabled(&menu.desktop_updates, "Desktop app updates", false);
    let _ = menu.server_updates.set_text(SERVER_UPDATE_SETTINGS_LABEL);
    set_menu_item_enabled(&menu.server_updates, "Connected server updates", false);
    let _ = state.tray.set_tooltip(Some(tray_tooltip(
        &state.identity_text,
        "Local server: unavailable",
        "Unavailable",
    )));
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum ServerControl {
    Installed(ServiceAction, ServiceManifest),
    RestartBuiltIn(Option<u64>),
}

#[derive(Default)]
struct ControlState {
    offered: Option<ServerControl>,
    pending: bool,
}

impl ControlState {
    fn begin(&mut self) -> Option<ServerControl> {
        let control = self.offered.take()?;
        self.pending = true;
        Some(control)
    }
}

impl ServerControl {
    fn label(&self) -> &'static str {
        match self {
            Self::Installed(ServiceAction::Start, _) => "Start installed service",
            Self::Installed(ServiceAction::Stop, _) => "Stop installed service…",
            Self::RestartBuiltIn(_) => "Restart built-in server…",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TrayBackendKind {
    Service,
    Sidecar,
    Unavailable,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct TrayBackendSnapshot {
    kind: TrayBackendKind,
    health: ServiceHealth,
    label: String,
    api_docs_label: String,
    ui_label: String,
    api_origin: Option<String>,
    api_docs_url: Option<String>,
    /// The fixed installed-service settings URL, present only for a trusted
    /// service whose origin survives validation. This is the server item's
    /// browser fallback target; it is never a desktop-update destination.
    server_updates_url: Option<String>,
    ui_available: bool,
    control: Option<ServerControl>,
    sidecar_phase: Option<ServerPhase>,
}

impl TrayBackendSnapshot {
    fn transition_label(&self) -> Option<&'static str> {
        match self.sidecar_phase {
            Some(ServerPhase::Starting) => Some("Starting"),
            Some(ServerPhase::Restarting) => Some("Restarting"),
            Some(ServerPhase::Stopping) => Some("Stopping"),
            _ => None,
        }
    }

    fn status(&self) -> &'static str {
        self.transition_label()
            .unwrap_or_else(|| self.health.label())
    }

    fn badge(&self) -> Option<ServiceHealth> {
        (self.transition_label().is_none() && self.health != ServiceHealth::NotInstalled)
            .then_some(self.health)
    }

    fn can_open_api_docs(&self) -> bool {
        self.kind != TrayBackendKind::Unavailable && self.api_docs_url.is_some()
    }

    fn can_open_ui(&self) -> bool {
        self.kind != TrayBackendKind::Unavailable && self.ui_available
    }

    fn can_navigate(&self) -> bool {
        match self.kind {
            TrayBackendKind::Service => self.ui_available,
            TrayBackendKind::Sidecar => true,
            TrayBackendKind::Unavailable => false,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct TrayDestinationAvailability {
    open_ui: bool,
    api_docs: bool,
    navigation: bool,
}

/// Service destinations open in the system browser and do not require a
/// webview. Built-in sidecar navigation is native-to-webview, so both the main
/// window and its startup-readiness proof must exist. Its UI affordance stays
/// available because it owns main-window reconstruction.
fn tray_destination_availability(
    snapshot: &TrayBackendSnapshot,
    main_window_available: bool,
    main_window_ready: bool,
    main_window_recreation_supported: bool,
) -> TrayDestinationAvailability {
    let backend_reachable = matches!(
        snapshot.health,
        ServiceHealth::Running | ServiceHealth::Unhealthy
    );
    let route_available =
        snapshot.kind != TrayBackendKind::Sidecar || (main_window_available && main_window_ready);
    TrayDestinationAvailability {
        open_ui: snapshot.can_open_ui()
            && match snapshot.kind {
                // Showing Station's own window does not depend on HTTP health,
                // but a missing window needs an implemented platform rebuild.
                TrayBackendKind::Sidecar => {
                    main_window_available || main_window_recreation_supported
                }
                TrayBackendKind::Service => backend_reachable,
                TrayBackendKind::Unavailable => false,
            },
        api_docs: snapshot.can_open_api_docs() && backend_reachable,
        navigation: snapshot.can_navigate() && backend_reachable && route_available,
    }
}

struct TrayContext {
    snapshot: TrayBackendSnapshot,
    service: Option<ResolvedLocalService>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TrayNavigationDestination {
    #[cfg(feature = "managed-host")]
    DesktopSetup,
    Connections,
    PairedDevices,
    StationOverview,
    /// Compatibility alias for the pre-split single update destination. The
    /// renderer maps it to the same server card as `serverUpdates`; nothing
    /// in this host constructs it anymore, but the closed wire contract
    /// keeps accepting and serializing it.
    #[allow(dead_code)]
    CoreUpdates,
    DesktopUpdates,
    ServerUpdates,
}

fn trusted_service_manifest<'a>(
    status: &BundledServerStatus,
    owner: &DesktopOwnerSnapshot,
    manifest: Option<&'a ServiceManifest>,
) -> Option<&'a ServiceManifest> {
    let manifest = manifest?;
    display_port(manifest.server_port)?;
    display_port(manifest.ui_port)?;
    match owner {
        DesktopOwnerSnapshot::Service {
            instance_id,
            api_port,
        } if status.ownership == ServerOwnership::Service
            && manifest.instance_id == *instance_id
            && manifest.server_port == *api_port =>
        {
            Some(manifest)
        }
        DesktopOwnerSnapshot::Unowned
            if status.ownership == ServerOwnership::None && !status.fail_closed =>
        {
            Some(manifest)
        }
        DesktopOwnerSnapshot::Sidecar
        | DesktopOwnerSnapshot::Service { .. }
        | DesktopOwnerSnapshot::Unowned
        | DesktopOwnerSnapshot::Unavailable => None,
    }
}

fn sidecar_is_current(status: &BundledServerStatus, owner: &DesktopOwnerSnapshot) -> bool {
    status.ownership == ServerOwnership::Sidecar && matches!(owner, DesktopOwnerSnapshot::Sidecar)
}

fn status_health(status: &BundledServerStatus) -> ServiceHealth {
    match status.phase {
        crate::bundled_server_state::ServerPhase::Running => ServiceHealth::Running,
        crate::bundled_server_state::ServerPhase::Failed => ServiceHealth::Unhealthy,
        _ => ServiceHealth::Stopped,
    }
}

fn tray_backend_snapshot(
    status: &BundledServerStatus,
    owner: &DesktopOwnerSnapshot,
    manifest: Option<&ServiceManifest>,
    endpoint_health: Option<ServiceHealth>,
) -> TrayBackendSnapshot {
    let trusted_manifest = trusted_service_manifest(status, owner, manifest);
    if let Some(manifest) = trusted_manifest {
        let health = endpoint_health.unwrap_or(ServiceHealth::NotInstalled);
        let api_origin = station_api_origin(manifest).ok();
        let api_docs_url = api_origin
            .as_deref()
            .and_then(|origin| station_api_docs_url(origin).ok());
        let ui_available = station_ui_url(manifest).is_ok();
        let action = match owner {
            DesktopOwnerSnapshot::Service { .. } => Some(ServiceAction::Stop),
            DesktopOwnerSnapshot::Unowned if health == ServiceHealth::Stopped => {
                Some(ServiceAction::Start)
            }
            DesktopOwnerSnapshot::Sidecar | DesktopOwnerSnapshot::Unavailable => None,
            DesktopOwnerSnapshot::Unowned => None,
        };
        let control = action.map(|action| ServerControl::Installed(action, manifest.clone()));
        let api_docs_label = if api_docs_url.is_some() {
            format!("Open API docs (port {})", manifest.server_port)
        } else {
            "API docs unavailable".into()
        };
        return TrayBackendSnapshot {
            kind: TrayBackendKind::Service,
            health,
            label: if ui_available {
                format!(
                    "Service {} · UI port {}",
                    safe_instance(&manifest.instance_id),
                    manifest.ui_port
                )
            } else {
                format!(
                    "Service {} · UI unavailable",
                    safe_instance(&manifest.instance_id)
                )
            },
            api_docs_label,
            ui_label: "Open in browser".into(),
            api_origin,
            api_docs_url,
            server_updates_url: station_core_update_url(manifest).ok(),
            ui_available,
            control,
            sidecar_phase: None,
        };
    }

    if sidecar_is_current(status, owner) {
        let health = status_health(status);
        let label = match status.port.and_then(display_port) {
            Some(_) => "Local server: built into desktop app".into(),
            None => "Local server: built into desktop app · API unavailable".into(),
        };
        let api_origin = status
            .api_base
            .as_deref()
            .and_then(|base| crate::exact_origin(base).ok());
        let api_docs_url = api_origin
            .as_deref()
            .and_then(|origin| station_api_docs_url(origin).ok());
        let api_docs_label = match (status.port.and_then(display_port), api_docs_url.as_ref()) {
            (Some(api_port), Some(_)) => format!("Open API docs (port {api_port})"),
            _ => "API docs unavailable".into(),
        };
        return TrayBackendSnapshot {
            kind: TrayBackendKind::Sidecar,
            health,
            label,
            api_docs_label,
            ui_label: "Open Station".into(),
            api_origin,
            api_docs_url,
            server_updates_url: None,
            ui_available: true,
            sidecar_phase: Some(status.phase),
            control: (!status.fail_closed
                && matches!(status.phase, ServerPhase::Running | ServerPhase::Failed))
            .then_some(ServerControl::RestartBuiltIn(status.generation)),
        };
    }

    let health = if status.fail_closed {
        ServiceHealth::Unhealthy
    } else {
        ServiceHealth::NotInstalled
    };
    TrayBackendSnapshot {
        kind: TrayBackendKind::Unavailable,
        health,
        label: "Local server: unavailable".into(),
        api_docs_label: "API docs unavailable".into(),
        ui_label: "Open Station".into(),
        api_origin: None,
        api_docs_url: None,
        server_updates_url: None,
        ui_available: false,
        control: None,
        sidecar_phase: None,
    }
}

fn tray_product_name(app: &AppHandle) -> String {
    let package = app.package_info();
    product_name_label(&package.name).into()
}

fn tray_identity(app: &AppHandle, product_name: &str) -> String {
    identity_label(product_name, &app.package_info().version.to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LocalClientBuildManifest {
    built_at: String,
}

/// The tray belongs to the installed desktop app, not an attached service.
/// Read only its packaged resource; service HTTP/mtime/environment metadata
/// would conflate backend deployment and local artifact provenance.
fn local_client_build_label(app: &AppHandle) -> Option<String> {
    let resource_dir = crate::desktop_runtime_resource_dir(app).ok()?;
    let manifest =
        read_local_client_build_manifest(&resource_dir.join("dist-server/station-build.json"))?;
    compact_utc_build_label(&manifest.built_at)
}

fn read_local_client_build_manifest(path: &Path) -> Option<LocalClientBuildManifest> {
    let metadata = symlink_metadata(path).ok()?;
    if !metadata.file_type().is_file() || metadata.len() > 16 * 1024 {
        return None;
    }
    let raw = read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn compact_utc_build_label(value: &str) -> Option<String> {
    // The resource writer normalizes ISO UTC; keep tray parsing deliberately
    // narrow so malformed input disappears rather than looking plausible.
    let bytes = value.as_bytes();
    if value.len() != 24
        || bytes.get(4) != Some(&b'-')
        || bytes.get(7) != Some(&b'-')
        || bytes.get(10) != Some(&b'T')
        || bytes.get(13) != Some(&b':')
        || bytes.get(16) != Some(&b':')
        || bytes.get(19) != Some(&b'.')
        || !value.ends_with('Z')
        || !bytes.iter().enumerate().all(|(index, byte)| {
            matches!(index, 4 | 7 | 10 | 13 | 16 | 19 | 23) || byte.is_ascii_digit()
        })
        || !valid_calendar_utc(value)
    {
        return None;
    }
    Some(value[..19].replace('T', " ") + " UTC")
}

fn valid_calendar_utc(value: &str) -> bool {
    let parse = |start: usize, end: usize| value.get(start..end)?.parse::<u32>().ok();
    let (Some(year), Some(month), Some(day), Some(hour), Some(minute), Some(second)) = (
        parse(0, 4),
        parse(5, 7),
        parse(8, 10),
        parse(11, 13),
        parse(14, 16),
        parse(17, 19),
    ) else {
        return false;
    };
    if !(1..=12).contains(&month) || day == 0 || hour > 23 || minute > 59 || second > 59 {
        return false;
    }
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return false,
    };
    day <= max_day
}

fn identity_label(product_name: &str, version: &str) -> String {
    format!("{} v{version}", product_name_label(product_name))
}

fn product_name_label(product_name: &str) -> &str {
    let product_name = product_name.trim();
    if product_name.is_empty() {
        "Station"
    } else {
        product_name
    }
}

fn quit_label(product_name: &str) -> String {
    format!("Quit {}", product_name_label(product_name))
}

fn safe_instance(value: &str) -> &str {
    if !value.is_empty()
        && value.len() <= 64
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        value
    } else {
        "custom"
    }
}

fn display_port(port: u16) -> Option<u16> {
    (port != 0).then_some(port)
}

fn tray_tooltip(identity: &str, backend: &str, status: &str) -> String {
    format!("{identity}\n{backend}\nServer: {status}")
}

fn tray_context(app: &AppHandle) -> TrayContext {
    let status = crate::unified_server_status(app);
    let owner = crate::desktop_owner_snapshot(app);
    if crate::desktop_client_only(app) {
        let mut snapshot = tray_backend_snapshot(&status, &owner, None, None);
        snapshot.label = "Remote Station client".into();
        return TrayContext {
            snapshot,
            service: None,
        };
    }
    let service = discover_manifest_for_runtime(
        &crate::service_state::resolve_station_root(),
        &station_home(app),
    );
    let trusted_manifest = trusted_service_manifest(
        &status,
        &owner,
        service.as_ref().map(|service| &service.manifest),
    );
    let has_trusted_manifest = trusted_manifest.is_some();
    let endpoint_health = trusted_manifest.map(|manifest| {
        probe_service_with_local_proof(Some(manifest), &|boot_id| {
            let Some(state) = app.try_state::<crate::DesktopServerState>() else {
                return false;
            };
            let Ok(api_base) = station_api_origin(manifest) else {
                return false;
            };
            let ticket = crate::startup_readiness::StartupTicket {
                generation: 0,
                instance_id: manifest.instance_id.clone(),
                boot_id: boot_id.to_owned(),
                api_base,
            };
            crate::prove_bundled_startup_identity(&state.supervisor.context.launch, &ticket).is_ok()
        })
    });
    if matches!(owner, DesktopOwnerSnapshot::Service { .. })
        && endpoint_health != Some(ServiceHealth::Running)
    {
        crate::invalidate_home_ownership(app);
    }
    let snapshot = tray_backend_snapshot(&status, &owner, trusted_manifest, endpoint_health);
    TrayContext {
        snapshot,
        service: service_for_trusted_manifest(has_trusted_manifest, || service),
    }
}

/// Preserve the discovered service only when it produced the trusted manifest.
/// `bool::then_some` eagerly evaluates its argument, so it is unsafe here: a
/// healthy sidecar intentionally has no runtime-owned service to retain.
fn service_for_trusted_manifest<T>(
    has_trusted_manifest: bool,
    service: impl FnOnce() -> Option<T>,
) -> Option<T> {
    has_trusted_manifest.then(service).flatten()
}

fn open_station_connections(app: &AppHandle) {
    open_station_destination(
        app,
        TrayNavigationDestination::Connections,
        station_connections_url,
    );
}

fn open_paired_devices(app: &AppHandle) {
    open_station_destination(
        app,
        TrayNavigationDestination::PairedDevices,
        station_paired_devices_url,
    );
}

/// The route an update destination takes. These variants are the whole
/// contract: a tray update click either navigates the native renderer or
/// opens the trusted installed service's fixed browser destination, and
/// nothing else.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TrayUpdateRoute {
    NativeRenderer,
    InstalledServiceBrowser,
    Unavailable,
}

/// Desktop update settings live only in the packaged app's own renderer: the
/// signed Tauri updater owns desktop release availability, and its settings
/// card has no browser home. Admission is the renderer's own startup
/// readiness — never server reachability, which says nothing about whether
/// this desktop app can reach its own UI.
fn desktop_update_route(renderer_admitted: bool) -> TrayUpdateRoute {
    if renderer_admitted {
        TrayUpdateRoute::NativeRenderer
    } else {
        TrayUpdateRoute::Unavailable
    }
}

/// An attached service owns its own update page even when Desktop has
/// another Station selected. Only a built-in backend uses the selected card.
fn server_update_route(renderer_admitted: bool, snapshot: &TrayBackendSnapshot) -> TrayUpdateRoute {
    if renderer_admitted && snapshot.kind == TrayBackendKind::Sidecar {
        return TrayUpdateRoute::NativeRenderer;
    }
    let backend_reachable = matches!(
        snapshot.health,
        ServiceHealth::Running | ServiceHealth::Unhealthy
    );
    if snapshot.kind == TrayBackendKind::Service
        && backend_reachable
        && snapshot.server_updates_url.is_some()
    {
        TrayUpdateRoute::InstalledServiceBrowser
    } else {
        TrayUpdateRoute::Unavailable
    }
}

fn server_updates_label(route: TrayUpdateRoute) -> &'static str {
    match route {
        TrayUpdateRoute::InstalledServiceBrowser => SERVICE_UPDATE_LABEL,
        TrayUpdateRoute::NativeRenderer => SERVER_UPDATE_SETTINGS_LABEL,
        TrayUpdateRoute::Unavailable => "Server updates unavailable",
    }
}

/// The renderer the tray may navigate: the main webview window must exist and
/// its startup-readiness admission must have completed. A protected window is
/// never forced visible here.
///
/// TWIN of the poller enablement derivation in `apply_primary_health`: keep
/// the predicates identical — a divergence makes the item clickable while the
/// click no-ops (or greyed out while a click would have worked).
fn native_renderer_admitted(app: &AppHandle) -> bool {
    app.get_webview_window("main").is_some() && crate::main_window_activation_available(app)
}

fn open_desktop_update_settings(app: &AppHandle) {
    // The desktop updater's settings exist only in this packaged app's own
    // renderer. There is deliberately no browser fallback: the connected
    // server's update check is a different mechanism, and the opener is never
    // asked to open a desktop-update destination.
    match desktop_update_route(native_renderer_admitted(app)) {
        TrayUpdateRoute::NativeRenderer => {
            navigate_native_renderer(app, TrayNavigationDestination::DesktopUpdates)
        }
        TrayUpdateRoute::InstalledServiceBrowser | TrayUpdateRoute::Unavailable => {
            log::warn!(
                "Station tray could not open desktop update settings: no admitted native renderer"
            )
        }
    }
}

fn open_server_update_settings(app: &AppHandle) {
    let context = tray_context(app);
    match server_update_route(native_renderer_admitted(app), &context.snapshot) {
        TrayUpdateRoute::NativeRenderer => {
            navigate_native_renderer(app, TrayNavigationDestination::ServerUpdates)
        }
        TrayUpdateRoute::InstalledServiceBrowser => {
            let Some(url) = context.snapshot.server_updates_url.clone() else {
                log::warn!(
                    "Station tray could not open installed service updates: no trusted service destination"
                );
                return;
            };
            if let Err(error) = app.opener().open_url(url, None::<&str>) {
                log::error!(
                    "Station tray could not open installed service updates: native opener rejected the destination: {error}"
                );
            }
        }
        TrayUpdateRoute::Unavailable => {
            log::warn!(
                "Station tray could not open server update settings: no admitted native renderer or trusted installed service"
            )
        }
    }
}

/// The shared native leg of both update destinations: focus (never recreate or
/// force) the main window, queue the destination for replay, and emit the
/// tray-navigation event the renderer's canonical navigate consumes.
fn navigate_native_renderer(app: &AppHandle, destination: TrayNavigationDestination) {
    match focus_station_window(app, false) {
        Ok((label, revealed)) => {
            queue_tray_navigation(app, destination);
            if let Err(error) = app.emit_to(label, TRAY_NAVIGATION_EVENT, destination) {
                log::error!("Station tray could not navigate to {destination:?}: {error}");
            }
            if !revealed {
                log::info!(
                    "Station tray deferred {destination:?} until main-window startup readiness completes"
                );
            }
        }
        Err(error) => {
            log::warn!("Station tray could not navigate to {destination:?}: {error}")
        }
    }
}

fn open_station_destination(
    app: &AppHandle,
    destination_kind: TrayNavigationDestination,
    destination: fn(&ServiceManifest) -> Result<String, String>,
) {
    let context = tray_context(app);
    if !tray_destination_availability(
        &context.snapshot,
        true,
        native_renderer_admitted(app),
        false,
    )
    .navigation
    {
        log::warn!("Station tray destination is no longer available");
        return;
    }
    match context.snapshot.kind {
        TrayBackendKind::Service => {
            let Some(service) = context.service else {
                log::warn!(
                    "Station tray could not open {destination_kind:?}: trusted service disappeared"
                );
                return;
            };
            match destination(&service.manifest) {
                Ok(url) => {
                    if let Err(error) = app.opener().open_url(url, None::<&str>) {
                        log::error!(
                            "Station tray could not open {destination_kind:?}: native opener rejected the destination: {error}"
                        );
                    }
                }
                Err(error) => log::error!(
                    "Station tray refused the {destination_kind:?} destination: {error}"
                ),
            }
        }
        TrayBackendKind::Sidecar => match focus_station_window(app, false) {
            Ok((label, revealed)) => {
                queue_tray_navigation(app, destination_kind);
                if let Err(error) = app.emit_to(label, TRAY_NAVIGATION_EVENT, destination_kind) {
                    log::error!("Station tray could not navigate to {destination_kind:?}: {error}");
                }
                if !revealed {
                    log::info!(
                        "Station tray deferred {destination_kind:?} until main-window startup readiness completes"
                    );
                }
            }
            Err(error) => {
                log::warn!("Station tray could not navigate to {destination_kind:?}: {error}")
            }
        },
        TrayBackendKind::Unavailable => {
            log::warn!("Station tray could not open {destination_kind:?}: backend is unavailable")
        }
    }
}

fn focus_station_window(app: &AppHandle, recreate: bool) -> Result<(String, bool), String> {
    if recreate {
        crate::ensure_main_window(app)?;
    }
    let label = app
        .get_webview_window("main")
        .ok_or_else(|| "main window does not exist".to_string())?
        .label()
        .to_string();
    Ok((label, crate::request_main_window_activation(app)))
}

fn queue_tray_navigation(app: &AppHandle, destination: TrayNavigationDestination) {
    let Some(pending) = app.try_state::<PendingTrayNavigation>() else {
        log::error!("Station tray could not retain {destination:?}: replay state is unavailable");
        return;
    };
    let replaced = pending
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .queue(destination, Instant::now());
    log::info!("Station tray queued {destination:?} navigation for renderer replay");
    if let Some(replaced) = replaced {
        log::info!(
            "Station tray replaced pending {:?} navigation with {destination:?}",
            replaced.destination
        );
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PendingTrayNavigationReplay {
    id: u64,
    destination: TrayNavigationDestination,
}

fn tray_navigation_label_admitted(label: &str) -> bool {
    label == "main"
}

#[tauri::command]
pub(crate) fn take_pending_tray_navigation<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    app: AppHandle<R>,
) -> Result<Option<PendingTrayNavigationReplay>, String> {
    if !tray_navigation_label_admitted(window.label()) {
        return Err("Tray navigation replay is accepted only from the main WebView.".into());
    }
    Ok(app
        .try_state::<PendingTrayNavigation>()
        .and_then(|pending| {
            pending
                .0
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .take_lease(Instant::now())
        }))
}

#[tauri::command]
pub(crate) fn ack_pending_tray_navigation<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    app: AppHandle<R>,
    id: u64,
) -> Result<bool, String> {
    if !tray_navigation_label_admitted(window.label()) {
        return Err("Tray navigation replay is accepted only from the main WebView.".into());
    }
    Ok(app
        .try_state::<PendingTrayNavigation>()
        .is_some_and(|pending| {
            pending
                .0
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .acknowledge(id)
        }))
}

pub(crate) fn release_pending_navigation_lease<R: Runtime>(app: &AppHandle<R>, reason: &str) {
    let Some(pending) = app.try_state::<PendingTrayNavigation>() else {
        return;
    };
    if pending
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .release_lease()
    {
        log::info!("Station tray released pending navigation lease after {reason}");
    }
}

pub(crate) fn invalidate_pending_navigation(app: &AppHandle, reason: &str) {
    let Some(pending) = app.try_state::<PendingTrayNavigation>() else {
        return;
    };
    if pending
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .invalidate()
    {
        log::info!("Station tray discarded pending navigation after {reason}");
    }
}

fn tray_icon_bytes(channel: Option<&str>) -> &'static [u8] {
    match channel {
        Some("stable") => STATION_TRAY_ICON,
        Some("nightly") => NIGHTLY_TRAY_ICON,
        // An unpackaged debug build is Dev; production config only maps the
        // reviewed stable, beta, and nightly identifiers above.
        Some(_) | None => DEV_TRAY_ICON,
    }
}

fn tray_icon(icon_bytes: &'static [u8]) -> tauri::Result<Image<'static>> {
    Image::from_bytes(icon_bytes).map(Image::to_owned)
}

// Keep the channel artwork visible. Each glyph has a different silhouette
// and a white surround so it remains legible on either menu bar appearance.
fn badged_icon(
    bytes: &'static [u8],
    health: Option<ServiceHealth>,
) -> tauri::Result<Image<'static>> {
    let base = tray_icon(bytes)?;
    let (glyph, color) = match health {
        Some(ServiceHealth::Running) => (
            include_bytes!("../icons/tray-running.png").as_slice(),
            [0, 120, 72],
        ),
        Some(ServiceHealth::Unhealthy) => (
            include_bytes!("../icons/tray-unhealthy.png").as_slice(),
            [198, 39, 39],
        ),
        Some(ServiceHealth::Stopped) => (
            include_bytes!("../icons/tray-stopped.png").as_slice(),
            [55, 65, 81],
        ),
        _ => return Ok(base),
    };
    let glyph = tray_icon(glyph)?;
    if (base.width(), base.height(), glyph.width(), glyph.height()) != (64, 64, 32, 32) {
        return Err(std::io::Error::other("Unexpected tray icon dimensions").into());
    }
    let mut pixels = base.rgba().to_vec();
    for (i, pixel) in pixels.chunks_exact_mut(4).enumerate() {
        let x = (i % 64) as i32 - 46;
        let y = (i / 64) as i32 - 46;
        if x * x + y * y <= 18 * 18 {
            pixel.copy_from_slice(&[255; 4]);
        }
        if (-16..16).contains(&x) && (-16..16).contains(&y) {
            let offset = ((y + 16) * 32 + x + 16) as usize * 4;
            let mask = &glyph.rgba()[offset..offset + 4];
            if mask[3] != 0 {
                pixel.copy_from_slice(&[
                    color[0].max(mask[0]),
                    color[1].max(mask[1]),
                    color[2].max(mask[2]),
                    255,
                ]);
            }
        }
    }
    Ok(Image::new_owned(pixels, 64, 64))
}

fn update_tray_icon(state: &TrayState, health: Option<ServiceHealth>) {
    let mut last = state.badge.lock().unwrap_or_else(|e| e.into_inner());
    if *last == health {
        return;
    }
    match badged_icon(state.icon_bytes, health).and_then(|icon| state.tray.set_icon(Some(icon))) {
        Ok(()) => *last = health,
        Err(error) => log::warn!("Could not update Station tray icon: {error}"),
    }
}

fn open_station_ui(app: &AppHandle) {
    if crate::desktop_client_only(app) {
        show_station_window(app);
        return;
    }
    let context = tray_context(app);
    match context.snapshot.kind {
        TrayBackendKind::Service => {
            let Some(service) = context.service else {
                log::warn!("Station tray could not open the UI: trusted service disappeared");
                return;
            };
            if let Err(error) = open_manifest_ui(&service.manifest, |url| {
                app.opener().open_url(url.to_owned(), None::<&str>)
            }) {
                log::error!("Station tray could not open the UI: {error}");
            }
        }
        TrayBackendKind::Sidecar => show_station_window(app),
        TrayBackendKind::Unavailable => {
            log::warn!("Station tray could not open the UI: backend is unavailable");
        }
    }
}

fn show_station_window(app: &AppHandle) {
    match focus_station_window(app, true) {
        Ok((_label, true)) => {}
        Ok((_label, false)) => log::info!(
            "Station tray deferred showing the UI until main-window startup readiness completes"
        ),
        Err(error) => log::error!("Station tray could not show the UI: {error}"),
    }
}

fn open_station_api_docs(app: &AppHandle) {
    let context = tray_context(app);
    let Some(launch_url) = context.snapshot.api_docs_url.clone() else {
        log::warn!(
            "Station tray could not open API docs for {:?}: no validated local API origin is available",
            context.snapshot.kind
        );
        return;
    };
    let Some(api_origin) = context.snapshot.api_origin.clone() else {
        log::warn!("Station tray could not open API docs: no validated local API origin");
        return;
    };
    // The service manifest names the home of the Station actually serving
    // these docs; a desktop-owned sidecar serves this process's own home.
    let base_dir = context
        .service
        .as_ref()
        .map(|service| service.base_dir.clone())
        .unwrap_or_else(|| station_home(app));

    // Minting is a blocking loopback request. The menu event handler runs on
    // the UI thread, where a stalled request would freeze the whole tray.
    let app = app.clone();
    thread::spawn(move || {
        let url = match mint_api_docs_capability(&api_origin, &base_dir) {
            Ok(capability) => match api_docs_launch_url_with_capability(&launch_url, &capability) {
                Ok(url) => url,
                Err(error) => {
                    log::error!("Station tray could not open API docs: {error}");
                    launch_url
                }
            },
            Err(error) => {
                // Open the launcher regardless: it states plainly that sign-in
                // did not complete, which is more use than a menu item that
                // appears to do nothing at all.
                log::error!("Station tray could not mint an API docs capability: {error}");
                launch_url
            }
        };
        if let Err(error) = app.opener().open_url(&url, None::<&str>) {
            log::error!("Station tray could not open API docs: {error}");
        }
    });
}

fn open_manifest_ui<E>(
    manifest: &ServiceManifest,
    opener: impl FnOnce(&str) -> Result<(), E>,
) -> Result<(), String>
where
    E: Display,
{
    let url = station_ui_url(manifest)?;
    opener(&url).map_err(|error| format!("native opener rejected {url}: {error}"))
}

fn station_ui_url(manifest: &ServiceManifest) -> Result<String, String> {
    let raw_host = manifest.host.as_str();
    if raw_host.is_empty() || raw_host.trim() != raw_host {
        return Err("service host must be a non-empty canonical host".into());
    }

    let host = match raw_host {
        // A wildcard listener is reachable from this device through loopback.
        "0.0.0.0" | "::" => "127.0.0.1".to_string(),
        "localhost" => raw_host.to_string(),
        bracketed if bracketed.starts_with('[') && bracketed.ends_with(']') => {
            let unbracketed = &bracketed[1..bracketed.len() - 1];
            match unbracketed.parse::<IpAddr>() {
                Ok(IpAddr::V6(_)) => bracketed.to_string(),
                _ => return Err("service host is not a supported IP address or localhost".into()),
            }
        }
        address => match address.parse::<IpAddr>() {
            Ok(IpAddr::V4(_)) => address.to_string(),
            Ok(IpAddr::V6(_)) => format!("[{address}]"),
            Err(_) => {
                return Err("service host is not a supported IP address or localhost".into());
            }
        },
    };

    Ok(format!("http://{host}:{}", manifest.ui_port))
}

fn station_connections_url(manifest: &ServiceManifest) -> Result<String, String> {
    Ok(format!("{}/connections", station_ui_url(manifest)?))
}

fn station_overview_url(manifest: &ServiceManifest) -> Result<String, String> {
    Ok(format!(
        "{}/station?stationTarget=local",
        station_ui_url(manifest)?
    ))
}

fn station_paired_devices_url(manifest: &ServiceManifest) -> Result<String, String> {
    Ok(format!(
        "{}/station/devices?stationTarget=local",
        station_ui_url(manifest)?
    ))
}

fn station_api_origin(manifest: &ServiceManifest) -> Result<String, String> {
    let mut url = url::Url::parse(&station_ui_url(manifest)?)
        .map_err(|_| "invalid Station URL".to_string())?;
    url.set_port(Some(manifest.server_port))
        .map_err(|_| "invalid Station API port".to_string())?;
    Ok(url.origin().ascii_serialization())
}

/// Station's own launcher page for the framework-served API docs. Mirrors
/// `PUBLIC_DEVICE_PAIRING_API_DOCS_LAUNCH_PATH` in
/// `packages/contracts/src/environment-security.ts`; the server owns the
/// contract and a mismatch surfaces as a 404 from the launcher, not a silent
/// downgrade to an unauthenticated docs page.
const API_DOCS_LAUNCH_PATH: &str = "/.well-known/station/v1/pairing/api-docs";

/// Mirrors `PUBLIC_DEVICE_PAIRING_UI_BOOTSTRAP_MINT_PATH`.
const API_DOCS_CAPABILITY_MINT_PATH: &str = "/.well-known/station/v1/pairing/mint-ui-bootstrap";

/// Mirrors the `api-docs` member of `UI_BOOTSTRAP_PURPOSES` in
/// `src-server/runtime/routes/runtime-routes.ts`. An unknown purpose is
/// refused with 400 rather than silently sharing a slot, so a drift here
/// surfaces as a failed mint instead of the invalidation bug it fixes.
const API_DOCS_CAPABILITY_PURPOSE: &str = "api-docs";

/// A base64url encoding of 32 bytes is 43 characters. The margin allows the
/// server to widen the value without a lockstep desktop release; it does not
/// admit a value large enough to matter.
const MAX_API_DOCS_CAPABILITY_LEN: usize = 128;

/// Enough for the mint's small JSON object. A body larger than this is
/// REFUSED, not truncated: truncating leaves `{"token":"…"} ` followed by
/// padding parsing cleanly, so a capped read alone would accept an oversized
/// response while looking like it had rejected one.
const MAX_API_DOCS_MINT_RESPONSE_BYTES: usize = 8 * 1024;

fn station_api_docs_url(api_origin: &str) -> Result<String, String> {
    let origin = crate::exact_origin(api_origin)?;
    if api_origin != origin {
        return Err("API docs require an exact Station origin".into());
    }
    let parsed = url::Url::parse(&origin).map_err(|_| "invalid Station API origin".to_string())?;
    let is_local = match parsed.host_str() {
        Some("localhost") => true,
        Some(host) => host
            .parse::<IpAddr>()
            .map(|address| address.is_loopback())
            .unwrap_or(false),
        None => false,
    };
    if !is_local {
        return Err("API docs require a local Station origin".into());
    }
    Ok(format!("{origin}{API_DOCS_LAUNCH_PATH}"))
}

/// The system browser holds no Station credential and cannot set an
/// `Authorization` header on a top-level navigation, so opening the docs
/// directly answers 401. The tray opens Station's own launcher page instead,
/// handing it a single-use capability in the URL FRAGMENT: a fragment is never
/// transmitted to the server, so the capability stays out of request logs and
/// out of the query string, where Station refuses credentials outright.
fn api_docs_launch_url_with_capability(
    launch_url: &str,
    capability: &str,
) -> Result<String, String> {
    // The capability is a 32-byte base64url value. Bounding the length as well
    // as the alphabet keeps a wedged or hostile listener from handing the tray
    // an arbitrarily long string to carry into a URL.
    if capability.is_empty()
        || capability.len() > MAX_API_DOCS_CAPABILITY_LEN
        || !capability
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return Err("Station returned a malformed API docs capability".into());
    }
    Ok(format!("{launch_url}#station-ui-bootstrap={capability}"))
}

/// Exchanges the owner-only per-boot local-grant secret for the current
/// single-use UI bootstrap capability. Possession of that file is the proof;
/// loopback alone is a transport position and never authority, which is why
/// the launcher page cannot mint this for itself.
/// Reads at most `max` bytes and REFUSES a body that would exceed it.
///
/// Reading `max` bytes and stopping is not the same thing. A truncated body
/// can still be valid JSON -- `{"token":"…"}` followed by padding parses
/// cleanly once the padding is cut off -- so a plain capped read accepts an
/// oversized response while appearing to have bounded it. Reading one byte
/// past the limit is what makes "too large" observable at all.
fn read_bounded(reader: impl Read, max: usize) -> Result<String, String> {
    let mut raw = String::new();
    let read = reader
        .take(max as u64 + 1)
        .read_to_string(&mut raw)
        .map_err(|_| "invalid API docs capability response".to_string())?;
    if read > max {
        return Err("Station returned an oversized API docs capability response".into());
    }
    Ok(raw)
}

fn mint_api_docs_capability(api_origin: &str, base_dir: &Path) -> Result<String, String> {
    // #6019: a home with a host identity mints only over its pinned
    // listener, into the API docs slot of its own. A refusal there is final;
    // the launcher page then says that sign-in did not complete.
    if crate::pinned_host::has_identity(base_dir) {
        return crate::pinned_host::request_browser_sign_in(
            base_dir,
            crate::pinned_host::BrowserLink::ApiDocs,
            "Station app",
        )
        .map(|token| token.as_str().to_owned())
        .map_err(|failure| {
            format!(
                "Station's private connection refused the API docs capability ({})",
                failure.code()
            )
        });
    }
    let secret_path = base_dir.join("runtime").join("local-grant.secret");
    let secret = crate::service_state::read_owner_only_file(&secret_path, "local grant secret")
        .map_err(|error| format!("read Station local grant secret: {error}"))?
        .trim()
        .to_string();
    if secret.is_empty() {
        return Err("Station local grant secret is empty".into());
    }
    let endpoint = url::Url::parse(api_origin)
        .map_err(|_| "invalid Station API origin".to_string())?
        .join(API_DOCS_CAPABILITY_MINT_PATH)
        .map_err(|_| "invalid Station API origin".to_string())?;
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(10)))
        .http_status_as_error(false)
        .build()
        .into();
    let mut response = agent
        .post(endpoint.as_str())
        .header("Content-Type", "application/json")
        .send(
            serde_json::to_string(&serde_json::json!({
                "secret": secret,
                // Its own capability slot. Sharing the launcher's meant every
                // click of this menu item invalidated a pending `station
                // start` link, which then failed for a reason nothing on
                // screen explained (#1259).
                "purpose": API_DOCS_CAPABILITY_PURPOSE,
            }))
            .map_err(|_| "invalid API docs capability request".to_string())?,
        )
        .map_err(|_| "could not reach Station to mint an API docs capability".to_string())?;
    let status = response.status().as_u16();
    // Bounded read: this speaks to whatever holds the port, which during a
    // service restart is not necessarily Station. An unbounded read of an
    // attacker-controlled or wedged listener is a memory-exhaustion path.
    let raw = read_bounded(
        response.body_mut().as_reader(),
        MAX_API_DOCS_MINT_RESPONSE_BYTES,
    )?;
    if !(200..300).contains(&status) {
        return Err(format!(
            "Station refused the API docs capability (HTTP {status})"
        ));
    }
    let parsed: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|_| "invalid API docs capability response".to_string())?;
    parsed
        .get("token")
        .and_then(serde_json::Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "Station returned no API docs capability".to_string())
}

/// Reveal the native tray menu from a renderer-owned affordance. Tauri's
/// public wrapper intentionally keeps the platform implementation private;
/// `with_inner_tray_icon` marshals this operation onto the native main thread.
/// Linux indicators do not support programmatic menu reveal, so callers get
/// an explicit `false` instead of a successful no-op.
pub(crate) fn open_menu(app: &AppHandle) -> Result<bool, String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let state = app
            .try_state::<TrayState>()
            .ok_or_else(|| "The desktop tray is not available.".to_string())?;
        kick(app);
        state
            .tray
            .with_inner_tray_icon(|tray| tray.show_menu())
            .map_err(|error| format!("Station could not open the desktop tray menu: {error}"))?;
        Ok(true)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = app;
        Ok(false)
    }
}

const CONNECTED_CLIENTS_BODY_LIMIT: u64 = 64 * 1024;
const CONNECTED_CLIENTS_DEVICE_LIMIT: usize = 1_024;
const CONNECTED_CLIENTS_TOTAL_LIMIT: u64 = 256;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConnectedClientsResponse {
    connected_clients: u64,
    connected_devices: u64,
    observed_at: u64,
}

/// Reads only the bounded aggregate projection. The bearer remains native and
/// every unavailable authority/transport/shape path stays explicitly unknown.
fn connected_clients_label(app: &AppHandle, context: &TrayContext) -> String {
    let Some(origin) = context.snapshot.api_origin.as_deref() else {
        return "Devices with access: unavailable".to_string();
    };
    // The tray counts only for the local server it trusts. A host-enrolled
    // active Station counts there only when its binding names this runtime's
    // home, and is read only over its pinned listener (#6019).
    let Ok(consumer) = crate::pinned_native_consumer::for_local_station(app, origin) else {
        return "Devices with access: unavailable".to_string();
    };
    connected_clients_label_at(&consumer.target, &consumer.credential)
}

fn connected_clients_label_at(
    target: &crate::pinned_native_consumer::ConsumerTarget,
    credential: &str,
) -> String {
    let Some(endpoint) = target.url("/api/client-presence/summary") else {
        return "Devices with access: unavailable".to_string();
    };
    let request = match ureq::http::Request::builder()
        .method("GET")
        .uri(endpoint.as_str())
        .header("Authorization", format!("Bearer {credential}"))
        .body(Vec::new())
    {
        Ok(request) => request,
        Err(_) => return "Devices with access: unavailable".to_string(),
    };
    let mut response = match target.agent(crate::native_http_agent_config()).run(request) {
        Ok(response) if response.status().as_u16() == 200 => response,
        _ => return "Devices with access: unavailable".to_string(),
    };
    let mut body = String::new();
    if response
        .body_mut()
        .as_reader()
        .take(CONNECTED_CLIENTS_BODY_LIMIT + 1)
        .read_to_string(&mut body)
        .is_err()
        || body.len() as u64 > CONNECTED_CLIENTS_BODY_LIMIT
    {
        return "Devices with access: unavailable".to_string();
    }
    connected_clients_label_from_body(&body)
        .unwrap_or_else(|| "Devices with access: unavailable".to_string())
}

fn connected_clients_label_from_body(body: &str) -> Option<String> {
    let parsed = serde_json::from_str::<ConnectedClientsResponse>(body).ok()?;
    if parsed.connected_devices as usize > CONNECTED_CLIENTS_DEVICE_LIMIT
        || parsed.connected_clients > CONNECTED_CLIENTS_TOTAL_LIMIT
        || parsed.observed_at == 0
    {
        return None;
    }
    if parsed.connected_devices == 0 && parsed.connected_clients == 0 {
        return Some("Devices with access: none connected".to_string());
    }
    let devices = match parsed.connected_devices {
        1 => "1 device".to_string(),
        count => format!("{count} devices"),
    };
    let clients = match parsed.connected_clients {
        1 => "1 client".to_string(),
        count => format!("{count} clients"),
    };
    Some(format!("Devices with access: {devices} · {clients}"))
}

fn station_core_update_url(manifest: &ServiceManifest) -> Result<String, String> {
    Ok(format!(
        "{}{}",
        station_ui_url(manifest)?,
        CORE_UPDATE_SETTINGS_PATH
    ))
}

fn request_server_control(app: &AppHandle) {
    let state = app.state::<TrayState>();
    let Some(control) = state
        .control
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .begin()
    else {
        return;
    };
    set_menu_item_enabled(&state.menu.service_action, "Service action", false);
    let handle = app.clone();
    let verb = match control {
        ServerControl::Installed(ServiceAction::Start, _) => {
            return dispatch_server_control(handle, control)
        }
        ServerControl::Installed(ServiceAction::Stop, _) => "Stop",
        ServerControl::RestartBuiltIn(_) => "Restart",
    };
    app.dialog()
        .message("This disconnects everyone using this local server and can interrupt active work.")
        .title(format!("{}?", control.label().trim_end_matches('…')))
        .buttons(MessageDialogButtons::OkCancelCustom(
            verb.into(),
            "Cancel".into(),
        ))
        .show(move |confirmed| {
            if confirmed {
                dispatch_server_control(handle, control);
            } else {
                finish_server_control(&handle);
            }
        });
}

fn finish_server_control(app: &AppHandle) {
    app.state::<TrayState>()
        .control
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .pending = false;
    kick(app);
}

// Recheck after the confirmation dialog. A stale Start must never become Stop.
fn admit_server_control(
    requested: ServerControl,
    context: &TrayContext,
) -> Result<ServerControl, &'static str> {
    if context.snapshot.control.as_ref() != Some(&requested) {
        return Err("The local server changed. Check its status and try again.");
    }
    Ok(requested)
}

fn dispatch_server_control(app: AppHandle, requested: ServerControl) {
    thread::spawn(move || {
        crate::invalidate_home_ownership(&app);
        let context = tray_context(&app);
        let result = match admit_server_control(requested, &context) {
            Ok(ServerControl::Installed(action, _)) => match context.service {
                Some(service) => run_service_action(&app, action, service),
                None => Err("The installed service is no longer available.".into()),
            },
            Ok(ServerControl::RestartBuiltIn(_)) => crate::restart_bundled_server(app.clone()),
            Err(message) => Err(message.into()),
        };
        if let Err(message) = result {
            app.dialog()
                .message(message)
                .title("Station server control failed")
                .show(|_| {});
        }
        finish_server_control(&app);
    });
}

fn converge_service_action(
    mut invalidate: impl FnMut(),
    mut update: impl FnMut(),
    mut wait: impl FnMut(Duration),
) {
    for attempt in 0..4 {
        invalidate();
        update();
        if attempt < 3 {
            wait(Duration::from_secs(2));
        }
    }
}

/// The installed command may be too old to refuse this itself, and what it
/// starts then deletes what is in the home without asking.
fn unsettled_start_refusal(
    home: &std::path::Path,
    update: &crate::unsettled_update::UnsettledUpdate,
) -> String {
    let next = match &update.recover_program {
        Some(program) => format!(
            "To choose which data to use, run this in {}\"{}\" service recover --base=\"{}\"",
            // PowerShell takes a quoted path for text unless it is called.
            if cfg!(windows) {
                "PowerShell:\n& "
            } else {
                "a terminal:\n"
            },
            program.display(),
            home.display()
        ),
        None => "Run the current Station installer. It doesn't switch versions, and it shows how to choose which data to use.".into(),
    };
    format!(
        "Its last update didn't finish, and your earlier data wasn't put back. Starting it now could overwrite data.\n\n{next}"
    )
}

fn run_service_action(
    app: &AppHandle,
    action: ServiceAction,
    service: ResolvedLocalService,
) -> Result<(), String> {
    if action == ServiceAction::Start {
        if let Some(update) = crate::unsettled_update::unsettled_update(&service.base_dir) {
            return Err(unsettled_start_refusal(&service.base_dir, &update));
        }
    }
    let command = service_action(&service.base_dir, &service.manifest, action)?;
    if !service_command_is_trusted(&command) {
        return Err(
            "The installed service command could not be verified. Check the installation.".into(),
        );
    }
    let mut child = Command::new(command.program);
    crate::apply_no_window(&mut child);
    #[cfg(windows)]
    crate::desktop_update::give_own_temp(&mut child);
    let result = child.args(command.args).env("PATH", command.path).output();
    let succeeded = result.as_ref().is_ok_and(|output| output.status.success());
    match result {
        Ok(output) if output.status.success() => {
            log::info!("Station tray service {} action succeeded", action.as_str());
        }
        Ok(output) => {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let tail = stderr.lines().rev().take(4).collect::<Vec<_>>();
            let tail = tail.into_iter().rev().collect::<Vec<_>>().join(" | ");
            log::error!(
                "Station tray service {} action failed ({}): {}",
                action.as_str(),
                output.status,
                tail
            );
        }
        Err(error) => {
            log::error!(
                "Station tray service {} action failed: {error}",
                action.as_str()
            );
        }
    }
    // Actions immediately refresh, then use three short convergence polls
    // before returning to the normal state-specific cadence.
    converge_service_action(
        || crate::invalidate_home_ownership(app),
        || {
            let _ = update_once(app);
        },
        thread::sleep,
    );
    if succeeded {
        Ok(())
    } else {
        Err(format!(
            "Could not {} the installed service. Check the desktop log for details.",
            action.as_str()
        ))
    }
}

fn update_once(app: &AppHandle) -> ServiceHealth {
    let state = app.state::<TrayState>().inner().clone();
    let context = tray_context(app);
    crate::desktop_companion::register(app, context.service.as_ref());
    let access_target =
        context
            .snapshot
            .api_origin
            .clone()
            .map(|origin| crate::local_access_watch::Target {
                origin,
                home: context
                    .service
                    .as_ref()
                    .map(|service| service.base_dir.clone())
                    .unwrap_or_else(|| station_home(app)),
            });
    crate::local_access_watch::refresh(app.clone(), access_target);
    let health = context.snapshot.health;
    // On this poll thread: the server's running-turn count for L6's rows.
    #[cfg(feature = "managed-host")]
    crate::host_lifecycle::app::refresh_tray_rows(app, matches!(health, ServiceHealth::Running));
    let snapshot = context.snapshot.clone();
    let main_window_available = app.get_webview_window("main").is_some();
    let main_window_ready = crate::main_window_activation_available(app);
    // Advance for every primary context, including when the previous optional
    // projection is still waiting on Keychain or HTTP. Its eventual result
    // must never overwrite a newer owner/backend presentation.
    let projection_generation =
        advance_connected_clients_generation(&state.connected_clients_generation);
    let primary_app = app.clone();
    let primary_state = state.clone();
    let projection_app = app.clone();
    // A supervisor Listening kick must publish backend ownership, health, and
    // native actions immediately. The paired-client aggregate is useful but
    // optional: it may need a locked Keychain item or an unavailable HTTP
    // endpoint, neither of which may hold the primary tray state hostage.
    dispatch_primary_then_schedule_projection(
        move || {
            record_dispatch_result(primary_app.run_on_main_thread({
                let state = primary_state;
                move || {
                    apply_primary_health(
                        &NativePrimaryHealthTarget(&state),
                        &state.identity_text,
                        snapshot,
                        main_window_available,
                        main_window_ready,
                    )
                }
            }));
            crate::emit_service_status(&primary_app);
        },
        move || {
            schedule_connected_clients_projection(
                projection_app,
                state,
                context,
                projection_generation,
            )
        },
    );
    health
}

/// Keep the primary dispatch on the supervisor/poll path and schedule the
/// optional projection only afterwards. This small seam is deliberately
/// synchronous at the boundary: its optional closure must return promptly,
/// while the Keychain/HTTP work itself runs on its own worker.
fn dispatch_primary_then_schedule_projection<P, C>(primary: P, projection: C)
where
    P: FnOnce(),
    C: FnOnce(),
{
    primary();
    projection();
}

fn advance_connected_clients_generation(generation: &AtomicU64) -> u64 {
    generation.fetch_add(1, Ordering::SeqCst).wrapping_add(1)
}

fn projection_is_current(generation: &AtomicU64, expected: u64) -> bool {
    generation.load(Ordering::SeqCst) == expected
}

fn schedule_connected_clients_projection(
    app: AppHandle,
    state: TrayState,
    context: TrayContext,
    generation: u64,
) {
    if state
        .connected_clients_in_flight
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    let in_flight = state.connected_clients_in_flight.clone();
    let worker_in_flight = in_flight.clone();
    let worker_generation = state.connected_clients_generation.clone();
    let spawn = thread::Builder::new()
        .name("station-tray-connected-clients".into())
        .spawn(move || {
            let result = catch_unwind(AssertUnwindSafe(|| connected_clients_label(&app, &context)));
            let connected_clients = match result {
                Ok(label) => label,
                Err(_) => {
                    log::error!("Station tray connected-client projection panicked");
                    "Connected clients: unavailable".to_string()
                }
            };
            let schedule = schedule_projection_callback(
                move |callback| app.run_on_main_thread(callback),
                worker_in_flight,
                move || {
                    if projection_is_current(&worker_generation, generation) {
                        apply_connected_clients(&state, connected_clients);
                    } else {
                        log::debug!(
                            "Station tray discarded stale connected-client projection generation {generation}"
                        );
                    }
                },
            );
            if let Err(error) = schedule {
                log::debug!("Station tray connected-client projection deferred: {error}");
            }
        });
    if let Err(error) = spawn {
        in_flight.store(false, Ordering::SeqCst);
        log::error!("Station tray connected-client projection could not start: {error}");
    }
}

/// The in-flight bit remains set until the main-thread callback applies or
/// discards its generation. That admits one worker and one queued callback at
/// a time; if native scheduling rejects it, clear the bit so a later primary
/// convergence can recover instead of wedging the optional projection.
fn schedule_projection_callback<E, S, C>(
    schedule: S,
    in_flight: Arc<AtomicBool>,
    callback: C,
) -> Result<(), E>
where
    S: FnOnce(Box<dyn FnOnce() + Send>) -> Result<(), E>,
    C: FnOnce() + Send + 'static,
{
    let callback_in_flight = in_flight.clone();
    let result = schedule(Box::new(move || {
        callback();
        callback_in_flight.store(false, Ordering::SeqCst);
    }));
    if result.is_err() {
        in_flight.store(false, Ordering::SeqCst);
    }
    result
}

fn apply_poller_failure(app: &AppHandle) {
    if let Some(state) = app.try_state::<TrayState>() {
        let state = state.inner().clone();
        record_dispatch_result(app.run_on_main_thread(move || apply_poller_failure_ui(&state)));
    }
}

/// A rejected main-thread dispatch is transient host state. The poller retains
/// ownership of retries so tray and webview reconverge from one fresh snapshot.
fn record_dispatch_result<E: Display>(result: Result<(), E>) {
    if let Err(error) = result {
        log::debug!("Station tray update deferred: {error}");
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn linux_menu_clicks_and_disabled_activation_never_open_station() {
        use tauri::tray::{MouseButton::*, MouseButtonState::*};
        assert!(activates_station(true, Left, Up));
        assert!(!activates_station(false, Left, Up));
        assert!(!activates_station(true, Left, Down));
        assert!(!activates_station(true, Right, Up));
        assert!(!activates_station(true, Middle, Up));
        assert_eq!(linux_tooltip("Running".into(), None), "Running");
        assert_eq!(
            linux_tooltip("Running".into(), Some(2)),
            "Running\nPending access requests: 2"
        );
    }

    #[test]
    fn service_convergence_invalidates_before_every_bridge_read() {
        use std::cell::RefCell;
        let events = RefCell::new(Vec::new());
        converge_service_action(
            || events.borrow_mut().push("invalidate"),
            || events.borrow_mut().push("bridge read"),
            |delay| {
                assert_eq!(delay, Duration::from_secs(2));
                events.borrow_mut().push("wait");
            },
        );
        assert_eq!(
            *events.borrow(),
            vec![
                "invalidate",
                "bridge read",
                "wait",
                "invalidate",
                "bridge read",
                "wait",
                "invalidate",
                "bridge read",
                "wait",
                "invalidate",
                "bridge read",
            ]
        );
    }

    use super::*;
    use std::cell::RefCell;

    fn manifest(host: &str) -> ServiceManifest {
        manifest_with(host, "default", 3141, 3000)
    }

    fn manifest_with(
        host: &str,
        instance_id: &str,
        server_port: u16,
        ui_port: u16,
    ) -> ServiceManifest {
        ServiceManifest {
            host: host.into(),
            instance_id: instance_id.into(),
            node_path: "/opt/node/bin/node".into(),
            platform: "darwin".into(),
            repo_path: "/opt/station".into(),
            server_port,
            ui_port,
        }
    }

    fn status(ownership: ServerOwnership, port: Option<u16>) -> BundledServerStatus {
        let mut status = BundledServerStatus::initial("out.log".into(), "err.log".into());
        status.ownership = ownership;
        status.port = port;
        status.api_base = port.map(|port| format!("http://127.0.0.1:{port}"));
        status
    }

    fn service_owner(instance_id: &str, api_port: u16) -> DesktopOwnerSnapshot {
        DesktopOwnerSnapshot::Service {
            instance_id: instance_id.into(),
            api_port,
        }
    }

    #[test]
    fn formats_stable_and_nightly_product_identity_with_versions() {
        assert_eq!(identity_label("Station", "0.1.0"), "Station v0.1.0");
        assert_eq!(
            identity_label("Station Nightly", "0.1.0-nightly.4"),
            "Station Nightly v0.1.0-nightly.4"
        );
        assert_eq!(identity_label("   ", "2.0.0"), "Station v2.0.0");
        assert_eq!(quit_label("Station Nightly"), "Quit Station Nightly");
    }

    #[test]
    fn local_build_row_accepts_only_a_real_canonical_utc_date() {
        assert_eq!(
            compact_utc_build_label("2026-08-30T12:34:56.000Z"),
            Some("2026-08-30 12:34:56 UTC".into())
        );
        assert_eq!(compact_utc_build_label("2026-02-31T12:34:56.000Z"), None);
        assert_eq!(compact_utc_build_label("2026-08-30T12:34:56Z"), None);
    }

    #[test]
    fn desktop_build_label_names_the_local_package_or_is_unavailable() {
        let label = |manifest: Option<LocalClientBuildManifest>| match manifest {
            Some(manifest) => compact_utc_build_label(&manifest.built_at)
                .map(|built_at| format!("Desktop app build: {built_at}"))
                .unwrap_or_else(|| "Desktop app build: unavailable".into()),
            None => "Desktop app build: unavailable".into(),
        };
        assert_eq!(
            label(Some(LocalClientBuildManifest {
                built_at: "2026-08-30T12:34:56.000Z".into(),
            })),
            "Desktop app build: 2026-08-30 12:34:56 UTC"
        );
        assert_eq!(
            label(Some(LocalClientBuildManifest {
                built_at: "not-a-stamp".into(),
            })),
            "Desktop app build: unavailable"
        );
        assert_eq!(label(None), "Desktop app build: unavailable");
    }

    #[test]
    fn labels_backends_from_ownership_and_validated_ports() {
        let service = manifest_with("127.0.0.1", "alpha_1.2", 3141, 3000);
        let service_status = status(ServerOwnership::Service, Some(3141));
        let service_snapshot = tray_backend_snapshot(
            &service_status,
            &service_owner("alpha_1.2", 3141),
            Some(&service),
            Some(ServiceHealth::Running),
        );
        assert_eq!(service_snapshot.label, "Service alpha_1.2 · UI port 3000");
        assert_eq!(service_snapshot.api_docs_label, "Open API docs (port 3141)");
        assert_eq!(service_snapshot.ui_label, "Open in browser");
        assert_eq!(
            service_snapshot.server_updates_url.as_deref(),
            Some("http://127.0.0.1:3000/settings?view=system&highlight=core-app-updates&stationTarget=local")
        );
        assert_eq!(
            tray_backend_snapshot(
                &status(ServerOwnership::Sidecar, Some(4310)),
                &DesktopOwnerSnapshot::Sidecar,
                None,
                None,
            )
            .label,
            "Local server: built into desktop app",
        );
        assert_eq!(
            tray_backend_snapshot(
                &status(ServerOwnership::None, None),
                &DesktopOwnerSnapshot::Unowned,
                Some(&service),
                Some(ServiceHealth::Stopped),
            )
            .label,
            "Service alpha_1.2 · UI port 3000",
        );
        assert_eq!(
            tray_backend_snapshot(
                &status(ServerOwnership::Sidecar, None),
                &DesktopOwnerSnapshot::Sidecar,
                None,
                None,
            )
            .label,
            "Local server: built into desktop app · API unavailable",
        );
        assert_eq!(
            tray_backend_snapshot(
                &status(ServerOwnership::Sidecar, Some(0)),
                &DesktopOwnerSnapshot::Sidecar,
                None,
                None,
            )
            .label,
            "Local server: built into desktop app · API unavailable",
        );
        let zero_port_service = manifest_with("127.0.0.1", "alpha", 0, 3000);
        assert_eq!(
            tray_backend_snapshot(
                &status(ServerOwnership::Service, Some(3141)),
                &service_owner("alpha", 3141),
                Some(&zero_port_service),
                Some(ServiceHealth::Stopped),
            )
            .label,
            "Local server: unavailable",
        );
        assert_eq!(
            tray_backend_snapshot(
                &status(ServerOwnership::Service, Some(3141)),
                &service_owner("alpha", 3141),
                Some(&zero_port_service),
                Some(ServiceHealth::Stopped),
            )
            .server_updates_url,
            None,
            "an untrusted zero-port manifest has no fallback URL",
        );
    }

    #[test]
    fn replaces_unsafe_service_instances_without_showing_untrusted_text() {
        assert_eq!(safe_instance("alpha.1_beta-2"), "alpha.1_beta-2");
        for instance in ["", "contains space", "<token>", "é", &"a".repeat(65)] {
            assert_eq!(safe_instance(instance), "custom", "{instance:?}");
        }

        let unsafe_service = manifest_with("127.0.0.1", "secret/path", 3141, 3000);
        assert_eq!(
            tray_backend_snapshot(
                &status(ServerOwnership::Service, Some(3141)),
                &service_owner("secret/path", 3141),
                Some(&unsafe_service),
                Some(ServiceHealth::Running),
            )
            .label,
            "Service custom · UI port 3000",
        );
    }

    #[test]
    fn api_docs_enabled_state_uses_the_same_validated_origin_as_the_click() {
        let invalid_host = manifest("station.internal");
        let invalid_service = tray_backend_snapshot(
            &status(ServerOwnership::Service, Some(3141)),
            &service_owner("default", 3141),
            Some(&invalid_host),
            Some(ServiceHealth::Running),
        );
        assert_eq!(invalid_service.api_origin, None);
        assert_eq!(invalid_service.api_docs_url, None);
        assert_eq!(invalid_service.api_docs_label, "API docs unavailable");
        assert!(!invalid_service.can_open_api_docs());
        assert!(!invalid_service.can_open_ui());
        assert!(!invalid_service.can_navigate());

        let non_loopback = manifest("192.0.2.10");
        let non_loopback = tray_backend_snapshot(
            &status(ServerOwnership::Service, Some(3141)),
            &service_owner("default", 3141),
            Some(&non_loopback),
            Some(ServiceHealth::Running),
        );
        assert!(non_loopback.api_origin.is_some());
        assert_eq!(non_loopback.api_docs_url, None);
        assert!(!non_loopback.can_open_api_docs());

        let mut detached_sidecar = status(ServerOwnership::Sidecar, Some(4310));
        detached_sidecar.phase = crate::bundled_server_state::ServerPhase::Running;
        detached_sidecar.api_base = None;
        let detached_sidecar = tray_backend_snapshot(
            &detached_sidecar,
            &DesktopOwnerSnapshot::Sidecar,
            None,
            None,
        );
        assert_eq!(detached_sidecar.api_origin, None);
        assert_eq!(detached_sidecar.api_docs_url, None);
        assert_eq!(detached_sidecar.api_docs_label, "API docs unavailable");
        assert!(!detached_sidecar.can_open_api_docs());
    }

    #[test]
    fn selects_the_tray_icon_from_the_packaged_channel() {
        assert_eq!(tray_icon_bytes(Some("stable")), STATION_TRAY_ICON);
        assert_eq!(tray_icon_bytes(Some("nightly")), NIGHTLY_TRAY_ICON);
        assert_eq!(tray_icon_bytes(None), DEV_TRAY_ICON);
        assert_eq!(tray_icon_bytes(Some("unrecognized")), DEV_TRAY_ICON);
        assert_ne!(NIGHTLY_TRAY_ICON, STATION_TRAY_ICON);
    }

    #[test]
    fn status_badges_keep_each_channel_and_distinguish_health() {
        for bytes in [STATION_TRAY_ICON, NIGHTLY_TRAY_ICON, DEV_TRAY_ICON] {
            let base = badged_icon(bytes, None).unwrap();
            let offset = (46 * 64 + 46) * 4;
            for (health, color) in [
                (ServiceHealth::Running, [0, 120, 72]),
                (ServiceHealth::Stopped, [55, 65, 81]),
                (ServiceHealth::Unhealthy, [198, 39, 39]),
            ] {
                let icon = badged_icon(bytes, Some(health)).unwrap();
                assert_eq!(&base.rgba()[..64 * 24 * 4], &icon.rgba()[..64 * 24 * 4]);
                assert!(icon.rgba()[offset..]
                    .chunks_exact(4)
                    .any(|p| p[..3] == color));
            }
        }
    }

    #[test]
    fn restart_follows_the_owned_generation_and_excludes_transitions_and_terminal_failures() {
        let mut server = status(ServerOwnership::Sidecar, Some(4310));
        let snapshot = |s: &BundledServerStatus| {
            tray_backend_snapshot(s, &DesktopOwnerSnapshot::Sidecar, None, None)
        };
        for (phase, label) in [
            (ServerPhase::Starting, "Starting"),
            (ServerPhase::Restarting, "Restarting"),
            (ServerPhase::Stopping, "Stopping"),
        ] {
            server.phase = phase;
            let state = snapshot(&server);
            assert_eq!(state.status(), label);
            assert_eq!(state.badge(), None);
            assert_eq!(state.control, None);
        }
        server.phase = ServerPhase::Running;
        server.generation = Some(7);
        let mut state = ControlState {
            offered: snapshot(&server).control,
            pending: false,
        };
        let control = state.begin().expect("restart offered");
        assert!(state.begin().is_none());
        assert!(state.pending);
        let context = |s: &BundledServerStatus| TrayContext {
            snapshot: snapshot(s),
            service: None,
        };
        assert!(admit_server_control(control.clone(), &context(&server)).is_ok());
        server.generation = Some(8);
        assert!(admit_server_control(control, &context(&server)).is_err());
        server.phase = ServerPhase::Failed;
        assert!(snapshot(&server).control.is_some());
        server.fail_closed = true;
        assert_eq!(snapshot(&server).control, None);
    }

    #[test]
    fn nightly_sidecar_snapshot_converges_from_starting_to_running_on_its_channel_port() {
        let starting = status(ServerOwnership::Sidecar, Some(38_141));
        let mut running = starting.clone();
        running.phase = crate::bundled_server_state::ServerPhase::Running;

        let starting_snapshot =
            tray_backend_snapshot(&starting, &DesktopOwnerSnapshot::Sidecar, None, None);
        let running_snapshot =
            tray_backend_snapshot(&running, &DesktopOwnerSnapshot::Sidecar, None, None);

        assert_eq!(
            starting_snapshot.label,
            "Local server: built into desktop app"
        );
        assert_eq!(
            starting_snapshot.api_docs_label,
            "Open API docs (port 38141)"
        );
        assert_eq!(starting_snapshot.ui_label, "Open Station");
        assert_eq!(starting_snapshot.health, ServiceHealth::Stopped);
        assert_eq!(
            running_snapshot.label,
            "Local server: built into desktop app"
        );
        assert_eq!(running_snapshot.health, ServiceHealth::Running);
        assert!(running_snapshot.can_open_ui());
        assert!(running_snapshot.can_open_api_docs());
        assert!(running_snapshot.can_navigate());
        assert_eq!(
            running_snapshot.control,
            Some(ServerControl::RestartBuiltIn(None))
        );
    }

    #[test]
    fn sidecar_navigation_requires_a_ready_main_window_but_its_recovery_affordance_does_not() {
        let mut sidecar_status = status(ServerOwnership::Sidecar, Some(4310));
        sidecar_status.phase = crate::bundled_server_state::ServerPhase::Running;
        let sidecar =
            tray_backend_snapshot(&sidecar_status, &DesktopOwnerSnapshot::Sidecar, None, None);
        assert_eq!(
            tray_destination_availability(&sidecar, false, false, true),
            TrayDestinationAvailability {
                open_ui: true,
                api_docs: true,
                navigation: false,
            }
        );
        assert_eq!(
            tray_destination_availability(&sidecar, true, false, true),
            TrayDestinationAvailability {
                open_ui: true,
                api_docs: true,
                navigation: false,
            }
        );
        assert_eq!(
            tray_destination_availability(&sidecar, true, true, true),
            TrayDestinationAvailability {
                open_ui: true,
                api_docs: true,
                navigation: true,
            }
        );

        let service_manifest = manifest("127.0.0.1");
        let service = tray_backend_snapshot(
            &status(ServerOwnership::Service, Some(3141)),
            &service_owner("default", 3141),
            Some(&service_manifest),
            Some(ServiceHealth::Running),
        );
        assert_eq!(
            tray_destination_availability(&service, false, false, false),
            TrayDestinationAvailability {
                open_ui: true,
                api_docs: true,
                navigation: true,
            }
        );

        let stopped_service = tray_backend_snapshot(
            &status(ServerOwnership::Service, Some(3141)),
            &service_owner("default", 3141),
            Some(&service_manifest),
            Some(ServiceHealth::Stopped),
        );
        assert_eq!(
            tray_destination_availability(&stopped_service, true, true, false),
            TrayDestinationAvailability {
                open_ui: false,
                api_docs: false,
                navigation: false,
            }
        );

        let unavailable = tray_backend_snapshot(
            &status(ServerOwnership::None, None),
            &DesktopOwnerSnapshot::Unavailable,
            None,
            None,
        );
        assert_eq!(
            tray_destination_availability(&unavailable, true, true, true),
            TrayDestinationAvailability {
                open_ui: false,
                api_docs: false,
                navigation: false,
            }
        );
    }

    #[test]
    fn sidecar_window_availability_is_health_independent_and_platform_honest() {
        for phase in [
            crate::bundled_server_state::ServerPhase::Starting,
            crate::bundled_server_state::ServerPhase::Restarting,
        ] {
            let mut sidecar_status = status(ServerOwnership::Sidecar, Some(4310));
            sidecar_status.phase = phase;
            let sidecar =
                tray_backend_snapshot(&sidecar_status, &DesktopOwnerSnapshot::Sidecar, None, None);

            assert!(tray_destination_availability(&sidecar, true, false, false).open_ui);
            assert!(tray_destination_availability(&sidecar, false, false, true).open_ui);
            assert!(!tray_destination_availability(&sidecar, false, false, false).open_ui);
            assert!(!tray_destination_availability(&sidecar, true, false, false).api_docs);
        }
    }

    #[test]
    fn pending_navigation_is_leased_until_acknowledged_and_expires() {
        let now = Instant::now();
        let mut state = PendingTrayNavigationState::default();
        state.queue(TrayNavigationDestination::Connections, now);

        let first = state.take_lease(now).expect("fresh replay lease");
        assert_eq!(first.destination, TrayNavigationDestination::Connections);
        assert_eq!(state.take_lease(now), None);
        assert!(state.acknowledge(first.id));
        assert_eq!(state.take_lease(now), None);

        state.queue(TrayNavigationDestination::CoreUpdates, now);
        assert_eq!(
            state.take_lease(now + TRAY_NAVIGATION_TTL),
            None,
            "the TTL boundary is expired"
        );
        state.queue(TrayNavigationDestination::CoreUpdates, now);
        assert_eq!(
            state.take_lease(now + TRAY_NAVIGATION_TTL + Duration::from_millis(1)),
            None
        );
    }

    #[test]
    fn pending_navigation_invalidation_rejects_stale_acknowledgements() {
        let now = Instant::now();
        let mut state = PendingTrayNavigationState::default();
        state.queue(TrayNavigationDestination::PairedDevices, now);
        let stale = state.take_lease(now).expect("fresh replay lease");
        assert!(state.invalidate());
        assert_eq!(state.leased_to, None);
        assert!(!state.acknowledge(stale.id));
        assert_eq!(state.take_lease(now), None);
    }

    #[test]
    fn tray_navigation_commands_reject_a_non_main_window() {
        let app = tauri::test::mock_app();
        assert!(app.manage(PendingTrayNavigation::default()));
        let foreign = tauri::WebviewWindowBuilder::new(
            &app,
            "workspace-popout",
            tauri::WebviewUrl::App("index.html".into()),
        )
        .build()
        .expect("foreign test window");

        assert_eq!(
            take_pending_tray_navigation(foreign.clone(), app.handle().clone()),
            Err("Tray navigation replay is accepted only from the main WebView.".into())
        );
        assert_eq!(
            ack_pending_tray_navigation(foreign, app.handle().clone(), 1),
            Err("Tray navigation replay is accepted only from the main WebView.".into())
        );
    }

    #[test]
    fn a_successor_renderer_can_reclaim_a_dead_holders_lease() {
        let now = Instant::now();
        let mut state = PendingTrayNavigationState::default();
        state.queue(TrayNavigationDestination::PairedDevices, now);
        let abandoned = state.take_lease(now).expect("first renderer lease");

        assert!(state.release_lease());
        let successor = state.take_lease(now).expect("successor renderer lease");
        assert_eq!(successor, abandoned);
    }

    #[test]
    fn update_settings_menu_item_contracts_are_portable() {
        assert_eq!(
            TrayUpdateMenuItem::Desktop.spec(),
            UpdateMenuItemSpec {
                id: "tray-desktop-updates",
                label: "Desktop app updates…",
                enabled: false,
            }
        );
        assert_eq!(
            TrayUpdateMenuItem::Server.spec(),
            UpdateMenuItemSpec {
                id: "tray-server-updates",
                label: "Connected server updates…",
                enabled: false,
            }
        );
        assert_ne!(
            TrayUpdateMenuItem::Desktop.spec(),
            TrayUpdateMenuItem::Server.spec(),
            "the two update destinations stay independently addressable"
        );
    }

    #[test]
    fn update_item_ids_are_single_sourced_between_spec_and_dispatch() {
        // The on_menu_event match arms dispatch on these same consts, so a
        // spec rename can no longer leave a literal match arm behind as a
        // silent no-op click. The literal pin keeps the wire ids themselves
        // from drifting unnoticed.
        assert_eq!(DESKTOP_UPDATE_SETTINGS_ID, "tray-desktop-updates");
        assert_eq!(SERVER_UPDATE_SETTINGS_ID, "tray-server-updates");
        assert_eq!(
            TrayUpdateMenuItem::Desktop.spec().id,
            DESKTOP_UPDATE_SETTINGS_ID
        );
        assert_eq!(
            TrayUpdateMenuItem::Server.spec().id,
            SERVER_UPDATE_SETTINGS_ID
        );
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn constructed_update_menu_items_promise_their_settings_navigation() {
        let app = tauri::test::mock_app();
        let desktop = update_settings_menu_item(app.handle(), TrayUpdateMenuItem::Desktop)
            .expect("desktop item");
        assert_eq!(desktop.id().as_ref(), "tray-desktop-updates");
        assert_eq!(
            desktop.text().expect("desktop item text"),
            "Desktop app updates…"
        );
        assert!(!desktop.is_enabled().expect("desktop item enabled state"));
        let server = update_settings_menu_item(app.handle(), TrayUpdateMenuItem::Server)
            .expect("server item");
        assert_eq!(server.id().as_ref(), "tray-server-updates");
        assert_eq!(
            server.text().expect("server item text"),
            "Connected server updates…"
        );
        assert!(!server.is_enabled().expect("server item enabled state"));
    }

    // AppKit requires the process main thread for NSMenu, and GTK needs a
    // display. Windows can exercise the actual menu in a libtest worker.
    #[cfg(target_os = "windows")]
    #[test]
    fn compact_tray_shows_only_applicable_actions() {
        let app = tauri::test::mock_app();
        let build = |client_only| {
            build_tray_menu(
                app.handle(),
                "Station",
                "Station vtest",
                "Build".into(),
                client_only,
            )
            .unwrap()
        };
        let menu = build(false);
        let rows = |items: Vec<tauri::menu::MenuItemKind<tauri::test::MockRuntime>>| {
            items
                .into_iter()
                .map(|item| {
                    if item.as_predefined_menuitem().is_some() {
                        "-".to_string()
                    } else {
                        item.id().as_ref().to_string()
                    }
                })
                .collect::<Vec<_>>()
        };
        let primary = || rows(menu.root.items().unwrap());
        let submenu = |name: &str| {
            rows(
                menu.root
                    .get(name)
                    .unwrap()
                    .as_submenu()
                    .unwrap()
                    .items()
                    .unwrap(),
            )
        };
        let quiet = primary();
        assert_eq!(
            quiet,
            [
                "tray-status",
                "-",
                "tray-open-ui",
                "tray-manage",
                "tray-updates",
                "tray-more",
                "-",
                "tray-quit"
            ]
        );
        assert_eq!(
            submenu("tray-updates"),
            [SERVER_UPDATE_SETTINGS_ID, DESKTOP_UPDATE_SETTINGS_ID]
        );
        assert_eq!(
            submenu("tray-more"),
            [
                "tray-connected-clients",
                "tray-connections",
                "-",
                "tray-refresh",
                "tray-open-api-docs",
                "-",
                "tray-backend",
                "tray-identity",
                "tray-build"
            ]
        );
        for _ in 0..2 {
            menu.show_control(Some(&ServerControl::RestartBuiltIn(None)))
                .unwrap();
            menu.show_requests(1).unwrap();
        }
        assert_eq!(
            primary(),
            [
                "tray-status",
                "-",
                "tray-open-ui",
                "tray-access-requests",
                "tray-manage",
                "tray-service-action",
                "tray-updates",
                "tray-more",
                "-",
                "tray-quit"
            ]
        );
        assert_eq!(
            menu.access_requests.text().unwrap(),
            "Review access request…"
        );
        assert!(menu.access_requests.is_enabled().unwrap());
        menu.show_requests(2).unwrap();
        assert_eq!(
            menu.access_requests.text().unwrap(),
            "Review access requests (2)…"
        );
        menu.show_requests(0).unwrap();
        assert!(menu.root.get("tray-access-requests").is_none());
        assert!(menu.service_action.is_enabled().unwrap());
        menu.show_control(None).unwrap();
        assert_eq!(primary(), quiet);
        let remote = build(true);
        assert_eq!(
            rows(remote.root.items().unwrap()),
            [
                "tray-status",
                "-",
                "tray-open-ui",
                #[cfg(feature = "managed-host")]
                "tray-desktop-setup",
                DESKTOP_UPDATE_SETTINGS_ID,
                "-",
                "tray-quit",
            ]
        );
    }

    #[test]
    fn apply_primary_health_uses_derived_availability_row_for_row() {
        #[derive(Default)]
        struct RecordingTarget(Mutex<Option<PrimaryHealthModel>>);
        impl PrimaryHealthTarget for RecordingTarget {
            fn apply(&self, model: PrimaryHealthModel) {
                *self.0.lock().unwrap() = Some(model);
            }
        }

        let mut sidecar_status = status(ServerOwnership::Sidecar, Some(4310));
        sidecar_status.phase = crate::bundled_server_state::ServerPhase::Running;
        let sidecar =
            tray_backend_snapshot(&sidecar_status, &DesktopOwnerSnapshot::Sidecar, None, None);
        let target = RecordingTarget::default();
        apply_primary_health(&target, "Station vtest", sidecar, true, false);
        assert_eq!(
            target.0.lock().unwrap().clone().expect("applied model"),
            PrimaryHealthModel {
                status_text: "Built-in server · Running".into(),
                backend_text: "Local server: built into desktop app".into(),
                ui_text: "Open Station".into(),
                ui_enabled: true,
                api_docs_text: "Open API docs (port 4310)".into(),
                api_docs_enabled: true,
                navigation_enabled: false,
                manage_text: "Manage selected Station…".into(),
                desktop_updates_enabled: false,
                server_updates_text: "Server updates unavailable".into(),
                server_updates_enabled: false,
                control: Some(ServerControl::RestartBuiltIn(None)),
                badge: Some(ServiceHealth::Running),
                tooltip: "Station vtest\nLocal server: built into desktop app\nServer: Running"
                    .into(),
            }
        );
    }

    #[test]
    fn update_enablement_follows_component_ownership_not_backend_reachability() {
        let admitted_renderer = |snapshot: &TrayBackendSnapshot| {
            let renderer_admitted = true;
            (
                desktop_update_route(renderer_admitted),
                server_update_route(renderer_admitted, snapshot),
            )
        };
        let service_manifest = manifest("127.0.0.1");
        let service = tray_backend_snapshot(
            &status(ServerOwnership::Service, Some(3141)),
            &service_owner("default", 3141),
            Some(&service_manifest),
            Some(ServiceHealth::Running),
        );
        let mut sidecar_status = status(ServerOwnership::Sidecar, Some(4310));
        sidecar_status.phase = crate::bundled_server_state::ServerPhase::Running;
        let sidecar =
            tray_backend_snapshot(&sidecar_status, &DesktopOwnerSnapshot::Sidecar, None, None);
        let unavailable = tray_backend_snapshot(
            &status(ServerOwnership::None, None),
            &DesktopOwnerSnapshot::Unavailable,
            None,
            None,
        );
        assert_eq!(
            admitted_renderer(&service),
            (
                TrayUpdateRoute::NativeRenderer,
                TrayUpdateRoute::InstalledServiceBrowser
            )
        );
        assert_eq!(
            admitted_renderer(&sidecar),
            (
                TrayUpdateRoute::NativeRenderer,
                TrayUpdateRoute::NativeRenderer
            )
        );
        assert_eq!(
            admitted_renderer(&unavailable),
            (
                TrayUpdateRoute::NativeRenderer,
                TrayUpdateRoute::Unavailable
            )
        );
        // The desktop destination is native-only: without an admitted renderer
        // it is unavailable, and it never selects the external service URL.
        assert_eq!(desktop_update_route(false), TrayUpdateRoute::Unavailable);
        // The server destination keeps the trusted installed-service browser
        // fallback for a reachable service with a validated URL...
        assert_eq!(
            server_update_route(false, &service),
            TrayUpdateRoute::InstalledServiceBrowser
        );
        // ...and nothing else.
        assert_eq!(
            server_update_route(false, &sidecar),
            TrayUpdateRoute::Unavailable
        );
        assert_eq!(
            server_update_route(false, &unavailable),
            TrayUpdateRoute::Unavailable
        );
        let stopped_service = tray_backend_snapshot(
            &status(ServerOwnership::Service, Some(3141)),
            &service_owner("default", 3141),
            Some(&service_manifest),
            Some(ServiceHealth::Stopped),
        );
        assert_eq!(
            server_update_route(true, &stopped_service),
            TrayUpdateRoute::Unavailable,
            "a stopped service has no browser UI to open"
        );
        let untrusted_service = tray_backend_snapshot(
            &status(ServerOwnership::Service, Some(3141)),
            &service_owner("default", 3141),
            Some(&manifest("station.internal")),
            Some(ServiceHealth::Running),
        );
        assert_eq!(untrusted_service.server_updates_url, None);
        assert_eq!(
            server_update_route(true, &untrusted_service),
            TrayUpdateRoute::Unavailable,
            "an untrusted manifest refuses the browser fallback"
        );
    }

    #[test]
    fn server_updates_label_names_the_actual_target() {
        assert_eq!(
            server_updates_label(TrayUpdateRoute::NativeRenderer),
            "Connected server updates…"
        );
        assert_eq!(
            server_updates_label(TrayUpdateRoute::InstalledServiceBrowser),
            "Installed service updates…"
        );
        assert_eq!(
            server_updates_label(TrayUpdateRoute::Unavailable),
            "Server updates unavailable"
        );
    }

    #[test]
    fn admitted_renderer_enables_desktop_updates_without_backend_health() {
        #[derive(Default)]
        struct RecordingTarget(Mutex<Option<PrimaryHealthModel>>);
        impl PrimaryHealthTarget for RecordingTarget {
            fn apply(&self, model: PrimaryHealthModel) {
                *self.0.lock().unwrap() = Some(model);
            }
        }

        // A failed backend with an admitted renderer: desktop updates stay
        // available because the desktop app owns them.
        let unavailable = tray_backend_snapshot(
            &status(ServerOwnership::None, None),
            &DesktopOwnerSnapshot::Unavailable,
            None,
            None,
        );
        let target = RecordingTarget::default();
        apply_primary_health(&target, "Station vtest", unavailable, true, true);
        let model = target.0.lock().unwrap().clone().expect("applied model");
        assert!(model.desktop_updates_enabled);
        assert!(!model.server_updates_enabled);
        assert_eq!(model.server_updates_text, "Server updates unavailable");
        assert!(!model.navigation_enabled);
        assert_eq!(model.status_text, "Local server · Unavailable");
        assert!(model.control.is_none());

        // A selected remote connection must never displace the local service.
        let service_manifest = manifest("127.0.0.1");
        let service = tray_backend_snapshot(
            &status(ServerOwnership::Service, Some(3141)),
            &service_owner("default", 3141),
            Some(&service_manifest),
            Some(ServiceHealth::Running),
        );
        let target = RecordingTarget::default();
        apply_primary_health(&target, "Station vtest", service.clone(), true, true);
        let model = target.0.lock().unwrap().clone().expect("applied model");
        assert!(model.desktop_updates_enabled);
        assert!(model.server_updates_enabled);
        assert_eq!(model.server_updates_text, "Installed service updates…");
        assert_eq!(model.manage_text, "Manage local Station…");
        assert_eq!(model.status_text, "Installed service · Running");
        assert_eq!(model.ui_text, "Open in browser");

        // Without the admitted renderer the healthy service falls back to the
        // installed-service browser, and the label says so.
        let target = RecordingTarget::default();
        apply_primary_health(&target, "Station vtest", service.clone(), false, false);
        let model = target.0.lock().unwrap().clone().expect("applied model");
        assert!(!model.desktop_updates_enabled);
        assert!(model.server_updates_enabled);
        assert_eq!(model.server_updates_text, "Installed service updates…");
    }

    #[test]
    fn prepared_stable_legacy_context_reports_the_healthy_sidecar_not_the_old_service() {
        // The legacy Stable binding was rooted at the shared home on
        // 3141/3000. Runtime preparation removes its manifest, so the tray
        // receives no trusted service and must report the actual 18141
        // sidecar selected for ~/.station/instances/stable.
        let mut sidecar = status(ServerOwnership::Sidecar, Some(18_141));
        sidecar.phase = crate::bundled_server_state::ServerPhase::Running;
        let snapshot = tray_backend_snapshot(&sidecar, &DesktopOwnerSnapshot::Sidecar, None, None);
        assert_eq!(snapshot.kind, TrayBackendKind::Sidecar);
        assert_eq!(snapshot.label, "Local server: built into desktop app");
        assert_eq!(snapshot.health, ServiceHealth::Running);

        let attached = manifest_with("127.0.0.1", "stable-service", 18_141, 18_000);
        let attached_snapshot = tray_backend_snapshot(
            &status(ServerOwnership::Service, Some(18_141)),
            &service_owner("stable-service", 18_141),
            Some(&attached),
            Some(ServiceHealth::Running),
        );
        assert_eq!(attached_snapshot.kind, TrayBackendKind::Service);

        let ambiguous_snapshot = tray_backend_snapshot(
            &status(ServerOwnership::None, None),
            &DesktopOwnerSnapshot::Unavailable,
            Some(&attached),
            Some(ServiceHealth::Running),
        );
        assert_eq!(ambiguous_snapshot.kind, TrayBackendKind::Unavailable);
        assert_eq!(ambiguous_snapshot.label, "Local server: unavailable");
    }

    #[test]
    fn no_trusted_service_does_not_evaluate_an_absent_service() {
        let selected = service_for_trusted_manifest::<()>(false, || {
            panic!("a healthy sidecar has no runtime-owned service")
        });
        assert_eq!(selected, None);
    }

    #[test]
    fn trusted_service_selection_retains_the_discovered_service() {
        assert_eq!(
            service_for_trusted_manifest(true, || Some("runtime-owned service")),
            Some("runtime-owned service")
        );
    }

    #[test]
    fn rejected_dispatch_retries_on_a_later_supervisor_kick() {
        let (wake, receiver) = channel();
        wake.send(TrayWake::Kick).expect("queue supervisor kick");
        wake.send(TrayWake::Shutdown)
            .expect("queue desktop teardown");
        let mut dispatches = [Err("event loop is not ready"), Ok(())].into_iter();
        let mut attempts = 0;
        let mut update = || {
            attempts += 1;
            record_dispatch_result(dispatches.next().expect("dispatch fixture"));
            ServiceHealth::Running
        };

        assert_eq!(poll_step(&receiver, &mut update), TrayPollStep::Continue);
        assert_eq!(poll_step(&receiver, &mut update), TrayPollStep::Shutdown);
        assert_eq!(attempts, 2);
    }

    #[test]
    fn managed_poll_lifetime_distinguishes_shutdown_from_sender_loss() {
        let (wake, receiver) = channel::<TrayWake>();
        wake.send(TrayWake::Shutdown)
            .expect("queue desktop teardown");
        let mut update = || ServiceHealth::Running;
        assert_eq!(
            run_poll_loop(&receiver, &mut update),
            TrayPollExit::Shutdown
        );

        let (wake, receiver) = channel::<TrayWake>();
        drop(wake);
        assert_eq!(
            run_poll_loop(&receiver, &mut update),
            TrayPollExit::WakeChannelDisconnected
        );
    }

    #[test]
    fn primary_main_thread_dispatch_precedes_a_blocked_clients_projection() {
        use std::sync::mpsc::sync_channel;

        let (primary_done, primary_observed) = sync_channel(1);
        let (projection_started, projection_observed) = sync_channel(1);
        let (release_projection, projection_release) = sync_channel(1);
        let worker = thread::spawn(move || {
            dispatch_primary_then_schedule_projection(
                || {
                    primary_done
                        .send(())
                        .expect("record primary main-thread dispatch")
                },
                || {
                    projection_started
                        .send(())
                        .expect("record optional projection start");
                    projection_release
                        .recv()
                        .expect("release blocked optional projection");
                },
            );
        });

        primary_observed
            .recv_timeout(Duration::from_millis(100))
            .expect("primary backend/status dispatch happens before optional work");
        projection_observed
            .recv_timeout(Duration::from_millis(100))
            .expect("optional projection may now block without delaying primary state");
        release_projection
            .send(())
            .expect("unblock optional projection");
        worker.join().expect("projection worker exits");
    }

    #[test]
    fn blocked_projection_cannot_overwrite_a_newer_primary_context() {
        let generation = Arc::new(AtomicU64::new(0));
        let in_flight = Arc::new(AtomicBool::new(true));
        let rendered_label = Arc::new(Mutex::new("Connected clients: context B".to_string()));
        let generation_a = advance_connected_clients_generation(&generation);
        let (projection_started, worker_started) = channel();
        let (release_worker, worker_release) = channel();
        let worker_generation = generation.clone();
        let worker_in_flight = in_flight.clone();
        let worker_label = rendered_label.clone();
        let worker = thread::spawn(move || {
            projection_started
                .send(())
                .expect("A projection reaches its blocked dependency");
            worker_release
                .recv()
                .expect("release the old projection result");
            schedule_projection_callback(
                |callback| {
                    callback();
                    Ok::<(), ()>(())
                },
                worker_in_flight,
                move || {
                    if projection_is_current(&worker_generation, generation_a) {
                        *worker_label.lock().expect("label lock") =
                            "1 client connected".to_string();
                    }
                },
            )
            .expect("A callback is scheduled after its dependency returns");
        });

        worker_started
            .recv_timeout(Duration::from_millis(100))
            .expect("old optional projection is blocked");
        // A supervisor Listening kick produces primary context B while A is
        // still in flight. It advances the same generation source used by the
        // main-thread callback, so A must be discarded when it returns.
        let generation_b = advance_connected_clients_generation(&generation);
        assert_ne!(generation_a, generation_b);
        assert!(
            in_flight.load(Ordering::SeqCst),
            "the single-worker slot remains owned until A's main-thread callback discards"
        );
        release_worker.send(()).expect("finish old projection");
        worker.join().expect("old projection exits");

        assert_eq!(
            rendered_label.lock().expect("label lock").as_str(),
            "Connected clients: context B"
        );
        assert!(
            !in_flight.load(Ordering::SeqCst),
            "discarding A releases the single-worker slot for a later B projection"
        );
    }

    #[test]
    fn projection_scheduling_failure_releases_the_single_worker_slot() {
        let in_flight = Arc::new(AtomicBool::new(true));
        let callback_ran = Arc::new(AtomicBool::new(false));
        let callback_ran_from_callback = callback_ran.clone();
        let result: Result<(), &str> = schedule_projection_callback(
            |_callback| Err("main thread unavailable"),
            in_flight.clone(),
            move || callback_ran_from_callback.store(true, Ordering::SeqCst),
        );

        assert_eq!(result, Err("main thread unavailable"));
        assert!(!callback_ran.load(Ordering::SeqCst));
        assert!(
            !in_flight.load(Ordering::SeqCst),
            "a rejected callback cannot wedge future projections"
        );
        assert!(
            in_flight
                .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                .is_ok(),
            "the next primary tray update can claim the slot"
        );
    }

    #[test]
    fn initialization_manages_the_poll_before_starting_its_worker() {
        let source = include_str!("tray.rs");
        let state = source
            .find("app.manage(TrayState {")
            .expect("tray menu state is managed");
        let poll = source
            .find("app.manage(TrayPoll {")
            .expect("tray poll lifetime is managed");
        let spawn = source
            .find("let worker = spawn_poll_thread(")
            .expect("managed tray poll worker is started");
        assert!(state < poll && poll < spawn);
    }

    #[test]
    fn durable_service_health_comes_from_the_endpoint_not_attached_phase() {
        let service = manifest("127.0.0.1");
        let attached_status = status(ServerOwnership::Service, Some(3141));
        // Attached-service status is intentionally Stopped; a live endpoint
        // must still render Running.
        assert_eq!(
            tray_backend_snapshot(
                &attached_status,
                &service_owner("default", 3141),
                Some(&service),
                Some(ServiceHealth::Running),
            )
            .health,
            ServiceHealth::Running,
        );
        assert_eq!(
            tray_backend_snapshot(
                &attached_status,
                &service_owner("default", 3141),
                Some(&service),
                Some(ServiceHealth::Unhealthy),
            )
            .health,
            ServiceHealth::Unhealthy,
        );
        assert_eq!(
            tray_backend_snapshot(
                &status(ServerOwnership::None, None),
                &DesktopOwnerSnapshot::Unowned,
                Some(&service),
                Some(ServiceHealth::Running),
            )
            .health,
            ServiceHealth::Running,
        );
    }

    #[test]
    fn uses_one_honest_contextual_service_action() {
        let service_manifest = manifest("127.0.0.1");
        let service = status(ServerOwnership::Service, Some(3141));
        assert_eq!(
            tray_backend_snapshot(
                &service,
                &service_owner("default", 3141),
                Some(&service_manifest),
                Some(ServiceHealth::Running),
            )
            .control,
            Some(ServerControl::Installed(
                ServiceAction::Stop,
                service_manifest.clone()
            ))
        );
        let unowned = status(ServerOwnership::None, None);
        assert_eq!(
            tray_backend_snapshot(
                &unowned,
                &DesktopOwnerSnapshot::Unowned,
                Some(&service_manifest),
                Some(ServiceHealth::Stopped),
            )
            .control,
            Some(ServerControl::Installed(
                ServiceAction::Start,
                service_manifest.clone()
            ))
        );
        assert_eq!(
            tray_backend_snapshot(
                &status(ServerOwnership::Sidecar, Some(4310)),
                &DesktopOwnerSnapshot::Sidecar,
                None,
                None,
            )
            .control,
            None
        );
        assert_eq!(
            tray_backend_snapshot(&unowned, &DesktopOwnerSnapshot::Unavailable, None, None,)
                .control,
            None
        );
    }

    #[test]
    fn refuses_a_manifest_that_does_not_match_the_registry_owner() {
        let service = manifest("127.0.0.1");
        for owner in [service_owner("other", 3141), service_owner("default", 4310)] {
            let snapshot = tray_backend_snapshot(
                &status(ServerOwnership::Service, Some(3141)),
                &owner,
                Some(&service),
                Some(ServiceHealth::Running),
            );
            assert_eq!(snapshot.kind, TrayBackendKind::Unavailable);
            assert_eq!(snapshot.label, "Local server: unavailable");
            assert!(snapshot.control.is_none());
        }
    }

    #[test]
    fn tooltip_combines_identity_backend_and_explicit_health() {
        assert_eq!(
            tray_tooltip(
                "Station Nightly v0.1.0-nightly.4",
                "Local server: built into desktop app",
                "Running"
            ),
            "Station Nightly v0.1.0-nightly.4\nLocal server: built into desktop app\nServer: Running"
        );
    }

    #[test]
    fn builds_only_canonical_http_station_urls() {
        assert_eq!(
            station_ui_url(&manifest("127.0.0.1")).unwrap(),
            "http://127.0.0.1:3000"
        );
        assert_eq!(
            station_ui_url(&manifest("0.0.0.0")).unwrap(),
            "http://127.0.0.1:3000"
        );
        assert_eq!(
            station_ui_url(&manifest("::")).unwrap(),
            "http://127.0.0.1:3000"
        );
        assert_eq!(
            station_ui_url(&manifest("::1")).unwrap(),
            "http://[::1]:3000"
        );
        assert_eq!(
            station_ui_url(&manifest("[::1]")).unwrap(),
            "http://[::1]:3000"
        );
        assert_eq!(
            station_ui_url(&manifest("localhost")).unwrap(),
            "http://localhost:3000"
        );
        // Station's own launcher, not the framework's docs page: the browser
        // has no credential and /ui answers 401 without one.
        assert_eq!(
            station_api_docs_url("http://127.0.0.1:3141").unwrap(),
            "http://127.0.0.1:3141/.well-known/station/v1/pairing/api-docs"
        );
        assert!(station_api_docs_url("https://example.com").is_err());
        assert!(station_api_docs_url("http://127.0.0.1:3141/other").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn api_docs_capability_for_an_identified_home_comes_only_from_its_pinned_listener() {
        use crate::local_access_watch::browser_tests::{write_secret, PlainMint};
        use crate::pinned_host::tests::{redeem_browser_link, station_home, Station};
        let home = station_home();
        let mut station = Station::start(home.path());
        // The per-boot secret is present and a plain mint answers, so a
        // fallback would succeed and be counted.
        write_secret(home.path());
        let mint = PlainMint::start();
        let plain_origin = mint.origin.clone();

        let launcher = crate::pinned_host::request_browser_sign_in(
            home.path(),
            crate::pinned_host::BrowserLink::Launcher,
            "Station app",
        )
        .unwrap();
        let capability = mint_api_docs_capability(&plain_origin, home.path()).unwrap();
        let launch = station_api_docs_url(&station.plain).unwrap();
        assert!(api_docs_launch_url_with_capability(&launch, &capability).is_ok());
        // The API docs capability has its own slot: the launcher link minted
        // before it is still unspent (#1259).
        assert_eq!(redeem_browser_link(&station, &launcher), 200);
        assert_eq!(redeem_browser_link(&station, &capability), 200);
        assert_eq!(
            station.command("devices")["issued"]
                .as_array()
                .unwrap()
                .len(),
            0
        );

        // A pinned refusal is final; nothing is asked over plain HTTP.
        station.command("preview-off");
        let refused = mint_api_docs_capability(&plain_origin, home.path()).unwrap_err();
        assert!(refused.contains("(unreachable)"), "{refused}");
        assert_eq!(mint.served(), 0);
    }

    #[cfg(unix)]
    #[test]
    fn api_docs_capability_for_a_home_without_a_host_identity_keeps_the_per_boot_secret_mint() {
        use crate::local_access_watch::browser_tests::{write_secret, PlainMint};
        let home = crate::pinned_host::tests::station_home();
        write_secret(home.path());
        let mint = PlainMint::start();
        assert_eq!(
            mint_api_docs_capability(&mint.origin, home.path()).unwrap(),
            "t".repeat(43)
        );
        assert_eq!(mint.served(), 1);
    }

    #[test]
    fn carries_the_docs_capability_in_the_fragment_and_never_the_query() {
        let launch = station_api_docs_url("http://127.0.0.1:3141").unwrap();
        let url = api_docs_launch_url_with_capability(&launch, "abc-DEF_123").unwrap();
        assert_eq!(
            url,
            "http://127.0.0.1:3141/.well-known/station/v1/pairing/api-docs#station-ui-bootstrap=abc-DEF_123"
        );
        // A fragment is never sent to the server. A query string would be, and
        // Station refuses query-parameter credentials outright -- which also
        // records a rate-limiter failure against the user's own browser.
        assert!(!url.contains('?'));
        let (before_fragment, _) = url.split_once('#').unwrap();
        assert!(!before_fragment.contains("abc-DEF_123"));
    }

    #[test]
    fn refuses_a_capability_that_could_alter_the_url() {
        let launch = station_api_docs_url("http://127.0.0.1:3141").unwrap();
        for hostile in [
            "",
            "tok en",
            "tok#en",
            "tok?en",
            "tok&next=https://evil.test",
            "../../evil",
        ] {
            assert!(
                api_docs_launch_url_with_capability(&launch, hostile).is_err(),
                "expected {hostile:?} to be refused"
            );
        }
        // A wedged or hostile listener holding the port must not be able to
        // hand the tray an unbounded string to carry into a URL. The real
        // value is 43 characters.
        let oversized = "a".repeat(MAX_API_DOCS_CAPABILITY_LEN + 1);
        assert!(api_docs_launch_url_with_capability(&launch, &oversized).is_err());
        assert!(
            api_docs_launch_url_with_capability(&launch, &"a".repeat(43)).is_ok(),
            "a real 43-character capability must still be accepted"
        );
    }

    #[test]
    fn refuses_an_oversized_mint_response_instead_of_truncating_it() {
        // The case a capped read alone would have accepted: a valid token
        // followed by enough padding to exceed the limit. Truncation leaves
        // `{"token":"…"}` plus whitespace, which parses cleanly -- so the
        // response would have been used while the code looked like it had
        // bounded it.
        let token = "a".repeat(43);
        let body = format!("{{\"token\":\"{token}\"}}");
        let padded = format!("{body}{}", " ".repeat(MAX_API_DOCS_MINT_RESPONSE_BYTES + 1));
        assert!(
            read_bounded(padded.as_bytes(), MAX_API_DOCS_MINT_RESPONSE_BYTES).is_err(),
            "an oversized body must be refused, not silently cut down to valid JSON"
        );

        // The ordinary response still round-trips, and exactly at the limit is
        // still admissible -- the bound must not be off by one against a real
        // reply.
        assert_eq!(
            read_bounded(body.as_bytes(), MAX_API_DOCS_MINT_RESPONSE_BYTES).unwrap(),
            body
        );
        let exact = "b".repeat(MAX_API_DOCS_MINT_RESPONSE_BYTES);
        assert_eq!(
            read_bounded(exact.as_bytes(), MAX_API_DOCS_MINT_RESPONSE_BYTES).unwrap(),
            exact
        );
    }

    #[test]
    fn appends_the_fixed_connections_path_to_the_validated_station_root() {
        assert_eq!(
            station_connections_url(&manifest("127.0.0.1")).unwrap(),
            "http://127.0.0.1:3000/connections"
        );
        assert!(station_connections_url(&manifest("https://example.com")).is_err());
    }

    #[test]
    fn refuses_to_start_a_service_whose_update_waits_for_a_decision() {
        use crate::unsettled_update::tests::{fixture, update};
        let service = |home: &std::path::Path| {
            crate::unsettled_update::unsettled_update(home)
                .map(|update| unsettled_start_refusal(home, &update))
        };
        let held = fixture(update("needs-operator"));
        let refusal = service(&held.home).expect("a refusal");
        assert!(refusal.contains("could overwrite data"));
        assert!(refusal.contains("current Station installer"));
        std::fs::write(
            held.install_root.join("current/bin/station-launcher.mjs"),
            "run station service recover",
        )
        .unwrap();
        assert!(service(&held.home)
            .expect("a refusal")
            .contains("service recover --base="));
        assert_eq!(service(&fixture(update("rolled-back")).home), None);
    }

    #[test]
    fn opens_the_installed_service_fallback_only_at_the_fixed_core_update_path() {
        assert_eq!(
            station_core_update_url(&manifest("127.0.0.1")).unwrap(),
            "http://127.0.0.1:3000/settings?view=system&highlight=core-app-updates&stationTarget=local"
        );
        assert!(station_core_update_url(&manifest("https://example.com")).is_err());
    }

    #[test]
    fn serializes_only_closed_sidecar_navigation_destinations() {
        assert_eq!(
            serde_json::to_value(TrayNavigationDestination::Connections).unwrap(),
            "connections"
        );
        assert_eq!(
            serde_json::to_value(TrayNavigationDestination::CoreUpdates).unwrap(),
            "coreUpdates",
            "the pre-split destination stays a valid wire value for compatibility"
        );
        assert_eq!(
            serde_json::to_value(TrayNavigationDestination::PairedDevices).unwrap(),
            "pairedDevices"
        );
        assert_eq!(
            serde_json::to_value(TrayNavigationDestination::DesktopUpdates).unwrap(),
            "desktopUpdates"
        );
        assert_eq!(
            serde_json::to_value(TrayNavigationDestination::ServerUpdates).unwrap(),
            "serverUpdates"
        );
    }

    #[test]
    fn parses_only_bounded_connected_client_aggregates() {
        assert_eq!(
            connected_clients_label_from_body(
                r#"{"connectedClients":0,"connectedDevices":0,"observedAt":1}"#
            )
            .as_deref(),
            Some("Devices with access: none connected")
        );
        assert_eq!(
            connected_clients_label_from_body(
                r#"{"connectedClients":1,"connectedDevices":1,"observedAt":1}"#
            )
            .as_deref(),
            Some("Devices with access: 1 device · 1 client")
        );
        assert_eq!(
            connected_clients_label_from_body(
                r#"{"connectedClients":5,"connectedDevices":2,"observedAt":1}"#
            )
            .as_deref(),
            Some("Devices with access: 2 devices · 5 clients")
        );
        assert!(connected_clients_label_from_body("not-json").is_none());
        assert!(connected_clients_label_from_body(
            r#"{"connectedClients":257,"connectedDevices":1,"observedAt":1}"#
        )
        .is_none());
    }

    #[test]
    fn management_urls_select_the_serving_station() {
        assert_eq!(
            serde_json::to_value(TrayNavigationDestination::StationOverview).unwrap(),
            "stationOverview"
        );
        assert_eq!(
            station_overview_url(&manifest("127.0.0.1")).unwrap(),
            "http://127.0.0.1:3000/station?stationTarget=local"
        );
        assert!(station_overview_url(&manifest("https://example.com")).is_err());
        assert_eq!(
            station_paired_devices_url(&manifest("127.0.0.1")).unwrap(),
            "http://127.0.0.1:3000/station/devices?stationTarget=local"
        );
        assert!(station_paired_devices_url(&manifest("https://example.com")).is_err());
    }

    #[test]
    fn rejects_schemes_paths_and_noncanonical_hosts() {
        for host in [
            "",
            " localhost",
            "localhost ",
            "https://example.com",
            "example.com/path",
            "example.com",
            "[127.0.0.1]",
        ] {
            assert!(station_ui_url(&manifest(host)).is_err(), "{host}");
        }
    }

    #[test]
    fn invokes_the_opener_with_the_validated_url() {
        let opened = RefCell::new(None);
        open_manifest_ui(&manifest("127.0.0.1"), |url| {
            opened.replace(Some(url.to_string()));
            Ok::<(), &str>(())
        })
        .unwrap();

        assert_eq!(
            opened.into_inner().as_deref(),
            Some("http://127.0.0.1:3000")
        );
    }

    #[test]
    fn reports_native_opener_failures() {
        let error =
            open_manifest_ui(&manifest("127.0.0.1"), |_| Err("OS opener unavailable")).unwrap_err();

        assert_eq!(
            error,
            "native opener rejected http://127.0.0.1:3000: OS opener unavailable"
        );
    }
    /// The tray's count reader against the production host (#6019).
    #[test]
    fn the_client_count_is_read_over_the_pinned_listener_only() {
        use crate::pinned_host::tests::{station_home, Station};
        use crate::pinned_native_consumer::tests::{
            enrolled_with_custody, pinned_target, recording_listener,
        };
        use crate::pinned_native_consumer::ConsumerTarget;
        let home = station_home();
        let station = Station::start(home.path());
        let enrolled = enrolled_with_custody(home.path());
        let target = pinned_target(&enrolled, "https://127.0.0.1:1");
        assert_eq!(
            connected_clients_label_at(&target, &enrolled.credential),
            "Devices with access: 1 device · 1 client"
        );
        let unavailable = "Devices with access: unavailable";
        assert_eq!(
            connected_clients_label_at(&target, "not-the-credential"),
            unavailable
        );
        assert_eq!(
            connected_clients_label_at(
                &ConsumerTarget::plain(&station.plain),
                &enrolled.credential
            ),
            unavailable
        );
        let (port, received) = recording_listener();
        let host = crate::pinned_host::resolve(home.path(), Some(&enrolled.pin))
            .unwrap()
            .on_port(port);
        assert_eq!(
            connected_clients_label_at(&ConsumerTarget::pinned(host), &enrolled.credential),
            unavailable
        );
        let text = String::from_utf8_lossy(&received.join().unwrap()).to_lowercase();
        assert!(!text.contains(&enrolled.credential.to_lowercase()));
        assert!(!text.contains("authorization") && !text.contains("client-presence"));
    }
}

static BROWSER_HANDOFF_ACTIVE: AtomicBool = AtomicBool::new(false);
/// A protocol request may arrive before the owned backend finishes starting.
pub(crate) fn handle_browser_open_link(app: &AppHandle, raw: &str) -> bool {
    if url::Url::parse(raw)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .as_deref()
        != Some("open-browser")
    {
        return false;
    }
    if BROWSER_HANDOFF_ACTIVE.swap(true, Ordering::SeqCst) {
        return true;
    }
    let handle = app.clone();
    let raw = raw.to_string();
    thread::spawn(move || {
        use tauri_plugin_dialog::DialogExt;
        let started = Instant::now();
        let outcome = loop {
            if handle.try_state::<TrayState>().is_some() {
                let context = tray_context(&handle);
                if let Some(api_origin) = context.snapshot.api_origin {
                    let home = context
                        .service
                        .as_ref()
                        .map(|service| service.base_dir.clone())
                        .unwrap_or_else(|| station_home(&handle));
                    let ui_origin = context
                        .service
                        .as_ref()
                        .and_then(|service| station_ui_url(&service.manifest).ok())
                        .unwrap_or_else(|| api_origin.clone());
                    let channel = crate::channel_ports_generated::desktop_channel_from_identifier(
                        &handle.config().identifier,
                    )
                    .unwrap_or("dev");
                    let scheme = crate::pairing_deep_link_channels_generated::native_pairing_deep_link_scheme(&handle.config().identifier, cfg!(debug_assertions), channel);
                    break crate::local_access_watch::browser_origin(&raw, &scheme, &ui_origin)
                        .and_then(|origin| {
                            crate::local_access_watch::open_browser(
                                &handle,
                                &crate::local_access_watch::Target {
                                    origin: api_origin,
                                    home,
                                },
                                &origin,
                            )
                        });
                }
            }
            if started.elapsed() > Duration::from_secs(30) {
                break Err(
                    "Station is still starting. Try Connect with Station again shortly."
                        .to_string(),
                );
            }
            thread::sleep(Duration::from_millis(500));
        };
        if let Err(error) = outcome {
            handle
                .dialog()
                .message(error)
                .title("Connect browser to Station")
                .blocking_show();
        }
        BROWSER_HANDOFF_ACTIVE.store(false, Ordering::SeqCst);
    });
    true
}
