//! The desktop owns the signed offer, the child owns turn admission.
//! Only a matching drain acknowledgement and successful child exit permit
//! a trial. Never send a signal to make an idle restart happen.
use super::{
    managed_host::InstalledHost, AppHandle, DesktopServerState, ServerSupervisor, SupervisorMessage,
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
    sync::{atomic::Ordering, Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager};

type Result<T> = std::result::Result<T, &'static str>;
const ERROR: &str = "Station could not verify the local update.";
const BUSY: &str = "Station is already updating.";
const POLICY: &str = "This computer’s policy prevents public Station updates.";
const PROTOCOL: &str = "This server could not confirm a safe restart. Update it manually.";
const SETTINGS: &str = "Station could not save your update preference.";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Policy {
    #[default]
    Disabled,
    Idle,
    Ask,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct View {
    sequence: u64,
    policy: Policy,
    state: &'static str,
    current: Option<String>,
    version: Option<String>,
    turns: Option<u64>,
    error: Option<&'static str>,
    supported: bool,
    can_review: bool,
}

#[derive(Deserialize, Debug)]
pub(super) struct Frame {
    event: String,
    boot: String,
    id: u64,
    state: String,
    #[serde(default)]
    review: bool,
    turns: Option<u64>,
}

#[derive(Deserialize, Debug)]
pub(super) struct Report {
    state: String,
    current: String,
    version: Option<String>,
    offer: Option<String>,
    reason: Option<String>,
}

pub(super) enum Event {
    Reply(u64, Frame),
    Prepared(u64, Result<Report>),
    Command(u64, Action),
}

pub(super) enum Action {
    Check,
    Apply,
    Review,
    Confirm,
    Cancel,
    Policy(Policy),
}

#[derive(Default)]
struct Model {
    view: View,
    generation: u64,
    nonce: u64,
    preparing: bool,
    offer: Option<String>,
    waiting: Option<u64>,
    drain_sent: bool,
    acknowledged: bool,
}

pub(super) struct Updates {
    online: bool,
    model: Mutex<Model>,
}

fn read_private(root: &Path, name: &str) -> Result<Option<Vec<u8>>> {
    let limit = if name == "receipt.json" {
        64 * 1024
    } else {
        4096
    };
    let path = root.join(name);
    match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Ok(meta) if meta.is_file() && meta.len() <= limit => {}
        _ => return Err(ERROR),
    }
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|f| f.take(limit + 1).read_to_end(&mut bytes))
        .map_err(|_| ERROR)?;
    if bytes.len() as u64 > limit {
        return Err(ERROR);
    }
    Ok(Some(bytes))
}

fn persist(root: &Path, name: &str, bytes: &[u8]) -> Result<()> {
    let temp = root.join(format!(".preference-{}", uuid::Uuid::new_v4()));
    let mut file = File::create_new(&temp).map_err(|_| SETTINGS)?;
    let written = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    if written
        .and_then(|_| fs::rename(&temp, root.join(name)))
        .is_err()
    {
        let _ = fs::remove_file(temp);
        return Err(SETTINGS);
    }
    Ok(())
}

// Display only. The launcher has already verified the active receipt.
// Actions always recheck the signatures and exact offer through the installer.
fn installed_version(root: &Path) -> Option<String> {
    let bytes = read_private(&root.join("active"), "receipt.json").ok()??;
    let receipt: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    let version = receipt.pointer("/host/payload/version")?.as_str()?;
    (!version.is_empty()
        && version.len() <= 96
        && version
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'+')))
    .then(|| version.to_owned())
}

fn previous(root: &Path) -> Result<Option<Report>> {
    read_private(root, "last-update.json")?
        .map(|bytes| {
            let report: Report = serde_json::from_slice(&bytes).map_err(|_| ERROR)?;
            if !matches!(report.state.as_str(), "rolled-back" | "committed")
                || report.offer.is_none()
            {
                return Err(ERROR);
            }
            Ok(report)
        })
        .transpose()
}

