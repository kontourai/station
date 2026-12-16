//! A custom frontend for the desktop app (#6060), phase 1: a pinned build
//! folder.
//!
//! A person can replace the interface the desktop app loads with a build
//! folder on this device, such as a worktree's `dist-ui`. The folder's files
//! are served behind the app's own origin through Tauri's replaceable asset
//! provider (`Context::set_assets`), so the server's trusted origins, the
//! window capabilities, the `station-plugin:` protocol and the CSP apply
//! unchanged. The bundled assets stay in place and serve again the moment the
//! custom frontend is cleared.
//!
//! A custom frontend runs with everything the bundled interface has on this
//! device. Nothing here may give it more, and these rules keep the choice with
//! the person at the device:
//!
//! - Only a native menu item and native dialogs choose, approve or clear a
//!   frontend. No command, server route, Station Control tool or CLI action
//!   can, so neither the interface itself nor an agent can pick its
//!   replacement.
//! - The choice is per device. It is saved in the app's own config directory,
//!   outside the Station home, and never synced through a Station.
//! - The approval pins one exact build. The folder is read once into memory
//!   and served from that copy, so later edits on disk (by a person or an
//!   agent) are never served. At the next launch the folder must still hash
//!   to the approved digest at the same real path, and the person confirms it
//!   again before it loads, so a saved choice edited outside Station cannot
//!   load code on its own.
//! - The feature is offered only on Nightly and Dev builds on macOS that serve
//!   bundled assets (not `tauri dev`), where the app menu that can always
//!   restore the bundled frontend exists, and never on a machine with a
//!   managed policy installed.

// The menu and dialogs that use most of this exist only on macOS (#6060).
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};
use tauri::utils::assets::{AssetKey, AssetsIter, CspHash};
use tauri::{Assets, Runtime};

/// The most files a custom frontend may hold; Station's own build has far
/// fewer. A larger folder is almost certainly the wrong one.
pub(crate) const MAX_FILES: usize = 20_000;
/// The most bytes a custom frontend may hold, since it is kept in memory.
pub(crate) const MAX_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
/// The per-device record of the approved frontend, in the app config dir.
pub(crate) const RECORD_FILE: &str = "custom-frontend.json";
const RECORD_SCHEMA_VERSION: u32 = 1;

pub(crate) const USE_MENU_ID: &str = "station-custom-frontend-use";
pub(crate) const RESTORE_MENU_ID: &str = "station-custom-frontend-restore";
pub(crate) const USE_MENU_TEXT: &str = "Use Custom Frontend…";
pub(crate) const RESTORE_MENU_TEXT: &str = "Restore Bundled Frontend";

/// Files a folder may contain that are never served or hashed: Finder writes
/// `.DS_Store` when the folder is merely browsed, including in the picker.
const IGNORED_FILE_NAMES: [&str; 1] = [".DS_Store"];

/// One approved build, read into memory.
#[derive(Debug)]
pub(crate) struct Snapshot {
    /// The folder's real path, with every link resolved.
    pub(crate) root: PathBuf,
    /// Lowercase hex SHA-256 over every served path and its bytes.
    pub(crate) digest: String,
    /// Asset keys (`/index.html`) to their bytes.
    files: BTreeMap<String, Vec<u8>>,
}

impl Snapshot {
    pub(crate) fn file_count(&self) -> usize {
        self.files.len()
    }

    /// The first 16 hex characters of the digest, which the dialogs show.
    pub(crate) fn fingerprint(&self) -> &str {
        &self.digest[..16]
    }
}

