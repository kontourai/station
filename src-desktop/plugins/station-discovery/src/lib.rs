//! System DNS-SD browsing only. Results are untrusted address hints; Station's
//! existing handshake, encryption decision and access exchange own admission.
use tauri::{
    plugin::{Builder, TauriPlugin},
    Runtime,
};

// Windows and macOS desktop share one bounded mdns-sd browser.
#[cfg(any(target_os = "windows", target_os = "macos"))]
mod desktop;

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_station_discovery);

pub fn init<R: Runtime>(
    #[cfg(any(target_os = "windows", target_os = "macos"))] admission: fn(
        &tauri::AppHandle<R>,
    ) -> bool,
) -> TauriPlugin<R> {
    let builder = Builder::new("station-discovery");
    #[cfg(any(target_os = "windows", target_os = "macos"))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        desktop::prepare,
        desktop::discover,
        desktop::cancel
    ]);
    builder
        .setup(move |_app, _api| {
            #[cfg(any(target_os = "windows", target_os = "macos"))]
            {
                use tauri::Manager;
                _app.manage(desktop::DiscoveryState::default());
                let app = _app.clone();
                _app.manage(desktop::DiscoveryAdmission(std::sync::Arc::new(
                    move || admission(&app),
                )));
            }
            #[cfg(target_os = "android")]
            _api.register_android_plugin(
                "io.kontourai.station.discovery",
                "StationDiscoveryPlugin",
            )?;
            #[cfg(target_os = "ios")]
            _api.register_ios_plugin(init_plugin_station_discovery)?;
            Ok(())
        })
        .build()
}
