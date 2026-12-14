//! No guest commands or permissions. Only the validated Rust command can
//! select a profile and present a site.
use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    Manager, Runtime,
};

tauri::ios_plugin_binding!(init_plugin_station_project_browser);

struct Browser<R: Runtime>(PluginHandle<R>);

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("station-project-browser")
        .setup(|app, api| {
            app.manage(Browser(
                api.register_ios_plugin(init_plugin_station_project_browser)?,
            ));
            Ok(())
        })
        .build()
}

pub async fn manage_site<R: Runtime>(
    app: &tauri::AppHandle<R>,
    action: &str,
    site: &str,
    profile: &str,
) -> Result<(), String> {
    app.state::<Browser<R>>()
        .0
        .run_mobile_plugin_async::<()>(
            "manageSite",
            std::collections::BTreeMap::from([
                ("action", action),
                ("site", site),
                ("profile", profile),
            ]),
        )
        .await
        .map_err(|e| e.to_string())
}