/// Reads a build folder into memory. Refuses links anywhere inside it, so
/// every served byte comes from beneath the folder's real path, and refuses
/// a folder without a top-level `index.html`.
pub(crate) fn load_snapshot(chosen: &Path) -> Result<Snapshot, String> {
    let root = std::fs::canonicalize(chosen)
        .map_err(|error| format!("Station could not open {}: {error}.", chosen.display()))?;
    if !root.is_dir() {
        return Err(format!("{} is not a folder.", root.display()));
    }
    let mut files = BTreeMap::new();
    let mut total: u64 = 0;
    let mut pending = vec![root.clone()];
    while let Some(directory) = pending.pop() {
        let entries = std::fs::read_dir(&directory)
            .map_err(|error| format!("Station could not read {}: {error}.", directory.display()))?;
        for entry in entries {
            let entry = entry.map_err(|error| {
                format!("Station could not read {}: {error}.", directory.display())
            })?;
            let path = entry.path();
            // `DirEntry::file_type` does not follow links.
            let kind = entry
                .file_type()
                .map_err(|error| format!("Station could not read {}: {error}.", path.display()))?;
            if kind.is_symlink() {
                return Err(format!(
                    "{} is a link. A custom frontend must be a plain build folder without links.",
                    path.display()
                ));
            }
            if kind.is_dir() {
                pending.push(path);
                continue;
            }
            if !kind.is_file() {
                return Err(format!("{} is not a regular file.", path.display()));
            }
            if IGNORED_FILE_NAMES
                .iter()
                .any(|name| entry.file_name() == std::ffi::OsStr::new(name))
            {
                continue;
            }
            let key = asset_key_for(&root, &path)?;
            if files.len() >= MAX_FILES {
                return Err(format!(
                    "{} holds more than {MAX_FILES} files. Choose the folder a build writes, such as dist-ui.",
                    root.display()
                ));
            }
            let bytes = std::fs::read(&path)
                .map_err(|error| format!("Station could not read {}: {error}.", path.display()))?;
            total = total.saturating_add(bytes.len() as u64);
            if total > MAX_TOTAL_BYTES {
                return Err(format!(
                    "{} holds more than {} MiB. Choose the folder a build writes, such as dist-ui.",
                    root.display(),
                    MAX_TOTAL_BYTES / (1024 * 1024)
                ));
            }
            files.insert(key, bytes);
        }
    }
    if !files.contains_key("/index.html") {
        return Err(format!(
            "{} has no index.html at its top level. Choose the folder a build writes, such as dist-ui.",
            root.display()
        ));
    }
    let digest = digest_files(&files);
    Ok(Snapshot {
        root,
        digest,
        files,
    })
}

/// The asset key Tauri asks for: `/` then the relative path with `/`
/// separators, on every platform.
fn asset_key_for(root: &Path, path: &Path) -> Result<String, String> {
    let relative = path
        .strip_prefix(root)
        .map_err(|_| format!("{} is outside the chosen folder.", path.display()))?;
    let mut key = String::new();
    for component in relative.components() {
        let std::path::Component::Normal(part) = component else {
            return Err(format!("{} is not a plain path.", path.display()));
        };
        let part = part
            .to_str()
            .ok_or_else(|| format!("{} has a name that is not valid UTF-8.", path.display()))?;
        key.push('/');
        key.push_str(part);
    }
    Ok(key)
}

/// SHA-256 over each path and its bytes, length-prefixed so no two folders
/// with different contents can produce the same input.
fn digest_files(files: &BTreeMap<String, Vec<u8>>) -> String {
    let mut context = ring::digest::Context::new(&ring::digest::SHA256);
    for (key, bytes) in files {
        context.update(&(key.len() as u64).to_be_bytes());
        context.update(key.as_bytes());
        context.update(&(bytes.len() as u64).to_be_bytes());
        context.update(bytes);
    }
    context
        .finish()
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The saved approval: which folder, and exactly which build of it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ApprovedFrontend {
    pub(crate) schema_version: u32,
    pub(crate) path: PathBuf,
    pub(crate) digest: String,
}

impl ApprovedFrontend {
    pub(crate) fn for_snapshot(snapshot: &Snapshot) -> Self {
        Self {
            schema_version: RECORD_SCHEMA_VERSION,
            path: snapshot.root.clone(),
            digest: snapshot.digest.clone(),
        }
    }
}

/// Reads the saved approval. A missing file is no approval; anything else
/// that is not a record this build wrote is an error, which the caller
/// treats as no approval and clears.
pub(crate) fn read_record(config_dir: &Path) -> Result<Option<ApprovedFrontend>, String> {
    let path = config_dir.join(RECORD_FILE);
    let text = match std::fs::read_to_string(&path) {
        Ok(text) => text,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("could not read {}: {error}", path.display())),
    };
    let record: ApprovedFrontend = serde_json::from_str(&text).map_err(|error| {
        format!(
            "{} is not a custom frontend record: {error}",
            path.display()
        )
    })?;
    if record.schema_version != RECORD_SCHEMA_VERSION {
        return Err(format!(
            "{} has schema version {}, not {RECORD_SCHEMA_VERSION}",
            path.display(),
            record.schema_version
        ));
    }
    Ok(Some(record))
}

