//! The choice a person makes when an update failed and their earlier data was
//! not put back. Station stays closed until then: the service's launcher puts
//! the earlier data back over whatever is in the home, so opening it would
//! lose the work done in it.
//!
//! The registry bridge reads the two copies, words them and applies the
//! choice (packages/shared/src/station-home-update-settle.ts), the same code
//! `station service recover` runs. This module only shows it and asks twice.

use crate::{invoke_registry_bridge, RegistryBridgeFailure};
use serde::Deserialize;
use std::path::PathBuf;
use std::time::Duration;
use tauri::AppHandle;
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

pub(crate) const UNSETTLED: &str =
    "An update did not finish, and the earlier data was not put back.";
const READ_OPERATION: &str = "readUpdateChoices";
const SETTLE_OPERATION: &str = "settleUpdate";

/// Both go through the whole home: reading compares a half-finished restore
/// with the earlier copy, byte by byte.
pub(crate) fn reports_progress(operation: &str) -> bool {
    [READ_OPERATION, SETTLE_OPERATION].contains(&operation)
}

/// Without a sign of progress, as in the launcher (`homeSnapshotTimeoutMs`),
/// and more than stopping and starting its service takes.
pub(crate) const QUIET_LIMIT: Duration = Duration::from_secs(30 * 60);

const RESTORE_EARLIER: &str = "Restore earlier data…";
const USE_CURRENT: &str = "Use current data…";
const QUIT: &str = "Quit";
const GO_BACK: &str = "Go back";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Choice {
    Earlier,
    Current,
}

