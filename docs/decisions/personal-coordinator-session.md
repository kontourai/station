---
status: current
subject: One coordinator Session per person, woken from delivered attention notifications through the conversation inbox
decided: 2026-10-28
evidence:
  - kind: pr
    ref: https://github.com/kontourai/station/pull/4292
  - kind: pr
    ref: https://github.com/kontourai/station/pull/4784
  - kind: doc
    ref: src-server/services/orchestration/coordinator-session.ts
  - kind: doc
    ref: src-server/routes/orchestration/coordinator.ts
  - kind: doc
    ref: packages/contracts/src/coordinator.ts
  - kind: doc
    ref: src-ui/src/lib/productNames.ts
  - kind: doc
    ref: docs/user/houston.md
  - kind: doc
    ref: docs/guides/feature-previews.md
---

# Personal coordinator Session

#3628 gives a person one persistent chat that delegates, is woken when their
work needs them, and brings back results and decisions. The product calls it
**Houston** and its overview **Mission Control**.

## Feature Preview, then a setting

The coordinator was not hardened when it shipped, so it was behind the
default-off `coordinator-session` Feature Preview (**Coordinator chat**). On
2026-12-21 that preview and `project-supervision` became the default-off
`coordinatorChat` Station setting, because each wake is a model call made with
nobody present; a saved on choice carried into it, unless `project-supervision`
was saved off, which holds the setting off until the owner turns it on. While it is off, every
coordinator route but DELETE refuses with `setting_disabled`; the wake records nothing, drops waiting items and
refuses a queued wake at placement (`coordinator_preview_disabled`); the
designated chat gets no coordinator tools or credentials; and Project
supervision, the working picture and the UI are off too. Designations and
notes are kept.
DELETE stays open so a person can withdraw their coordinator from a shared
Station before someone turns the setting back on. The `coordinatorSession`
capability stays static: an off setting answers its own refusal.

## Names

Both names are pending a trademark and collision check. They live in one UI
copy source (`src-ui/src/lib/productNames.ts`). Wire names, routes
(`/api/orchestration/coordinator`), contract identifiers, the capability flag
(`coordinatorSession`), storage tables (`coordinator_*`) and the engine-facing
wake text say `coordinator` or nothing, so a rename changes one file.
Mission Control is Home's page title. The sidebar entry, the Home landmark
and the route still say Home: renaming the navigation is left for after the
names are cleared.

## Designation

One designation per person, keyed by the request principal's user id, with a
conversation designated for at most one person. A second designation is
refused (`coordinator_already_designated`) unless the request says `replace`;
the UI offers that as its own action ("Make this Houston instead"). Only a
person's own request may designate (a request that may be an agent's is
refused), and it needs the same authority as sending to the conversation. The
designation records the person's dispatch actor, which every wake replays.

## Wake source: delivered notifications

Station already decides when a person's work reaches an attention state and
writes a notification for it (approvals, turn completion and failure,
`notify_user`), scoped to the Session's readers. The wake reads that one
stream (`NOTIFICATION_DELIVERED`) instead of hooking each producer: no second
copy of the producers' rules can drift. Only records naming a Session wake
it; a requested stop does not. The person must still be able to read the
Session when the item is recorded.

Self-wakes are excluded by construction: the coordinator's own conversation,
and a delegated child's finished or failed turn, which #3158's delegation
delivery already returns once. #3158 delivers only settled turns, so a child
of the coordinator that needs the person still wakes it. Without the first exclusion, each wake turn ending would write a
"finished" record that woke the coordinator again.

## Bounds

Coalesce for 30 s, at most 12 wakes per rolling hour, 10 items named per wake
and 100 items waiting per person. These are contract constants. The hourly cap
holds items for the next slot rather than dropping them; only the pending cap
refuses, and the item stays in the person's Attention. Each bound has a test
at max + 1.

Dedupe is a 7-day window (`COORDINATOR_WAKE_DEDUPE_WINDOW_MS`), not forever.
Items are keyed by the producer's dedupe tag, which is per turn or per
request, and a notification lives at most a day, so a repeat after the window
can only come from a replay. Keeping every item key forever would grow without
bound to guard against an event the producers don't emit; the window is the
stated guarantee.

## Delivery

The wake records a server-composed `coordinator` sender with an internal actor;
the transcript labels it “Update from Station” rather than attributing it to
the person or another agent. Its Session id is the receiving conversation as
context, not a link to a sending Session.