fn prepare(host: &InstalledHost, candidate: Option<Report>) -> Result<Report> {
    let last = previous(&host.root)?;
    let mut report: Report = if let Some(checked) = candidate {
        let offer = checked.offer.as_deref().ok_or(ERROR)?;
        let staged: Report =
            serde_json::from_slice(&host.invoke(false, &["stage".as_ref(), offer.as_ref()])?)
                .map_err(|_| ERROR)?;
        if staged.state != "staged"
            || staged.offer != checked.offer
            || staged.version != checked.version
            || staged.current != checked.current
        {
            return Err(ERROR);
        }
        staged
    } else {
        serde_json::from_slice(&host.invoke(false, &["check".as_ref()])?).map_err(|_| ERROR)?
    };
    if matches!(report.state.as_str(), "available" | "staged") {
        let offer = report.offer.as_deref().ok_or(ERROR)?;
        if last
            .as_ref()
            .is_some_and(|r| r.state == "rolled-back" && r.offer == report.offer)
        {
            report.state = "rolled-back".into();
        } else if report.state == "staged"
            && read_private(&host.root, "attempted-offer")?.as_deref() == Some(offer.as_bytes())
        {
            report.state = "retry".into();
        }
    }
    Ok(report)
}

impl Model {
    fn reset_pipe(&mut self, generation: u64) {
        self.generation = generation;
        self.view.supported = false;
        self.view.can_review = false;
        self.view.turns = None;
        self.waiting = None;
        self.drain_sent = false;
        self.acknowledged = false;
        self.offer = None;
        if matches!(
            self.view.state,
            "ready"
                | "waiting"
                | "review-requested"
                | "reviewing"
                | "checking"
                | "downloading"
                | "retry"
        ) {
            self.view.state = "idle";
        }
    }

    // Keep one installer job at a time, even across a respawn. A late
    // result only releases its slot. The replacement rechecks the disk.
    fn finish_job(&mut self, generation: u64) -> bool {
        self.preparing = false;
        self.generation == generation && self.view.supported && self.view.policy != Policy::Disabled
    }

    fn check_failed(&mut self, root: &Path) {
        self.view.state = "failed";
        if let Ok(Some(last)) = previous(root) {
            if last.state == "rolled-back" {
                let _ = self.accept(last);
            }
        }
    }

    fn accept(&mut self, report: Report) -> Result<()> {
        self.offer = None;
        self.view.error = None;
        self.view.current = Some(report.current);
        self.view.version = report.version;
        self.view.state = match report.state.as_str() {
            "staged" | "retry" => {
                self.offer = Some(report.offer.ok_or(ERROR)?);
                if report.state == "retry" {
                    "retry"
                } else {
                    "ready"
                }
            }
            "current" => "current",
            "held" if report.reason.as_deref() == Some("app-first") => "app-first",
            "held" => "incompatible",
            "rolled-back" => "rolled-back",
            "committed" => "updated",
            _ => return Err(ERROR),
        };
        Ok(())
    }

    fn reserve(&mut self, manual: bool, pipe: &mut impl Write) -> Result<()> {
        if !self.view.supported
            || self.waiting.is_some()
            || self.offer.is_none()
            || self.preparing
            || self.view.policy == Policy::Disabled
            || (!manual && (self.view.policy != Policy::Idle || self.view.state == "retry"))
        {
            return Ok(());
        }
        self.nonce += 1;
        writeln!(pipe, "reserve {}", self.nonce).map_err(|_| PROTOCOL)?;
        self.waiting = Some(self.nonce);
        self.view.state = "waiting";
        self.view.error = None;
        Ok(())
    }

    fn cancel(&mut self, pipe: &mut impl Write) -> Result<()> {
        if self.drain_sent {
            return Err(BUSY);
        }
        if let Some(id) = self.waiting.take() {
            self.view.turns = None;
            self.view.state = "ready";
            writeln!(pipe, "cancel {id}").map_err(|_| PROTOCOL)?;
        }
        Ok(())
    }

