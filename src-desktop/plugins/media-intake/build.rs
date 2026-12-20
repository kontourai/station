/// `register_listener`/`remove_listener` back `addPluginListener`, which the
/// web layer uses for the Android `sharedImages` nudge. `set_cite_available`
/// tells the native text-selection menu whether to offer **Cite**, and its label.
const COMMANDS: &[&str] = &[
    "read_clipboard_images",
    "take_shared_images",
    "set_cite_available",
    "register_listener",
    "remove_listener",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .ios_path("ios")
        .build();
}
