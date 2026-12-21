//! Native consumer of the notification delivery feed (#2608).
//!
//! The server's delivery router is the single policy engine for desktop OS
//! alerts: it queues DECIDED, already-redacted entries per surface and the
//! desktop app reads its own from `GET /api/notifications/deliveries`
//! (docs/design/notification-delivery.md, "Desktop OS alerts"). The webview
//! used to be that reader, and a webview hidden in the tray is suspended, so
//! nothing read and nothing alerted. This module is the reader now.
//!
//! **One consumer.** On a desktop host this thread is the ONLY consumer of the
//! feed. The webview asks `notification_feed_native_consumer` before its first
//! read; this host answers `true`, and the webview then never reads the feed
//! and never posts an alert from it (`src-ui/src/platform/native/deliveryFeed.ts`).
//! The answer is static for the process, so the role never changes hands at
//! runtime and the two can never both post. The one handoff is across an app
//! upgrade: an older build's webview kept its cursor in localStorage. The
//! webview offers that cursor once (`notification_feed_adopt_cursor`); this
//! consumer takes it only when it has no cursor of its own for that Station,
//! and the webview deletes its copy only when it was taken. Until either a
//! handed-over cursor or its own cursor exists, it reads without applying for
//! up to [`ADOPTION_GRACE_MS`], then starts from the cursor it saw on its
//! FIRST read — so nothing that arrives after the first read is lost, and a
//! backlog an earlier consumer already alerted is not replayed. An offer is
//! refused once this consumer has chosen its own start — it has a committed
//! cursor, or a read that chose one is still being committed. Entries queued
//! between the webview's cursor and this consumer's first read (while the
//! app was closed for the upgrade) are then not alerted.
//!
//! **One attempt per entry.** A read is decided under the consumer lock, its
//! OS calls are made with the lock released, in order, and the cursor is
//! committed as far as the outcomes allow: saved past each consumed entry
//! before the next call, and through the whole read when the poll ends:
//! - shown, refused by the OS, or timed out (the call was made and did not
//!   answer within 5 s): consumed. The cursor passes it and it is never tried
//!   again. A refusal or timeout is logged, at most once a minute. A show
//!   that answers late still gets its handle kept;
//! - not called (the gate's breaker is open, or the gate is disabled): the
//!   ONLY retried outcome. The poll stops before it, the cursor does not pass
//!   it, and nothing after it is posted in that poll;
//! - an alert queued more than [`STALE_AFTER_MS`] before the server answered
//!   is consumed without posting: the backlog after the gate re-enables or
//!   after a restart is not replayed. Both times are the SERVER's (the
//!   entry's `at` against the feed's `now`); this computer's clock is never
//!   used. A server that sends no `now` has nothing stale. Logged at most
//!   once a minute.
//!
//! [`OsCallGate`] bounds each call, writes stuck calls off after 15
//! saturated polls and resumes; once 16 calls have been written off, no OS
//! notification call is made until restart. The dedupe of shown content is
//! in memory and bounded. The poll thread is not joined on quit. The cursor
//! is first saved after the first consumed entry, just before the next
//! call, so a crash or quit during a read's first OS call replays, on the
//! next launch, the whole read from the previous cursor. That includes
//! entries consumed without a call (focus-suppressed, deduped, retracted),
//! which are decided again with the in-memory dedupe gone. Later in the
//! read, it reposts the entry whose call was in progress or had just
//! returned. A cursor that fails to save replays from the last saved cursor
//! on the next launch, bounded by the server's 60-minute retention and, when
//! the server sends `now`, by the staleness.
//!
//! **Same surface, same credential.** The read goes to the host-authorized
//! active Station with that profile's bearer — the exact authority the
//! webview's own requests use through `station_native_http_request` — plus
//! this installation's id header, so the server derives the same surface
//! (`local:desktop-<id>` on this computer's Station, `device:<id>` on a
//! remote one). This module does no filtering: focus, quiet hours, mutes,
//! minimum urgency and `hideContent` were applied by the router. Its one
//! presentation guard matches the webview's: no OS alert while the main
//! window is focused (the in-app toast shows it); the entry is consumed.
//!
//! **Cursor and epoch** persist per Station origin in the app config
//! directory, tagged with the surface the server echoed. A cursor for a
//! different surface is not used. A different epoch is a restarted server
//! whose answer is all new.
//!
//! **Retract** closes the OS notification this process posted for that id
//! where the platform backend can: Linux (D-Bus `CloseNotification`). A
//! retract that arrives before its alert's late answer leaves a bounded
//! tombstone, and the late notification is closed as soon as it answers. The
//! pinned notify-rust 4.18 backends on macOS (NSUserNotificationCenter) and
//! Windows return handles with no close, so there a retract only stops an
//! alert that has not been posted yet (a retract later in the same read).
//!
//! **Click** focuses the app and hands the entry's `link` to the main webview
//! (`station://notification-open`, then `take_notification_open_link`),
//! together with the Station origin the alert was read from
//! ([`NotificationOpen`]). The link is accepted only as an in-app path;
//! anything else opens the app where it was. No URL is ever opened outside
//! the app. The origin is this consumer's own record of where it read the
//! entry, never a feed field: the webview opens the link on the saved
//! Station at that origin, switching to it when another one is active by
//! then, so an alert clicked after a Station switch never opens its session
//! id on the wrong Station.

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Well inside the server's 90 s host lease (`DESKTOP_HOST_LEASE_MS`); the
/// same cadence the webview used.
pub(crate) const POLL_INTERVAL_MS: u64 = 20_000;
/// How long a consumer without a cursor waits for the webview to hand one
/// over before it starts from its first read's cursor.
pub(crate) const ADOPTION_GRACE_MS: u64 = 30_000;
const POSTED_MAX: usize = 200;
const MAX_ENTRIES: usize = 500;
const MAX_STORED_ORIGINS: usize = 16;
/// An alert created longer ago than this is consumed without posting.
pub(crate) const STALE_AFTER_MS: u64 = 15 * 60 * 1000;
/// At most one "not shown" log line per this interval.
const LOG_EVERY_MS: u64 = 60_000;
const MAX_LINK_LEN: usize = 2048;
pub(crate) const OPEN_EVENT: &str = "station://notification-open";
const CURSOR_FILE: &str = "notification-delivery-cursors.json";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredCursor {
    pub surface: String,
    pub cursor: u64,
    pub epoch: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum FeedEntry {
    #[serde(rename_all = "camelCase")]
    Alert {
        seq: u64,
        notification_id: String,
        title: String,
        #[serde(default)]
        body: Option<String>,
        urgency: String,
        #[serde(default)]
        link: Option<String>,
        /// When the server queued it (ISO 8601, UTC).
        #[serde(default)]
        at: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Retract {
        seq: u64,
        notification_id: String,
        #[serde(default)]
        at: Option<String>,
    },
}

impl FeedEntry {
    fn seq(&self) -> u64 {
        match self {
            FeedEntry::Alert { seq, .. } | FeedEntry::Retract { seq, .. } => *seq,
        }
    }
    fn notification_id(&self) -> &str {
        match self {
            FeedEntry::Alert {
                notification_id, ..
            }
            | FeedEntry::Retract {
                notification_id, ..
            } => notification_id,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Feed {
    pub surface: String,
    pub entries: Vec<FeedEntry>,
    pub cursor: u64,
    pub epoch: String,
    /// The server's clock when it answered (ISO 8601, UTC). Entry ages are
    /// measured against it, never against this computer's clock: a remote
    /// Station's clock may differ from ours. Absent from older servers.
    #[serde(default)]
    pub now: Option<String>,
}

/// One alert to show. `link` is already validated as an in-app path.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Alert {
    pub notification_id: String,
    pub title: String,
    pub body: Option<String>,
    pub link: Option<String>,
    /// The Station origin this consumer read the alert from.
    pub origin: String,
}

/// What a click hands the webview: the alert's in-app link and the Station
/// origin it was read from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NotificationOpen {
    pub link: String,
    pub origin: String,
}

impl Alert {
    /// What a click on this alert opens, or `None` when it has no link.
    pub(crate) fn open_target(&self) -> Option<NotificationOpen> {
        self.link.clone().map(|link| NotificationOpen {
            link,
            origin: self.origin.clone(),
        })
    }
}

/// What one OS call did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum OsOutcome {
    /// Shown, or closed.
    Done,
    /// The OS refused the post, or there was nothing held to close.
    /// Consumed.
    NotDone,
    /// The call was made and did not answer in time. Consumed, and its
    /// content remembered as shown.
    Unknown,
    /// No call was made: the gate's breaker is open or the gate is
    /// disabled. The only outcome tried again (next poll).
    NotCalled,
}

pub(crate) trait AlertSink {
    /// Show one alert.
    fn post(&mut self, alert: &Alert) -> OsOutcome;
    /// Take down the alert this process posted for `notification_id`.
    fn close(&mut self, notification_id: &str) -> OsOutcome;
    /// Called once after each poll's calls (see [`OsCallGate::end_poll`]).
    fn end_poll(&mut self) {}
}

/// What [`OsCallGate::run`] got.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum GateAnswer<T> {
    Answered(T),
    /// Called; no answer within the timeout. A late answer goes to `on_late`.
    TimedOut,
    /// Not called: breaker open.
    NotCalled,
}

enum Handoff<T> {
    Waiting,
    Answered(T),
    GaveUp,
}

struct GateState {
    /// Calls running in the current generation (reset by recovery).
    in_flight: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    saturated_polls: u32,
    /// Calls written off by recovery over the process lifetime.
    leaked: usize,
    disabled: bool,
}

/// Runs OS notification calls on helper threads, each bounded by a
/// timeout, with a breaker. zbus has no default method timeout, so a
/// notification service that stops answering parks each call's thread.
///
/// - While `cap` calls are still running, no new call is made (`NotCalled`).
/// - Recovery: after `reset_after_polls` consecutive polls ending saturated,
///   the running calls are written off as leaked and calls resume.
/// - Hard stop: once `leak_cap` calls have been written off over the
///   process's lifetime, no OS call is made again until restart (logged).
pub(crate) struct OsCallGate {
    state: Mutex<GateState>,
    cap: usize,
    timeout: std::time::Duration,
    reset_after_polls: u32,
    leak_cap: usize,
}

impl OsCallGate {
    pub(crate) fn new(
        cap: usize,
        timeout: std::time::Duration,
        reset_after_polls: u32,
        leak_cap: usize,
    ) -> Self {
        Self {
            state: Mutex::new(GateState {
                in_flight: Default::default(),
                saturated_polls: 0,
                leaked: 0,
                disabled: false,
            }),
            cap,
            timeout,
            reset_after_polls,
            leak_cap,
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, GateState> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Run `work` on a helper thread and wait at most the timeout. A call
    /// that answers after the timeout hands its answer to `on_late` (on the
    /// helper thread) instead of dropping it.
    pub(crate) fn run<T: Send + 'static>(
        &self,
        work: impl FnOnce() -> T + Send + 'static,
        on_late: impl FnOnce(T) + Send + 'static,
    ) -> GateAnswer<T> {
        use std::sync::atomic::Ordering;
        let counter = {
            let state = self.lock();
            if state.disabled {
                return GateAnswer::NotCalled;
            }
            std::sync::Arc::clone(&state.in_flight)
        };
        if counter
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |count| {
                (count < self.cap).then_some(count + 1)
            })
            .is_err()
        {
            return GateAnswer::NotCalled;
        }
        let handoff =
            std::sync::Arc::new((Mutex::new(Handoff::Waiting), std::sync::Condvar::new()));
        let helper_handoff = std::sync::Arc::clone(&handoff);
        let helper_counter = std::sync::Arc::clone(&counter);
        let spawned = std::thread::Builder::new()
            .name("station-notification-os-call".into())
            .spawn(move || {
                let answer = work();
                helper_counter.fetch_sub(1, Ordering::SeqCst);
                let (slot, ready) = &*helper_handoff;
                let mut slot = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                if matches!(*slot, Handoff::GaveUp) {
                    drop(slot);
                    on_late(answer);
                } else {
                    *slot = Handoff::Answered(answer);
                    ready.notify_all();
                }
            });
        if spawned.is_err() {
            counter.fetch_sub(1, Ordering::SeqCst);
            return GateAnswer::NotCalled;
        }
        let (slot, ready) = &*handoff;
        let slot = slot.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let (mut slot, _) = ready
            .wait_timeout_while(slot, self.timeout, |slot| matches!(slot, Handoff::Waiting))
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match std::mem::replace(&mut *slot, Handoff::GaveUp) {
            Handoff::Answered(answer) => GateAnswer::Answered(answer),
            _ => GateAnswer::TimedOut,
        }
    }

    /// Called once per poll: counts polls that end saturated and recovers.
    pub(crate) fn end_poll(&self) {
        use std::sync::atomic::Ordering;
        let mut state = self.lock();
        if state.disabled {
            return;
        }
        let running = state.in_flight.load(Ordering::SeqCst);
        if running < self.cap {
            state.saturated_polls = 0;
            return;
        }
        state.saturated_polls += 1;
        if state.saturated_polls < self.reset_after_polls {
            return;
        }
        state.saturated_polls = 0;
        state.leaked += running;
        state.in_flight = Default::default();
        if state.leaked >= self.leak_cap {
            state.disabled = true;
            log::error!(
                "the notification service stopped answering ({} calls stuck); Station makes no more OS notification calls until it restarts",
                state.leaked
            );
        } else {
            log::warn!(
                "the notification service has not answered {running} calls; writing them off ({} so far) and trying again",
                state.leaked
            );
        }
    }

    #[cfg(test)]
    fn leaked(&self) -> usize {
        self.lock().leaked
    }
}

/// Handles kept so a retract can close them, oldest first, at most `cap`,
/// plus a bounded tombstone per retracted id. Each handle carries the
/// generation of the post that made it (posts are numbered as they start),
/// so an older post's late answer never replaces a newer post's handle, and
/// a retract closes a late answer from any post that started before it.
/// Used on Linux (the only backend with a close); generic so it is tested
/// everywhere.
#[cfg_attr(not(all(unix, not(target_os = "macos"))), allow(dead_code))]
pub(crate) struct HeldHandles<H> {
    map: HashMap<String, (u64, std::sync::Arc<H>)>,
    order: VecDeque<String>,
    /// Per id: posts with a generation below this were retracted.
    retracted: HashMap<String, u64>,
    retracted_order: VecDeque<String>,
    /// The generation the next post gets.
    next_generation: u64,
    cap: usize,
}

/// What [`HeldHandles::insert`] did with a shown notification.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Kept {
    /// Held for a retract.
    Held,
    /// A newer post's handle is held for this id; this one is not. The
    /// superseded notification stays on screen with no handle, so a retract
    /// of its id closes only the newer one; it goes when dismissed.
    Superseded,
    /// Retracted before it answered: close it now.
    Retracted,
}