/// Saves the approval atomically: a reader sees the old record or the new
/// one, never a partial file.
pub(crate) fn write_record(config_dir: &Path, record: &ApprovedFrontend) -> Result<(), String> {
    std::fs::create_dir_all(config_dir)
        .map_err(|error| format!("could not create {}: {error}", config_dir.display()))?;
    let path = config_dir.join(RECORD_FILE);
    let staging = config_dir.join(format!("{RECORD_FILE}.tmp"));
    let text = serde_json::to_string_pretty(record).map_err(|error| error.to_string())?;
    std::fs::write(&staging, text)
        .map_err(|error| format!("could not write {}: {error}", staging.display()))?;
    std::fs::rename(&staging, &path)
        .map_err(|error| format!("could not save {}: {error}", path.display()))
}

pub(crate) fn clear_record(config_dir: &Path) -> Result<(), String> {
    match std::fs::remove_file(config_dir.join(RECORD_FILE)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!(
            "could not remove the custom frontend record: {error}"
        )),
    }
}

/// What the saved approval allows at launch.
#[derive(Debug)]
pub(crate) enum ApprovalCheck {
    /// The folder still holds the approved build at the same real path.
    Ready(Snapshot),
    /// The folder changed, moved behind a link, or can no longer be read;
    /// the sentence says which.
    Refused(String),
}

pub(crate) fn check_approval(record: &ApprovedFrontend) -> ApprovalCheck {
    let snapshot = match load_snapshot(&record.path) {
        Ok(snapshot) => snapshot,
        Err(reason) => return ApprovalCheck::Refused(reason),
    };
    if snapshot.root != record.path {
        return ApprovalCheck::Refused(format!(
            "{} now resolves to {}.",
            record.path.display(),
            snapshot.root.display()
        ));
    }
    if snapshot.digest != record.digest {
        return ApprovalCheck::Refused(format!(
            "The build in {} changed after you approved it.",
            record.path.display()
        ));
    }
    ApprovalCheck::Ready(snapshot)
}

/// Whether this build offers the feature at all. Decided once, before the
/// app is built, from this machine alone: never from a Station. A `tauri dev`
/// build loads its interface from the dev server's URL rather than from
/// bundled assets, so there is nothing to replace.
pub(crate) fn offered(
    channel: &str,
    macos: bool,
    serves_bundled_assets: bool,
    managed_policy_installed: bool,
) -> bool {
    macos
        && serves_bundled_assets
        && matches!(channel, "nightly" | "dev")
        && !managed_policy_installed
}

/// The frontend being served, if not the bundled one.
pub(crate) type ActiveFrontend = Arc<RwLock<Option<Arc<Snapshot>>>>;

