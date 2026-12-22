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
    continuing: bool,
    can_update_all: bool,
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
    held_offer: Option<String>,
    follow_up: Option<FollowUp>,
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
    mark(&mut report, last.as_ref(), &host.root)?;
    Ok(report)
}

// A rolled-back or interrupted offer never restarts on its own again,
// including one that an Update all continuation selected.
fn mark(report: &mut Report, last: Option<&Report>, root: &Path) -> Result<()> {
    if matches!(report.state.as_str(), "available" | "staged") {
        let offer = report.offer.as_deref().ok_or(ERROR)?;
        if last.is_some_and(|r| r.state == "rolled-back" && r.offer == report.offer) {
            report.state = "rolled-back".into();
        } else if report.state == "staged"
            && read_private(root, "attempted-offer")?.as_deref() == Some(offer.as_bytes())
        {
            report.state = "retry".into();
        }
    }
    Ok(())
}

// Only a successful app install can request this one-shot continuation.
// The new process must independently verify the identical signed offer.
// A failed, superseded, expired or still incompatible check consumes it.
const FOLLOW_UP: &str = "after-app-update.json";

#[derive(Serialize, Deserialize)]
struct FollowUp {
    app: String,
    offer: String,
    created: u64,
}

impl FollowUp {
    fn valid_at(&self, now: u64) -> bool {
        now.checked_sub(self.created)
            .is_some_and(|age| age < 15 * 60_000)
    }

    fn take(root: &Path, app: &str, now: u64) -> Option<Self> {
        let bytes = read_private(root, FOLLOW_UP).ok()??;
        fs::remove_file(root.join(FOLLOW_UP)).ok()?;
        let next: Self = serde_json::from_slice(&bytes).ok()?;
        (next.app == app && next.valid_at(now)).then_some(next)
    }

    fn install<E>(
        &self,
        root: &Path,
        install: impl FnOnce() -> std::result::Result<(), E>,
    ) -> Result<std::result::Result<(), E>> {
        self.save(root)?;
        let result = install();
        if result.is_err() {
            fs::remove_file(root.join(FOLLOW_UP)).map_err(|_| SETTINGS)?;
        }
        Ok(result)
    }

    fn save(&self, root: &Path) -> Result<()> {
        persist(
            root,
            FOLLOW_UP,
            &serde_json::to_vec(self).map_err(|_| SETTINGS)?,
        )
    }
}

// Persist before invoking the installer because a platform installer may
// exit this process. A failed install must not leave a future restart armed.
pub(super) fn install_all<R: tauri::Runtime, E>(
    app: &tauri::AppHandle<R>,
    sequence: u64,
    version: &str,
    install: impl FnOnce() -> std::result::Result<(), E>,
) -> Result<std::result::Result<(), E>> {
    let host = app.try_state::<InstalledHost>().ok_or(PROTOCOL)?;
    let updates = app.try_state::<Updates>().ok_or(PROTOCOL)?;
    let next = updates.plan(sequence, version.to_owned())?;
    next.install(&host.root, install)
}

impl Model {
    fn combined_offer(&self) -> Option<&String> {
        if !self.view.supported
            || self.view.policy == Policy::Disabled
            || self.preparing
            || self.waiting.is_some()
        {
            return None;
        }
        match self.view.state {
            "app-first" => self.held_offer.as_ref(),
            "ready" => self.offer.as_ref(),
            _ => None,
        }
    }

    fn snapshot(&self) -> View {
        View {
            can_update_all: self.combined_offer().is_some(),
            ..self.view.clone()
        }
    }

    fn follow_up(&self, sequence: u64, app: String) -> Result<FollowUp> {
        if sequence != self.view.sequence {
            return Err(PROTOCOL);
        }
        let offer = self.combined_offer().ok_or(PROTOCOL)?.clone();
        Ok(FollowUp {
            app,
            offer,
            created: super::desktop_update::now_ms(),
        })
    }

    fn finish_check(&mut self, report: Report, pipe: &mut impl Write) -> Result<()> {
        let once = self.follow_up.take().is_some_and(|next| {
            next.valid_at(super::desktop_update::now_ms())
                && report.state == "staged"
                && report.offer.as_ref() == Some(&next.offer)
        });
        self.view.continuing = false;
        self.accept(report)?;
        self.reserve(once, pipe)
    }

    fn reset_pipe(&mut self, generation: u64) {
        self.follow_up = None;
        self.view.continuing = false;
        self.generation = generation;
        self.held_offer = None;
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
        self.follow_up = None;
        self.view.continuing = false;
        self.view.state = "failed";
        if let Ok(Some(last)) = previous(root) {
            if last.state == "rolled-back" {
                let _ = self.accept(last);
            }
        }
    }