#[cfg_attr(not(all(unix, not(target_os = "macos"))), allow(dead_code))]
impl<H> HeldHandles<H> {
    pub(crate) fn new(cap: usize) -> Self {
        Self {
            map: HashMap::new(),
            order: VecDeque::new(),
            retracted: HashMap::new(),
            retracted_order: VecDeque::new(),
            next_generation: 0,
            cap,
        }
    }

    /// Number a post as it starts.
    pub(crate) fn begin_post(&mut self) -> u64 {
        let generation = self.next_generation;
        self.next_generation += 1;
        generation
    }

    /// Keep the handle a post of `generation` answered with, unless its id
    /// was retracted after that post started or a newer post's handle is
    /// already held.
    pub(crate) fn insert(
        &mut self,
        id: String,
        generation: u64,
        handle: std::sync::Arc<H>,
    ) -> Kept {
        if self
            .retracted
            .get(&id)
            .is_some_and(|before| generation < *before)
        {
            return Kept::Retracted;
        }
        if self
            .map
            .get(&id)
            .is_some_and(|(held, _)| *held > generation)
        {
            return Kept::Superseded;
        }
        self.order.retain(|held| *held != id);
        self.order.push_back(id.clone());
        self.map.insert(id, (generation, handle));
        while self.map.len() > self.cap {
            let Some(oldest) = self.order.pop_front() else {
                break;
            };
            self.map.remove(&oldest);
        }
        Kept::Held
    }

    pub(crate) fn get(&self, id: &str) -> Option<std::sync::Arc<H>> {
        self.map
            .get(id)
            .map(|(_, handle)| std::sync::Arc::clone(handle))
    }

    /// Record that `id` is retracted: any post of it started so far that
    /// answers later is closed on arrival. A re-retract refreshes the
    /// tombstone and makes it the newest (the last evicted).
    pub(crate) fn tombstone(&mut self, id: &str) {
        let before = self.next_generation;
        if self.retracted.insert(id.to_string(), before).is_some() {
            self.retracted_order.retain(|retracted| retracted != id);
        }
        self.retracted_order.push_back(id.to_string());
        while self.retracted.len() > self.cap {
            let Some(oldest) = self.retracted_order.pop_front() else {
                break;
            };
            self.retracted.remove(&oldest);
        }
    }

    /// Remove `id` only if it still holds `handle` (a newer post under the
    /// same id keeps its own).
    pub(crate) fn remove_if(&mut self, id: &str, handle: &std::sync::Arc<H>) {
        if self
            .map
            .get(id)
            .is_some_and(|(_, held)| std::sync::Arc::ptr_eq(held, handle))
        {
            self.map.remove(id);
            self.order.retain(|held| held != id);
        }
    }
}

/// Close a held handle through the gate, and tombstone the id so a post of
/// it still waiting for its answer is closed when the answer arrives. The
/// handle stays held unless the close was actually called: `NotCalled`
/// keeps it for the retried retract; an answered or timed-out close
/// releases it (the entry is consumed).
#[cfg_attr(not(all(unix, not(target_os = "macos"))), allow(dead_code))]
pub(crate) fn close_held<H: Send + Sync + 'static>(
    held: &Mutex<HeldHandles<H>>,
    gate: &OsCallGate,
    id: &str,
    close: impl FnOnce(std::sync::Arc<H>) + Send + 'static,
) -> OsOutcome {
    let handle = {
        let mut held = held.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        held.tombstone(id);
        held.get(id)
    };
    let Some(handle) = handle else {
        return OsOutcome::NotDone;
    };
    let closing = std::sync::Arc::clone(&handle);
    let outcome = match gate.run(move || close(closing), |()| {}) {
        GateAnswer::NotCalled => return OsOutcome::NotCalled,
        GateAnswer::Answered(()) => OsOutcome::Done,
        GateAnswer::TimedOut => OsOutcome::Unknown,
    };
    held.lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove_if(id, &handle);
    outcome
}

/// A shown notification's handle, on time or late: held for a retract, or
/// closed at once (through the gate) when its id was retracted meanwhile.
#[cfg_attr(not(all(unix, not(target_os = "macos"))), allow(dead_code))]
pub(crate) fn hold_shown<H: Send + Sync + 'static>(
    held: &Mutex<HeldHandles<H>>,
    gate: &OsCallGate,
    id: String,
    generation: u64,
    handle: std::sync::Arc<H>,
    close: impl FnOnce(std::sync::Arc<H>) + Send + 'static,
) -> Kept {
    let kept = held
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .insert(id, generation, std::sync::Arc::clone(&handle));
    if kept == Kept::Retracted
        && !matches!(
            gate.run(move || close(handle), |()| {}),
            GateAnswer::Answered(())
        )
    {
        log::warn!("could not close a notification retracted before it showed");
    }
    kept
}

pub(crate) trait CursorStore {
    fn save(&mut self, cursors: &HashMap<String, StoredCursor>);
}

/// Parse the route's `{ success, data }` answer. Anything malformed is `None`:
/// nothing is applied and the cursor does not move.
pub(crate) fn parse_feed_response(body: &str) -> Option<Feed> {
    #[derive(Deserialize)]
    struct Envelope {
        success: bool,
        data: Option<Feed>,
    }
    let envelope: Envelope = serde_json::from_str(body).ok()?;
    let feed = envelope.data.filter(|_| envelope.success)?;
    (feed.entries.len() <= MAX_ENTRIES && !feed.surface.is_empty() && !feed.epoch.is_empty())
        .then_some(feed)
}

/// An entry's `link` as an in-app path, or `None`. Accepts only a
/// same-origin absolute path (`/…`, optionally with a query); refuses
/// schemes, protocol-relative `//host`, backslashes, fragments, control
/// characters and oversize values, so a click can navigate the app but never
/// open anything outside it. The NORMALIZED path is checked and returned:
/// dot segments (`/..//host`, `/%2e%2e//host`) can collapse to `//host`.
pub(crate) fn in_app_link(link: Option<&str>) -> Option<String> {
    let link = link?;
    if link.is_empty()
        || link.len() > MAX_LINK_LEN
        || !link.starts_with('/')
        || link.starts_with("//")
        || link.contains('\\')
        || link.contains('#')
        || link.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return None;
    }
    let base = url::Url::parse("https://station.invalid/").ok()?;
    let joined = base.join(link).ok()?;
    if joined.origin() != base.origin() || joined.path().starts_with("//") {
        return None;
    }
    Some(match joined.query() {
        Some(query) => format!("{}?{query}", joined.path()),
        None => joined.path().to_string(),
    })
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Applied {
    pub posted: usize,
    pub closed: usize,
    /// Read without applying: no cursor yet, still inside the adoption grace.
    pub waiting: bool,
}

/// What one read decided, made under the consumer lock and carried out
/// (OS calls) after it is released. Each carries its entry's `seq`.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Action {
    Post { seq: u64, alert: Alert, key: String },
    Close { seq: u64, notification_id: String },
}

impl Action {
    fn seq(&self) -> u64 {
        match self {
            Action::Post { seq, .. } | Action::Close { seq, .. } => *seq,
        }
    }
}

#[derive(Debug, Default)]
pub(crate) struct Plan {
    pub actions: Vec<Action>,
    /// The position to commit once the actions ran; `None` while waiting.
    commit: Option<StoredCursor>,
}

impl Plan {
    pub(crate) fn waiting(&self) -> bool {
        self.commit.is_none()
    }
}

/// What carrying out a plan did.
#[derive(Debug, Default)]
pub(crate) struct Executed {
    /// Dedupe keys of alerts shown, or called and timed out.
    accepted: Vec<String>,
    /// The cursor stops before a call that was not made.
    limit: Option<u64>,
    /// Alerts the OS refused or did not answer in time (consumed).
    not_shown: usize,
    pub applied: Applied,
}

/// Carry out a plan's OS calls in order, one attempt per entry. Every
/// outcome consumes the entry except `NotCalled`, which stops the poll
/// before it (see the module comment). After each consumed entry that has
/// another call after it, `consumed` gets the position just before that
/// next call, so the cursor can be saved as the poll goes. Nothing is
/// saved before the first call, so a quit or crash during it replays the
/// whole read; after that, it reposts the entry whose call was in progress.
/// The position through the last call is the plan's own commit.
pub(crate) fn execute(
    plan: &mut Plan,
    sink: &mut dyn AlertSink,
    consumed: &mut dyn FnMut(StoredCursor),
) -> Executed {
    let mut executed = Executed::default();
    let actions = std::mem::take(&mut plan.actions);
    let next_seqs: Vec<Option<u64>> = (0..actions.len())
        .map(|index| actions.get(index + 1).map(Action::seq))
        .collect();
    for (action, next_seq) in actions.into_iter().zip(next_seqs) {
        let (seq, outcome) = match action {
            Action::Post { seq, alert, key } => {
                let outcome = sink.post(&alert);
                match outcome {
                    OsOutcome::Done => {
                        executed.accepted.push(key);
                        executed.applied.posted += 1;
                    }
                    OsOutcome::Unknown => {
                        executed.accepted.push(key);
                        executed.not_shown += 1;
                    }
                    OsOutcome::NotDone => executed.not_shown += 1,
                    OsOutcome::NotCalled => {}
                }
                (seq, outcome)
            }
            Action::Close {
                seq,
                notification_id,
            } => {
                let outcome = sink.close(&notification_id);
                if outcome == OsOutcome::Done {
                    executed.applied.closed += 1;
                }
                (seq, outcome)
            }
        };
        if outcome == OsOutcome::NotCalled {
            executed.limit = Some(seq.saturating_sub(1));
            break;
        }
        if let (Some(next_seq), Some(commit)) = (next_seq, plan.commit.as_ref()) {
            consumed(StoredCursor {
                cursor: next_seq.saturating_sub(1).min(commit.cursor),
                ..commit.clone()
            });
        }
    }
    executed
}

/// Milliseconds since the Unix epoch of a UTC ISO 8601 timestamp as the
/// server writes it (`Date.prototype.toISOString`: `YYYY-MM-DDTHH:MM:SS.sssZ`,
/// fraction optional). Anything else is `None`.
pub(crate) fn iso_utc_ms(at: &str) -> Option<u64> {
    if !at.is_ascii() {
        return None;
    }
    let (main, fraction) = at.strip_suffix('Z')?.split_at_checked(19)?;
    let number = |range: std::ops::Range<usize>| -> Option<u64> {
        let part = main.get(range)?;
        part.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| part.parse().ok())
            .flatten()
    };
    let separators = [(4, b'-'), (7, b'-'), (10, b'T'), (13, b':'), (16, b':')];
    if separators
        .iter()
        .any(|(at, want)| main.as_bytes()[*at] != *want)
    {
        return None;
    }
    let (year, month, day) = (number(0..4)?, number(5..7)?, number(8..10)?);
    let (hour, minute, second) = (number(11..13)?, number(14..16)?, number(17..19)?);
    let millis = match fraction {
        "" => 0,
        _ => {
            let digits = fraction.strip_prefix('.')?;
            if digits.is_empty() || digits.len() > 9 || !digits.bytes().all(|b| b.is_ascii_digit())
            {
                return None;
            }
            format!("{digits:0<3}")[..3].parse().ok()?
        }
    };
    if year < 1970
        || !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || hour > 23
        || minute > 59
        || second > 60
    {
        return None;
    }
    // Days from the civil date (Howard Hinnant's algorithm), year >= 1970.
    let (y, m) = if month <= 2 {
        (year - 1, month + 9)
    } else {
        (year, month - 3)
    };
    let era = y / 400;
    let year_of_era = y - era * 400;
    let day_of_year = (153 * m + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    let days = (era * 146_097 + day_of_era).checked_sub(719_468)?;
    Some(((days * 24 + hour) * 60 + minute) * 60_000 + second * 1000 + millis)
}