fn current(active: &ActiveFrontend) -> Option<Arc<Snapshot>> {
    active
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

/// Serves the active custom frontend, or the bundled assets when there is
/// none. A custom frontend never falls through to a bundled file: mixing
/// builds would run code nobody approved as a whole.
pub(crate) struct SwitchableAssets<R: Runtime> {
    bundled: Box<dyn Assets<R>>,
    active: ActiveFrontend,
}

impl<R: Runtime> Assets<R> for SwitchableAssets<R> {
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        match current(&self.active) {
            Some(snapshot) => snapshot
                .files
                .get(key.as_ref())
                .map(|bytes| Cow::Owned(bytes.clone())),
            None => self.bundled.get(key),
        }
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        self.bundled.iter()
    }

    /// The bundled build's hashes describe the bundled build only. A custom
    /// build gets none, so it runs under the configured CSP alone, plus the
    /// per-response nonce Tauri adds wherever the HTML carries its token.
    fn csp_hashes(&self, html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        if current(&self.active).is_some() {
            Box::new(std::iter::empty())
        } else {
            self.bundled.csp_hashes(html_path)
        }
    }

    fn setup(&self, app: &tauri::App<R>) {
        self.bundled.setup(app);
    }
}

/// Holds nothing; only stands in while the bundled assets are moved.
struct NoAssets;

impl<R: Runtime> Assets<R> for NoAssets {
    fn get(&self, _key: &AssetKey) -> Option<Cow<'_, [u8]>> {
        None
    }

    fn iter(&self) -> Box<AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }

    fn csp_hashes(&self, _html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

/// Wraps the context's bundled assets so a custom frontend can replace them.
pub(crate) fn install<R: Runtime>(context: &mut tauri::Context<R>) -> ActiveFrontend {
    let active = ActiveFrontend::default();
    let bundled = context.set_assets(Box::new(NoAssets));
    context.set_assets(Box::new(SwitchableAssets {
        bundled,
        active: Arc::clone(&active),
    }));
    active
}

/// The app state the native menu and launch check use.
pub(crate) struct CustomFrontend {
    active: ActiveFrontend,
    /// One native flow at a time: a second menu click while a dialog is
    /// open does nothing.
    busy: AtomicBool,
}

impl CustomFrontend {
    pub(crate) fn new(active: ActiveFrontend) -> Self {
        Self {
            active,
            busy: AtomicBool::new(false),
        }
    }

    fn set(&self, snapshot: Option<Snapshot>) {
        *self
            .active
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = snapshot.map(Arc::new);
    }

    fn is_active(&self) -> bool {
        current(&self.active).is_some()
    }
}

struct BusyGuard<'a>(&'a AtomicBool);

impl Drop for BusyGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

fn begin(state: &CustomFrontend) -> Option<BusyGuard<'_>> {
    state
        .busy
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .ok()
        .map(|_| BusyGuard(&state.busy))
}

fn config_dir<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_config_dir()
        .map_err(|error| format!("could not resolve the app config directory: {error}"))
}

/// Reloads every window showing the app's own pages, so each one picks up
/// the frontend that is now served. External pages (Browser Preview
/// content) are left alone.
fn reload_app_windows<R: Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Manager;
    for (label, window) in app.webview_windows() {
        let Ok(url) = window.url() else { continue };
        let app_page = url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost");
        if !app_page {
            continue;
        }
        if let Err(error) = window.reload() {
            log::warn!("could not reload window {label} for the frontend change: {error}");
        }
    }
}

fn show_message<R: Runtime>(app: &tauri::AppHandle<R>, title: &str, message: &str) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    app.dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .blocking_show();
}

fn confirm<R: Runtime>(
    app: &tauri::AppHandle<R>,
    title: &str,
    message: &str,
    accept: &str,
    decline: &str,
) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    app.dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            accept.to_string(),
            decline.to_string(),
        ))
        .blocking_show()
}

const TRUST_SENTENCE: &str = "This code runs as Station on this device. It can use your Station sign-ins and the desktop app's native features, including saved credentials. Only use a build you trust.";

pub(crate) fn approval_message(snapshot: &Snapshot) -> String {
    format!(
        "Station will replace its bundled interface with the build in:\n\n{}\n\n{} files, fingerprint {}.\n\n{TRUST_SENTENCE}\n\nStation pins this exact build: later changes to the folder are not loaded, and Station asks again each time it starts. {RESTORE_MENU_TEXT} in the View menu always returns to the bundled interface.",
        snapshot.root.display(),
        snapshot.file_count(),
        snapshot.fingerprint()
    )
}