    fn review(&mut self, pipe: &mut impl Write) -> Result<()> {
        if !self.view.can_review
            || self.offer.is_none()
            || self.view.policy == Policy::Disabled
            || !matches!(self.view.state, "waiting" | "ready" | "retry")
        {
            return Err(PROTOCOL);
        }
        // Supersede the idle request. Its late replies cannot turn a
        // request to list affected turns into an automatic restart.
        self.cancel(pipe)?;
        self.nonce += 1;
        writeln!(pipe, "review {}", self.nonce).map_err(|_| PROTOCOL)?;
        self.waiting = Some(self.nonce);
        self.view.state = "review-requested";
        self.view.error = None;
        Ok(())
    }

    fn stop_child(&mut self, pipe: &mut impl Write, root: &Path, confirmed: bool) -> Result<()> {
        let id = self.waiting.ok_or(PROTOCOL)?;
        let command = match (self.view.state, confirmed) {
            ("waiting", false) => "drain",
            ("reviewing", true) if self.view.can_review && self.view.turns.is_some() => "confirm",
            _ => return Err(PROTOCOL),
        };
        // Even if the desktop dies before the backup or the child
        // exits abnormally, a repeat of this offer needs a person.
        let offer = self.offer.as_ref().ok_or(PROTOCOL)?;
        if persist(root, "attempted-offer", offer.as_bytes()).is_err() {
            self.cancel(pipe)?;
            return Err(SETTINGS);
        }
        writeln!(pipe, "{command} {id}").map_err(|_| PROTOCOL)?;
        self.drain_sent = true;
        self.view.state = "restarting";
        self.view.turns = None;
        Ok(())
    }

    fn reply(&mut self, frame: &Frame, pipe: &mut impl Write, root: &Path) -> Result<()> {
        if Some(frame.id) != self.waiting || self.acknowledged {
            return Ok(());
        }
        match frame.state.as_str() {
            "waiting" if self.view.state == "waiting" => self.view.turns = frame.turns,
            "reserved" if self.view.state == "waiting" => self.stop_child(pipe, root, false)?,
            "reviewing" if self.view.state == "review-requested" => {
                if frame.turns.is_none() {
                    self.cancel(pipe)?;
                    return Err(PROTOCOL);
                }
                self.view.state = "reviewing";
                self.view.turns = frame.turns;
            }
            "draining" if self.drain_sent => self.acknowledged = true,
            "declined" | "cancelled" => {
                let reviewing = matches!(self.view.state, "reviewing" | "review-requested");
                self.waiting = None;
                self.drain_sent = false;
                self.view.state = "ready";
                self.view.turns = None;
                if reviewing {
                    return Err("The restart review ended. Review running turns again to restart.");
                }
                return Err(PROTOCOL);
            }
            _ => {}
        }
        Ok(())
    }

    fn exited(&mut self, code: Option<i32>) -> Option<String> {
        let drained = self.acknowledged && self.drain_sent && code == Some(0);
        let attempted = self.drain_sent;
        let offer = self.offer.take();
        // Every exit consumes the pipe, including failed and unacknowledged
        // exits. A later exit can never authorize this attempt.
        self.reset_pipe(0);
        if drained {
            self.view.state = "restarting";
            return offer;
        }
        if attempted {
            self.view.state = "failed";
            self.view.error = Some(PROTOCOL);
        }
        None
    }
}

impl Updates {
    pub(super) fn new(root: &Path, online: bool) -> Self {
        let policy = read_private(root, "update-policy.json")
            .ok()
            .flatten()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default();
        let mut model = Model::default();
        model.view.policy = policy;
        model.view.state = "idle";
        model.view.current = installed_version(root);
        if let Ok(Some(last)) = previous(root) {
            if Some(&last.current) == model.view.current.as_ref() {
                let _ = model.accept(last);
            }
        }
        if !online {
            model.view.error = Some(POLICY);
        }
        Self {
            online,
            model: Mutex::new(model),
        }
    }

