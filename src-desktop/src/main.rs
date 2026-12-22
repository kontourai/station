// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // The background Station's launcher and the OS registration call run
    // before any app state exists, and never start the app (#6021).
    #[cfg(target_os = "macos")]
    if let Some(code) = station_ai_lib::run_service_entry_point() {
        std::process::exit(code);
    }
    station_ai_lib::run();
}
