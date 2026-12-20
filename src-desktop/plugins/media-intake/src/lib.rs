//! Images arriving from outside the WebView: the system clipboard (Android
//! and iOS) and, on Android, the `ACTION_SEND`/`ACTION_SEND_MULTIPLE` image
//! share target. Both hand the web layer the same untrusted payload,
//! `{ files: [{ name, mimeType, dataUrl }] }`, bounded by the chat-attachment
//! contract and validated again in `src-ui/src/platform/native/share-image.ts`.
//!
//! There are no Rust command handlers. On mobile, Tauri forwards an unhandled
//! `plugin:station-media-intake|<command>` invoke to the native plugin after
//! the ACL check, so the permissions generated from `build.rs` still gate
//! every call. On desktop the plugin is not registered.
//!
//! The plugin also owns the native text-selection **Cite** item (Android's
//! floating selection toolbar, iOS's edit menu). The page reports whether the
//! current selection is citable, and the item's localized label, with
//! `set_cite_available` (`{ available, label }`); a tap dispatches
//! `station:native-cite` on the app-origin page's `window`. The init script below is
//! the page's synchronous signal that this shell carries that hook
//! (`src-ui/src/platform/native/cite-menu.ts`).
use tauri::{
    plugin::{Builder, TauriPlugin},
    Runtime,
};

/// Read-only marker; it selects UI, it authorizes nothing. The command it
/// leads to is still gated by this plugin's ACL, which admits only the
/// bundled app origin.
const CITE_MENU_MARKER: &str = "Object.defineProperty(window, '__STATION_NATIVE_CITE_MENU__', { value: 1, enumerable: false, configurable: false, writable: false });";

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_station_media_intake);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("station-media-intake")
        .js_init_script(CITE_MENU_MARKER)
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            _api.register_android_plugin("io.kontourai.station.mediaintake", "MediaIntakePlugin")?;
            #[cfg(target_os = "ios")]
            _api.register_ios_plugin(init_plugin_station_media_intake)?;
            Ok(())
        })
        .build()
}