impl Choice {
    fn button(self) -> &'static str {
        match self {
            Self::Earlier => RESTORE_EARLIER,
            Self::Current => USE_CURRENT,
        }
    }

    fn confirm_button(self) -> &'static str {
        match self {
            Self::Earlier => "Restore earlier data",
            Self::Current => "Use current data",
        }
    }

    fn wire(self) -> &'static str {
        match self {
            Self::Earlier => "earlier",
            Self::Current => "current",
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
struct ChoiceText {
    heading: String,
    details: Vec<String>,
    problem: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
struct ChoiceTexts {
    earlier: ChoiceText,
    current: ChoiceText,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Offer {
    id: String,
    kept_dir: String,
    kept: String,
    title: String,
    summary: String,
    choices: ChoiceTexts,
}

impl Offer {
    fn text(&self, choice: Choice) -> &ChoiceText {
        match choice {
            Choice::Earlier => &self.choices.earlier,
            Choice::Current => &self.choices.current,
        }
    }

    fn available(&self) -> Vec<Choice> {
        [Choice::Earlier, Choice::Current]
            .into_iter()
            .filter(|choice| self.text(*choice).problem.is_none())
            .collect()
    }

    fn message(&self, failure: Option<&str>) -> String {
        let mut parts = Vec::new();
        if let Some(failure) = failure {
            parts.push(failure.to_string());
        }
        parts.push(self.summary.clone());
        for choice in [Choice::Earlier, Choice::Current] {
            let text = self.text(choice);
            parts.push(match &text.problem {
                Some(problem) => format!("{}\nNot available: {problem}.", text.heading),
                None => format!("{}\n{}", text.heading, text.details.join(" ")),
            });
        }
        parts.join("\n\n")
    }

    fn confirmation(&self, choice: Choice) -> String {
        let text = self.text(choice);
        // The title already asks "Restore earlier data?"; say only which.
        let which = text
            .heading
            .split_once(": ")
            .map_or(text.heading.as_str(), |(_, which)| which);
        let mut letters = which.chars();
        let which: String = letters
            .next()
            .into_iter()
            .flat_map(char::to_uppercase)
            .chain(letters)
            .collect();
        format!(
            "{}\n{}\n\n{}\n{}",
            which,
            text.details.join(" "),
            self.kept,
            self.kept_dir
        )
    }
}

/// Quit is last: closing the dialog answers with the last button, on every
/// platform, and that must be the answer that changes nothing.
fn buttons(available: &[Choice]) -> MessageDialogButtons {
    match available {
        [first, second] => MessageDialogButtons::YesNoCancelCustom(
            first.button().into(),
            second.button().into(),
            QUIT.into(),
        ),
        [only] => MessageDialogButtons::OkCancelCustom(only.button().into(), QUIT.into()),
        _ => MessageDialogButtons::OkCustom(QUIT.into()),
    }
}

/// Only the exact label of a choice is that choice; anything else is Quit.
fn chosen(result: &MessageDialogResult, available: &[Choice]) -> Option<Choice> {
    let MessageDialogResult::Custom(label) = result else {
        return None;
    };
    available
        .iter()
        .copied()
        .find(|choice| choice.button() == label)
}

/// The bridge's reply when nothing is left to decide: the choice was made
/// before, and is finished now, or someone else settled the update.
#[derive(Deserialize)]
struct Settled {
    settled: bool,
}

/// `None` when nothing is left to decide.
fn read_offer(
    resource_dir: &PathBuf,
    home: &PathBuf,
) -> Result<Option<Offer>, RegistryBridgeFailure> {
    let output = invoke_registry_bridge(
        resource_dir,
        READ_OPERATION,
        serde_json::json!({ "home": home }),
    )?;
    parse_offer(&output)
}

fn parse_offer(output: &[u8]) -> Result<Option<Offer>, RegistryBridgeFailure> {
    if serde_json::from_slice::<Settled>(output).is_ok_and(|reply| reply.settled) {
        return Ok(None);
    }
    serde_json::from_slice(output)
        .map(Some)
        .map_err(|_| RegistryBridgeFailure::Protocol)
}

/// Shows the choice. Never blocks the main thread: setup runs on it, and the
/// dialog needs it.
pub(crate) fn offer(app: &AppHandle, resource_dir: PathBuf, home: PathBuf) {
    log::warn!("{UNSETTLED}");
    ask(app.clone(), resource_dir, home, None);
}

fn ask(app: AppHandle, resource_dir: PathBuf, home: PathBuf, failure: Option<&'static str>) {
    tauri::async_runtime::spawn_blocking(move || {
        let offer = match read_offer(&resource_dir, &home) {
            Ok(Some(offer)) => offer,
            Ok(None) => app.restart(),
            Err(error) => {
                log::error!("could not read the unfinished update: {error:?}");
                let handle = app.clone();
                app.dialog()
                    .message(
                        "Station couldn't read the unfinished update. Nothing was changed. Open Station again.",
                    )
                    .title("Your data hasn't been restored")
                    .kind(MessageDialogKind::Warning)
                    .buttons(MessageDialogButtons::OkCustom(QUIT.into()))
                    .show(move |_| handle.exit(1));
                return;
            }
        };
        let available = offer.available();
        app.clone()
            .dialog()
            .message(offer.message(failure))
            .title(offer.title.clone())
            .kind(MessageDialogKind::Warning)
            .buttons(buttons(&available))
            .show_with_result(move |result| match chosen(&result, &available) {
                Some(choice) => confirm(app, resource_dir, home, offer, choice),
                None => app.exit(1),
            });
    });
}

fn confirm(app: AppHandle, resource_dir: PathBuf, home: PathBuf, offer: Offer, choice: Choice) {
    app.clone()
        .dialog()
        .message(offer.confirmation(choice))
        .title(format!("{}?", choice.confirm_button()))
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            choice.confirm_button().into(),
            GO_BACK.into(),
        ))
        .show(move |confirmed| {
            if confirmed {
                settle(app, resource_dir, home, offer, choice);
            } else {
                ask(app, resource_dir, home, None);
            }
        });
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettledChoice {
    kept_copy: Option<String>,
}

/// Where the other copy is, when that is not where the dialog said.
fn kept_elsewhere(output: &[u8], kept_dir: &str) -> Option<String> {
    serde_json::from_slice::<SettledChoice>(output)
        .ok()?
        .kept_copy
        .filter(|path| !std::path::Path::new(path).starts_with(kept_dir))
}

fn settle(app: AppHandle, resource_dir: PathBuf, home: PathBuf, offer: Offer, choice: Choice) {
    let Offer { id, kept_dir, .. } = offer;
    tauri::async_runtime::spawn_blocking(move || {
        let settled = invoke_registry_bridge(
            &resource_dir,
            SETTLE_OPERATION,
            serde_json::json!({ "home": home, "id": id, "choice": choice.wire() }),
        );
        match settled {
            // A fresh start finds the home settled, and its service if it runs.
            Ok(output) => match kept_elsewhere(&output, &kept_dir) {
                None => app.restart(),
                Some(path) => app
                    .clone()
                    .dialog()
                    .message(format!(
                        "Station uses your current data. The copy from before the update couldn't be kept with it. It is in:\n{path}"
                    ))
                    .title("One copy is kept somewhere else")
                    .kind(MessageDialogKind::Warning)
                    .buttons(MessageDialogButtons::OkCustom("Open Station".into()))
                    .show(move |_| app.restart()),
            },
            Err(error) => {
                log::error!("the {} data could not be used: {error:?}", choice.wire());
                ask(
                    app,
                    resource_dir,
                    home,
                    Some("That didn't work. Your data wasn't changed."),
                );
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn offer(earlier_problem: Option<&str>, current_problem: Option<&str>) -> Offer {
        serde_json::from_value(serde_json::json!({
            "ok": true,
            "id": "0f8fad5b-d9cb-469f-a165-70867728950e",
            "keptDir": "/home/instances/stable/service/kept-data/0f8fad5b",
            "kept": "The other copy is kept in:",
            "title": "Your data hasn't been restored",
            "summary": "The update to Station 1.1.0 didn't finish.",
            "choices": {
                "earlier": { "heading": "Restore earlier data: from Dec 22", "details": ["A copy is kept."], "problem": earlier_problem },
                "current": { "heading": "Use current data: last changed Dec 23", "details": ["Some data is missing.", "The earlier copy is kept."], "problem": current_problem },
            }
        }))
        .expect("the bridge's reply")
    }

    #[test]
    fn closing_the_dialog_or_an_unknown_answer_changes_nothing() {
        let available = offer(None, None).available();
        for result in [
            MessageDialogResult::Cancel,
            MessageDialogResult::Yes,
            MessageDialogResult::Ok,
            MessageDialogResult::Custom(QUIT.into()),
        ] {
            assert_eq!(chosen(&result, &available), None);
        }
        // The plugin answers a closed dialog with the last button's label.
        assert!(matches!(
            buttons(&available),
            MessageDialogButtons::YesNoCancelCustom(first, second, last)
                if first == RESTORE_EARLIER && second == USE_CURRENT && last == QUIT
        ));
    }

    #[test]
    fn a_choice_that_cannot_work_is_explained_and_not_offered() {
        let offer = offer(None, Some("this version of Station cannot read it"));
        let available = offer.available();
        assert_eq!(available, vec![Choice::Earlier]);
        assert_eq!(
            chosen(&MessageDialogResult::Custom(USE_CURRENT.into()), &available),
            None
        );
        assert!(offer
            .message(None)
            .contains("Not available: this version of Station cannot read it."));
        // With nothing to offer there is only Quit.
        assert!(matches!(
            buttons(&[]),
            MessageDialogButtons::OkCustom(only) if only == QUIT
        ));
    }

    #[test]
    fn nothing_left_to_decide_is_not_a_failure() {
        assert!(matches!(
            parse_offer(br#"{"ok":true,"settled":true}"#),
            Ok(None)
        ));
        assert!(parse_offer(br#"{"ok":true}"#).is_err());
    }

    #[test]
    fn a_copy_that_is_not_where_the_dialog_said_is_shown() {
        let kept = "/home/service/kept-data/id";
        for (reply, expected) in [
            (
                r#"{"ok":true,"keptCopy":"/home/service/kept-data/id/earlier"}"#,
                None,
            ),
            (r#"{"ok":true,"keptCopy":null}"#, None),
            (
                r#"{"ok":true,"keptCopy":"/install/runtime/kept-update-backups/id"}"#,
                Some("/install/runtime/kept-update-backups/id"),
            ),
        ] {
            assert_eq!(kept_elsewhere(reply.as_bytes(), kept).as_deref(), expected);
        }
    }

    /// 11 seconds: past the ordinary limit of the bridge.
    #[cfg(unix)]
    #[test]
    fn reading_the_choices_may_take_as_long_as_it_progresses() {
        let slow = || {
            let mut command = std::process::Command::new("/bin/sh");
            command
                .args([
                    "-c",
                    r#"cat >/dev/null; sleep 11; printf '{"ok":true,"settled":true}'"#,
                ])
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::null());
            command
        };
        let run = |operation| {
            crate::execute_registry_bridge_command(slow(), operation, serde_json::json!({}))
        };
        assert!(run(READ_OPERATION).is_ok());
        assert!(matches!(run("read"), Err(RegistryBridgeFailure::Timeout)));
    }

    #[test]
    fn the_confirmation_says_what_is_missing_and_where_the_other_copy_goes() {
        let text = offer(None, None).confirmation(Choice::Current);
        assert!(text.starts_with("Last changed Dec 23\n"));
        assert!(text.contains("Some data is missing."));
        assert!(text.contains("/home/instances/stable/service/kept-data/0f8fad5b"));
    }
}
