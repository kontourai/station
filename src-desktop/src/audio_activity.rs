//! Device-only, session-scoped activity preview. All root-window bundles share
//! one trust domain, so the native consent prompt grants the Station window
//! access, never a renderer-asserted plugin identity.
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as platform;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as platform;
#[cfg(windows)]
mod windows;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use uuid::Uuid;
#[cfg(windows)]
use windows as platform;

#[derive(Default, Debug, Serialize, PartialEq)]
pub(crate) struct Activity {
    browser: bool,
    communication: bool,
}
#[cfg(target_os = "macos")]
impl Activity {
    fn observe(&mut self, id: &str) {
        // Match exact bundle families, including Chromium's audio helpers.
        let base = id.strip_suffix(".helper").unwrap_or(id);
        match base {
            "com.google.chrome"
            | "com.google.chrome.beta"
            | "org.chromium.chromium"
            | "com.apple.safari"
            | "org.mozilla.firefox"
            | "com.microsoft.edgemac"
            | "com.brave.browser"
            | "company.thebrowser.browser" => self.browser = true,
            "us.zoom.xos"
            | "com.microsoft.teams2"
            | "com.microsoft.teams"
            | "com.tinyspeck.slackmacgap"
            | "com.apple.facetime"
            | "com.apple.avconferenced"
            | "com.cisco.webexmeetingsapp"
            | "com.cisco.webex2"
            | "com.hnc.discord" => self.communication = true,
            _ => {}
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Request {
    Start,
    Sample { token: String },
    Stop { token: String },
}
#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Reply {
    Grant(String),
    Sample(Activity),
    Closed,
}

#[derive(Default)]
struct Sessions(HashMap<String, Instant>);
impl Sessions {
    fn check(&mut self, token: &str, now: Instant) -> Result<(), &'static str> {
        self.0
            .retain(|_, last| now.duration_since(*last) < Duration::from_secs(90));
        let last = self.0.get_mut(token).ok_or("Activity access expired")?;
        *last = now;
        Ok(())
    }
}
static SESSIONS: LazyLock<Mutex<Sessions>> = LazyLock::new(Default::default);
pub(super) fn available() -> bool {
    platform::available()
}

#[tauri::command]
pub(crate) async fn station_audio_activity(
    webview: tauri::Webview,
    request: Request,
) -> Result<Reply, &'static str> {
    if webview.label() != "main" {
        return Err("Main window required");
    }
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let sessions = || SESSIONS.lock().map_err(|_| "Activity unavailable");
        match request {
            Request::Start => {
                if !available() {
                    return Err("Activity unavailable");
                }
                let accepted = app.dialog()
                    .message(concat!(
                        "Allow Station and its loaded apps to see when a browser or calling app uses your microphone? ",
                        "This preview shares two activity indicators for this session. Recording requires separate permission."
                    ))
                    .title("Microphone activity preview")
                    .buttons(MessageDialogButtons::OkCancelCustom(
                        "Allow for this session".into(),
                        "Cancel".into(),
                    ))
                    .blocking_show();
                if !accepted {
                    return Ok(Reply::Closed);
                }
                let token = Uuid::new_v4().to_string();
                let mut grants = sessions()?;
                grants.0.insert(token.clone(), Instant::now());
                grants.check(&token, Instant::now())?;
                Ok(Reply::Grant(token))
            }
            Request::Sample { token } => {
                sessions()?.check(&token, Instant::now())?;
                Ok(Reply::Sample(platform::sample()?))
            }
            Request::Stop { token } => {
                sessions()?.0.remove(&token);
                Ok(Reply::Closed)
            }
        }
    }).await.map_err(|_| "Activity unavailable")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(target_os = "macos")]
    #[test]
    fn activity_is_bounded_and_ignores_station_and_lookalikes() {
        let mut snapshot = Activity::default();
        for name in [
            "io.kontourai.station",
            "com.google.chrome.fake",
            "rogue.us.zoom.xos",
        ] {
            snapshot.observe(name);
        }
        assert_eq!(snapshot, Activity::default());
        snapshot.observe("com.google.chrome.helper");
        snapshot.observe("us.zoom.xos");
        assert_eq!(
            serde_json::to_value(snapshot).unwrap(),
            serde_json::json!({"browser":true,"communication":true})
        );
    }
    #[test]
    fn session_requires_consent_and_expires_after_a_missed_heartbeat() {
        let mut sessions = Sessions::default();
        let now = Instant::now();
        assert!(sessions.check("forged", now).is_err());
        sessions.0.insert("approved".into(), now);
        assert!(sessions
            .check("approved", now + Duration::from_secs(10))
            .is_ok());
        assert!(sessions
            .check("approved", now + Duration::from_secs(100))
            .is_err());
        assert!(
            serde_json::from_str::<Request>(r#"{"action":"sample","token":"yes","pid":1}"#)
                .is_err()
        );
    }
}