    fn change<T>(&self, app: &AppHandle, run: impl FnOnce(&mut Model) -> T) -> T {
        let mut model = self.model.lock().unwrap_or_else(|p| p.into_inner());
        let value = run(&mut model);
        model.view.sequence += 1;
        let view = model.view.clone();
        drop(model);
        let _ = app.emit_to("main", "station://managed-update", view);
        value
    }

    fn start_check(
        &self,
        app: &AppHandle,
        supervisor: &Arc<ServerSupervisor>,
        model: &mut Model,
    ) -> Result<()> {
        if !self.online {
            return Err(POLICY);
        }
        if model.preparing || model.waiting.is_some() {
            return Err(BUSY);
        }
        if model.view.policy == Policy::Disabled || !model.view.supported {
            return Err(PROTOCOL);
        }
        self.run_job(app, supervisor, model, None);
        Ok(())
    }

    fn run_job(
        &self,
        app: &AppHandle,
        supervisor: &Arc<ServerSupervisor>,
        model: &mut Model,
        candidate: Option<Report>,
    ) {
        let generation = model.generation;
        model.preparing = true;
        model.offer = None;
        model.view.error = None;
        if let Some(checked) = &candidate {
            model.view.current = Some(checked.current.clone());
            model.view.version = checked.version.clone();
            model.view.state = "downloading";
        } else {
            model.view.state = "checking";
        }
        let handle = app.clone();
        let tx = supervisor.tx.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let result = prepare(&handle.state::<InstalledHost>(), candidate);
            let _ = tx.send(SupervisorMessage::Update(Event::Prepared(
                generation, result,
            )));
        });
    }

    fn event(
        &self,
        app: &AppHandle,
        supervisor: &Arc<ServerSupervisor>,
        model: &mut Model,
        event: Event,
    ) -> Result<()> {
        if supervisor.shutting_down.load(Ordering::SeqCst) {
            return Ok(());
        }
        if let Event::Prepared(generation, _) = &event {
            if !model.finish_job(*generation) {
                if model.view.policy != Policy::Disabled && model.view.supported {
                    self.start_check(app, supervisor, model)?;
                }
                return Ok(());
            }
        }
        let mut child = supervisor.child.lock().unwrap_or_else(|p| p.into_inner());
        let pipe = child
            .as_mut()
            .and_then(|c| c.stdin.as_mut())
            .ok_or(PROTOCOL)?;
        match event {
            Event::Reply(generation, frame) => {
                if generation != model.generation
                    || frame.event != "desktop-restart"
                    || supervisor
                        .status
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .boot_id
                        .as_deref()
                        != Some(&frame.boot)
                {
                    return Ok(());
                }
                if frame.state == "connected" && frame.id == 0 && !model.view.supported {
                    model.view.supported = true;
                    model.view.can_review = frame.review;
                    if model.view.policy != Policy::Disabled && !model.preparing {
                        self.start_check(app, supervisor, model)?;
                    }
                    return Ok(());
                }
                model.reply(&frame, pipe, &app.state::<InstalledHost>().root)
            }
            Event::Prepared(_, result) => {
                let report = result
                    .inspect_err(|_| model.check_failed(&app.state::<InstalledHost>().root))?;
                if report.state == "available" {
                    self.run_job(app, supervisor, model, Some(report));
                    return Ok(());
                }
                model.accept(report)?;
                model.reserve(false, pipe)
            }
            Event::Command(sequence, _) if sequence != model.view.sequence => {
                Err("Station changed. Review the latest update status and try again.")
            }
            Event::Command(_, Action::Check) => self.start_check(app, supervisor, model),
            Event::Command(_, Action::Apply) => model.reserve(true, pipe),
            Event::Command(_, Action::Review) => model.review(pipe),
            Event::Command(_, Action::Confirm) => {
                model.stop_child(pipe, &app.state::<InstalledHost>().root, true)
            }
            Event::Command(_, Action::Cancel) => model.cancel(pipe),
            Event::Command(_, Action::Policy(policy)) => {
                if model.drain_sent {
                    return Err(BUSY);
                }
                if !model.view.supported && policy != Policy::Disabled {
                    return Err(PROTOCOL);
                }
                if !self.online && policy != Policy::Disabled {
                    return Err(POLICY);
                }
                if policy != Policy::Idle {
                    model.cancel(pipe)?;
                }
                persist(
                    &app.state::<InstalledHost>().root,
                    "update-policy.json",
                    &serde_json::to_vec(&policy).map_err(|_| SETTINGS)?,
                )?;
                model.view.policy = policy;
                model.view.error = None;
                if policy == Policy::Disabled {
                    model.view.state = "idle";
                    model.offer = None;
                    return Ok(());
                }
                if model.offer.is_some() {
                    return model.reserve(false, pipe);
                }
                if !model.preparing {
                    self.start_check(app, supervisor, model)?;
                }
                Ok(())
            }
        }
    }
}