pub(crate) fn launch_message(snapshot: &Snapshot) -> String {
    format!(
        "Last time, you chose to use the custom frontend in:\n\n{}\n\nFingerprint {}, unchanged since you approved it.\n\n{TRUST_SENTENCE}\n\nUse Bundled forgets this frontend.",
        snapshot.root.display(),
        snapshot.fingerprint()
    )
}

/// The native menu's handler. Runs the blocking dialogs off the main thread.
pub(crate) fn on_menu_event<R: Runtime>(app: &tauri::AppHandle<R>, id: &str) -> bool {
    let action: fn(&tauri::AppHandle<R>) = match id {
        USE_MENU_ID => choose,
        RESTORE_MENU_ID => restore,
        _ => return false,
    };
    let app = app.clone();
    std::thread::spawn(move || action(&app));
    true
}

fn choose<R: Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Manager;
    use tauri_plugin_dialog::DialogExt;
    let Some(state) = app.try_state::<CustomFrontend>() else {
        return;
    };
    let Some(_busy) = begin(&state) else { return };
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Choose a Station frontend build folder")
        .blocking_pick_folder()
    else {
        return;
    };
    let picked = match picked.into_path() {
        Ok(path) => path,
        Err(error) => {
            show_message(app, "Station can't use that folder", &error.to_string());
            return;
        }
    };
    let snapshot = match load_snapshot(&picked) {
        Ok(snapshot) => snapshot,
        Err(reason) => {
            show_message(app, "Station can't use that folder", &reason);
            return;
        }
    };
    if !confirm(
        app,
        "Use this custom frontend?",
        &approval_message(&snapshot),
        "Use Custom Frontend",
        "Cancel",
    ) {
        return;
    }
    let saved = config_dir(app)
        .and_then(|dir| write_record(&dir, &ApprovedFrontend::for_snapshot(&snapshot)));
    if let Err(error) = saved {
        log::error!("could not save the custom frontend choice: {error}");
        show_message(
            app,
            "Station could not save your choice",
            "Station is still using its bundled frontend.",
        );
        return;
    }
    log::info!(
        "custom frontend approved: {} files, fingerprint {}",
        snapshot.file_count(),
        snapshot.fingerprint()
    );
    state.set(Some(snapshot));
    reload_app_windows(app);
}

fn restore<R: Runtime>(app: &tauri::AppHandle<R>) {
    use tauri::Manager;
    let Some(state) = app.try_state::<CustomFrontend>() else {
        return;
    };
    let Some(_busy) = begin(&state) else { return };
    let was_active = state.is_active();
    state.set(None);
    if let Err(error) = config_dir(app).and_then(|dir| clear_record(&dir)) {
        log::error!("{error}");
        show_message(
            app,
            "Station could not forget your custom frontend",
            "Station is using its bundled frontend now, and will ask again about the custom frontend when it next starts.",
        );
    }
    if was_active {
        log::info!("custom frontend cleared; serving the bundled frontend");
        reload_app_windows(app);
    } else {
        show_message(
            app,
            RESTORE_MENU_TEXT,
            "Station is already using its bundled frontend.",
        );
    }
}

