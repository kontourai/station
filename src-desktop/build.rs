// Use the same target lookup and JSON Merge Patch order as tauri-build.
// A Cargo feature alone cannot remove files from an installer.
fn check_client_package() {
    let patch = std::env::var("TAURI_CONFIG").unwrap_or_else(|_| "{}".into());
    let patch: serde_json::Value = serde_json::from_str(&patch).expect("parse TAURI_CONFIG");
    let feature = std::env::var_os("CARGO_FEATURE_REMOTE_CLIENT").is_some();
    let managed = std::env::var_os("CARGO_FEATURE_MANAGED_HOST").is_some();
    assert!(!(feature && managed), "select only one desktop host mode");
    let managed_requested = patch
        .pointer("/build/features")
        .and_then(|v| v.as_array())
        .is_some_and(|features| features.iter().any(|f| f == "managed-host"));
    assert_eq!(
        managed, managed_requested,
        "select the managed host with tauri.managed.conf.json"
    );
    let requested = patch
        .pointer("/build/features")
        .and_then(|v| v.as_array())
        .is_some_and(|features| features.iter().any(|f| f == "remote-client"));
    assert_eq!(
        feature, requested,
        "select the client with tauri.client.conf.json"
    );
    if !feature && !managed {
        return;
    }
    let target = tauri_utils::platform::Target::from_triple(&std::env::var("TARGET").unwrap());
    let (mut config, _) =
        tauri_utils::config::parse::read_from(target, &std::env::current_dir().unwrap())
            .expect("read target configuration");
    json_patch::merge(&mut config, &patch);
    assert_eq!(config["bundle"]["externalBin"], serde_json::json!([]));
    assert_eq!(
        config["build"]["beforeBuildCommand"],
        "npm run build:native-client"
    );
    for key in [
        "/bundle/resources",
        "/bundle/linux/appimage/files",
        "/bundle/windows/nsis/installerHooks",
        "/plugins/updater",
    ] {
        assert!(
            config.pointer(key).is_none(),
            "client build cannot include {key}"
        );
    }
}

/// Tauri passes its merged `--config` files on in TAURI_CONFIG, and its bundler
/// hands every TAURI_* variable to WiX. Windows Installer crashed while checking
/// an MSI with one of 32,766 characters, so stop at half of that.
const LONGEST_WINDOWS_TAURI_VARIABLE: usize = 16_000;

fn check_windows_tauri_variables() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    for (name, value) in std::env::vars_os() {
        let name = name.to_string_lossy().into_owned();
        if !name.to_ascii_uppercase().starts_with("TAURI") {
            continue;
        }
        // Windows counts UTF-16 units. Print the length, never the contents.
        let length = value.to_string_lossy().encode_utf16().count();
        println!("station-tauri-variable-length={name}:{length}");
        assert!(
            length <= LONGEST_WINDOWS_TAURI_VARIABLE,
            "{name} has {length} characters; more than {LONGEST_WINDOWS_TAURI_VARIABLE} can break the Windows MSI check. Shorten the --config files"
        );
    }
}

fn build_host_installer() {
    let script = "scripts/build-desktop-host-installer.mjs";
    println!("cargo:rerun-if-changed=../{script}");
    let dest =
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("host-installer.cjs");
    let status = std::process::Command::new("node")
        .current_dir("..")
        .arg(script)
        .arg(dest)
        .status()
        .expect("run desktop installer builder");
    assert!(status.success(), "build desktop host installer");
}

fn main() {
    check_client_package();
    check_windows_tauri_variables();
    if std::env::var_os("CARGO_FEATURE_MANAGED_HOST").is_some() {
        build_host_installer();
    }
    println!("cargo:rustc-env=STATION_NODE_ENGINE={}", read_node_engine());
    stage_client_build_provenance();
    let mut attributes = tauri_build::Attributes::new();
    if matches!(
        std::env::var("CARGO_CFG_TARGET_OS").as_deref(),
        Ok("windows")
    ) && matches!(std::env::var("CARGO_CFG_TARGET_ENV").as_deref(), Ok("msvc"))
    {
        // The resource-based default manifest does not reach cargo's library
        // test executable. Like Tauri's API example, embed the same Common
        // Controls v6 manifest through the linker for apps AND test harnesses.
        // Otherwise tests import TaskDialogIndirect from v5 and fail to load.
        // https://github.com/tauri-apps/tauri/blob/dev/examples/api/src-tauri/build.rs
        let manifest = std::env::current_dir()
            .unwrap()
            .join("windows-app-manifest.xml");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg=/MANIFESTINPUT:{}", manifest.display());
        attributes = attributes
            .windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest());
    }
    tauri_build::try_build(attributes).expect("build Tauri resources");
    configure_ios_relay_association();
}