    fn accept(&mut self, report: Report) -> Result<()> {
        self.held_offer = None;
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
            "held" if report.reason.as_deref() == Some("app-first") => {
                self.held_offer = report.offer;
                "app-first"
            }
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

    // Returns whether a check should start. Only Idle may reserve here, so
    // turning the preview on straight to Ask me never requests a restart.
    fn set_policy(
        &mut self,
        policy: Policy,
        online: bool,
        pipe: &mut impl Write,
        root: &Path,
    ) -> Result<bool> {
        if self.drain_sent {
            return Err(BUSY);
        }
        if !self.view.supported && policy != Policy::Disabled {
            return Err(PROTOCOL);
        }
        if !online && policy != Policy::Disabled {
            return Err(POLICY);
        }
        if policy != Policy::Idle {
            self.cancel(pipe)?;
        }
        persist(
            root,
            "update-policy.json",
            &serde_json::to_vec(&policy).map_err(|_| SETTINGS)?,
        )?;
        self.follow_up = None;
        self.view.continuing = false;
        self.view.policy = policy;
        self.view.error = None;
        if policy == Policy::Disabled {
            self.view.state = "idle";
            self.offer = None;
            return Ok(false);
        }
        if self.offer.is_some() {
            self.reserve(false, pipe)?;
            return Ok(false);
        }
        Ok(!self.preparing)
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

    fn plan(&self, sequence: u64, version: String) -> Result<FollowUp> {
        if !self.online {
            return Err(POLICY);
        }
        self.model
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .follow_up(sequence, version)
    }

    fn change<T>(&self, app: &AppHandle, run: impl FnOnce(&mut Model) -> T) -> T {
        let mut model = self.model.lock().unwrap_or_else(|p| p.into_inner());
        let value = run(&mut model);
        model.view.sequence += 1;
        let view = model.snapshot();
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
                model.finish_check(report, pipe)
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
                let root = &app.state::<InstalledHost>().root;
                if model.set_policy(policy, self.online, pipe, root)? {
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
        owner.change(app, |model| {
            model.reset_pipe(generation);
            let host = app.state::<InstalledHost>();
            let next = FollowUp::take(
                &host.root,
                &app.package_info().version.to_string(),
                super::desktop_update::now_ms(),
            );
            if owner.online && model.view.policy != Policy::Disabled {
                model.follow_up = next;
                model.view.continuing = model.follow_up.is_some();
            }
        });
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

// The first-use prompt names the exact policy the person selected.
fn enable_message(policy: Policy) -> &'static str {
    if policy == Policy::Ask {
        "Station will download signed server updates in the background and wait for you to restart the local server."
    } else {
        "Station will download signed server updates in the background and restart the local server when your agent turns finish."
    }
}

// Turning the preview on selects idle restarts, the default for a
// desktop-managed Station (L7). Ask me is the explicit alternative.
fn requested(action: &str, state: &str) -> Option<Action> {
    Some(match action {
        "enable" => Action::Policy(Policy::Idle),
        "ask" => Action::Policy(Policy::Ask),
        "disable" => Action::Policy(Policy::Disabled),
        "check" => Action::Check,
        "apply" => Action::Apply,
        "review" => Action::Review,
        "cancel" => Action::Cancel,
        "confirm" if state == "reviewing" => Action::Confirm,
        _ => return None,
    })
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
        .snapshot();
    if action == "status" {
        return Ok(Some(view));
    }
    let mut request = requested(&action, view.state).ok_or(ERROR)?;
    if sequence != Some(view.sequence) {
        return Err(PROTOCOL);
    }
    if let (Action::Policy(chosen @ (Policy::Idle | Policy::Ask)), Policy::Disabled) =
        (&request, view.policy)
    {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
        let message = enable_message(*chosen);
        let handle = app.clone();
        let approved = tauri::async_runtime::spawn_blocking(move || {
            handle
                .dialog()
                .message(message)
                .title("Turn on local server updates?")
                .buttons(MessageDialogButtons::OkCancelCustom(
                    "Turn on".into(),
                    "Cancel".into(),
                ))
                .blocking_show()
        })
        .await
        .map_err(|_| ERROR)?;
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
    #[test]
    fn update_all_consumes_one_exact_compatible_offer_after_the_selected_app_launches() {
        let root = tempfile::tempdir().unwrap();
        let mut held = staged(Policy::Ask);
        let report = |state: &str, digest: &str| Report {
            state: state.into(),
            current: "1".into(),
            version: Some("2".into()),
            offer: Some(digest.repeat(64)),
            reason: Some("app-first".into()),
        };
        held.accept(report("held", "a")).unwrap();
        assert!(held.offer.is_none());
        assert!(held.snapshot().can_update_all);
        assert!(held.follow_up(99, "new".into()).is_err());
        let next = held.follow_up(0, "new".into()).unwrap();
        for (version, elapsed) in [("old", 1), ("new", 900_000)] {
            next.save(root.path()).unwrap();
            assert!(FollowUp::take(root.path(), version, next.created + elapsed).is_none());
            assert!(!root.path().join(FOLLOW_UP).exists());
        }
        for (policy, state, digest, expired, reserve) in [
            (Policy::Ask, "held", "a", false, false),
            (Policy::Ask, "retry", "a", false, false),
            (Policy::Ask, "staged", "b", false, false),
            (Policy::Ask, "staged", "a", true, false),
            (Policy::Ask, "staged", "a", false, true),
            (Policy::Idle, "held", "a", false, false),
            (Policy::Idle, "retry", "a", false, false),
            (Policy::Idle, "staged", "b", false, true),
            (Policy::Idle, "staged", "a", true, true),
            (Policy::Idle, "staged", "a", false, true),
        ] {
            next.save(root.path()).unwrap();
            let mut model = staged(policy);
            let mut approval = FollowUp::take(root.path(), "new", next.created + 1).unwrap();
            assert!(FollowUp::take(root.path(), "new", next.created + 2).is_none());
            if expired {
                approval.created -= 900_000;
            }
            model.follow_up = Some(approval);
            model.view.continuing = true;
            let mut pipe = Vec::new();
            model
                .finish_check(report(state, digest), &mut pipe)
                .unwrap();
            let expected = if reserve { "reserve 1\n" } else { "" };
            assert_eq!(
                pipe,
                expected.as_bytes(),
                "{policy:?} {state} {digest} {expired}"
            );
            assert_eq!(model.view.policy, policy);
            assert!(!model.view.continuing);
            assert!(model.follow_up.is_none());
            if state == "staged" && !reserve {
                assert_eq!(model.view.state, "ready");
            }
            model.cancel(&mut pipe).unwrap();
            pipe.clear();
            model
                .finish_check(report("staged", "a"), &mut pipe)
                .unwrap();
            let expected = match (policy, reserve) {
                (Policy::Idle, true) => "reserve 2\n",
                (Policy::Idle, false) => "reserve 1\n",
                _ => "",
            };
            assert_eq!(pipe, expected.as_bytes());
        }
    }

    #[test]
    fn failed_app_install_removes_the_continuation_before_retry() {
        let root = tempfile::tempdir().unwrap();
        let model = staged(Policy::Ask);
        assert!(model.snapshot().can_update_all);
        let next = model.follow_up(0, "new".into()).unwrap();
        let result = next.install(root.path(), || {
            assert!(root.path().join(FOLLOW_UP).is_file());
            Err("installation failed")
        });
        assert_eq!(result, Ok(Err("installation failed")));
        assert!(!root.path().join(FOLLOW_UP).exists());
    }

    #[test]
    fn turning_the_preview_on_restarts_when_idle_unless_the_person_chooses_ask_me() {
        for (action, policy, reserves) in
            [("enable", Policy::Idle, true), ("ask", Policy::Ask, false)]
        {
            let Some(Action::Policy(chosen)) = requested(action, "idle") else {
                panic!("{action} must change the policy");
            };
            assert_eq!(chosen, policy);
            assert_eq!(enable_message(chosen).contains("wait for you"), !reserves);
            let root = tempfile::tempdir().unwrap();
            // Off, then turned on directly with the selected policy: first
            // with nothing downloaded, then with an offer already staged.
            let mut fresh = Model::default();
            fresh.view.supported = true;
            fresh.view.state = "idle";
            let mut pipe = Vec::new();
            assert!(fresh
                .set_policy(chosen, true, &mut pipe, root.path())
                .unwrap());
            assert_eq!(
                read_private(root.path(), "update-policy.json").unwrap(),
                Some(serde_json::to_vec(&policy).unwrap())
            );
            fresh
                .finish_check(
                    Report {
                        state: "staged".into(),
                        current: "1".into(),
                        version: Some("2".into()),
                        offer: Some("a".repeat(64)),
                        reason: None,
                    },
                    &mut pipe,
                )
                .unwrap();
            let mut ready = staged(Policy::Disabled);
            assert!(!ready
                .set_policy(chosen, true, &mut pipe, root.path())
                .unwrap());
            let expected: &[u8] = if reserves {
                b"reserve 1\nreserve 1\n"
            } else {
                b""
            };
            assert_eq!(pipe, expected, "{action}");
            assert_eq!(fresh.view.state, if reserves { "waiting" } else { "ready" });
            assert_eq!(ready.view.policy, policy);
        }
        let mut offline = Model::default();
        offline.view.supported = true;
        let root = tempfile::tempdir().unwrap();
        assert_eq!(
            offline
                .set_policy(Policy::Ask, false, &mut Vec::new(), root.path())
                .err(),
            Some(POLICY)
        );
        assert_eq!(offline.view.policy, Policy::Disabled);
        assert!(requested("confirm", "ready").is_none());
        assert!(matches!(
            requested("confirm", "reviewing"),
            Some(Action::Confirm)
        ));
        assert!(requested("status", "idle").is_none());
    }

    #[test]
    fn update_all_never_restarts_into_a_rolled_back_or_interrupted_release() {
        for (marker, expected) in [
            ("last-update.json", "rolled-back"),
            ("attempted-offer", "retry"),
        ] {
            let root = tempfile::tempdir().unwrap();
            let offer = "a".repeat(64);
            let last = if marker == "last-update.json" {
                let bytes = format!(
                    r#"{{"state":"rolled-back","current":"1","version":"2","offer":"{offer}"}}"#
                );
                persist(root.path(), marker, bytes.as_bytes()).unwrap();
                previous(root.path()).unwrap()
            } else {
                persist(root.path(), marker, offer.as_bytes()).unwrap();
                None
            };
            for policy in [Policy::Idle, Policy::Ask] {
                let mut model = staged(policy);
                model
                    .accept(Report {
                        state: "held".into(),
                        current: "1".into(),
                        version: Some("2".into()),
                        offer: Some(offer.clone()),
                        reason: Some("app-first".into()),
                    })
                    .unwrap();
                let approval = model.follow_up(0, "new".into()).unwrap();
                model.follow_up = Some(approval);
                model.view.continuing = true;
                let mut report = Report {
                    state: "staged".into(),
                    current: "1".into(),
                    version: Some("2".into()),
                    offer: Some(offer.clone()),
                    reason: None,
                };
                mark(&mut report, last.as_ref(), root.path()).unwrap();
                let mut pipe = Vec::new();
                model.finish_check(report, &mut pipe).unwrap();
                assert!(pipe.is_empty(), "{marker} {policy:?}");
                assert_eq!(model.view.state, expected);
                assert!(model.follow_up.is_none() && !model.view.continuing);
                assert!(!model.snapshot().can_update_all);
                model.reserve(false, &mut pipe).unwrap();
                assert!(pipe.is_empty());
            }
        }
    }

    // Lines exactly as `desktop-restart.ts` writes them with JSON.stringify:
    // `review` only on `connected`, and `turns` omitted when unknown.
    #[test]
    fn server_frames_drive_an_idle_restart_only_after_the_turn_finishes() {
        let root = tempfile::tempdir().unwrap();
        let boot = "11111111-1111-4111-8111-111111111111";
        let line = |id: u64, state: &str, extra: &str| {
            serde_json::from_str::<Frame>(&format!(
                r#"{{"event":"desktop-restart","boot":"{boot}","id":{id},"state":"{state}"{extra}}}"#
            ))
            .unwrap()
        };
        let connected = line(0, "connected", r#","review":true"#);
        assert!(connected.review && connected.turns.is_none());
        assert_eq!(connected.boot, boot);
        let mut model = staged(Policy::Idle);
        model.view.can_review = connected.review;
        let mut pipe = Vec::new();
        model.reserve(false, &mut pipe).unwrap();
        model
            .reply(&line(1, "waiting", r#","turns":1"#), &mut pipe, root.path())
            .unwrap();
        assert_eq!((model.view.state, model.view.turns), ("waiting", Some(1)));
        assert_eq!(pipe, b"reserve 1\n");
        // The turn ends: the server reserves without a person's click.
        model
            .reply(&line(1, "reserved", ""), &mut pipe, root.path())
            .unwrap();
        assert_eq!(pipe, b"reserve 1\ndrain 1\n");
        model
            .reply(&line(1, "draining", ""), &mut pipe, root.path())
            .unwrap();
        assert_eq!(model.exited(Some(0)), Some("a".repeat(64)));
        // A late or foreign frame after the exit authorizes nothing.
        model
            .reply(&line(1, "reserved", ""), &mut pipe, root.path())
            .unwrap();
        assert_eq!(model.exited(Some(0)), None);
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
