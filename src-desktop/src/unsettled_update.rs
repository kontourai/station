//! Whether the Station service of a home is waiting for a failed update to be
//! settled. The rule is `readStationHomeUpdateHold` in
//! packages/shared/src/station-home-update-hold.ts; this reads the same files,
//! because the app that only connects to other Stations carries no Node.js to
//! ask it. It decides nothing but which message to show: opening the home is
//! refused by the shared rule.

use serde_json::Value;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct UnsettledUpdate {
    pub(crate) instance: String,
    /// The launcher has not given up: it may be updating right now.
    pub(crate) pending: bool,
    /// The installed version's own command, when it has `service recover`. Its
    /// name on the PATH differs by channel and may be another install's.
    pub(crate) recover_program: Option<PathBuf>,
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn same_directory(left: &Path, right: &Path) -> bool {
    let real = |path: &Path| path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    real(left) == real(right)
}

fn is_update_id(name: &str) -> bool {
    name.len() == 36
        && name
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte) || byte == b'-')
}

/// Every version ships the launcher it installs, and the first launcher that
/// names the command came with it.
fn installed_version_can_recover(install_root: &Path) -> bool {
    std::fs::read_to_string(install_root.join("current/bin/station-launcher.mjs"))
        .is_ok_and(|launcher| launcher.contains("station service recover"))
}

fn unsettled_service(home: &Path, manifest: &Path) -> Option<UnsettledUpdate> {
    let value = read_json(manifest)?;
    let text = |key: &str| value.get(key).and_then(Value::as_str);
    let platform = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    };
    if text("platform") != Some(platform)
        || text("baseDir").is_some_and(|base| !same_directory(Path::new(base), home))
    {
        return None;
    }
    let install_root = PathBuf::from(text("installRoot").filter(|root| !root.is_empty())?);
    let runtime = install_root.join("runtime");
    // Without an earlier copy there is nothing a restart could put back.
    let backups: Vec<String> = std::fs::read_dir(runtime.join("update-backups"))
        .ok()?
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter(|name| is_update_id(name))
        .collect();
    if backups.is_empty() {
        return None;
    }
    let state = read_json(&runtime.join("service-state.json"));
    let update = state.as_ref().and_then(|state| state.get("update"));
    let pending = match update {
        Some(update) => {
            let id = update.get("id").and_then(Value::as_str)?;
            if !backups.iter().any(|backup| backup == id) {
                return None;
            }
            match update.get("status").and_then(Value::as_str)? {
                "pending" => true,
                "needs-operator" => false,
                _ => return None,
            }
        }
        // A record that names no update; an unreadable one holds.
        None if state.is_some() => return None,
        None => false,
    };
    Some(UnsettledUpdate {
        instance: text("instanceId")
            .map(str::to_owned)
            .or_else(|| Some(manifest.file_stem()?.to_str()?.to_owned()))?,
        pending,
        recover_program: installed_version_can_recover(&install_root).then(|| {
            install_root.join(if cfg!(windows) {
                "current/bin/station.cmd"
            } else {
                "current/bin/station"
            })
        }),
    })
}

pub(crate) fn unsettled_update(home: &Path) -> Option<UnsettledUpdate> {
    let mut manifests: Vec<PathBuf> = std::fs::read_dir(home.join("service"))
        .ok()?
        .filter_map(|entry| Some(entry.ok()?.path()))
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "json")
        })
        .collect();
    manifests.sort();
    manifests
        .iter()
        .find_map(|manifest| unsettled_service(home, manifest))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    const ID: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

    pub(crate) struct Fixture {
        _root: tempfile::TempDir,
        pub(crate) home: PathBuf,
        pub(crate) install_root: PathBuf,
    }

    pub(crate) fn fixture(update: Value) -> Fixture {
        let root = tempfile::tempdir().expect("fixture root");
        let home = root.path().join("instances/stable");
        let install_root = root.path().join("installs/stable");
        std::fs::create_dir_all(home.join("service")).unwrap();
        std::fs::create_dir_all(install_root.join("runtime/update-backups").join(ID)).unwrap();
        std::fs::create_dir_all(install_root.join("current/bin")).unwrap();
        let platform = match std::env::consts::OS {
            "macos" => "darwin",
            "windows" => "win32",
            other => other,
        };
        std::fs::write(
            home.join("service/stable.json"),
            serde_json::json!({
                "platform": platform, "instanceId": "stable", "kind": "archive",
                "baseDir": home, "installRoot": install_root,
            })
            .to_string(),
        )
        .unwrap();
        std::fs::write(
            install_root.join("runtime/service-state.json"),
            serde_json::json!({ "protocol": 1, "activeVersion": "1.0.0", "update": update })
                .to_string(),
        )
        .unwrap();
        Fixture {
            _root: root,
            home,
            install_root,
        }
    }

    pub(crate) fn update(status: &str) -> Value {
        serde_json::json!({ "id": ID, "status": status, "fromVersion": "1.0.0", "targetVersion": "1.1.0", "attempts": 1 })
    }

    #[test]
    fn finds_an_update_that_needs_a_decision_and_whether_its_command_exists() {
        let held = fixture(update("needs-operator"));
        assert_eq!(
            unsettled_update(&held.home),
            Some(UnsettledUpdate {
                instance: "stable".into(),
                pending: false,
                recover_program: None,
            })
        );
        std::fs::write(
            held.install_root.join("current/bin/station-launcher.mjs"),
            "run station service recover",
        )
        .unwrap();
        assert!(unsettled_update(&held.home)
            .unwrap()
            .recover_program
            .is_some_and(|program| program.starts_with(held.install_root.join("current/bin"))));
        assert!(
            unsettled_update(&fixture(update("pending")).home)
                .unwrap()
                .pending
        );
    }

    #[test]
    fn settled_stale_and_foreign_records_are_not_unsettled() {
        for status in ["committed", "rolled-back", "failed"] {
            assert_eq!(unsettled_update(&fixture(update(status)).home), None);
        }
        let no_backup = fixture(update("needs-operator"));
        std::fs::remove_dir(
            no_backup
                .install_root
                .join("runtime/update-backups")
                .join(ID),
        )
        .unwrap();
        assert_eq!(unsettled_update(&no_backup.home), None);

        let original = fixture(update("needs-operator"));
        let copy = original.home.with_file_name("copy");
        std::fs::create_dir_all(copy.join("service")).unwrap();
        std::fs::copy(
            original.home.join("service/stable.json"),
            copy.join("service/stable.json"),
        )
        .unwrap();
        assert_eq!(unsettled_update(&copy), None);
    }

    #[test]
    fn a_damaged_record_is_unsettled_while_an_earlier_copy_is_there() {
        let damaged = fixture(update("committed"));
        std::fs::write(
            damaged.install_root.join("runtime/service-state.json"),
            "{\"protocol\":1,\"acti",
        )
        .unwrap();
        assert!(unsettled_update(&damaged.home).is_some());
    }
}