The wake is a conversation inbox entry (#3568), the path agent wake-ups use:
it waits for a running turn, and placement applies the live continuation's
permission rule. The wake row and its claimed items are committed before the
inbox call, under a key derived from the wake id, so a restart re-submits the
same turn and the inbox accepts it once. An inbox refusal or error that wrote
nothing releases the items and retries after 1, 5, 15 and then every 60
minutes (`COORDINATOR_WAKE_RETRY_DELAYS_MS`); each attempt is a wake row, so
the hourly cap bounds retries too.

Read access to each item's Session is decided at observation, when a wake is
composed or re-sent after a restart, and when the inbox is about to place it.
For a fresh placement, the inbox first resolves any retained delivery key; an
already accepted wake settles as delivered and an uncertain effect stays
unconfirmed, even if access has since changed. The sender policy
(`placementRefusal`) then checks a new send: a wake
naming an unreadable Session is refused there and nothing is sent; its
readable items go back for a fresh wake. The same policy refuses a wake whose
conversation is no longer the coordinator, and one queued longer than
`COORDINATOR_WAKE_QUEUED_MAX_AGE_MS` (24 hours), whose items are not re-sent.
So a wake's text reaches the engine only if, at placement, the person can
still read every Session it names, it is still their coordinator, and it is
at most a day old. The retry attempt and due time are stored, so a restart
resumes the backoff.

When the person replaces or removes the designation, or deletes the
conversation, the wakes still queued in the old conversation's inbox are
withdrawn in one inbox operation (`cancelQueued`: every entry is cancelled
before the conversation is driven again, so none is placed in between), and
the old target's retry timer and backoff are cleared. A wake already being
placed cannot be withdrawn; the placement policy also refuses a retired
target's wake. A designation whose conversation the
person can no longer read counts as absent: it is not shown, and a new
designation replaces it without `replace`.

The person is told what Station can do: the read and write routes return
`delivery`, derived from the current Session. Wakes are `blocked` when the
Session's last turn has ended in the log but its durable turn boundary is
still held (for example, if a terminal lacks its invocation id). It
does not use `hasActiveTurn`, which reads that same boundary and so cannot
tell a stuck one from a running turn; a long turn, an approval wait, or a
Codex retry in progress reads `ready`. `toolsPending` holds while the live Session
started without the Station tools; an engine that cannot carry a coordinator's
tool server (its matrix declares tool servers unsupported, or delivers only a
chat's default Station tools, as Muse and the Copilot SDK do) instead reports
that tools are unavailable. These states follow declared
capabilities and Session events, not an engine-name exception.

## Working picture

The working picture keeps up to 30 short notes per person, each tied to one conversation and classified as in
flight, waiting or finished. Only the bound designated coordinator may update
or remove a note, using Station Control. A wake asks it to read the work before
updating the picture. Reads recheck access to each source; unreadable notes
are withheld and kept, except that a full picture drops the oldest note its
person can no longer read to admit a new one, since no reader can see or
remove it. A note the person can read but the coordinator's narrower scope
cannot stays, and the full picture refuses the new note.
Deleting a conversation removes every person's note about it. Finished notes
stop showing after seven days and are pruned on a later write. A replacement
coordinator inherits the person's picture. Removing the coordinator (DELETE,
not a replacement) keeps the person's notes: while no coordinator is
designated, the person's read returns none and the former coordinator is
refused, and the next designation shows them again. Notes are the
coordinator's account, not a live status or evidence that work is done.

It shipped as the default-off `coordinator-picture` Feature Preview
(**Coordinator working picture**), which also needed Coordinator chat. On
2026-12-18 the owner retired that switch so the notes are part of Coordinator
chat: with Coordinator chat on they are always available, and the option to
run Coordinator chat without notes is gone. The owner waived the remaining
30-day stability window after the December 17 fixes (#6670) and chose to keep
a removed coordinator's notes as described above. A saved choice for the old
switch is ignored. For clients from before the change, a personal Station still
lists `coordinator-picture` in its preview catalog as on and `graduated: true`,
with no writable switch; current Home reads the notes whenever Coordinator chat
shows a designation, and skips them only on an older host that lists its
notes switch off. Enabling Coordinator chat grants no additional access.

## Provisioning and permissions

A coordinator's Sessions request the built-in Station tool servers and their
default auto-approvals on any Agent. Delivery follows each engine's
existing rule: an ACP connection without HTTP MCP support gets an
`engine-capability-absent` receipt instead. This is the same list the
reserved Station role gets, and the person's designation is the opt-in. What
the Agent authored is kept and wins on conflict, its own `autoApprove`
included. A running Claude Session refreshes its own server set before its next
turn. A supported engine without per-Session refresh starts a successor using
the existing continuity path; the restart reason is recorded with the
reservation and shown in the chat after the successor starts. Codex never uses
a host-wide reload. If the engine cannot carry a coordinator's tool server
(above), the designation remains valid and the card and chat explain the limitation. No
other restriction or grant is added.

Station Control and Knowledge servers added solely by designation carry
designation-derived credentials. Each call rechecks the current designation;
removal or replacement revokes those credentials across the conversation's
Sessions. A process-local generation fences a late provider start, including
when the same chat is designated again. An Agent's or Project's independently
authored server keeps its own credential. A Claude Session with an old
designation-derived credential uses a successor on a later re-designation.

## Not in this decision

- Scheduled jobs, PR or CI events and Automations delivering into the
  coordinator (slice 5). The Automations lane will offer the coordinator as a
  default target once it lands.
- Steering a running coordinator turn: wakes always queue.