pub(super) fn receive(app: &AppHandle, supervisor: &Arc<ServerSupervisor>, event: Event) {
    if let Some(owner) = app.try_state::<Updates>() {
        owner.change(app, |model| {
            if let Err(message) = owner.event(app, supervisor, model, event) {
                model.view.error = Some(message)
            }
        });
    }
}

pub(super) fn offline(app: &AppHandle, event: Event) {
    if let Event::Prepared(_, _) = event {
        if let Some(owner) = app.try_state::<Updates>() {
            owner.change(app, |model| {
                model.preparing = false;
                model.reset_pipe(0);
            });
        }
    }
}

pub(super) fn spawned(app: &AppHandle, generation: u64) {
    if let Some(owner) = app.try_state::<Updates>() {
        owner.change(app, |model| model.reset_pipe(generation));
    }
}

pub(super) struct Trial {
    id: String,
    started: Instant,
}

impl Trial {
    pub(super) fn expired(&self) -> bool {
        self.started.elapsed() >= Duration::from_secs(120)
    }
}

pub(super) fn begin(app: &AppHandle, home: &Path, code: Option<i32>) -> Result<Option<Trial>> {
    let Some(owner) = app.try_state::<Updates>() else {
        return Ok(None);
    };
    let Some(offer) = owner.change(app, |model| model.exited(code)) else {
        return Ok(None);
    };
    let host = app.state::<InstalledHost>();
    let request = host.invoke(false, &["begin".as_ref(), offer.as_ref(), home.as_os_str()]);
    #[derive(Deserialize)]
    struct Begun {
        id: String,
        state: String,
    }
    if let Some(start) = request
        .ok()
        .and_then(|b| serde_json::from_slice::<Begun>(&b).ok())
        .filter(|t| t.state == "trial")
    {
        return Ok(Some(Trial {
            id: start.id,
            started: Instant::now(),
        }));
    }
    recover(app, home)?;
    Ok(None)
}

pub(super) fn recover(app: &AppHandle, home: &Path) -> Result<()> {
    let host = app.state::<InstalledHost>();
    host.resume(home)?;
    app.state::<Updates>().change(app, |m| {
        m.view.state = "failed";
        m.view.error = Some(ERROR);
        if let Ok(Some(last)) = previous(&host.root) {
            if last.version == m.view.version {
                let _ = m.accept(last);
            }
        }
    });
    Ok(())
}

fn commit(app: &AppHandle, home: &Path, trial: &Trial) -> Result<()> {
    let host = app.state::<InstalledHost>();
    let result = host.invoke(
        false,
        &["commit".as_ref(), trial.id.as_ref(), home.as_os_str()],
    )?;
    let report: Report = serde_json::from_slice(&result).map_err(|_| ERROR)?;
    if report.state != "committed" {
        return Err(ERROR);
    }
    app.state::<Updates>()
        .change(app, |model| model.accept(report))
}

