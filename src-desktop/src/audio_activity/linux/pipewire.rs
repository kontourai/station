//! A running input stream alone could be recording system output. Require an
//! active link from a running device source, excluding monitor and loopback nodes.
use super::{
    euid, family, index, run, trusted_binary, Activity, Family, LIMIT, TIMEOUT, UNAVAILABLE,
};
use serde_json::Value;
use std::{
    collections::HashSet,
    os::unix::fs::{FileTypeExt, MetadataExt},
    path::{Path, PathBuf},
    process::Command,
    time::Instant,
};

const DUMP: &str = "/usr/bin/pw-dump";

pub(super) fn available() -> bool {
    let Some(runtime) = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from) else {
        return false;
    };
    let uid = euid();
    runtime.is_absolute()
        && trusted_binary(Path::new(DUMP))
        && runtime
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir() && m.uid() == uid && m.mode() & 0o022 == 0)
        && runtime
            .join("pipewire-0")
            .symlink_metadata()
            .is_ok_and(|m| m.file_type().is_socket() && m.uid() == uid)
}

pub(super) fn sample() -> Result<Activity, &'static str> {
    let mut command = Command::new(DUMP);
    command.args(["--no-colors", "--remote", "pipewire-0"]);
    let bytes = run(command, Instant::now() + TIMEOUT, LIMIT).ok_or(UNAVAILABLE)?;
    let graph: Vec<Value> = serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)?;
    classify(&graph).ok_or(UNAVAILABLE)
}

fn classify(graph: &[Value]) -> Option<Activity> {
    if !graph.iter().any(|o| o["type"] == "PipeWire:Interface:Core") {
        return None;
    }
    let nodes = graph
        .iter()
        .filter(|o| o["type"] == "PipeWire:Interface:Node" && o["info"]["state"] == "running");
    let sources: HashSet<_> = nodes
        .clone()
        .filter_map(|node| {
            let props = &node["info"]["props"];
            if props["media.class"] != "Audio/Source" || props["device.api"].as_str()?.is_empty() {
                return None;
            }
            index(node.get("id"))
        })
        .collect();
    let connected: HashSet<_> = graph
        .iter()
        .filter(|o| o["type"] == "PipeWire:Interface:Link")
        .filter_map(|link| {
            let info = &link["info"];
            if info["state"] != "active" || !sources.contains(&index(info.get("output-node-id"))?) {
                return None;
            }
            index(info.get("input-node-id"))
        })
        .collect();
    let mut result = Activity::default();
    for node in nodes {
        let props = &node["info"]["props"];
        if props["media.class"] != "Stream/Input/Audio"
            || !index(node.get("id")).is_some_and(|id| connected.contains(&id))
            || ["stream.monitor", "node.loopback", "stream.capture.sink"]
                .iter()
                .any(|&key| props[key] == true || props[key] == "true")
        {
            continue;
        }
        match props["application.process.binary"]
            .as_str()
            .and_then(family)
        {
            Some(Family::Browser) => result.browser = true,
            Some(Family::Communication) => result.communication = true,
            None => {}
        }
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn requires_a_live_microphone_link_to_the_matching_stream() {
        let graph = vec![
            json!({"type":"PipeWire:Interface:Core"}),
            json!({"id":42,"type":"PipeWire:Interface:Node","info":{"state":"running","props":{"device.api":"alsa","media.class":"Audio/Source"}}}),
            json!({"id":54,"type":"PipeWire:Interface:Node","info":{"state":"running","props":{"media.class":"Stream/Input/Audio","application.process.binary":"firefox"}}}),
            json!({"type":"PipeWire:Interface:Link","info":{"state":"active","output-node-id":42,"input-node-id":54}}),
        ];
        assert_eq!(
            classify(&graph),
            Some(Activity {
                browser: true,
                communication: false
            })
        );
        assert_eq!(classify(&[]), None);
        for (i, path, value) in [
            (1, "/info/props/media.class", json!("Audio/Sink")),
            (2, "/info/state", json!("idle")),
            (3, "/info/input-node-id", json!(55)),
            (3, "/info/state", json!("paused")),
        ] {
            let mut changed = graph.clone();
            *changed[i].pointer_mut(path).unwrap() = value;
            assert_eq!(classify(&changed), Some(Activity::default()));
        }
    }
}
