#[cfg(any(target_os = "ios", test))]
#[tauri::command]
pub(crate) fn station_attention_badge<R: tauri::Runtime>(
    window: tauri::Window<R>,
    count: u32,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the main window can update the Station badge".into());
    }
    window
        .set_badge_count((count > 0).then_some(i64::from(count)))
        .map_err(|error| error.to_string())
}