/// Whether an alert created at `at` was older than [`STALE_AFTER_MS`] when
/// the server answered at `server_now`. Both times are the SERVER's; this
/// computer's clock is never used, so a skewed clock on either side cannot
/// drop fresh alerts or keep stale ones. A missing or unreadable time on
/// either side, or an `at` after `server_now`, is not stale.
fn is_stale(at: Option<&str>, server_now: Option<&str>) -> bool {
    match (at.and_then(iso_utc_ms), server_now.and_then(iso_utc_ms)) {
        (Some(created), Some(now)) => now.saturating_sub(created) > STALE_AFTER_MS,
        _ => false,
    }
}

/// The caller's clock for one read.
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Now {
    /// A MONOTONIC millisecond clock (the adoption grace, log rate limits).
    pub monotonic_ms: u64,
}

/// The consumer's decisions, free of HTTP and OS calls so they can be tested.
#[derive(Default)]
pub(crate) struct FeedConsumer {
    /// Per Station origin: where this consumer has read to.
    cursors: HashMap<String, StoredCursor>,
    /// Origins by last commit, least recent first (bounds `cursors`).
    recent: VecDeque<String>,
    /// Cursors handed over by the webview, per origin, not yet adopted.
    handed_over: HashMap<String, StoredCursor>,
    /// Per origin without a cursor: the first read's position and when, on
    /// the caller's MONOTONIC millisecond clock.
    first_read: HashMap<String, (StoredCursor, u64)>,
    posted: VecDeque<String>,
    posted_set: HashSet<String>,
    /// When "not shown" was last logged, on the monotonic clock.
    logged_not_shown_at: Option<u64>,
    /// When a stale drop was last logged, on the monotonic clock.
    logged_stale_at: Option<u64>,
    /// Origins with a planned read whose outcome is not committed yet.
    pending: HashSet<String>,
}

impl FeedConsumer {
    pub(crate) fn with_cursors(cursors: HashMap<String, StoredCursor>) -> Self {
        Self {
            recent: cursors.keys().cloned().collect(),
            cursors,
            ..Self::default()
        }
    }

    #[cfg(test)]
    pub(crate) fn cursor(&self, origin: &str) -> Option<&StoredCursor> {
        self.cursors.get(origin)
    }

    /// `after` and `epoch` for the next read. Without a cursor the whole
    /// retained feed is read, so a cursor handed over later can still be
    /// applied from wherever it points.
    pub(crate) fn request(&self, origin: &str) -> (u64, Option<String>) {
        match self.cursors.get(origin) {
            Some(stored) => (stored.cursor, Some(stored.epoch.clone())),
            None => (0, None),
        }
    }

    /// The webview's cursor from an older build (see the module comment).
    /// Returns whether it was taken: only when this consumer has no cursor of
    /// its own for that origin and no read of that origin is being committed
    /// (that read already chose where to start). A `false` leaves the
    /// webview's copy in place.
    pub(crate) fn hand_over(&mut self, origin: &str, cursor: StoredCursor) -> bool {
        if cursor.surface.is_empty()
            || cursor.epoch.is_empty()
            || self.cursors.contains_key(origin)
            || self.pending.contains(origin)
            || (self.handed_over.len() >= MAX_STORED_ORIGINS
                && !self.handed_over.contains_key(origin))
        {
            return false;
        }
        self.handed_over.insert(origin.to_string(), cursor);
        true
    }

    /// Decide one read. No OS call happens here; see [`execute`] and
    /// [`FeedConsumer::finish`].
    pub(crate) fn plan(
        &mut self,
        origin: &str,
        feed: &Feed,
        focused: bool,
        now: Now,
        store: &mut dyn CursorStore,
    ) -> Plan {
        // A cursor stored for another surface (another installation, or the
        // credential now reads as a different caller) says nothing here.
        if self
            .cursors
            .get(origin)
            .is_some_and(|stored| stored.surface != feed.surface)
        {
            self.cursors.remove(origin);
            self.recent.retain(|key| key != origin);
            store.save(&self.cursors);
        }
        let start = match self.cursors.get(origin) {
            Some(stored) => stored.clone(),
            None => match self.start_without_cursor(origin, feed, now.monotonic_ms) {
                Some(start) => start,
                None => return Plan::default(),
            },
        };
        let from = if start.epoch == feed.epoch {
            start.cursor
        } else {
            0
        };
        let mut entries: Vec<&FeedEntry> = feed
            .entries
            .iter()
            .filter(|entry| entry.seq() > from)
            .collect();
        entries.sort_by_key(|entry| entry.seq());
        let mut retracted_at: HashMap<&str, u64> = HashMap::new();
        for entry in &entries {
            if let FeedEntry::Retract { .. } = entry {
                retracted_at.insert(entry.notification_id(), entry.seq());
            }
        }
        let mut planned_keys = HashSet::new();
        let mut actions = Vec::new();
        let mut stale = 0usize;
        for entry in entries {
            match entry {
                FeedEntry::Retract {
                    seq,
                    notification_id,
                    ..
                } => actions.push(Action::Close {
                    seq: *seq,
                    notification_id: notification_id.clone(),
                }),
                FeedEntry::Alert {
                    seq,
                    notification_id,
                    title,
                    body,
                    urgency,
                    link,
                    at,
                } => {
                    let retracted_later = retracted_at
                        .get(notification_id.as_str())
                        .is_some_and(|at| at > seq);
                    // JSON of the fields keeps the key unambiguous; an update
                    // under the same id with new content alerts again.
                    let key = serde_json::to_string(&(notification_id, title, body, urgency))
                        .unwrap_or_default();
                    let too_old = is_stale(at.as_deref(), feed.now.as_deref());
                    if too_old && !retracted_later {
                        stale += 1;
                    }
                    if !retracted_later
                        && !focused
                        && !too_old
                        && !self.posted_set.contains(&key)
                        && planned_keys.insert(key.clone())
                    {
                        actions.push(Action::Post {
                            seq: *seq,
                            alert: Alert {
                                notification_id: notification_id.clone(),
                                title: title.clone(),
                                body: body.clone(),
                                link: in_app_link(link.as_deref()),
                                origin: origin.to_string(),
                            },
                            key,
                        });
                    }
                }
            }
        }
        if stale > 0
            && self
                .logged_stale_at
                .is_none_or(|at| now.monotonic_ms.saturating_sub(at) >= LOG_EVERY_MS)
        {
            self.logged_stale_at = Some(now.monotonic_ms);
            log::info!(
                "{stale} notification(s) not shown: queued more than {} minutes before the server answered",
                STALE_AFTER_MS / 60_000
            );
        }
        self.pending.insert(origin.to_string());
        Plan {
            actions,
            commit: Some(StoredCursor {
                surface: feed.surface.clone(),
                cursor: feed.cursor,
                epoch: feed.epoch.clone(),
            }),
        }
    }

    /// Record a plan's outcome: remember the alerts shown (or called and
    /// timed out), log what was not shown, and commit the cursor up to what
    /// the outcome allows (the cursor was already saved past each consumed
    /// entry but the last; see [`execute`]).
    pub(crate) fn finish(
        &mut self,
        origin: &str,
        plan_commit: Option<StoredCursor>,
        executed: Executed,
        now: Now,
        store: &mut dyn CursorStore,
    ) {
        self.pending.remove(origin);
        for key in executed.accepted {
            self.remember_posted(key);
        }
        if executed.not_shown > 0
            && self
                .logged_not_shown_at
                .is_none_or(|at| now.monotonic_ms.saturating_sub(at) >= LOG_EVERY_MS)
        {
            self.logged_not_shown_at = Some(now.monotonic_ms);
            log::warn!(
                "{} notification(s) not confirmed shown: the OS refused them or did not answer in time; they are not retried",
                executed.not_shown
            );
        }
        let Some(mut next) = plan_commit else {
            return;
        };
        if let Some(limit) = executed.limit {
            next.cursor = next.cursor.min(limit);
        }
        self.commit(origin, next, store);
    }

    /// Plan, execute and finish in one call, for callers without a lock to
    /// release in between (tests).
    #[cfg(test)]
    pub(crate) fn apply(
        &mut self,
        origin: &str,
        feed: &Feed,
        focused: bool,
        now: Now,
        sink: &mut dyn AlertSink,
        store: &mut dyn CursorStore,
    ) -> Applied {
        let mut plan = self.plan(origin, feed, focused, now, store);
        let waiting = plan.waiting();
        let mut executed = execute(&mut plan, sink, &mut |next| {
            self.commit(origin, next, store);
        });
        sink.end_poll();
        let mut applied = std::mem::take(&mut executed.applied);
        self.finish(origin, plan.commit, executed, now, store);
        applied.waiting = waiting;
        applied
    }

    fn start_without_cursor(
        &mut self,
        origin: &str,
        feed: &Feed,
        now_ms: u64,
    ) -> Option<StoredCursor> {
        if let Some(handed) = self
            .handed_over
            .remove(origin)
            .filter(|handed| handed.surface == feed.surface)
        {
            self.first_read.remove(origin);
            return Some(handed);
        }
        match self.first_read.get(origin) {
            Some((first, at)) if first.surface == feed.surface => {
                if now_ms.saturating_sub(*at) < ADOPTION_GRACE_MS {
                    return None;
                }
                let first = first.clone();
                self.first_read.remove(origin);
                Some(first)
            }
            _ => {
                self.first_read.insert(
                    origin.to_string(),
                    (
                        StoredCursor {
                            surface: feed.surface.clone(),
                            cursor: feed.cursor,
                            epoch: feed.epoch.clone(),
                        },
                        now_ms,
                    ),
                );
                None
            }
        }
    }

    fn commit(&mut self, origin: &str, next: StoredCursor, store: &mut dyn CursorStore) {
        self.handed_over.remove(origin);
        self.recent.retain(|key| key != origin);
        self.recent.push_back(origin.to_string());
        if self.cursors.get(origin) == Some(&next) {
            return;
        }
        self.cursors.insert(origin.to_string(), next);
        // Bounded: drop the least recently committed other origin.
        while self.cursors.len() > MAX_STORED_ORIGINS {
            let Some(oldest) = self.recent.pop_front() else {
                break;
            };
            self.cursors.remove(&oldest);
        }
        store.save(&self.cursors);
    }

    fn remember_posted(&mut self, key: String) {
        if self.posted_set.insert(key.clone()) {
            self.posted.push_back(key);
            if self.posted.len() > POSTED_MAX {
                if let Some(oldest) = self.posted.pop_front() {
                    self.posted_set.remove(&oldest);
                }
            }
        }
    }
}

/// The consumer behind one lock that is never held across an OS call: a
/// read is planned under it, the alerts are posted or closed after it is
/// released, and the outcome is committed under it again. A notification
/// backend that stalls therefore never blocks a cursor handover.
pub(crate) struct SharedConsumer<C> {
    inner: Mutex<Option<(FeedConsumer, C)>>,
}

impl<C: CursorStore> SharedConsumer<C> {
    pub(crate) const fn new() -> Self {
        Self {
            inner: Mutex::new(None),
        }
    }

    fn with<T>(
        &self,
        init: impl FnOnce() -> Option<(FeedConsumer, C)>,
        run: impl FnOnce(&mut FeedConsumer, &mut C) -> T,
    ) -> Option<T> {
        let mut guard = self
            .inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.is_none() {
            *guard = init();
        }
        let (consumer, store) = guard.as_mut()?;
        Some(run(consumer, store))
    }

    pub(crate) fn request(
        &self,
        init: impl FnOnce() -> Option<(FeedConsumer, C)>,
        origin: &str,
    ) -> Option<(u64, Option<String>)> {
        self.with(init, |consumer, _| consumer.request(origin))
    }

    pub(crate) fn hand_over(
        &self,
        init: impl FnOnce() -> Option<(FeedConsumer, C)>,
        origin: &str,
        cursor: StoredCursor,
    ) -> bool {
        self.with(init, |consumer, _| consumer.hand_over(origin, cursor))
            .unwrap_or(false)
    }