/// At launch: the app always starts on the bundled frontend, then loads a
/// saved custom frontend only if it is unchanged and the person confirms it.
pub(crate) fn resume_at_launch<R: Runtime>(app: &tauri::AppHandle<R>) {
    let app = app.clone();
    std::thread::spawn(move || {
        use tauri::Manager;
        let Some(state) = app.try_state::<CustomFrontend>() else {
            return;
        };
        let Some(_busy) = begin(&state) else { return };
        let dir = match config_dir(&app) {
            Ok(dir) => dir,
            Err(error) => {
                log::warn!("{error}");
                return;
            }
        };
        let record = match read_record(&dir) {
            Ok(Some(record)) => record,
            Ok(None) => return,
            Err(error) => {
                log::warn!("ignoring the saved custom frontend: {error}");
                let _ = clear_record(&dir);
                return;
            }
        };
        match check_approval(&record) {
            ApprovalCheck::Ready(snapshot) => {
                if confirm(
                    &app,
                    "Load your custom frontend?",
                    &launch_message(&snapshot),
                    "Load Custom Frontend",
                    "Use Bundled",
                ) {
                    log::info!(
                        "custom frontend loaded at launch: fingerprint {}",
                        snapshot.fingerprint()
                    );
                    state.set(Some(snapshot));
                    reload_app_windows(&app);
                } else if let Err(error) = clear_record(&dir) {
                    log::warn!("{error}");
                }
            }
            ApprovalCheck::Refused(reason) => {
                log::warn!("custom frontend not loaded: {reason}");
                let _ = clear_record(&dir);
                show_message(
                    &app,
                    "Station is using its bundled frontend",
                    &format!(
                        "Station did not load your custom frontend. {reason}\n\nTo use it, choose the folder again with {USE_MENU_TEXT} in the View menu."
                    ),
                );
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "station-custom-frontend-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn build(dir: &Path) {
        fs::create_dir_all(dir.join("assets")).unwrap();
        fs::write(
            dir.join("index.html"),
            "<!doctype html><title>custom</title>",
        )
        .unwrap();
        fs::write(dir.join("assets/app.js"), "console.log('custom')").unwrap();
    }

    struct Bundled;

    impl<R: Runtime> Assets<R> for Bundled {
        fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> {
            (key.as_ref() == "/index.html").then(|| Cow::Borrowed(&b"bundled"[..]))
        }

        fn iter(&self) -> Box<AssetsIter<'_>> {
            Box::new(std::iter::empty())
        }

        fn csp_hashes(&self, _html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
            Box::new(std::iter::once(CspHash::Script("'sha256-bundled'")))
        }
    }

    #[test]
    fn snapshot_reads_every_file_under_asset_keys_and_skips_finder_metadata() {
        let dir = scratch("keys");
        build(&dir);
        fs::write(dir.join(".DS_Store"), "finder").unwrap();
        let snapshot = load_snapshot(&dir).unwrap();
        assert_eq!(
            snapshot.files.keys().cloned().collect::<Vec<_>>(),
            vec!["/assets/app.js".to_string(), "/index.html".to_string()]
        );
        assert_eq!(snapshot.root, fs::canonicalize(&dir).unwrap());
        assert_eq!(snapshot.digest.len(), 64);
        assert_eq!(snapshot.fingerprint(), &snapshot.digest[..16]);
    }

    #[test]
    fn snapshot_refuses_a_folder_without_index_html() {
        let dir = scratch("no-index");
        fs::write(dir.join("app.js"), "x").unwrap();
        let error = load_snapshot(&dir).unwrap_err();
        assert!(error.contains("has no index.html"), "{error}");
    }

    #[cfg(unix)]
    #[test]
    fn snapshot_refuses_a_link_inside_the_folder() {
        let dir = scratch("link");
        build(&dir);
        let outside = scratch("link-target");
        fs::write(outside.join("secret.txt"), "outside").unwrap();
        std::os::unix::fs::symlink(outside.join("secret.txt"), dir.join("assets/secret.txt"))
            .unwrap();
        let error = load_snapshot(&dir).unwrap_err();
        assert!(error.contains("is a link"), "{error}");
    }

    #[test]
    fn digest_changes_with_content_and_with_names() {
        let dir = scratch("digest");
        build(&dir);
        let first = load_snapshot(&dir).unwrap().digest;
        assert_eq!(load_snapshot(&dir).unwrap().digest, first);
        fs::write(dir.join("assets/app.js"), "console.log('edited')").unwrap();
        let edited = load_snapshot(&dir).unwrap().digest;
        assert_ne!(edited, first);
        fs::rename(dir.join("assets/app.js"), dir.join("assets/other.js")).unwrap();
        assert_ne!(load_snapshot(&dir).unwrap().digest, edited);
    }

    #[test]
    fn record_round_trips_and_clearing_twice_is_fine() {
        let config = scratch("record");
        assert_eq!(read_record(&config).unwrap(), None);
        let record = ApprovedFrontend {
            schema_version: RECORD_SCHEMA_VERSION,
            path: PathBuf::from("/builds/dist-ui"),
            digest: "ab".repeat(32),
        };
        write_record(&config, &record).unwrap();
        assert_eq!(read_record(&config).unwrap(), Some(record));
        assert!(!config.join(format!("{RECORD_FILE}.tmp")).exists());
        clear_record(&config).unwrap();
        clear_record(&config).unwrap();
        assert_eq!(read_record(&config).unwrap(), None);
    }

    #[test]
    fn record_with_unknown_fields_or_schema_is_refused() {
        let config = scratch("record-bad");
        fs::write(
            config.join(RECORD_FILE),
            r#"{"schemaVersion":1,"path":"/x","digest":"d","autoLoad":true}"#,
        )
        .unwrap();
        assert!(read_record(&config).is_err());
        fs::write(
            config.join(RECORD_FILE),
            r#"{"schemaVersion":2,"path":"/x","digest":"d"}"#,
        )
        .unwrap();
        assert!(read_record(&config)
            .unwrap_err()
            .contains("schema version 2"));
    }

    #[test]
    fn approval_is_ready_only_for_the_unchanged_build() {
        let dir = scratch("approval");
        build(&dir);
        let record = ApprovedFrontend::for_snapshot(&load_snapshot(&dir).unwrap());
        assert!(matches!(check_approval(&record), ApprovalCheck::Ready(_)));

        fs::write(
            dir.join("index.html"),
            "<!doctype html><title>agent</title>",
        )
        .unwrap();
        match check_approval(&record) {
            ApprovalCheck::Refused(reason) => assert!(reason.contains("changed"), "{reason}"),
            ApprovalCheck::Ready(_) => panic!("an edited build must not load"),
        }

        fs::remove_dir_all(&dir).unwrap();
        assert!(matches!(check_approval(&record), ApprovalCheck::Refused(_)));
    }

    #[cfg(unix)]
    #[test]
    fn approval_refuses_a_path_that_now_resolves_elsewhere() {
        let parent = scratch("moved");
        let real = parent.join("real");
        fs::create_dir_all(&real).unwrap();
        build(&real);
        let record = ApprovedFrontend::for_snapshot(&load_snapshot(&real).unwrap());

        // Same bytes, but the approved path is now a link to another copy.
        let elsewhere = parent.join("elsewhere");
        fs::rename(&real, &elsewhere).unwrap();
        std::os::unix::fs::symlink(&elsewhere, &real).unwrap();
        match check_approval(&record) {
            ApprovalCheck::Refused(reason) => {
                assert!(reason.contains("now resolves to"), "{reason}")
            }
            ApprovalCheck::Ready(_) => panic!("a re-pointed path must not load"),
        }
    }

    #[test]
    fn offered_only_on_nightly_or_dev_macos_bundled_builds_without_managed_policy() {
        assert!(offered("nightly", true, true, false));
        assert!(offered("dev", true, true, false));
        assert!(!offered("stable", true, true, false));
        assert!(!offered("unsupported", true, true, false));
        assert!(!offered("nightly", false, true, false));
        assert!(!offered("dev", true, false, false));
        assert!(!offered("nightly", true, true, true));
    }

    #[test]
    fn assets_switch_between_bundled_and_custom_without_mixing() {
        let dir = scratch("switch");
        build(&dir);
        let active = ActiveFrontend::default();
        let assets: SwitchableAssets<tauri::test::MockRuntime> = SwitchableAssets {
            bundled: Box::new(Bundled),
            active: Arc::clone(&active),
        };
        let index = AssetKey::from("index.html");
        let script = AssetKey::from("assets/app.js");
        let get = |key: &AssetKey| {
            Assets::<tauri::test::MockRuntime>::get(&assets, key).map(|bytes| bytes.into_owned())
        };
        let hashes = || {
            Assets::<tauri::test::MockRuntime>::csp_hashes(&assets, &index)
                .map(|hash| hash.hash().to_string())
                .collect::<Vec<_>>()
        };

        assert_eq!(get(&index), Some(b"bundled".to_vec()));
        assert_eq!(get(&script), None);
        assert_eq!(hashes(), vec!["'sha256-bundled'".to_string()]);

        let state = CustomFrontend::new(Arc::clone(&active));
        state.set(Some(load_snapshot(&dir).unwrap()));
        assert_eq!(
            get(&index),
            Some(b"<!doctype html><title>custom</title>".to_vec())
        );
        assert_eq!(get(&script), Some(b"console.log('custom')".to_vec()));
        assert_eq!(get(&AssetKey::from("../index.html")), None);
        assert!(
            hashes().is_empty(),
            "the bundled hashes must not cover a custom build"
        );

        // Served from memory: an edit on disk after approval is not served.
        fs::write(dir.join("assets/app.js"), "console.log('agent')").unwrap();
        assert_eq!(get(&script), Some(b"console.log('custom')".to_vec()));

        state.set(None);
        assert_eq!(get(&index), Some(b"bundled".to_vec()));
        assert_eq!(get(&script), None);
    }

    #[test]
    fn installed_assets_reach_tauris_resolver_and_its_csp() {
        let dir = scratch("resolver");
        build(&dir);
        fs::write(
            dir.join("index.html"),
            "<!doctype html><title>custom</title><script nonce=\"__TAURI_SCRIPT_NONCE__\"></script>",
        )
        .unwrap();
        let mut context = tauri::test::mock_context(Bundled);
        context.config_mut().app.security.csp = Some(tauri::utils::config::Csp::Policy(
            "default-src 'none'; script-src 'self'".into(),
        ));
        let active = install(&mut context);
        let app = tauri::test::mock_builder().build(context).unwrap();
        let resolver = app.asset_resolver();
        let page = |path: &str| resolver.get(path.to_string()).expect("an asset");
        let csp = |path: &str| page(path).csp_header.expect("a CSP header");

        assert_eq!(page("index.html").bytes, b"bundled");
        assert!(csp("index.html").contains("'sha256-bundled'"));

        let state = CustomFrontend::new(active);
        state.set(Some(load_snapshot(&dir).unwrap()));
        let custom = String::from_utf8(page("index.html").bytes).unwrap();
        assert!(custom.contains("<title>custom</title>"), "{custom}");
        assert!(
            !custom.contains("__TAURI_SCRIPT_NONCE__"),
            "Tauri fills the nonce: {custom}"
        );
        let header = csp("index.html");
        assert!(!header.contains("'sha256-bundled'"), "{header}");
        assert!(header.contains("'nonce-"), "{header}");
        assert!(header.contains("default-src 'none'"), "{header}");
        // A client-side route falls back to the custom index, never the bundled one.
        assert!(String::from_utf8(page("settings/profile").bytes)
            .unwrap()
            .contains("<title>custom</title>"));
        assert_eq!(page("assets/app.js").bytes, b"console.log('custom')");

        state.set(None);
        assert_eq!(page("index.html").bytes, b"bundled");
        assert!(resolver
            .get("assets/app.js".to_string())
            .is_some_and(|asset| asset.bytes == b"bundled"));
    }

    #[test]
    fn only_one_native_flow_runs_at_a_time() {
        let state = CustomFrontend::new(ActiveFrontend::default());
        let first = begin(&state).expect("the first flow starts");
        assert!(begin(&state).is_none());
        drop(first);
        assert!(begin(&state).is_some());
    }

    #[test]
    fn approval_message_names_the_folder_fingerprint_and_restore_path() {
        let dir = scratch("message");
        build(&dir);
        let snapshot = load_snapshot(&dir).unwrap();
        let message = approval_message(&snapshot);
        assert!(message.contains(&snapshot.root.display().to_string()));
        assert!(message.contains(snapshot.fingerprint()));
        assert!(message.contains("2 files"));
        assert!(message.contains(RESTORE_MENU_TEXT));
        assert!(launch_message(&snapshot).contains(snapshot.fingerprint()));
    }
}