#[tauri::command]
pub(super) async fn managed_host_update(
    window: tauri::WebviewWindow,
    app: AppHandle,
    action: String,
    sequence: Option<u64>,
) -> Result<Option<View>> {
    if window.label() != "main" {
        return Ok(None);
    }
    let Some(owner) = app.try_state::<Updates>() else {
        return Ok(None);
    };
    let view = owner
        .model
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .view
        .clone();
    let mut request = match action.as_str() {
        "status" => return Ok(Some(view)),
        "enable" => Action::Policy(Policy::Idle),
        "ask" => Action::Policy(Policy::Ask),
        "disable" => Action::Policy(Policy::Disabled),
        "check" => Action::Check,
        "apply" => Action::Apply,
        "review" => Action::Review,
        "cancel" => Action::Cancel,
        "confirm" if view.state == "reviewing" => Action::Confirm,
        _ => return Err(ERROR),
    };
    if sequence != Some(view.sequence) {
        return Err(PROTOCOL);
    }
    if matches!(request, Action::Policy(Policy::Idle | Policy::Ask))
        && view.policy == Policy::Disabled
    {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
        let handle = app.clone();
        let approved = tauri::async_runtime::spawn_blocking(move || {
            handle.dialog()
                .message("Station will download signed server updates in the background. With automatic restarts on, Station restarts when your agent turns finish.")
                .title("Enable local server updates?")
                .buttons(MessageDialogButtons::OkCancelCustom("Enable".into(), "Cancel".into()))
                .blocking_show()
        }).await.map_err(|_| ERROR)?;
        if !approved {
            return Ok(Some(view));
        }
    }
    if matches!(request, Action::Confirm) {
        // The renderer lists only titles the connected user may see.
        // Native confirmation uses the child's count and exact snapshot.
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
        let count = view.turns.ok_or(PROTOCOL)?;
        let message = match count {
            0 => "The local server will restart and disconnect its clients.".to_owned(),
            1 => "Restarting the local server can interrupt one running agent turn.".to_owned(),
            n => {
                format!("Restarting the local server can interrupt up to {n} running agent turns.")
            }
        };
        let handle = app.clone();
        let approved = tauri::async_runtime::spawn_blocking(move || {
            handle
                .dialog()
                .message(message)
                .title("Restart Station now?")
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "Restart Station now".into(),
                    "Cancel".into(),
                ))
                .blocking_show()
        })
        .await
        .map_err(|_| ERROR)?;
        if !approved {
            request = Action::Cancel;
        }
    }
    let state = app.state::<DesktopServerState>();
    state
        .supervisor
        .tx
        .send(SupervisorMessage::Update(Event::Command(
            view.sequence,
            request,
        )))
        .map_err(|_| PROTOCOL)?;
    Ok(Some(view))
}