    pub(crate) fn apply(
        &self,
        init: impl FnOnce() -> Option<(FeedConsumer, C)>,
        origin: &str,
        feed: &Feed,
        focused: bool,
        now: Now,
        sink: &mut dyn AlertSink,
    ) -> Option<Applied> {
        let mut plan = self.with(init, |consumer, store| {
            consumer.plan(origin, feed, focused, now, store)
        })?;
        let waiting = plan.waiting();
        // No consumer lock across an OS call: it is taken between calls only
        // to save the cursor past each consumed entry.
        let mut executed = execute(&mut plan, sink, &mut |next| {
            self.with(
                || None,
                |consumer, store| consumer.commit(origin, next, store),
            );
        });
        sink.end_poll();
        let mut applied = std::mem::take(&mut executed.applied);
        self.with(
            || None,
            |consumer, store| consumer.finish(origin, plan.commit, executed, now, store),
        );
        applied.waiting = waiting;
        Some(applied)
    }
}

/// The cursor file in the app config directory: `{ "<origin>": StoredCursor }`.
pub(crate) struct CursorFile {
    path: PathBuf,
    warned: bool,
}

impl CursorFile {
    pub(crate) fn in_dir(dir: &Path) -> Self {
        Self {
            path: dir.join(CURSOR_FILE),
            warned: false,
        }
    }

    /// Unreadable or malformed reads as empty: the consumer then waits for a
    /// handed-over cursor or starts from its first read, never replays.
    pub(crate) fn load(&self) -> HashMap<String, StoredCursor> {
        std::fs::read_to_string(&self.path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default()
    }

    fn write(&self, raw: &str) -> std::io::Result<()> {
        use std::io::Write;
        if let Some(dir) = self.path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        // Write-then-rename so a crash never leaves a half-written file;
        // owner-only where the platform has modes.
        let temporary = self
            .path
            .with_extension(format!("{}.tmp", std::process::id()));
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let written = options
            .open(&temporary)
            .and_then(|mut file| file.write_all(raw.as_bytes()))
            .and_then(|()| std::fs::rename(&temporary, &self.path));
        if written.is_err() {
            let _ = std::fs::remove_file(&temporary);
        }
        written
    }
}

impl CursorStore for CursorFile {
    fn save(&mut self, cursors: &HashMap<String, StoredCursor>) {
        let Ok(raw) = serde_json::to_string(cursors) else {
            return;
        };
        match self.write(&raw) {
            Ok(()) => self.warned = false,
            Err(error) if !self.warned => {
                // Once per failure streak: the poll repeats every 20 s.
                self.warned = true;
                log::warn!("could not persist the notification delivery cursor: {error}");
            }
            Err(_) => {}
        }
    }
}

#[cfg(not(mobile))]
pub(crate) use host::*;

#[cfg(not(mobile))]
mod host {
    use super::*;
    use std::io::Read;
    use std::sync::Arc;
    use std::time::{Duration, Instant};
    use tauri::{AppHandle, Emitter, Manager, Runtime};

    const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
    const BODY_LIMIT: u64 = 1024 * 1024;
    const OPEN_LINK_TTL: Duration = Duration::from_secs(60);
    /// Threads waiting on a click, at most. Past this an alert still shows;
    /// only its click is not observed.
    const MAX_CLICK_WAITERS: usize = 32;
    /// The longest one OS notification call (show, close) may take. A call
    /// that times out is consumed (one attempt per entry). If the show
    /// answers later, its handle is kept then (retract on Linux, click).
    const OS_CALL_TIMEOUT: Duration = Duration::from_secs(5);
    /// OS calls still running (stuck past their timeout) before the breaker
    /// stops making new ones.
    const MAX_PARKED_OS_CALLS: usize = 4;
    /// Polls in a row ending with the breaker open before the stuck calls
    /// are written off and calls resume (~5 min at the 20 s poll).
    const GATE_RESET_AFTER_POLLS: u32 = 15;
    /// Calls written off over the process lifetime before OS notification
    /// calls stop until restart.
    const GATE_LEAK_CAP: usize = 16;
    /// Posted alerts whose handle is kept for a retract (Linux), at most;
    /// the oldest is dropped first.
    #[cfg(all(unix, not(target_os = "macos")))]
    const MAX_HELD_HANDLES: usize = 64;

    /// Managed state. Its presence is what `notification_feed_native_consumer`
    /// reports: a host that manages it runs the consumer thread.
    pub(crate) struct NotificationFeed {
        consumer: SharedConsumer<CursorFile>,
        open_link: Mutex<Option<(NotificationOpen, Instant)>>,
        sink: Mutex<Option<OsAlertSink>>,
    }

    impl Default for NotificationFeed {
        fn default() -> Self {
            Self {
                consumer: SharedConsumer::new(),
                open_link: Mutex::new(None),
                sink: Mutex::new(None),
            }
        }
    }

    /// Milliseconds on a monotonic clock: the adoption grace must not jump
    /// with a wall-clock change.
    fn monotonic_ms() -> u64 {
        static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
        START.get_or_init(Instant::now).elapsed().as_millis() as u64
    }

    fn config_dir(app: &AppHandle) -> Option<PathBuf> {
        app.path().app_config_dir().ok()
    }

    fn init_consumer(app: &AppHandle) -> impl FnOnce() -> Option<(FeedConsumer, CursorFile)> + '_ {
        move || {
            let file = CursorFile::in_dir(&config_dir(app)?);
            Some((FeedConsumer::with_cursors(file.load()), file))
        }
    }

    /// Start the consumer thread. Called once from setup, after the tray.
    pub(crate) fn start(app: &AppHandle) -> std::io::Result<()> {
        let app = app.clone();
        std::thread::Builder::new()
            .name("station-notification-feed".into())
            .spawn(move || loop {
                std::thread::sleep(Duration::from_millis(POLL_INTERVAL_MS));
                poll_once(&app);
            })
            .map(|_| ())
    }