fn configure_ios_relay_association() {
    #[cfg(target_os = "macos")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        if std::env::var_os("TAURI_IOS_PROJECT_PATH").is_none() {
            return;
        }
        let deep_link: serde_json::Value = tauri_plugin::plugin_config("deep-link")
            .expect("iOS deep-link configuration is required for pairing and relay delivery");
        let mobile = deep_link
            .get("mobile")
            .and_then(serde_json::Value::as_array)
            .expect("iOS deep-link mobile configuration is required");
        assert_eq!(mobile.len(), 1, "iOS must register one exact app channel");
        let schemes = mobile[0]
            .get("scheme")
            .and_then(serde_json::Value::as_array)
            .expect("iOS pairing scheme is required");
        assert_eq!(
            schemes.len(),
            1,
            "iOS must register one exact pairing scheme"
        );
        let pairing = schemes[0]
            .as_str()
            .expect("iOS pairing scheme must be a string");
        assert!(
            matches!(pairing, "station-stable" | "station-nightly")
                || pairing.starts_with("station-dev-"),
            "unsupported iOS Station pairing scheme"
        );
        tauri_plugin::mobile::update_info_plist(|info| {
            if !info.contains_key("CFBundleURLTypes") {
                info.insert("CFBundleURLTypes".into(), Vec::<plist::Value>::new().into());
            }
            let associations = info
                .get_mut("CFBundleURLTypes")
                .expect("iOS pairing associations must exist")
                .as_array_mut()
                .expect("iOS pairing associations must be an array");
            associations.retain(|value| {
                !value
                    .as_dictionary()
                    .and_then(|item| item.get("CFBundleURLSchemes"))
                    .and_then(|value| value.as_array())
                    .is_some_and(|schemes| {
                        schemes.iter().any(|scheme| {
                            scheme
                                .as_string()
                                .is_some_and(|scheme| scheme.starts_with("station-relay-"))
                        })
                    })
            });
            // Dependency build scripts can be restored from Cargo cache while
            // xcodegen has regenerated Info.plist. Reconstruct the exact
            // configured pairing entry instead of relying on build order.
            if associations.is_empty() {
                let mut entry = plist::Dictionary::new();
                entry.insert("CFBundleURLName".into(), pairing.to_string().into());
                entry.insert(
                    "CFBundleURLSchemes".into(),
                    vec![pairing.to_string().into()].into(),
                );
                associations.push(entry.into());
            }
            let mut relay = associations
                .first()
                .and_then(|value| value.as_dictionary())
                .cloned()
                .expect("iOS pairing association must be a dictionary");
            let schemes = relay
                .get("CFBundleURLSchemes")
                .and_then(|value| value.as_array())
                .expect("iOS pairing scheme is required");
            assert_eq!(
                associations.len(),
                1,
                "iOS must register one exact app channel"
            );
            assert_eq!(
                schemes.len(),
                1,
                "iOS must register one exact pairing scheme"
            );
            let registered_pairing = schemes[0]
                .as_string()
                .expect("iOS pairing scheme must be a string");
            assert_eq!(
                registered_pairing, pairing,
                "iOS pairing association must match the active channel"
            );
            let scheme = pairing.replacen("station-", "station-relay-", 1);
            relay.insert("CFBundleURLName".into(), scheme.clone().into());
            relay.insert("CFBundleURLSchemes".into(), vec![scheme.into()].into());
            associations.push(relay.into());
        })
        .expect("configure iOS-only native relay association");
    }
}

/// Native targets cannot trust a backend (a phone can be unpaired or attached
/// to another Station), so bake only the source-derived client stamp staged by
/// the build scripts. There is intentionally no environment/mtime fallback.
fn stage_client_build_provenance() {
    const MANIFEST: &str = "station-client-build.json";
    println!("cargo:rerun-if-changed={MANIFEST}");
    let Ok(raw) = std::fs::read_to_string(MANIFEST) else {
        return;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return;
    };
    let Some(object) = value.as_object() else {
        return;
    };
    for (source, target, valid) in [
        (
            "sha",
            "STATION_CLIENT_BUILD_SHA",
            valid_sha as fn(&str) -> bool,
        ),
        (
            "branch",
            "STATION_CLIENT_BUILD_BRANCH",
            valid_branch as fn(&str) -> bool,
        ),
        (
            "builtAt",
            "STATION_CLIENT_BUILT_AT",
            valid_utc_timestamp as fn(&str) -> bool,
        ),
    ] {
        if let Some(value) = object.get(source).and_then(serde_json::Value::as_str) {
            if valid(value) {
                println!("cargo:rustc-env={target}={value}");
            }
        }
    }
}

fn valid_sha(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn valid_branch(value: &str) -> bool {
    !value.trim().is_empty()
        && value == value.trim()
        && value.len() <= 256
        && !value.chars().any(char::is_control)
}

fn valid_utc_timestamp(value: &str) -> bool {
    // Canonical timestamps come from Date#toISOString(). This deliberately
    // refuses time-zone-less or malformed values rather than creating a
    // plausible local date from mutable host configuration.
    value.len() == 24
        && value.as_bytes().get(4) == Some(&b'-')
        && value.as_bytes().get(7) == Some(&b'-')
        && value.as_bytes().get(10) == Some(&b'T')
        && value.as_bytes().get(13) == Some(&b':')
        && value.as_bytes().get(16) == Some(&b':')
        && value.as_bytes().get(19) == Some(&b'.')
        && value.ends_with('Z')
        && value.bytes().enumerate().all(|(index, byte)| {
            matches!(index, 4 | 7 | 10 | 13 | 16 | 19 | 23) || byte.is_ascii_digit()
        })
}

fn read_node_engine() -> String {
    let package =
        std::fs::read_to_string("../package.json").expect("read package.json for engines.node");
    let engines = package
        .split_once("\"engines\"")
        .expect("package.json engines")
        .1;
    let node = engines
        .split_once("\"node\"")
        .expect("package.json engines.node")
        .1;
    node.split_once(':')
        .and_then(|(_, value)| value.split('"').nth(1))
        .expect("package.json engines.node string")
        .to_string()
}