pub(super) fn confirm(
    app: &AppHandle,
    supervisor: &Arc<ServerSupervisor>,
    trial: &Trial,
    generation: u64,
    port: u16,
) -> bool {
    let launch = &supervisor.context.launch;
    let Some(boot_id) = supervisor
        .status
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .boot_id
        .clone()
    else {
        return false;
    };
    let ticket = super::startup_readiness::StartupTicket {
        generation,
        instance_id: launch.instance_id.clone(),
        boot_id,
        api_base: format!("http://127.0.0.1:{port}"),
    };
    if super::prove_bundled_startup_identity(launch, &ticket).is_err()
        || trial.expired()
        || supervisor.shutting_down.load(Ordering::SeqCst)
    {
        return false;
    }
    let live = supervisor
        .child
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .as_mut()
        .is_some_and(|child| matches!(child.try_wait(), Ok(None)));
    live && commit(app, &launch.station_home, trial).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn staged(policy: Policy) -> Model {
        let mut model = Model::default();
        model.view.supported = true;
        model.view.policy = policy;
        model
            .accept(Report {
                state: "staged".into(),
                current: "1".into(),
                version: Some("2".into()),
                offer: Some("a".repeat(64)),
                reason: None,
            })
            .unwrap();
        model
    }
    fn frame(id: u64, state: &str) -> Frame {
        Frame {
            boot: "boot".into(),
            event: "desktop-restart".into(),
            id,
            state: state.into(),
            review: false,
            turns: Some(1),
        }
    }

    #[test]
    fn respawn_or_opt_out_invalidates_a_download_before_it_can_reserve() {
        let mut model = staged(Policy::Idle);
        model.preparing = true;
        model.reset_pipe(2);
        model.view.supported = true;
        assert!(!model.finish_job(1));
        assert!(!model.preparing);
        assert!(model.offer.is_none());
        model.preparing = true;
        model.view.policy = Policy::Disabled;
        assert!(!model.finish_job(2));
        assert!(!model.preparing);
    }

    #[test]
    fn offline_check_keeps_the_durable_rollback_visible() {
        let root = tempfile::tempdir().unwrap();
        persist(
            root.path(),
            "last-update.json",
            br#"{"state":"rolled-back","current":"1","version":"2","offer":"abc"}"#,
        )
        .unwrap();
        let mut model = Model::default();
        model.check_failed(root.path());
        assert_eq!(model.view.state, "rolled-back");
        assert_eq!(model.view.current.as_deref(), Some("1"));
        assert!(model.offer.is_none());
    }

    #[test]
    fn preview_defaults_off_and_invalid_preferences_cannot_enable_it() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("active")).unwrap();
        fs::write(
            root.path().join("active/receipt.json"),
            br#"{"host":{"payload":{"version":"0.2.0-nightly.2026121601"}}}"#,
        )
        .unwrap();
        assert_eq!(
            Updates::new(root.path(), true)
                .model
                .into_inner()
                .unwrap()
                .view
                .current
                .as_deref(),
            Some("0.2.0-nightly.2026121601")
        );
        let policy = || {
            Updates::new(root.path(), true)
                .model
                .into_inner()
                .unwrap()
                .view
                .policy
        };
        assert_eq!(policy(), Policy::Disabled);
        persist(root.path(), "update-policy.json", b"garbage").unwrap();
        assert_eq!(policy(), Policy::Disabled);
        persist(root.path(), "update-policy.json", br#""ask""#).unwrap();
        assert_eq!(policy(), Policy::Ask);
        let mut disabled = staged(Policy::Disabled);
        let mut pipe = Vec::new();
        disabled.reserve(true, &mut pipe).unwrap();
        assert!(pipe.is_empty());
    }

    #[test]
    fn ask_waits_for_a_person_and_a_cancelled_request_cannot_stop_the_child() {
        let root = tempfile::tempdir().unwrap();
        let mut model = staged(Policy::Ask);
        let mut pipe = Vec::new();
        model.reserve(false, &mut pipe).unwrap();
        assert!(pipe.is_empty());
        model.reserve(true, &mut pipe).unwrap();
        model.cancel(&mut pipe).unwrap();
        model
            .reply(&frame(1, "reserved"), &mut pipe, root.path())
            .unwrap();
        assert_eq!(pipe, b"reserve 1\ncancel 1\n");
        assert_eq!(model.exited(Some(0)), None);
    }

    #[test]
    fn review_supersedes_idle_and_needs_a_distinct_confirmation_and_clean_exit() {
        let root = tempfile::tempdir().unwrap();
        let mut model = staged(Policy::Idle);
        let mut pipe = Vec::new();
        model.reserve(false, &mut pipe).unwrap();
        assert!(model.review(&mut pipe).is_err());
        model.view.can_review = true;
        model.review(&mut pipe).unwrap();
        for id in [1, 2] {
            model
                .reply(&frame(id, "reserved"), &mut pipe, root.path())
                .unwrap();
        }
        assert!(model.stop_child(&mut pipe, root.path(), true).is_err());
        model
            .reply(&frame(2, "reviewing"), &mut pipe, root.path())
            .unwrap();
        assert_eq!(model.view.turns, Some(1));
        assert!(model.stop_child(&mut pipe, root.path(), false).is_err());
        assert_eq!(pipe, b"reserve 1\ncancel 1\nreview 2\n");
        model.stop_child(&mut pipe, root.path(), true).unwrap();
        assert!(model.stop_child(&mut pipe, root.path(), true).is_err());
        assert!(pipe.ends_with(b"confirm 2\n"));
        model
            .reply(&frame(2, "draining"), &mut pipe, root.path())
            .unwrap();
        assert_eq!(model.exited(Some(0)), Some("a".repeat(64)));
        assert!(!model.view.can_review);
    }

    #[test]
    fn dismissal_expiry_and_respawn_invalidate_review_without_a_shutdown_or_automatic_retry() {
        for end in ["cancel", "declined", "respawn", "missing-count"] {
            let root = tempfile::tempdir().unwrap();
            let mut model = staged(Policy::Ask);
            model.view.can_review = true;
            let mut pipe = Vec::new();
            model.review(&mut pipe).unwrap();
            let mut reply = frame(1, "reviewing");
            if end == "missing-count" {
                reply.turns = None;
            }
            assert_eq!(
                model.reply(&reply, &mut pipe, root.path()).is_err(),
                end == "missing-count"
            );
            match end {
                "cancel" => model.cancel(&mut pipe).unwrap(),
                "declined" => assert!(model
                    .reply(&frame(1, "declined"), &mut pipe, root.path())
                    .is_err()),
                "respawn" => model.reset_pipe(2),
                _ => {}
            }
            assert!(model.stop_child(&mut pipe, root.path(), true).is_err());
            assert!(!root.path().join("attempted-offer").exists());
            assert!(pipe == b"review 1\n" || pipe == b"review 1\ncancel 1\n");
            assert_eq!(model.exited(Some(0)), None);
        }
    }

    #[test]
    fn idle_waits_for_reservation_and_clean_exit_of_the_acknowledging_child() {
        for (ack, code) in [
            (true, Some(0)),
            (true, Some(1)),
            (true, None),
            (false, Some(0)),
        ] {
            let root = tempfile::tempdir().unwrap();
            let mut model = staged(Policy::Idle);
            let mut pipe = Vec::new();
            model.reserve(false, &mut pipe).unwrap();
            model
                .reply(&frame(1, "waiting"), &mut pipe, root.path())
                .unwrap();
            assert_eq!(model.view.turns, Some(1));
            model
                .reply(&frame(2, "reserved"), &mut pipe, root.path())
                .unwrap();
            assert_eq!(pipe, b"reserve 1\n");
            model
                .reply(&frame(1, "reserved"), &mut pipe, root.path())
                .unwrap();
            assert_eq!(pipe, b"reserve 1\ndrain 1\n");
            assert_eq!(
                read_private(root.path(), "attempted-offer")
                    .unwrap()
                    .unwrap(),
                vec![b'a'; 64]
            );
            if ack {
                model
                    .reply(&frame(1, "draining"), &mut pipe, root.path())
                    .unwrap();
            }
            assert_eq!(
                model.exited(code),
                (ack && code == Some(0)).then(|| "a".repeat(64))
            );
            model
                .reply(&frame(1, "draining"), &mut pipe, root.path())
                .unwrap();
            assert_eq!(model.exited(Some(0)), None);
        }
    }

    #[test]
    fn failed_offers_and_incompatible_releases_do_not_request_an_idle_restart() {
        for state in ["rolled-back", "held", "retry"] {
            let mut model = staged(Policy::Idle);
            model
                .accept(Report {
                    state: state.into(),
                    current: "1".into(),
                    version: Some("2".into()),
                    offer: Some("a".repeat(64)),
                    reason: Some("app-first".into()),
                })
                .unwrap();
            let mut pipe = Vec::new();
            model.reserve(false, &mut pipe).unwrap();
            assert!(pipe.is_empty());
            if state == "held" {
                assert_eq!(model.view.state, "app-first");
            }
            model.reserve(true, &mut pipe).unwrap();
            assert_eq!(!pipe.is_empty(), state == "retry");
        }
    }
}
