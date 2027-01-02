// Metadata includes injected handles in declaration order. Only the remaining
// keys travel over IPC. The adapter reads this same contract at its call sites.
use super::*;
use tauri::command_metadata;

#[test]
fn frontend_commands_match_tauri_dispatch() {
    let wire: serde_json::Value = serde_json::from_str(include_str!(
        "../../src-ui/src/platform/native/nativeCommandContract.json"
    ))
    .unwrap();
    for (id, command, handle) in [
        (
            "capabilities",
            command_metadata!(native_capability_report),
            "app",
        ),
        #[cfg(any(target_os = "macos", target_os = "linux", windows))]
        (
            "audioActivity",
            command_metadata!(audio_activity::station_audio_activity),
            "webview",
        ),
        #[cfg(not(mobile))]
        (
            "checkoutOpen",
            command_metadata!(checkout_open::station_checkout_open),
            "webview",
        ),
        #[cfg(not(mobile))]
        (
            "conversationMcp",
            command_metadata!(conversation_mcp::station_conversation_mcp),
            "webview",
        ),
        ("externalLink", command_metadata!(open_external_link), "app"),
        #[cfg(not(target_os = "android"))]
        (
            "projectBrowser",
            command_metadata!(project_browser::station_project_browser),
            "webview",
        ),
        (
            "badge",
            command_metadata!(native_previews::station_attention_badge),
            "window",
        ),
        #[cfg(not(mobile))]
        (
            "tray",
            command_metadata!(tray::station_linux_tray_actions),
            "webview",
        ),
    ] {
        let (injected, payload) = command.arguments.split_first().unwrap();
        assert_eq!(*injected, handle, "{id}");
        assert_eq!(wire[id]["name"], command.name, "{id}");
        assert_eq!(wire[id]["keys"], serde_json::json!(payload), "{id}");
    }
}
