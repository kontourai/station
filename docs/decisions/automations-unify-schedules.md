---
status: current
subject: Automations are scheduled work that runs in a conversation, on any engine
decided: 2026-10-28
evidence:
  - kind: issue
    ref: https://github.com/kontourai/station/issues/3439
  - kind: issue
    ref: https://github.com/kontourai/station/issues/565
  - kind: issue
    ref: https://github.com/kontourai/station/issues/890
  - kind: issue
    ref: https://github.com/kontourai/station/issues/3628
  - kind: doc
    ref: src-server/services/scheduling/scheduled-conversation-runs.ts
  - kind: doc
    ref: src-server/services/orchestration/station-turn-handoff.ts
  - kind: doc
    ref: src-server/services/scheduling/__tests__/automation-targets.test.ts
  - kind: doc
    ref: docs/design/automations.md
---

# Automations are scheduled work that runs in a conversation, on any engine

## Decision

The product surface called Schedule is **Automations**. This decision
covers scheduled turns in conversations. [Project schedules](../user/automations.md#project-schedules)
and [GitHub rules](../design/automations.md#observe-only-github-preview) have
their own targets and permissions.

A scheduled chat automation has a trigger, a target and a delivery.

- **Trigger**: the existing scheduler schedule (`cron`, `every` or `at`).
- **Target** (`SchedulerJob.target`): where each run lands. Either an
  existing conversation (`{kind: 'conversation', conversationId}`), or a
  conversation the automation owns (`{kind: 'dedicated', agent, workspace?}`),
  which its first run starts and Station then records.
- **Delivery**: each run is a framed Station turn queued on that
  conversation's inbox under the key `scheduler:<runId>`. It runs on whatever
  engine the conversation runs on (Station engine, Claude Code, Codex, an ACP
  agent), its result is in the conversation, and the normal turn-completion
  notifications fire.

A job with neither a conversation target nor a Project runs a Station-engine
turn and writes its output to a file. New automations from the UI default to a
dedicated conversation when the host advertises `scheduledConversationTarget`.

Agent check-backs (`schedule_wake_up`) keep their storage, limits (24 hours,
3 waiting, 20 per hour) and approval rules, and are presented as automations:
the chat lists its check-backs and the automations targeting it together,
under "Automations". Both hand their turn to the inbox through one function
(`submitStationFramedTurn`). A `propose_job` proposal now targets the chat
that proposed it, so an approved job runs on that chat's own engine.

## Rules

- **Permissions.** On a personal Station only the owner or an agent acting
  for the owner can set up a job that runs. A run acts as the recorded creator
  (`createdBy`), under the conversation's normal approval mode, with no stored
  full-access grant. A job set up with limited device access keeps that limit
  (`createdBy.standing: 'narrowed'`). A run that stops for approval surfaces
  as needs-you.
  A person may target a conversation they may send to; an agent's request may
  target only its own conversation, and never a dedicated one
  (`automation-target-stays-in-own-conversation`). The inbox applies the
  continuation rule again when each run is placed.
- **Acting on a job with a target.** To edit, run or enable it, the owner
  must be able to send to its stored target and any new target. Only the
  creator can use a dedicated target before the chat starts. Station checks
  permission to end the chat when someone disables or deletes the job.
  An agent can act only on jobs targeting its own conversation.
- **Reading runs.** A claim records the target it ran against, including a
  dedicated target's agent and workspace fingerprint. Once that run starts a
  dedicated conversation, Station records the conversation id for that run.
  If that write fails, the unbound fingerprint remains creator-only. Logs, run details and output are admitted against that recorded target, even
  if the job is later retargeted. An agent may read only its own conversation;
  a person must be able to read the recorded conversation. An unstarted
  dedicated target without a conversation is readable only by its creator.
  Run-derived job fields are withheld when they would combine unreadable runs;
  the list of recent outcomes shows such a run as unknown among the readable
  ones. Runs belong to one automation, never to another of the same name.
  Statistics count only readable runs. Older runs with no recorded target
  are readable only by the job's creator who can also read its current target;
  agents cannot read those runs. For a creatorless, untargeted legacy job,
  the local operator retains access to those records.
- **Notifications.** Scheduler failure, fatigue and monitor notifications use
  generic public text and no job-specific metadata, including older stored
  notifications. Scheduler notices have no durable conversation audience, so
  this also applies to untargeted jobs and readers who could see the job.
  Read the admitted job or run for details.
- **Creator.** An edit leaves an existing `createdBy` in place. On a personal
  Station a job marked `wontRun` belongs to someone else or has no known
  creator. The owner can disable or delete it, or choose **Take over** in
  person with at least Standard access. Station skips missed runs and,
  if the old chat is out of reach, starts a dedicated chat with the same
  Agent. See [whose jobs run](../reference/api.md#whose-jobs-run).
- **No replay.** A target refuses a monitor and any `retryCount` above 0. A
  run that may have reached an engine settles `indeterminate` and is never
  repeated; a restart that hands the same key over again gets the inbox's
  existing entry, so a run yields at most one turn. (A crash after the run
  is admitted but before its turn is queued yields none; it is recorded
  indeterminate, not sent.)
  A dedicated target reserves its conversation identity durably before its
  first start. If the start succeeds but its response is lost, a later run
  uses the same identity; changing the dedicated target creates a new intent.
- **Manual retry recovery.** For untargeted jobs, the periodic sweep hands a
  dead owner's advanced, definitely-not-invoked manual retry to the executor
  with its original run and attempt budget. Live or unprovable owners remain
  fenced; a possibly invoked attempt is recorded indeterminate, not replayed.
- **Settlement.** The run waits for its turn's terminal event while the turn
  may work, up to 30 minutes (`AUTOMATION_RUN_POLICY.turnDeadlineMs`). Time it
  waits for a person's answer doesn't count, so the
  schedule goes on saying "Waiting for you" and starts no further run of its
  own meanwhile. A completed turn is a
  success; an aborted or cancelled one, or one that ended in an engine error
  (`runtime.error`, except a Codex error it retries within the turn), is a
  failure; still running at the deadline is indeterminate, and the turn
  continues in the conversation. An ending Station could not store
  (`turnObservationLost`), with no terminal after it, is indeterminate at once.
  An engine that exits without ending the turn makes the run a failure.
- **Capacity.** A targeted run takes a permit from its own pool
  (`SCHEDULER_EXECUTION_LIMITS.maxConcurrentConversationHandoffs`, 4) and
  gives it back once its turn is queued on the conversation, or its dedicated
  conversation has started. Waiting for the turn (a busy chat, an approval)
  holds no permit, so it never delays other jobs.
- **Watermark.** The framed prompt states the last successful run's
  completion time, so recurring work can cover only what changed since.
- **Fatigue.** After 5 failed occurrences in a row the automation is
  disabled and one notification is sent. An occurrence counts once however
  many retry attempts it took, and only after its final attempt settles. A success resets the count, and so does a
  person turning the automation back on (owner decision). The disable and the
  owed notification are one durable transition, checked at startup, on every
  tick and after every failed run, so a crash after the fifth failure, or
  between the disable and the bell, still ends with the job off and one bell.
- **Lateness.** A targeted occurrence more than 6 hours old when Station
  claims it is recorded missed (`skipped: 'late'`), not run and not
  announced; its `missedCount` is every occurrence it passed over. Station only ever claims the latest due occurrence, so an
  `every` schedule shorter than 6 hours is never more than one interval
  late; the cutoff bounds cron, one-time and long-interval schedules after
  Station was off. Legacy jobs keep run-latest-once.
- **Queued too long.** A run that is still in its chat's queue after 30
  minutes, behind an open question or other work, is taken out and recorded
  skipped (`skipped: 'chat-waiting'` or `'chat-busy'`), with its reason in the
  run list. It isn't a failure and sends no notification, so runs of several
  automations in one chat don't pile up and all start after one answer. What an
  earlier process of Station left in a queue is held to the same limit.
- **`notifyStart`** is accepted for compatibility and ignored. The UI does
  not offer it.

Wire names do not change: `/api/scheduler/*`, the MCP tool names, the SDK
`scheduler` client and `SCHEDULER_OPERATOR_SURFACE`. There is no
`station automations` CLI alias: `AUTOMATION_OPERATOR_SURFACE` already uses
`enable`, `disable` and `delete` under that name for GitHub rules.

## Rationale

Scheduled runs called `generateText` on Station-engine agents only, so a job
naming a Claude Code or Codex agent failed with "Agent not found" (#890),
including one a person approved from that agent's own chat. Its output went
to a file nobody opened. Check-backs already reached any engine through the
inbox. Routing scheduled runs the same way makes one model serve both, puts
results where the person already looks, and reuses the inbox's permission
and idempotency rules instead of adding new ones.

## What ships

- Shipped: targets, the conversation runner, fatigue, lateness, the guard
  rule, the capability flag, the Automations page and chat section, and the
  replacement templates.
- Each dedicated target reuses its conversation. Station sends no start
  notification.
- Separate GitHub previews support completed workflow runs and, for poll
  sources, [new issues and pull requests](../design/automations.md#new-issues-and-pull-requests).
  A matching live rule can start a Task when its grants and previews allow it.
- A dedicated target's conversation is recorded only if the target is still
  the one the run started from, so a target edited during the start never
  inherits the old agent's chat.