    fn main_window_focused(app: &AppHandle) -> bool {
        app.get_webview_window("main").is_some_and(|window| {
            window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false)
        })
    }

    fn poll_once(app: &AppHandle) {
        // No host-authorized Station yet (the webview authorizes it at boot):
        // nothing to read, and no invented credential.
        let Some(origin) = crate::native_active_station_origin(app) else {
            return;
        };
        // A host-enrolled Station is read only over its pinned listener,
        // under the binding beside its exact credential (#6019).
        let Ok(consumer) = crate::pinned_native_consumer::for_origin(app, &origin) else {
            return;
        };
        let Some(installation) =
            config_dir(app).and_then(|dir| crate::desktop_installation::read_or_create(&dir).ok())
        else {
            return;
        };
        let state = app.state::<NotificationFeed>();
        let Some((after, epoch)) = state.consumer.request(init_consumer(app), &origin) else {
            return;
        };
        let Some(feed) = read_feed(
            &consumer.target,
            &consumer.credential,
            &installation,
            after,
            epoch.as_deref(),
        ) else {
            return;
        };
        let focused = main_window_focused(app);
        // Only the sink lock is held across the OS calls; the consumer lock
        // is taken to plan and to commit (see `SharedConsumer::apply`).
        let mut sink_guard = state
            .sink
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let sink = sink_guard.get_or_insert_with(|| OsAlertSink::new(app.clone()));
        let _ = state.consumer.apply(
            init_consumer(app),
            &origin,
            &feed,
            focused,
            Now {
                monotonic_ms: monotonic_ms(),
            },
            sink,
        );
    }

    /// One read of the feed. The cursor stays keyed by the Station's
    /// authorized origin; `target` is only where this read goes.
    pub(crate) fn read_feed(
        target: &crate::pinned_native_consumer::ConsumerTarget,
        credential: &str,
        installation: &str,
        after: u64,
        epoch: Option<&str>,
    ) -> Option<Feed> {
        let mut url = target.url("/api/notifications/deliveries")?;
        url.query_pairs_mut()
            .append_pair("after", &after.to_string());
        if let Some(epoch) = epoch {
            url.query_pairs_mut().append_pair("epoch", epoch);
        }
        let request = ureq::http::Request::builder()
            .method("GET")
            .uri(url.as_str())
            .header("Authorization", format!("Bearer {credential}"))
            .header("Accept", "application/json")
            // `DESKTOP_INSTALLATION_HEADER` in packages/contracts/src/notification-preferences.ts.
            .header("X-Station-Desktop-Installation", installation)
            .body(Vec::new())
            .ok()?;
        let agent = target.agent(crate::native_http_agent_config());
        let request = agent
            .configure_request(request)
            .timeout_global(Some(REQUEST_TIMEOUT))
            .build();
        let mut response = agent.run(request).ok()?;
        if response.status().as_u16() != 200 {
            return None;
        }
        let mut body = String::new();
        response
            .body_mut()
            .as_reader()
            .take(BODY_LIMIT + 1)
            .read_to_string(&mut body)
            .ok()?;
        if body.len() as u64 > BODY_LIMIT {
            return None;
        }
        parse_feed_response(&body)
    }

    /// Record the link a click asked for and bring the app forward. The
    /// webview takes the link once; a stale one expires.
    pub(crate) fn open_from_click(app: &AppHandle, link: Option<NotificationOpen>) {
        if let Some(link) = link {
            if let Some(state) = app.try_state::<NotificationFeed>() {
                *state
                    .open_link
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner()) =
                    Some((link, Instant::now()));
            }
        }
        crate::request_main_window_activation(app);
        if let Err(error) = app.emit_to("main", OPEN_EVENT, ()) {
            log::warn!("could not hand a notification click to the app: {error}");
        }
    }

    /// What a shown notification needs after the call returns — possibly
    /// late, on the gate's helper thread.
    struct SinkShared {
        app: AppHandle,
        gate: OsCallGate,
        waiters: std::sync::atomic::AtomicUsize,
        #[cfg(all(unix, not(target_os = "macos")))]
        handles: Mutex<HeldHandles<notify_rust::NotificationHandle>>,
    }

    impl SinkShared {
        fn claim_waiter(&self) -> bool {
            use std::sync::atomic::Ordering;
            self.waiters
                .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |count| {
                    (count < MAX_CLICK_WAITERS).then_some(count + 1)
                })
                .is_ok()
        }

        /// Number a post as it starts (Linux: orders late answers and
        /// retracts; see [`HeldHandles`]).
        fn begin_post(&self) -> u64 {
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                self.handles
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .begin_post()
            }
            #[cfg(not(all(unix, not(target_os = "macos"))))]
            {
                0
            }
        }

        /// Keep a shown notification: its handle for a retract (Linux) and a
        /// waiter for its click. One retracted before it answered is closed.
        fn present(
            self: &Arc<Self>,
            id: String,
            generation: u64,
            link: Option<NotificationOpen>,
            shown: Shown,
        ) {
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                let shown = Arc::new(shown);
                let kept = hold_shown(
                    &self.handles,
                    &self.gate,
                    id.clone(),
                    generation,
                    Arc::clone(&shown),
                    |handle| tauri::async_runtime::block_on(handle.close_async()),
                );
                if kept != Kept::Retracted && self.claim_waiter() {
                    let shared = Arc::clone(self);
                    std::thread::spawn(move || {
                        tauri::async_runtime::block_on(shown.wait_for_action_async(
                            |response| {
                                if matches!(response, notify_rust::NotificationResponse::Default)
                                    || matches!(response, notify_rust::NotificationResponse::Action(action) if is_open_action(action))
                                {
                                    open_from_click(&shared.app, link);
                                }
                            },
                        ));
                        // Answered or closed: nothing left to take down.
                        shared
                            .handles
                            .lock()
                            .unwrap_or_else(|poisoned| poisoned.into_inner())
                            .remove_if(&id, &shown);
                        shared
                            .waiters
                            .fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
                    });
                }
            }
            #[cfg(not(all(unix, not(target_os = "macos"))))]
            {
                let _ = (id, generation);
                if self.claim_waiter() {
                    let shared = Arc::clone(self);
                    std::thread::spawn(move || {
                        // The waiter is FnMut; it is called once.
                        let mut link = Some(link);
                        shown(&mut |action| {
                            if is_open_action(action) {
                                if let Some(link) = link.take() {
                                    open_from_click(&shared.app, link);
                                }
                            }
                        });
                        shared
                            .waiters
                            .fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
                    });
                } else {
                    // Shown without observing its click (macOS sends on drop).
                    drop(shown);
                }
            }
        }
    }

    /// Closes what the platform backend can close; see the module comment.
    ///
    /// Clicks are observed by one waiting thread per alert, at most
    /// [`MAX_CLICK_WAITERS`]. On macOS (NSUserNotificationCenter) a waiter
    /// returns only when its notification is clicked, dismissed, or leaves
    /// Notification Center, so a person who never clears Notification Center
    /// keeps its slots taken: past the cap, alerts still show but their
    /// clicks open nothing.
    pub(crate) struct OsAlertSink {
        shared: Arc<SinkShared>,
    }

    impl OsAlertSink {
        fn new(app: AppHandle) -> Self {
            Self {
                shared: Arc::new(SinkShared {
                    app,
                    gate: OsCallGate::new(
                        MAX_PARKED_OS_CALLS,
                        OS_CALL_TIMEOUT,
                        GATE_RESET_AFTER_POLLS,
                        GATE_LEAK_CAP,
                    ),
                    waiters: Default::default(),
                    #[cfg(all(unix, not(target_os = "macos")))]
                    handles: Mutex::new(HeldHandles::new(MAX_HELD_HANDLES)),
                }),
            }
        }
    }

    /// A shown notification. notify-rust exports its handle type on Linux and
    /// macOS but not on Windows (its `windows` module is private), so outside
    /// Linux the handle travels as the one thing we do with it: wait for its
    /// action. Dropping it drops the handle, as before.
    #[cfg(all(unix, not(target_os = "macos")))]
    type Shown = notify_rust::NotificationHandle;
    #[cfg(not(all(unix, not(target_os = "macos"))))]
    type Shown = Box<dyn FnOnce(&mut dyn FnMut(&str)) + Send>;

    fn show(notification: &notify_rust::Notification) -> notify_rust::error::Result<Shown> {
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            notification.show()
        }
        #[cfg(not(all(unix, not(target_os = "macos"))))]
        {
            notification.show().map(|handle| {
                Box::new(move |on_action: &mut dyn FnMut(&str)| {
                    handle.wait_for_action(|action| on_action(action))
                }) as Shown
            })
        }
    }

    fn is_open_action(action: &str) -> bool {
        // macOS reports the action label; other backends use its id.
        action == "default" || action == "Open"
    }

    impl AlertSink for OsAlertSink {
        fn post(&mut self, alert: &Alert) -> OsOutcome {
            let mut notification = notify_rust::Notification::new();
            notification
                .summary(&alert.title)
                .body(alert.body.as_deref().unwrap_or(""))
                .action("default", "Open");
            #[cfg(target_os = "macos")]
            let _ = notify_rust::set_application(&self.shared.app.config().identifier);
            #[cfg(target_os = "windows")]
            notification.app_id(&self.shared.app.config().identifier);
            let generation = self.shared.begin_post();
            let late = {
                let shared = Arc::clone(&self.shared);
                let id = alert.notification_id.clone();
                let link = alert.open_target();
                move |shown: notify_rust::error::Result<Shown>| {
                    if let Ok(shown) = shown {
                        shared.present(id, generation, link, shown);
                    }
                }
            };
            // Gated: on Linux `show` is a D-Bus round trip with no timeout.
            match self.shared.gate.run(move || show(&notification), late) {
                GateAnswer::NotCalled => OsOutcome::NotCalled,
                GateAnswer::TimedOut => OsOutcome::Unknown,
                GateAnswer::Answered(Err(_)) => OsOutcome::NotDone,
                GateAnswer::Answered(Ok(shown)) => {
                    self.shared.present(
                        alert.notification_id.clone(),
                        generation,
                        alert.open_target(),
                        shown,
                    );
                    OsOutcome::Done
                }
            }
        }

        fn close(&mut self, notification_id: &str) -> OsOutcome {
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                // Gated D-Bus `CloseNotification`.
                close_held(
                    &self.shared.handles,
                    &self.shared.gate,
                    notification_id,
                    |handle| tauri::async_runtime::block_on(handle.close_async()),
                )
            }
            #[cfg(not(all(unix, not(target_os = "macos"))))]
            {
                // notify-rust 4.18's NSUserNotificationCenter and Windows
                // handles expose no close.
                let _ = notification_id;
                OsOutcome::NotDone
            }
        }

        fn end_poll(&mut self) {
            self.shared.gate.end_poll();
        }
    }

    /// Whether this host consumes the delivery feed itself. The webview posts
    /// nothing from the feed when it does.
    #[tauri::command]
    pub(crate) fn notification_feed_native_consumer(app: AppHandle) -> bool {
        app.try_state::<NotificationFeed>().is_some()
    }

    /// The webview hands over the cursor an older build kept in
    /// localStorage. `origin` is the Station origin the cursor belongs to.
    /// Main window only, and off the main thread: it takes the consumer lock.
    #[tauri::command(async)]
    pub(crate) fn notification_feed_adopt_cursor<R: Runtime>(
        window: tauri::WebviewWindow<R>,
        app: AppHandle,
        origin: String,
        cursor: StoredCursor,
    ) -> bool {
        if window.label() != "main" {
            return false;
        }
        let Ok(parsed) = url::Url::parse(&origin) else {
            return false;
        };
        let origin = parsed.origin().ascii_serialization();
        let Some(state) = app.try_state::<NotificationFeed>() else {
            return false;
        };
        state
            .consumer
            .hand_over(init_consumer(&app), &origin, cursor)
    }

    /// The link the last notification click asked for and the Station
    /// origin its alert was read from, once. Main window only.
    #[tauri::command]
    pub(crate) fn take_notification_open_link<R: Runtime>(
        window: tauri::WebviewWindow<R>,
        app: AppHandle<R>,
    ) -> Option<NotificationOpen> {
        if window.label() != "main" {
            return None;
        }
        let state = app.try_state::<NotificationFeed>()?;
        let taken = state
            .open_link
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .take()?;
        (taken.1.elapsed() < OPEN_LINK_TTL).then_some(taken.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGIN: &str = "http://127.0.0.1:4100";
    const SURFACE: &str = "local:desktop-6f1c2d3e-aaaa-4bbb-8ccc-111122223333";

    #[derive(Default)]
    struct FakeSink {
        posted: Vec<Alert>,
        open: HashSet<String>,
        closed: Vec<String>,
    }
    impl AlertSink for FakeSink {
        fn post(&mut self, alert: &Alert) -> OsOutcome {
            self.open.insert(alert.notification_id.clone());
            self.posted.push(alert.clone());
            OsOutcome::Done
        }
        fn close(&mut self, notification_id: &str) -> OsOutcome {
            if self.open.remove(notification_id) {
                self.closed.push(notification_id.to_string());
                OsOutcome::Done
            } else {
                OsOutcome::NotDone
            }
        }
    }

    #[derive(Default)]
    struct MemoryStore {
        saved: Option<HashMap<String, StoredCursor>>,
        /// Every save in order, so a test can see a save the poll's final
        /// commit later overwrote.
        history: Vec<HashMap<String, StoredCursor>>,
    }
    impl CursorStore for MemoryStore {
        fn save(&mut self, cursors: &HashMap<String, StoredCursor>) {
            self.saved = Some(cursors.clone());
            self.history.push(cursors.clone());
        }
    }

    fn alert(seq: u64, id: &str) -> FeedEntry {
        FeedEntry::Alert {
            seq,
            notification_id: id.into(),
            title: format!("Alert {id}"),
            body: Some(format!("Body {id}")),
            urgency: "done".into(),
            link: Some("/?surface=activity".into()),
            at: Some(T0_ISO.into()),
        }
    }
    fn retract(seq: u64, id: &str) -> FeedEntry {
        FeedEntry::Retract {
            seq,
            notification_id: id.into(),
            at: Some(T0_ISO.into()),
        }
    }
    /// When the fixtures' entries were queued, as the server writes it.
    const T0_ISO: &str = "2026-09-25T12:00:00.000Z";
    const T0_MS: u64 = 1_790_337_600_000;
    /// A read at `monotonic_ms`.
    fn mono(monotonic_ms: u64) -> Now {
        Now { monotonic_ms }
    }
    /// A feed the server answered right when the fixtures were queued.
    fn feed(cursor: u64, entries: Vec<FeedEntry>, epoch: &str) -> Feed {
        Feed {
            surface: SURFACE.into(),
            entries,
            cursor,
            epoch: epoch.into(),
            now: Some(T0_ISO.into()),
        }
    }
    fn stored(cursor: u64, epoch: &str) -> StoredCursor {
        StoredCursor {
            surface: SURFACE.into(),
            cursor,
            epoch: epoch.into(),
        }
    }
    fn started(cursor: u64, epoch: &str) -> FeedConsumer {
        FeedConsumer::with_cursors(HashMap::from([(ORIGIN.to_string(), stored(cursor, epoch))]))
    }
    fn ids(sink: &FakeSink) -> Vec<&str> {
        sink.posted
            .iter()
            .map(|alert| alert.notification_id.as_str())
            .collect()
    }

    #[test]
    fn posts_new_entries_and_persists_the_cursor_and_epoch() {
        let mut consumer = started(4, "run-1");
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        assert_eq!(consumer.request(ORIGIN), (4, Some("run-1".into())));
        let applied = consumer.apply(
            ORIGIN,
            &feed(
                6,
                vec![alert(4, "old"), alert(5, "n-1"), alert(6, "n-2")],
                "run-1",
            ),
            false,
            mono(0),
            &mut sink,
            &mut store,
        );
        assert_eq!(applied.posted, 2);
        assert_eq!(ids(&sink), ["n-1", "n-2"]);
        assert_eq!(store.saved.unwrap()[ORIGIN], stored(6, "run-1"));
        assert_eq!(consumer.request(ORIGIN), (6, Some("run-1".into())));
    }

    #[test]
    fn a_persisted_cursor_survives_a_restart_through_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let mut file = CursorFile::in_dir(dir.path());
        let mut consumer = started(1, "run-1");
        let mut sink = FakeSink::default();
        consumer.apply(
            ORIGIN,
            &feed(3, vec![alert(2, "a"), alert(3, "b")], "run-1"),
            false,
            mono(0),
            &mut sink,
            &mut file,
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.path().join(CURSOR_FILE))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600, "the cursor file is owner-only");
        }
        let restarted = FeedConsumer::with_cursors(CursorFile::in_dir(dir.path()).load());
        assert_eq!(restarted.cursor(ORIGIN), Some(&stored(3, "run-1")));
        assert_eq!(restarted.request(ORIGIN), (3, Some("run-1".into())));
    }

    #[test]
    fn a_new_epoch_is_a_restarted_server_whose_entries_are_all_new() {
        let mut consumer = started(40, "run-1");
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        consumer.apply(
            ORIGIN,
            &feed(2, vec![alert(1, "a"), alert(2, "b")], "run-2"),
            false,
            mono(0),
            &mut sink,
            &mut store,
        );
        assert_eq!(ids(&sink), ["a", "b"]);
        assert_eq!(consumer.cursor(ORIGIN), Some(&stored(2, "run-2")));
    }

    #[test]
    fn a_cursor_for_another_surface_is_not_used() {
        let mut consumer = FeedConsumer::with_cursors(HashMap::from([(
            ORIGIN.to_string(),
            StoredCursor {
                surface: "device:other".into(),
                cursor: 1,
                epoch: "run-1".into(),
            },
        )]));
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        let applied = consumer.apply(
            ORIGIN,
            &feed(5, vec![alert(5, "a")], "run-1"),
            false,
            mono(0),
            &mut sink,
            &mut store,
        );
        assert!(applied.waiting);
        assert!(sink.posted.is_empty());
        assert_eq!(consumer.request(ORIGIN), (0, None));
    }

    #[test]
    fn without_a_cursor_it_starts_from_its_first_read_after_the_grace() {
        let mut consumer = FeedConsumer::default();
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        // The backlog an earlier consumer already alerted is not replayed.
        let first = consumer.apply(
            ORIGIN,
            &feed(3, vec![alert(3, "backlog")], "run-1"),
            false,
            mono(1_000),
            &mut sink,
            &mut store,
        );
        assert!(first.waiting);
        // Arrived inside the grace: held, not lost.
        let inside = feed(4, vec![alert(3, "backlog"), alert(4, "during")], "run-1");
        assert!(
            consumer
                .apply(
                    ORIGIN,
                    &inside,
                    false,
                    mono(1_000 + ADOPTION_GRACE_MS - 1),
                    &mut sink,
                    &mut store
                )
                .waiting
        );
        assert!(sink.posted.is_empty());
        let after = consumer.apply(
            ORIGIN,
            &inside,
            false,
            mono(1_000 + ADOPTION_GRACE_MS),
            &mut sink,
            &mut store,
        );
        assert_eq!(after.posted, 1);
        assert_eq!(ids(&sink), ["during"]);
    }

    #[test]
    fn a_handed_over_cursor_is_adopted_so_the_handoff_neither_loses_nor_repeats() {
        let mut consumer = FeedConsumer::default();
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        // The webview posted through seq 2 before the upgrade; 3 and 4 queued
        // while the app was closed.
        let backlog = feed(
            4,
            vec![alert(1, "a"), alert(2, "b"), alert(3, "c"), alert(4, "d")],
            "run-1",
        );
        assert!(
            consumer
                .apply(ORIGIN, &backlog, false, mono(0), &mut sink, &mut store)
                .waiting
        );
        assert!(consumer.hand_over(ORIGIN, stored(2, "run-1")));
        consumer.apply(ORIGIN, &backlog, false, mono(1), &mut sink, &mut store);
        assert_eq!(ids(&sink), ["c", "d"]);
        assert_eq!(consumer.cursor(ORIGIN), Some(&stored(4, "run-1")));
    }

    #[test]
    fn a_handed_over_cursor_never_rewinds_one_the_consumer_already_has() {
        let mut consumer = started(4, "run-1");
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        assert!(
            !consumer.hand_over(ORIGIN, stored(1, "run-1")),
            "a cursor that is not adopted must not be reported as taken"
        );
        consumer.apply(
            ORIGIN,
            &feed(
                4,
                vec![alert(2, "a"), alert(3, "b"), alert(4, "c")],
                "run-1",
            ),
            false,
            mono(0),
            &mut sink,
            &mut store,
        );
        assert!(
            sink.posted.is_empty(),
            "entries the consumer already handled must not post twice"
        );
    }

    #[test]
    fn a_retract_closes_the_alert_this_consumer_posted() {
        let mut consumer = started(0, "run-1");
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        consumer.apply(
            ORIGIN,
            &feed(1, vec![alert(1, "n-1")], "run-1"),
            false,
            mono(0),
            &mut sink,
            &mut store,
        );
        let applied = consumer.apply(
            ORIGIN,
            &feed(2, vec![retract(2, "n-1")], "run-1"),
            false,
            mono(0),
            &mut sink,
            &mut store,
        );
        assert_eq!(applied.closed, 1);
        assert_eq!(sink.closed, ["n-1"]);
    }

    #[test]
    fn a_retract_in_the_same_read_drops_the_alert_before_it_posts() {
        let mut consumer = started(0, "run-1");
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        consumer.apply(
            ORIGIN,
            &feed(2, vec![alert(1, "n-1"), retract(2, "n-1")], "run-1"),
            false,
            mono(0),
            &mut sink,
            &mut store,
        );
        assert!(sink.posted.is_empty());
    }

    #[test]
    fn a_focused_window_consumes_without_posting() {
        let mut consumer = started(0, "run-1");
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        consumer.apply(
            ORIGIN,
            &feed(1, vec![alert(1, "n-1")], "run-1"),
            true,
            mono(0),
            &mut sink,
            &mut store,
        );
        assert!(sink.posted.is_empty());
        assert_eq!(consumer.cursor(ORIGIN), Some(&stored(1, "run-1")));
    }

    #[test]
    fn the_same_alert_is_not_posted_twice_but_changed_content_is() {
        let mut consumer = started(0, "run-1");
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        consumer.apply(
            ORIGIN,
            &feed(1, vec![alert(1, "n-1")], "run-1"),
            false,
            mono(0),
            &mut sink,
            &mut store,
        );
        // A restarted server re-delivers the same content under a new epoch.
        consumer.apply(
            ORIGIN,
            &feed(1, vec![alert(1, "n-1")], "run-2"),
            false,
            mono(0),
            &mut sink,
            &mut store,
        );
        assert_eq!(sink.posted.len(), 1);
        let mut changed = alert(2, "n-1");
        if let FeedEntry::Alert { title, .. } = &mut changed {
            *title = "Needs input".into();
        }
        consumer.apply(
            ORIGIN,
            &feed(2, vec![changed], "run-2"),
            false,
            mono(0),
            &mut sink,
            &mut store,
        );
        assert_eq!(sink.posted.len(), 2);
    }

    #[test]
    fn only_in_app_paths_are_handed_to_a_click() {
        for good in [
            "/",
            "/?surface=activity&session=s-1",
            "/projects/demo?chat=c&dock=open",
            "/notifications",
            "/inbox?openedNotification=n-1&station=env-a",
        ] {
            assert_eq!(in_app_link(Some(good)).as_deref(), Some(good), "{good}");
        }
        for bad in [
            "https://evil.example/",
            "//evil.example/x",
            "/\\evil.example",
            "javascript:alert(1)",
            "relative/path",
            "/a#frag",
            "/a b",
            "/a\nb",
            "/a\u{85}b",
            "",
            // Dot segments that normalize to a protocol-relative `//host`.
            "/..//evil.example",
            "/.//evil.example",
            "/%2e%2e//evil.example",
            "/%2E%2E//evil.example/x?y=1",
        ] {
            assert_eq!(in_app_link(Some(bad)), None, "{bad:?}");
        }
        // The normalized path is what a click navigates to.
        assert_eq!(in_app_link(Some("/a/../b?x=1")).as_deref(), Some("/b?x=1"));
        assert_eq!(
            in_app_link(Some(&format!("/{}", "a".repeat(MAX_LINK_LEN)))),
            None
        );
        assert_eq!(in_app_link(None), None);
    }

    #[test]
    fn a_click_carries_only_a_validated_link() {
        let mut consumer = started(0, "run-1");
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        let mut hostile = alert(1, "n-1");
        if let FeedEntry::Alert { link, .. } = &mut hostile {
            *link = Some("https://evil.example/".into());
        }
        consumer.apply(
            ORIGIN,
            &feed(2, vec![hostile, alert(2, "n-2")], "run-1"),
            false,
            mono(0),
            &mut sink,
            &mut store,
        );
        assert_eq!(sink.posted[0].link, None);
        assert_eq!(sink.posted[1].link.as_deref(), Some("/?surface=activity"));
    }

    #[test]
    fn a_click_names_the_station_origin_its_alert_was_read_from() {
        // Two Stations' feeds read by the same consumer: each click hands
        // the webview the origin that alert came from, so one clicked after
        // switching Stations opens on its own Station, not the active one.
        let mut consumer = FeedConsumer::with_cursors(HashMap::from([
            ("https://a.example".to_string(), stored(0, "run-a")),
            ("https://b.example".to_string(), stored(0, "run-b")),
        ]));
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        consumer.apply(
            "https://a.example",
            &feed(1, vec![alert(1, "n-a")], "run-a"),
            false,
            mono(0),
            &mut sink,
            &mut store,
        );
        consumer.apply(
            "https://b.example",
            &feed(1, vec![alert(1, "n-b")], "run-b"),
            false,
            mono(0),
            &mut sink,
            &mut store,
        );
        let targets: Vec<_> = sink.posted.iter().map(Alert::open_target).collect();
        assert_eq!(
            targets,
            vec![
                Some(NotificationOpen {
                    link: "/?surface=activity".into(),
                    origin: "https://a.example".into(),
                }),
                Some(NotificationOpen {
                    link: "/?surface=activity".into(),
                    origin: "https://b.example".into(),
                }),
            ]
        );
        // The webview reads it as `{ link, origin }`.
        assert_eq!(
            serde_json::to_value(targets[0].as_ref().unwrap()).unwrap(),
            serde_json::json!({ "link": "/?surface=activity", "origin": "https://a.example" })
        );
        // No link, nothing to open.
        let mut linkless = sink.posted[0].clone();
        linkless.link = None;
        assert_eq!(linkless.open_target(), None);
    }

    #[test]
    fn the_route_answer_is_parsed_and_malformed_answers_apply_nothing() {
        let body = format!(
            r#"{{"success":true,"data":{{"surface":"{SURFACE}","cursor":2,"epoch":"run-1","leaseMs":90000,"entries":[
                {{"seq":1,"kind":"alert","notificationId":"n-1","title":"Station","urgency":"done","link":"/","at":"{T0_ISO}"}},
                {{"seq":2,"kind":"retract","notificationId":"n-1","at":"{T0_ISO}"}}]}}}}"#
        );
        let parsed = parse_feed_response(&body).unwrap();
        assert_eq!(parsed.entries.len(), 2);
        assert_eq!(parsed.entries[1], retract(2, "n-1"));
        // An older server sends no `now`.
        assert_eq!(parsed.now, None);
        let with_now = body.replace(
            r#""leaseMs":90000"#,
            &format!(r#""leaseMs":90000,"now":"{T0_ISO}""#),
        );
        assert_eq!(
            parse_feed_response(&with_now).unwrap().now.as_deref(),
            Some(T0_ISO)
        );
        assert!(
            parse_feed_response(r#"{"success":false,"error":"installation_required"}"#).is_none()
        );
        assert!(
            parse_feed_response(r#"{"success":true,"data":{"surface":"s","cursor":1}}"#).is_none()
        );
        assert!(parse_feed_response("not json").is_none());
    }

    /// Answers each post and close from a script per notification id
    /// (posts default to Done, closes to NotDone), recording every attempt.
    #[derive(Default)]
    struct Scripted {
        answers: HashMap<String, VecDeque<OsOutcome>>,
        closes: HashMap<String, VecDeque<OsOutcome>>,
        attempts: Vec<String>,
    }
    impl AlertSink for Scripted {
        fn post(&mut self, alert: &Alert) -> OsOutcome {
            self.attempts.push(alert.notification_id.clone());
            self.answers
                .get_mut(&alert.notification_id)
                .and_then(VecDeque::pop_front)
                .unwrap_or(OsOutcome::Done)
        }
        fn close(&mut self, notification_id: &str) -> OsOutcome {
            self.attempts.push(format!("close:{notification_id}"));
            self.closes
                .get_mut(notification_id)
                .and_then(VecDeque::pop_front)
                .unwrap_or(OsOutcome::NotDone)
        }
    }
    fn scripted(id: &str, answers: &[OsOutcome]) -> Scripted {
        Scripted {
            answers: HashMap::from([(id.to_string(), answers.iter().copied().collect())]),
            ..Scripted::default()
        }
    }

    #[test]
    fn a_refused_entry_is_consumed_and_later_entries_show_in_the_same_poll() {
        let mut consumer = started(0, "run-1");
        let mut store = MemoryStore::default();
        let mut sink = scripted("b", &[OsOutcome::NotDone; 5]);
        let batch = feed(
            3,
            vec![alert(1, "a"), alert(2, "b"), alert(3, "c")],
            "run-1",
        );
        let applied = consumer.apply(ORIGIN, &batch, false, mono(0), &mut sink, &mut store);
        assert_eq!(applied.posted, 2, "a refused post is not counted as shown");
        assert_eq!(sink.attempts, ["a", "b", "c"]);
        assert_eq!(consumer.request(ORIGIN), (3, Some("run-1".into())));
        // The server answers from the cursor on: b is never tried again.
        consumer.apply(ORIGIN, &batch, false, mono(1), &mut sink, &mut store);
        assert_eq!(sink.attempts, ["a", "b", "c"]);
    }

    #[test]
    fn a_timed_out_entry_is_consumed_and_never_shown_again_even_after_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let mut file = CursorFile::in_dir(dir.path());
        let mut consumer = started(0, "run-1");
        let mut sink = scripted("b", &[OsOutcome::Unknown]);
        let batch = feed(
            3,
            vec![alert(1, "a"), alert(2, "b"), alert(3, "c")],
            "run-1",
        );
        consumer.apply(ORIGIN, &batch, false, mono(0), &mut sink, &mut file);
        assert_eq!(
            sink.attempts,
            ["a", "b", "c"],
            "a timeout does not stop the poll"
        );
        assert_eq!(consumer.request(ORIGIN), (3, Some("run-1".into())));
        // Simulated app restart: a fresh consumer from the persisted cursor
        // reads the same server run and shows nothing again.
        let mut restarted = FeedConsumer::with_cursors(CursorFile::in_dir(dir.path()).load());
        let mut after = Scripted::default();
        let applied = restarted.apply(ORIGIN, &batch, false, mono(0), &mut after, &mut file);
        assert!(!applied.waiting);
        assert!(
            after.attempts.is_empty(),
            "re-shown after a restart: {:?}",
            after.attempts
        );
        // Same process, restarted server re-sending the same content: the
        // timed-out alert's content is remembered as shown.
        consumer.apply(
            ORIGIN,
            &feed(1, vec![alert(1, "b")], "run-2"),
            false,
            mono(1),
            &mut sink,
            &mut MemoryStore::default(),
        );
        assert_eq!(sink.attempts, ["a", "b", "c"]);
    }

    #[test]
    fn a_call_not_made_holds_the_cursor_and_nothing_after_it_is_posted() {
        let mut consumer = started(0, "run-1");
        let mut store = MemoryStore::default();
        let mut sink = scripted("b", &[OsOutcome::NotCalled; 3]);
        let batch = feed(
            4,
            vec![alert(1, "a"), alert(2, "b"), retract(3, "x"), alert(4, "c")],
            "run-1",
        );
        for poll in 0..3 {
            consumer.apply(ORIGIN, &batch, false, mono(poll), &mut sink, &mut store);
            // a is consumed; b holds the cursor; nothing after b runs.
            assert_eq!(consumer.request(ORIGIN), (1, Some("run-1".into())));
        }
        assert_eq!(sink.attempts, ["a", "b", "b", "b"]);
        // No save, not even one a later commit overwrote, ever passed b: a
        // quit mid-poll must not persist a cursor beyond the call not made.
        let saved: Vec<u64> = store
            .history
            .iter()
            .map(|cursors| cursors[ORIGIN].cursor)
            .collect();
        assert_eq!(saved, [1], "saves past seq(b) - 1: {saved:?}");
        // The gate calls again: b and everything after it runs, once.
        consumer.apply(ORIGIN, &batch, false, mono(3), &mut sink, &mut store);
        assert_eq!(sink.attempts[4..], ["b", "close:x", "c"]);
        assert_eq!(consumer.request(ORIGIN), (4, Some("run-1".into())));
    }

    #[test]
    fn a_close_not_made_is_retried_and_a_timed_out_close_is_consumed() {
        let mut consumer = started(1, "run-1");
        let mut store = MemoryStore::default();
        let mut sink = Scripted::default();
        sink.closes.insert(
            "n-1".into(),
            VecDeque::from([OsOutcome::NotCalled, OsOutcome::Unknown]),
        );
        let batch = feed(3, vec![retract(2, "n-1"), alert(3, "after")], "run-1");
        consumer.apply(ORIGIN, &batch, false, mono(0), &mut sink, &mut store);
        assert_eq!(sink.attempts, ["close:n-1"]);
        assert_eq!(consumer.request(ORIGIN), (1, Some("run-1".into())));
        consumer.apply(ORIGIN, &batch, false, mono(1), &mut sink, &mut store);
        assert_eq!(sink.attempts, ["close:n-1", "close:n-1", "after"]);
        assert_eq!(consumer.request(ORIGIN), (3, Some("run-1".into())));
    }

    fn queued(seq: u64, id: &str, at: &str) -> FeedEntry {
        let mut entry = alert(seq, id);
        if let FeedEntry::Alert { at: when, .. } = &mut entry {
            *when = Some(at.into());
        }
        entry
    }

    #[test]
    fn stale_entries_are_consumed_without_posting() {
        // Pinned beside the constant: 15 minutes.
        assert_eq!(STALE_AFTER_MS, 900_000);
        let mut consumer = started(0, "run-1");
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        // The server answered at 12:20:00.000Z by its own clock.
        let mut answered = feed(
            4,
            vec![
                queued(1, "old", "2026-09-25T12:00:00.000Z"),
                queued(2, "edge-stale", "2026-09-25T12:04:59.999Z"),
                queued(3, "edge-fresh", "2026-09-25T12:05:00.000Z"),
                queued(4, "new", "2026-09-25T12:19:00.000Z"),
            ],
            "run-1",
        );
        answered.now = Some("2026-09-25T12:20:00.000Z".into());
        let applied = consumer.apply(ORIGIN, &answered, false, mono(0), &mut sink, &mut store);
        assert_eq!(ids(&sink), ["edge-fresh", "new"]);
        assert_eq!(applied.posted, 2);
        // The stale ones are consumed: the cursor passes them.
        assert_eq!(consumer.request(ORIGIN), (4, Some("run-1".into())));
    }

    #[test]
    fn age_is_measured_on_the_servers_clock_not_this_computers() {
        // A Station whose clock is years behind this computer's: by its own
        // clock the entries are a minute old, so they are posted. Measured
        // against this computer's clock they would all be dropped.
        let mut consumer = started(0, "run-1");
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        let mut behind = feed(
            2,
            vec![
                queued(1, "fresh-1", "2001-01-01T00:00:00.000Z"),
                queued(2, "fresh-2", "2001-01-01T00:00:30.000Z"),
            ],
            "run-1",
        );
        behind.now = Some("2001-01-01T00:01:00.000Z".into());
        let applied = consumer.apply(ORIGIN, &behind, false, mono(0), &mut sink, &mut store);
        assert_eq!(ids(&sink), ["fresh-1", "fresh-2"]);
        assert_eq!(applied.posted, 2);

        // A Station whose clock is years AHEAD of this computer's: an entry
        // an hour old by its clock is stale, though "in the future" here.
        let mut ahead = feed(
            3,
            vec![queued(3, "stale", "2099-01-01T00:00:00.000Z")],
            "run-1",
        );
        ahead.now = Some("2099-01-01T01:00:00.000Z".into());
        let applied = consumer.apply(ORIGIN, &ahead, false, mono(1), &mut sink, &mut store);
        assert_eq!(applied.posted, 0);
        assert_eq!(ids(&sink), ["fresh-1", "fresh-2"]);
        assert_eq!(consumer.request(ORIGIN), (3, Some("run-1".into())));
    }

    #[test]
    fn without_the_servers_clock_nothing_is_stale() {
        // An older server sends no `now`: its entries are posted however
        // old they look, rather than judged by this computer's clock.
        let mut consumer = started(0, "run-1");
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        let mut older = feed(
            1,
            vec![queued(1, "ancient", "1999-01-01T00:00:00.000Z")],
            "run-1",
        );
        older.now = None;
        let applied = consumer.apply(ORIGIN, &older, false, mono(0), &mut sink, &mut store);
        assert_eq!(ids(&sink), ["ancient"]);
        assert_eq!(applied.posted, 1);
    }

    #[test]
    fn server_timestamps_parse_exactly_and_anything_else_is_not_stale() {
        assert_eq!(iso_utc_ms(T0_ISO), Some(T0_MS));
        assert_eq!(iso_utc_ms("1970-01-01T00:00:00.000Z"), Some(0));
        assert_eq!(iso_utc_ms("2000-03-01T00:00:00Z"), Some(951_868_800_000));
        assert_eq!(
            iso_utc_ms("2024-02-29T23:59:59.5Z"),
            Some(1_709_251_199_500)
        );
        for bad in [
            "",
            "Z",
            "2026-09-25 12:00:00.000Z",
            "2026-09-25T12:00:00.000",
            "2026-09-25T12:00:00.000+00:00",
            "2026-13-25T12:00:00.000Z",
            "2026-09-25T12:00:00.Z",
            "２026-09-25T12:00:00.000Z",
        ] {
            assert_eq!(iso_utc_ms(bad), None, "{bad:?}");
        }
        // Unreadable or missing on either side, or after the server's now:
        // posted, not dropped.
        let late = "2026-09-25T15:00:00.000Z";
        assert!(is_stale(Some(T0_ISO), Some(late)));
        assert!(!is_stale(Some("garbage"), Some(late)));
        assert!(!is_stale(None, Some(late)));
        assert!(!is_stale(Some(T0_ISO), None));
        assert!(!is_stale(Some(T0_ISO), Some("garbage")));
        assert!(!is_stale(Some(late), Some(T0_ISO)));
    }

    /// Wait until `done` holds, or fail after a deadline (hosts here run at
    /// load 90).
    fn eventually(what: &str, mut done: impl FnMut() -> bool) {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while !done() {
            assert!(
                std::time::Instant::now() < deadline,
                "timed out waiting for {what}"
            );
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }

    /// A call that blocks until released, counting starts and finishes.
    #[derive(Clone)]
    struct Stuck {
        started: std::sync::Arc<std::sync::atomic::AtomicUsize>,
        finished: std::sync::Arc<std::sync::atomic::AtomicUsize>,
        released: std::sync::Arc<Mutex<std::sync::mpsc::Receiver<()>>>,
    }
    fn stuck() -> (Stuck, std::sync::mpsc::Sender<()>) {
        let (release, released) = std::sync::mpsc::channel();
        (
            Stuck {
                started: Default::default(),
                finished: Default::default(),
                released: std::sync::Arc::new(Mutex::new(released)),
            },
            release,
        )
    }
    impl Stuck {
        fn call<T: Send + 'static>(&self, answer: T) -> impl FnOnce() -> T + Send + 'static {
            let this = self.clone();
            move || {
                use std::sync::atomic::Ordering;
                this.started.fetch_add(1, Ordering::SeqCst);
                let _ = this.released.lock().unwrap().recv();
                this.finished.fetch_add(1, Ordering::SeqCst);
                answer
            }
        }
        fn started(&self) -> usize {
            self.started.load(std::sync::atomic::Ordering::SeqCst)
        }
        fn finished(&self) -> usize {
            self.finished.load(std::sync::atomic::Ordering::SeqCst)
        }
    }

    #[test]
    fn the_gate_stops_calling_while_earlier_calls_are_stuck() {
        use std::time::Duration;

        let gate = OsCallGate::new(2, Duration::from_millis(20), 100, 100);
        let (calls, release) = stuck();
        assert_eq!(gate.run(calls.call(()), |()| {}), GateAnswer::TimedOut);
        assert_eq!(gate.run(calls.call(()), |()| {}), GateAnswer::TimedOut);
        eventually("both calls to start", || calls.started() == 2);
        // Two calls are stuck: the breaker makes no third call at all.
        assert_eq!(gate.run(calls.call(()), |()| {}), GateAnswer::NotCalled);
        release.send(()).unwrap();
        release.send(()).unwrap();
        eventually("both calls to finish", || calls.finished() == 2);
        assert_eq!(calls.started(), 2, "the refused call never ran");
        eventually("the gate to reopen", || {
            gate.run(|| 7, |_| {}) == GateAnswer::Answered(7)
        });
    }

    #[test]
    fn a_late_answer_is_handed_over_not_dropped() {
        use std::sync::Arc;
        use std::time::Duration;

        let gate = OsCallGate::new(4, Duration::from_millis(20), 15, 16);
        let (calls, release) = stuck();
        let late = Arc::new(Mutex::new(None));
        let sink = Arc::clone(&late);
        // Blocked until after the timeout has been reported, however the
        // threads are scheduled.
        let answer = gate.run(calls.call("handle"), move |handle| {
            *sink.lock().unwrap() = Some(handle)
        });
        assert_eq!(answer, GateAnswer::TimedOut);
        release.send(()).unwrap();
        eventually("the late answer", || late.lock().unwrap().is_some());
        assert_eq!(*late.lock().unwrap(), Some("handle"));
    }

    #[test]
    fn a_saturated_gate_recovers_then_stops_for_good_at_the_leak_cap() {
        use std::time::Duration;

        // One call at a time; write off after 2 saturated polls; stop after 2 written off.
        let gate = OsCallGate::new(1, Duration::from_millis(20), 2, 2);
        let (calls, release) = stuck();
        assert_eq!(gate.run(calls.call(()), |()| {}), GateAnswer::TimedOut);
        gate.end_poll();
        assert_eq!(gate.run(calls.call(()), |()| {}), GateAnswer::NotCalled);
        gate.end_poll();
        // Two saturated polls: the stuck call is written off and calls resume.
        assert_eq!(gate.leaked(), 1);
        assert_eq!(gate.run(calls.call(()), |()| {}), GateAnswer::TimedOut);
        eventually("the second call to start", || calls.started() == 2);
        gate.end_poll();
        gate.end_poll();
        assert_eq!(gate.leaked(), 2);
        // Leak cap reached: no OS call again, even once the stuck calls return.
        release.send(()).unwrap();
        release.send(()).unwrap();
        eventually("the stuck calls to return", || calls.finished() == 2);
        gate.end_poll();
        assert_eq!(gate.run(|| 7, |_| {}), GateAnswer::NotCalled);
        assert_eq!(calls.started(), 2);
    }

    #[test]
    fn held_handles_drop_the_oldest_first() {
        use std::sync::Arc;
        let mut held = HeldHandles::new(2);
        let post = |held: &mut HeldHandles<i32>, id: &str, value| {
            let generation = held.begin_post();
            held.insert(id.into(), generation, Arc::new(value))
        };
        post(&mut held, "a", 1);
        post(&mut held, "b", 2);
        post(&mut held, "c", 3);
        assert!(held.get("a").is_none());
        // Re-posting b makes it the newest, so c is the oldest now.
        post(&mut held, "b", 4);
        post(&mut held, "d", 5);
        assert!(held.get("c").is_none());
        assert_eq!(held.get("b").as_deref(), Some(&4));
        // A handle replaced under the same id is not removed by the old one.
        let old = Arc::new(9);
        held.remove_if("b", &old);
        assert!(held.get("b").is_some());
    }

    #[test]
    fn an_older_late_answer_does_not_displace_a_newer_handle() {
        use std::sync::Arc;
        let mut held = HeldHandles::new(8);
        let older = held.begin_post();
        let newer = held.begin_post();
        // The newer post answers on time; the older one answers late.
        assert_eq!(
            held.insert("n-1".into(), newer, Arc::new("newer")),
            Kept::Held
        );
        assert_eq!(
            held.insert("n-1".into(), older, Arc::new("older")),
            Kept::Superseded
        );
        assert_eq!(held.get("n-1").as_deref(), Some(&"newer"));
    }

    #[test]
    fn a_retract_before_the_late_answer_closes_the_late_notification() {
        use std::sync::Arc;
        use std::time::Duration;

        let held: Arc<Mutex<HeldHandles<&'static str>>> = Arc::new(Mutex::new(HeldHandles::new(8)));
        let gate = Arc::new(OsCallGate::new(4, Duration::from_millis(20), 100, 100));
        let closed = Arc::new(Mutex::new(Vec::new()));
        let close = |closed: &Arc<Mutex<Vec<&'static str>>>| {
            let closed = Arc::clone(closed);
            move |handle: Arc<&'static str>| closed.lock().unwrap().push(*handle)
        };
        // The show is made and does not answer in time.
        let (calls, release) = stuck();
        let generation = held.lock().unwrap().begin_post();
        let late = {
            let (held, gate, close) = (Arc::clone(&held), Arc::clone(&gate), close(&closed));
            move |handle: &'static str| {
                hold_shown(
                    &held,
                    &gate,
                    "n-1".into(),
                    generation,
                    Arc::new(handle),
                    close,
                );
            }
        };
        assert_eq!(gate.run(calls.call("late"), late), GateAnswer::TimedOut);
        // The retract arrives first: nothing is held yet.
        assert_eq!(
            close_held(&held, &gate, "n-1", close(&closed)),
            OsOutcome::NotDone
        );
        // A post of the same id started after the retract is not affected.
        let after = held.lock().unwrap().begin_post();
        assert_eq!(
            hold_shown(
                &held,
                &gate,
                "n-1".into(),
                after,
                Arc::new("after"),
                close(&closed)
            ),
            Kept::Held
        );
        release.send(()).unwrap();
        eventually("the late notification to be closed", || {
            !closed.lock().unwrap().is_empty()
        });
        assert_eq!(*closed.lock().unwrap(), ["late"]);
        assert_eq!(held.lock().unwrap().get("n-1").as_deref(), Some(&"after"));
    }

    #[test]
    fn a_close_keeps_its_handle_unless_it_was_called() {
        use std::sync::Arc;
        use std::time::Duration;

        let held = Mutex::new(HeldHandles::new(8));
        let hold = |id: &str, value| {
            let mut held = held.lock().unwrap();
            let generation = held.begin_post();
            held.insert(id.into(), generation, Arc::new(value));
        };
        hold("n-1", 1);
        // Breaker open (its one slot is stuck): not called, still held.
        let blocked = OsCallGate::new(1, Duration::from_millis(20), 100, 100);
        let (calls, release) = stuck();
        assert_eq!(blocked.run(calls.call(()), |()| {}), GateAnswer::TimedOut);
        assert_eq!(
            close_held(&held, &blocked, "n-1", |_| {}),
            OsOutcome::NotCalled
        );
        assert!(
            held.lock().unwrap().get("n-1").is_some(),
            "kept for the retried retract"
        );
        // Called and timed out (blocked until released): consumed, released.
        let slow = OsCallGate::new(4, Duration::from_millis(20), 100, 100);
        let (close_calls, close_release) = stuck();
        let closing = close_calls.call(());
        assert_eq!(
            close_held(&held, &slow, "n-1", move |_| closing()),
            OsOutcome::Unknown
        );
        assert!(held.lock().unwrap().get("n-1").is_none());
        // Answered: closed. A long timeout, so a descheduled helper thread
        // on a loaded host still answers in time.
        let answering = OsCallGate::new(4, Duration::from_secs(5), 100, 100);
        hold("n-2", 2);
        assert_eq!(
            close_held(&held, &answering, "n-2", |_| {}),
            OsOutcome::Done
        );
        assert!(held.lock().unwrap().get("n-2").is_none());
        assert_eq!(
            close_held(&held, &answering, "missing", |_| {}),
            OsOutcome::NotDone
        );
        release.send(()).unwrap();
        close_release.send(()).unwrap();
    }

    #[test]
    fn a_re_retract_refreshes_the_tombstones_eviction_order() {
        let mut held: HeldHandles<&'static str> = HeldHandles::new(2);
        let generation = held.begin_post();
        held.tombstone("a");
        held.tombstone("b");
        held.tombstone("a");
        // Past the cap: the least recently retracted ("b") goes, not "a".
        held.tombstone("c");
        assert_eq!(
            held.insert("a".into(), generation, std::sync::Arc::new("a")),
            Kept::Retracted
        );
        assert_eq!(
            held.insert("b".into(), generation, std::sync::Arc::new("b")),
            Kept::Held
        );
    }

    #[test]
    fn the_cursor_is_saved_after_each_consumed_entry() {
        use std::cell::RefCell;
        use std::rc::Rc;
        /// The saved cursor for ORIGIN, visible to the sink.
        struct SharedStore(Rc<RefCell<Option<u64>>>);
        impl CursorStore for SharedStore {
            fn save(&mut self, cursors: &HashMap<String, StoredCursor>) {
                *self.0.borrow_mut() = cursors.get(ORIGIN).map(|stored| stored.cursor);
            }
        }
        /// Records the saved cursor as each OS call starts: what a quit or
        /// crash during that call would resume from.
        struct Recorder {
            saved: Rc<RefCell<Option<u64>>>,
            seen: Vec<Option<u64>>,
        }
        impl AlertSink for Recorder {
            fn post(&mut self, _: &Alert) -> OsOutcome {
                self.seen.push(*self.saved.borrow());
                OsOutcome::Done
            }
            fn close(&mut self, _: &str) -> OsOutcome {
                self.seen.push(*self.saved.borrow());
                OsOutcome::NotDone
            }
        }
        let saved = Rc::new(RefCell::new(None));
        let shared: SharedConsumer<SharedStore> = SharedConsumer::new();
        let mut sink = Recorder {
            saved: Rc::clone(&saved),
            seen: Vec::new(),
        };
        let init = || Some((started(1, "run-1"), SharedStore(Rc::clone(&saved))));
        shared.apply(
            init,
            ORIGIN,
            &feed(
                7,
                vec![alert(2, "n-2"), retract(4, "other"), alert(6, "n-6")],
                "run-1",
            ),
            false,
            mono(0),
            &mut sink,
        );
        // Nothing saved before the first call; then the position just
        // before each next call; the whole read once the poll ends.
        assert_eq!(sink.seen, [None, Some(3), Some(5)]);
        assert_eq!(*saved.borrow(), Some(7));
    }

    #[test]
    fn handed_over_cursors_are_capped() {
        let mut consumer = FeedConsumer::default();
        for index in 0..MAX_STORED_ORIGINS {
            assert!(consumer.hand_over(
                &format!("http://127.0.0.1:{}", 6000 + index),
                stored(0, "run-1")
            ));
        }
        assert!(!consumer.hand_over("http://127.0.0.1:7000", stored(0, "run-1")));
        // Replacing one already offered is still allowed.
        assert!(consumer.hand_over("http://127.0.0.1:6000", stored(1, "run-1")));
    }

    #[test]
    fn a_handover_during_an_uncommitted_read_is_refused_not_lost() {
        use std::sync::mpsc::{channel, Receiver, Sender};
        use std::sync::Arc;
        use std::time::Duration;

        struct Blocking {
            entered: Sender<()>,
            release: Receiver<()>,
        }
        impl AlertSink for Blocking {
            fn post(&mut self, _alert: &Alert) -> OsOutcome {
                let _ = self.entered.send(());
                let _ = self.release.recv();
                OsOutcome::Done
            }
            fn close(&mut self, _notification_id: &str) -> OsOutcome {
                OsOutcome::NotDone
            }
        }
        let shared: Arc<SharedConsumer<MemoryStore>> = Arc::new(SharedConsumer::new());
        let init = || Some((FeedConsumer::default(), MemoryStore::default()));
        let batch = feed(2, vec![alert(2, "n-1")], "run-1");
        let mut idle = FakeSink::default();
        // First read: no cursor, inside the grace.
        let first = shared.apply(
            init,
            ORIGIN,
            &feed(1, vec![], "run-1"),
            false,
            mono(0),
            &mut idle,
        );
        assert!(first.unwrap().waiting);
        let (entered_tx, entered_rx) = channel();
        let (release_tx, release_rx) = channel();
        let applying = {
            let shared = Arc::clone(&shared);
            std::thread::spawn(move || {
                let mut sink = Blocking {
                    entered: entered_tx,
                    release: release_rx,
                };
                // Past the grace: this read starts from its first read and posts.
                shared.apply(
                    || None,
                    ORIGIN,
                    &batch,
                    false,
                    mono(ADOPTION_GRACE_MS),
                    &mut sink,
                )
            })
        };
        entered_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        // The webview's offer lands while that read is posting.
        let taken = shared.hand_over(|| None, ORIGIN, stored(0, "run-1"));
        release_tx.send(()).unwrap();
        applying.join().unwrap();
        assert!(
            !taken,
            "an offer the pending commit will discard must not be reported as taken"
        );
        assert_eq!(
            shared.request(|| None, ORIGIN),
            Some((2, Some("run-1".into())))
        );
    }

    #[test]
    fn the_least_recently_used_origin_is_evicted() {
        let mut consumer = FeedConsumer::default();
        let (mut sink, mut store) = (FakeSink::default(), MemoryStore::default());
        let origin = |index: usize| format!("http://127.0.0.1:{}", 5000 + index);
        for index in 0..MAX_STORED_ORIGINS {
            assert!(consumer.hand_over(&origin(index), stored(0, "run-1")));
            consumer.apply(
                &origin(index),
                &feed(1, vec![], "run-1"),
                false,
                mono(0),
                &mut sink,
                &mut store,
            );
        }
        // Origin 0 is used again, so origin 1 is now the least recent.
        consumer.apply(
            &origin(0),
            &feed(2, vec![], "run-1"),
            false,
            mono(0),
            &mut sink,
            &mut store,
        );
        assert!(consumer.hand_over(&origin(99), stored(0, "run-1")));
        consumer.apply(
            &origin(99),
            &feed(1, vec![], "run-1"),
            false,
            mono(0),
            &mut sink,
            &mut store,
        );
        assert!(consumer.cursor(&origin(0)).is_some());
        assert!(consumer.cursor(&origin(1)).is_none());
        assert!(consumer.cursor(&origin(99)).is_some());
    }

    #[test]
    fn a_blocked_sink_does_not_block_a_handover_or_hold_the_consumer_lock() {
        use std::sync::mpsc::{channel, Receiver, Sender};
        use std::sync::Arc;
        use std::time::Duration;

        struct Blocking {
            entered: Sender<()>,
            release: Receiver<()>,
        }
        impl AlertSink for Blocking {
            fn post(&mut self, _alert: &Alert) -> OsOutcome {
                let _ = self.entered.send(());
                let _ = self.release.recv();
                OsOutcome::Done
            }
            fn close(&mut self, _notification_id: &str) -> OsOutcome {
                OsOutcome::NotDone
            }
        }
        let shared: Arc<SharedConsumer<MemoryStore>> = Arc::new(SharedConsumer::new());
        let init = || Some((started(0, "run-1"), MemoryStore::default()));
        assert!(shared.request(init, ORIGIN).is_some());
        let (entered_tx, entered_rx) = channel();
        let (release_tx, release_rx) = channel();
        let applying = {
            let shared = Arc::clone(&shared);
            std::thread::spawn(move || {
                let mut sink = Blocking {
                    entered: entered_tx,
                    release: release_rx,
                };
                shared.apply(
                    || None,
                    ORIGIN,
                    &feed(1, vec![alert(1, "n-1")], "run-1"),
                    false,
                    mono(0),
                    &mut sink,
                )
            })
        };
        entered_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("the sink was reached");
        // The sink is stalled inside an OS call. A handover must still run.
        let (done_tx, done_rx) = channel();
        {
            let shared = Arc::clone(&shared);
            std::thread::spawn(move || {
                let _ = done_tx.send(shared.hand_over(
                    || None,
                    "http://127.0.0.1:4200",
                    stored(3, "run-1"),
                ));
            });
        }
        let handed = done_rx.recv_timeout(Duration::from_secs(2));
        release_tx.send(()).unwrap();
        let applied = applying.join().unwrap().unwrap();
        assert_eq!(handed, Ok(true), "a handover waited on a stalled OS call");
        assert_eq!(applied.posted, 1);
        assert_eq!(
            shared.request(|| None, ORIGIN),
            Some((1, Some("run-1".into())))
        );
    }

    /// The feed reader itself, against the production host's pinned
    /// listener and authentication middleware (#6019).
    #[test]
    fn the_feed_is_read_over_the_pinned_listener_as_the_enrolled_device() {
        use crate::pinned_host::tests::{station_home, Station};
        use crate::pinned_native_consumer::tests::{
            enrolled_with_custody, pinned_target, recording_listener,
        };
        use crate::pinned_native_consumer::ConsumerTarget;
        let home = station_home();
        let station = Station::start(home.path());
        let enrolled = enrolled_with_custody(home.path());
        let installation = uuid::Uuid::new_v4().to_string();
        let target = pinned_target(&enrolled, "https://127.0.0.1:1");
        let feed = read_feed(&target, &enrolled.credential, &installation, 0, None)
            .expect("the pinned listener answers the feed");
        // The stand-in names the credential that reached it.
        assert_eq!(feed.epoch, "desktop-host");
        // A wrong credential gets nothing back.
        assert!(read_feed(&target, "not-the-credential", &installation, 0, None).is_none());
        // The same credential on the plain listener is refused.
        assert!(read_feed(
            &ConsumerTarget::plain(&station.plain),
            &enrolled.credential,
            &installation,
            0,
            None
        )
        .is_none());
        // A plain listener on the pinned port hears no request.
        let (port, received) = recording_listener();
        let pinned_url = url::Url::parse(target.origin()).unwrap();
        assert!(pinned_url.port().is_some());
        let host = crate::pinned_host::resolve(home.path(), Some(&enrolled.pin))
            .unwrap()
            .on_port(port);
        assert!(read_feed(
            &ConsumerTarget::pinned(host),
            &enrolled.credential,
            &installation,
            0,
            None
        )
        .is_none());
        let text = String::from_utf8_lossy(&received.join().unwrap()).to_lowercase();
        assert!(!text.contains(&enrolled.credential.to_lowercase()));
        assert!(!text.contains("authorization") && !text.contains("/api/notifications"));
    }
}
