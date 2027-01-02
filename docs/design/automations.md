# Station Automations

> **This proposal includes implemented, default-off settings.
> See [#3439](https://github.com/kontourai/station/issues/3439).**
> Current owners are the [Automation contract](../../packages/contracts/src/automation.ts),
> [configuration store](../../src-server/services/automation/automation-store.ts),
> [SQLite ledger](../../src-server/services/automation/automation-ledger.ts),
> [Task action runtime](../../src-server/runtime/automation-actions-runtime.ts), and
> [isolated repair controller](../../src-server/services/automation/repair-controller.ts).
> The [operator routes](../../src-server/routes/operations/automations.ts)
> (#4513) list, create, edit, enable, disable and delete `dispatch-task` and `post-to-thread` rules
> and poll sources, list open episodes, retry an exhausted one and record a
> person's answer at a stepped run's question ([Steps](#steps)); the
> operator repair API does the same setup for isolated-repair rules. The
> original broader proposal below remains a design;
> it does not describe every currently implemented source, file or UI.
> See [bounded agent work](../guides/agent-efficiency.md#run-an-isolated-github-repair)
> for the implemented setup, review, publication and recovery path. Fixtures
> establish caller behavior; container qualification, live model/account use,
> release qualification and broader S5/S6 delivery remain separate evidence.

> **Automation is the umbrella.** Since
> [the automations decision](../decisions/automations-unify-schedules.md),
> Automations is the product surface for scheduled work: a scheduler job with
> an optional target runs each time as a turn in a conversation, on any engine,
> and agent check-backs are listed with it. On a personal Station, only the
> Station owner can set up or start a job. If Station cannot establish that a job is the owner's, it
> waits for the owner to take it over. A job created from a device with
> limited access keeps that limit on each run. The GitHub event
> sources now have the default-off observation and bounded Task-action settings
> described below. An operator API also supports isolated repairs and draft
> publication. Broader sources and full management UI remain proposed. They extend
> the same Automations surface.

> A Standing Agent routine can use the same signed inbound webhook endpoint.
> The operator binds one credential to one routine, which wakes its existing
> home conversation through the scheduler. See [routine setup and signing](../guides/inbound-webhooks.md#wake-a-standing-agent-routine).

Status: **proposal.** It extends the existing
[inbound webhook](../../src-server/routes/webhooks/inbound-webhooks.ts) and
[scheduler](../../packages/contracts/src/scheduler.ts) paths with one model:
event sources feed rules, rules start actions, and episodes and grants bound
what an action may do.

<a id="observe-only-github-preview"></a>

## GitHub automation observations

Enable **GitHub automation observations** in **Settings → Agent runs** on a personal Station. Hosted mode does not offer these observations.
The observation setting makes GitHub API requests but invokes no model,
creates no Task and publishes no branch. The separately enabled actions setting
can dispatch explicitly granted matching rules into bounded Tasks. Sources and rules
remain operator-managed private configuration; enabling the setting alone does
not configure a source or grant an action.

For an enabled `github-webhook` source, Station also receives
[signed GitHub events](../guides/inbound-webhooks.md). A verified Session can
use `watch_workflow_run` or `watch_pull_request` while the GitHub automation
Tasks setting is on. The observations setting alone cannot wake a Session. A check watch needs
a matching head and observed required checks. An unavailable forge read
cannot establish success. The inbox deduplicates pending wakes by delivery
key across a restart. Offline Station instances need a subsequent delivery
or redelivery to observe an event they missed.

A granted `post-to-thread` rule targets an existing conversation of the
Station owner's and can record a recovery notice through `closeOn`. Station
refuses another person's chat, and one whose owner it does not know yet, when
the rule is made, changed or enabled. It asks again at each run, before it
marks the chat, holds it or changes its approval setting. The rule's row then
says that it writes nothing, and why. It waits until the chat has no
other turn. Its time, turn and token limits start with its own turn, so
neither they nor turning the rule off stops anybody else's work there. A rule
whose event grows too old first ends as `no_turn`. An untrusted trigger
retains the automation hold.

The runtime reads its own Station home's `security/automations.json`, validates
both source grants and every rule that is not `off`, and polls on the existing
scheduler tick.
Each source has its own interval (five minutes by default). Disabled settings
perform no polling or ledger allocation. Disabling the setting or changing a
source while its request is in flight discards that request's observations;
turning it off prevents the next operation without deleting retained history.

A poll reads at most 20 completed runs per workflow file, up to four pinned
files, or one repository-wide page when rules do not pin that bounded set.
The poll records `partial` when a page may have more runs and its oldest
returned timestamp is newer than both the previous cursor and the freshness
bound. Complete and partial looks both save the returned coverage cursor
after recording their observations. The cursor can advance to the newest
accepted timestamp or the freshness bound. Fresh valid runs that later
appear on the page are considered even if they are older than the cursor.
The ten-minute overlap filters repeated refusals. Malformed and future-dated
timestamps cannot advance the cursor. Coverage is limited to the pages returned.

`station automation deliveries --limit=50` returns an `AutomationDeliveryPage`:
`deliveries` contains bounded, payload-free records; `polls` shows each observed
source's last poll time, workflow coverage cursor when present, and `ok`,
`partial`, `unauthorized` or `unavailable`. A failed workflow-run poll keeps
its earlier coverage cursor. A failed item poll can keep the prefix it
classified. Configuration and storage errors are explicit failures. This
command requires management access. A disabled setting responds
with `setting_disabled` and its Settings link.

Delivery deduplication, opening/closing episodes and their delivery references
commit together. A failed episode write leaves the delivery retryable after
restart. Repeat observations do not reopen or re-close episodes. An episode here
records rule matching only: it does not establish diagnosis, repair or release
completion. The separate default-off `githubAutomationTasks` setting consumes retained
normalized action intents through the real Task dispatcher and durable inbox.
Signed push ingress and automatic publication remain separate.

### New issues and pull requests

New issue and pull request triggers follow the **GitHub automation
observations** setting, which absorbed their preview on 2026-12-21. Rule
creation, edits and proposals for these types are refused while it is off.
**GitHub automation Tasks** is also required to start a Task. Pending item
intents are held while observations are off and are subject to the usual
authority and freshness checks when they return.

Each enabled source polls the event types used by its `observe` or `live`
rules. Workflow rules still use their pinned workflow run endpoints when
possible. The new streams both read issues. The pull request stream also
reads pull request details. The source credential stays with Station and needs
read access to issues and, for the pull request stream, pull requests. Without
a credential, each new stream polls at most once per 15 minutes. Telltale's
documented per-stream request counts are 11 with a token and 2 without on a
quiet poll, typically 13 for issues and 14 for pull requests with a token when
new items fit on the newest page (4 and 5 without), and at most 35 with a token
or 7 without.

The first poll of an armed stream establishes a baseline without recording
existing items. Each later poll classifies numbers in ascending order. The
creation timestamp determines staleness (72 hours), and items opened in the
same second retain separate identities. Each committed delivery and its
episode, intent and decisions share a transaction with the Telltale cursor
covering the item. The final stream record also covers trailing non-items
after all deliveries commit. A failed intake resumes from the last committed
item. An item dated up to 10 minutes after Station's clock is not yet
classified: the poll stops before it, keeps the cursor at the last committed
item and records a partial look, and a later poll delivers it and everything
numbered after it. An item dated further ahead is refused as `clock_behind`
and passed, and the stream's record says `clock_behind`: if this Station's
clock runs persistently behind, every new item would be lost that way, so the
record names the clock as the cause. Repository replacement or an invalid cursor stops that stream until its rules
are turned off and on again, or the operator starts it again from now
(`POST /automations/sources/:target/streams/:stream/reset`, `station
automation stream-reset`, or **Start again from now** in Settings). That
deletes only a stopped stream's record, so the next look takes a new baseline
and items opened while it was stopped never start runs; any other stream is
refused with `automation_stream_not_stopped`. A 403 or 429 from GitHub in a
new item listing is recorded as `rate_limited` when the answer says the
allowance is used up (`x-ratelimit-remaining: 0`, `retry-after`, a 429, or a
403 whose message names a rate limit or GitHub's older abuse detection), with
`retryAt` from `x-ratelimit-reset` or `retry-after`, and the stream does not
look again before it. Only whole seconds count: an empty or malformed header
is no answer. `retryAt` is at most one hour after the look. Any other 403 is
`forbidden`, usually a credential that cannot read issues or pull requests.
GitHub documents some secondary limits only by their message, so a changed
message would read as `forbidden`. A 404 is `not_found`: GitHub answers it
both for a missing repository and for one the credential cannot see. The
reason is read from GitHub's latest failed answer in the look, so a refusal
a later request got past (Telltale reads a 404 for one numbered item as an
absent item and goes on) does not stand for a look that then failed on
something else. A look that sends no request
because the source's credential binding could not be resolved records
`credential_unresolved`, published as `unauthorized`; GitHub refusing the
credential stays `unauthorized`. Workflow-run looks record `not_found` and
`credential_unresolved` the same way. The source's poll record lists each stream's last
look (workflow runs, issues, pull requests) with a typed reason when it was not
complete, when it is next due, and, for an incomplete new item stream, how
many numbers were still to be classified. Its overall outcome is the most
severe of them, so a failing stream is not hidden by a newer successful look
of another. The next due time is worked out when the record is read, from
the last look and the source's current interval, exactly as the poll decides
it, so a changed interval applies at once; a stopped stream has none. The overall outcome still counts a stream whose rules
were turned off until a tick drops it, and a workflow-run stream's record is
kept after its rules are off (dropping it would replay up to 72 hours of
runs). A scheduler tick
that sees a source, stream or setting disarmed drops the stream's cursor, and
writes nothing when there is none to drop. Re-enabling takes a new baseline.
Restarting with the stream armed resumes the stored cursor. Before each GitHub
request the poll checks only the settings and the scheduler; the source and
its rules are checked before the listing and again before anything it found is
recorded.

A `repository` condition ignores letter case, as GitHub does; every other
field compares exactly. Always state the accepted author associations. Pull request rules can also match draft state, base branch and
fork status. Item identity, URL and creation fields are also available as
specified in the [contract](../reference/contracts.md).
GitHub issue templates can attach labels when an outside contributor opens an
issue, so labels stay outside the event contract with title, body and author
login. These fields never enter a Station event, intent or prompt. Opening
a draft is a single event. Later edits, ready-for-review, closes and merges
cause no additional delivery. Station asks the Agent to check the item's
current state before acting.

Each matching live rule retains one intent per item using the item's GitHub
global ID. A rule that admits anyone beyond an owner, member or collaborator
requires ask approval (the default). Station durably marks its Task's
conversation as untrusted before the Agent starts, so later tool calls take
the untrusted-content permission path. The mark is written under the Task's
first Session, which is the conversation's id and the thread id each engine's
check looks up. If the mark cannot be written, the Agent is not started: the
Task is canceled and its delivery fails with the reason
`untrusted-marks-unavailable`. Source
grants and execution limits still apply.

A later Session of the same conversation (a successor started when the first
cannot take the next turn) has its own thread id, and the mark does not follow
it. No turn runs there: a step never continues in a successor, and a successor
inherits the Task's binding, so every turn sent to it, a person's included,
finds no intent for that Session and is refused. A person who wants to go on
starts new work instead. The rule's approval and budget apply to that one
conversation. So the chat surfaces withhold what would continue the Task's
work in another conversation. That is another Agent, a context reset, an
engine change, and the Task's Dispatch and board Start.

A chat started by an automation rule is held. The rule's runtime records
the start on the Session when it reserves it, before the Agent starts; no
route or client writes that record. The hold reads it through the
conversation's lineage, so a later Session of the same conversation is held
too, and through verified delegation, so a chat the held chat's Agent
delegated to is held with it and counts as its own. A person who presses
Start on a rule's Task starts an ordinary chat: nothing is recorded for it.
It is deliberately strict for chats started by new item triggers; there
is no way yet for the person to release a chat.

A chat begun before this Station recorded rule starts has no record. For
those only, Station asks the rule's own ledger whether the chat's Task and
Session were its start. A ledger that cannot be read answers "not held", so
a person's ordinary Task chat keeps working; only such an older rule chat
loses its hold while the ledger is down. If Station cannot read its own
records of the conversation at all, it answers "held": copies and other
chats' Agents are refused, and a person still works in the chat. The hold
reads no Task record, so deleting the Task does not lift it. If Station
stops between writing the record and starting the Agent, the record stays,
and the Task's next dispatch reuses that Session id, so even a person's
later Start of that Task opens a held chat; the dock shows the chip and
its reason, and that is the side this fails toward.

What is held, whatever the setting state and whatever the client:

- Fork, side chat, and edit and resend answer 403
  `conversation_fork_automation_held` once the caller's read of the source
  is confirmed.
- New Task from the chat (Task shaping), Add to Task (a reference to it on
  any Task but the rule's own), a share link, and Continue on another
  Station answer 403 `automation_chat_held`, after the caller's read.
- Another chat's Agent cannot read its transcript, events, digest, turn
  basis, Task basis, search hits, knowledge records, monitoring rows,
  delegated task or that task's events, cannot wait on it, cannot write an
  assessment or narrative of its turns, and cannot send it work or a thread
  command (a steer, an adoption, an interrupt, a stop, an approval). Each of
  those routes asks once the caller's own read is admitted, so a caller who
  could not read the chat gets the route's own answer. Searches, knowledge
  search (`search_knowledge`) included, leave the held chat's rows out, and
  `list_knowledge_records` and `get_knowledge_record` answer as if it were
  absent. Monitoring history and its live stream leave out the held chat's
  rows, which carry its tool input and output and its reasoning, and the
  content rows a turn with no conversation yet writes without naming one. A job whose
  runs land in the held chat keeps its state and schedule in another chat's
  Agent's job list, without its logs, runs or run output. In another
  Session's Task brief, the held chat keeps its line and state and loses its
  last request and outcome; until the hold is composed, the brief a
  dispatched Session receives withholds every other Session's last turn.
  An Agent request with no caller identity, and a request a paired Station
  forwarded, cannot show the chat is their own, so they are refused too,
  once the read found it. A paired Station's delegation Device is never
  tied to a person, so its requests act as that Device.
- A coordinator chat's wake still names a held chat's Session and its
  state (finished, failed, needs the person), but quotes none of its
  notification title.
- An outside Agent (an MCP client on a person's grant) is not the held
  chat's own Agent: `search_conversations`, `list_active_work` and
  `list_project_activity` leave the held chat out, as they leave out a chat
  outside the grant.
- Its own Agent, and the Agents of its delegates, cannot send work into,
  start, interrupt, rename or delete a conversation other than their own
  chat and its delegates, on this Station or another, or write an
  assessment or narrative of another chat's turn: those answer 403
  `automation_chat_held`. A new chat it starts here is its delegate and is
  held with it, and its delegates' results still reach it.
- It starts no work outside its chat. A rule's own Session acts for no one,
  but a later Session that a person's turn starts in the same conversation
  acts for that person, so the hold, not the role, decides: its Agent
  cannot add, edit, enable or run a scheduled job unless every run lands in
  its own chat, and cannot request an independent review, whose reviewer
  Sessions' receipts any reader of the Project lists. A job it proposes
  exists only once a person approves it.

What is not held:

- Chat titles in lists. A title is taken from the first prompt, and the
  chat's Agent can set it.
- State in lists and the session read model: a claim's note in Project
  activity rows, and a Session's child-work title and progress, last
  runtime error and blocked reason.
- The server log: an Agent reads it only after the person approves that
  read in chat, and the approval says it may contain conversation content.
- Operator configuration tools (`update_agent`, `update_config`,
  `install_skill`, `create_integration` and the like): a later Session of a
  held chat that acts for the operator can use them as any operator chat
  can, except in a turn sent or steered from a device paired with limited
  access, which is refused and told why. They change Station's configuration,
  not another chat.
- The session inventory: attachment names, tool names, output items and
  child Session ids.
- What the chat's own Agent writes to its own Task (summary, records,
  thread replies), to Project memory and the library, and its
  notifications.
- The person's own export of the chat, and whole-home transfer.
- **New chat from this message** and **Save to Project**, which are
  withheld only in the app. The first sends nothing that names the source
  conversation. The second creates a Task from what the person typed, then
  links it back to the chat, and that link is refused.

A person in the app and Station's own server code are never refused.

`GET /api/orchestration/sessions/:threadId/automation-hold` returns
`{ held }` for a Session the caller can read. The client asks for the
Session on screen whatever its id, since a continuation or a delegate has
an ordinary id. A request answered away from its chat (an inbox row, the
attention card, a notification, the request details) asks only about a
Task's Session or a later Session of that conversation, so a list does not
cost a read per row; a delegate's request there shows no note, and Station
still refuses what the hold refuses. Where the chat's state shows (the dock's header and the
Task view), a held chat carries the **Automation chat** chip with one
reason, `AUTOMATION_CHAT_HELD_REASON`. The refused actions stay in their
menus, disabled, with that reason.

The Settings source row counts only the streams armed now, never the
source-wide outcome.

Before running an older Station, delete every new issue and pull request rule
while both GitHub automation Tasks and observations are still on, and let
their intents settle: pending ones are refused on the next scheduler tick, and
running or waiting Tasks finish or can be stopped. An older Station refuses an
automation configuration that names these types, and its action scan stops at
any unfinished intent of these types. Turning the setting off first would hold
pending intents instead of settling them.

### Bounded Task actions

Enable **GitHub automation Tasks** separately from observation. An accepted
match retains its normalized action intent atomically with delivery and episode
state. Dispatch rechecks current source, rule, grant and policy fingerprint;
capacity refusal does not spend an execution attempt. Claims fence concurrent
starts and rule rate limits. The actual provider-start boundary persists the
invocation transition before the effect; uncertain effects retain their original
identity and are not retried as fresh work.

An action is one bounded piece of work: one Task, one Session, one budget.
It may be declared as ordered [steps](#steps); a later step is admitted only
by a person's recorded choice.

The actions setting applies to all rules. While it is disabled,
intake still retains pending Task-action intents for `live` rules, and the
action runtime skips them instead of refusing them. Enabling the setting can
dispatch retained intents whose events are less than 72 hours old, whose policy
fingerprint is unchanged, and whose episode remains open, subject to the other
admission checks. To see what one rule would do without letting it act, use
its `observe` mode (below).

### Per-rule observe mode

Each rule has a `mode` (#4509):

- `off`: intake ignores the rule.
- `observe`: the default for a new rule. Intake evaluates the rule but never
  acts on it.
- `live`: the rule acts, subject to its source grant, the actions or repair
  setting, and every consumer-time check.

A rule stored before this change has `enabled: boolean` instead. The store
reads `false` as `off` and `true` as `live`, and the next write stores `mode`.
A rule that has both fields, or a non-boolean `enabled`, makes the
configuration unreadable, so it fails closed.

Downgrade: after any write by this version, every rule in
`security/automations.json` carries `mode`. An older Station refuses that
key, so it reads the whole configuration as `policy_unavailable`. That fails
closed: its poller logs `Automation policy unavailable; poll skipped`, and
its action consumers find no readable policy, so nothing is polled or
dispatched. That holds until the file is restored or the rules are
hand-edited back to `enabled`. Its validation detail (`rules[N]: unknown field
mode`, `enabled must be a boolean`) is logged server-side only when its
delivery history route is read.

The configuration `schemaVersion` stays `1`. `AUTOMATION_SCHEMA_VERSION`
also versions retained events and intents, so bumping it would invalidate
retained intents. A separate configuration version would only change the
older Station's detail to `unsupported schemaVersion`; it fails closed
either way.

Creating a rule starts observing immediately once its source is enabled and
grants its action. An `observe` rule counts as an evaluable rule, so its
source is polled on its interval, spending GitHub API quota. Each matched run
records a delivery that holds that run's semantic dedupe key. Disable a rule
with `mode: "off"` when you do not want that polling. Set a mode through
`POST /api/isolated-repairs/configuration/enable` with
`{kind:"rule",id,mode,expectedFingerprint}`. `enabled:true` or `false` keeps
its earlier meaning there.

For an `observe` rule, intake checks the match, then the episode, then global
concurrency (`maxConcurrentActions`), then the rule's active limit
(`maxActivePerRule`), then `maxStartsPerHour`. This is not `claimAction`'s
order, which checks concurrency, the active limit and the hourly rate before
episode state. Observe checks the episode first because, for a `live` rule,
an event in an already-open episode never retains an intent at intake, so the
episode is what would stop it first. Observe does not open an episode, take a
claim, consume an attempt, or retain an intent, so neither the native Task
runtime nor the isolated-repair controller can start work for the rule. The
episode check covers two cases:

- an unclosed real episode for the key, for example one left while the rule
  was `live`, gives `episode-indeterminate`, `episode-exhausted` or
  `episode-active`;
- the rule's own observe marker gives `episode-active` for a recurring failure
  after the first `would-start`.

The concurrency and active-limit checks read the claims and active intents of
`live` actions only. An observe rule's `would-start`s never count as active,
so these checks do not model what the rule itself would be running had it
been `live`: two quick failures in different episodes can both record
`would-start` where a `live` rule would have waited on `maxActivePerRule`.
The hourly count includes the rule's invoked `live` starts and its own
earlier `would-start` decisions. A matching `closeOn` clears the
marker. It also closes a real episode the rule left open while `live`, because
a stale episode would suppress the rule's next failure once it is `live`
again; closing starts nothing.

Each matched rule gets one row in `automation_rule_decisions`,
keyed by delivery and rule. The row records the mode, an outcome, an optional
suppression reason, and a snapshot: rule id and name, action kind, Project,
Agent, and episode id. It never holds instructions or event fields. The
outcomes are:

- `would-start` (observe only);
- `suppressed` with a reason;
- `intent-retained` (live: the intent was retained in the same transaction).

`rule-active-limit` and `concurrency-limit` mean the action would have waited
at the time of evaluation; a `live` action held by those limits waits and is
admitted later. `GET /automations/deliveries`, `listAutomationDeliveries` and
`station automation deliveries` return the rows as `decisions` on each
delivery. The delivery's own `ruleId` names the first matching `live` rule
when there is one.

Switching a rule from `observe` to `live` never replays earlier events. None
retained an intent, and the observed delivery still holds its semantic dedupe
key, so a re-poll of the same run records `duplicate`. Only events that arrive
afterwards can act.

The policy fingerprint includes `mode` (see
[Policy changes and the start mandate](#policy-changes-and-the-start-mandate)
for what else it covers). Intake retains intents only for `live` rules, so the
fingerprint of every retained intent encodes `live`. A rule moved to `observe`
or `off` no longer matches its fingerprint, and its pending intents are refused
as `policy_changed`. Both consumers also check `mode === 'live'` directly, and
both refuse a pending intent whose rule was deleted or now names another
action kind (#4575), so restoring the identical rule later never revives it.

Limits and gaps:

- Observe decisions do not evaluate consumer-time checks: the actions or
  repair setting, whether the Project, Agent or repair profile is current,
  and provider admission. A `would-start` means intake-time admission
  passed, not that a Task would have started.
- Observe markers are pruned after the closed-episode retention (31 days),
  while a real episode stays open until `closeOn`.
- Both consumers refuse a pending intent whose rule is not `live` on their
  next tick (`policy_changed`). A consumer whose setting is off does not tick,
  though. If a rule moves to `observe` or `off` and back to `live` while that
  setting stays off, its pending intent keeps a matching fingerprint and can
  still dispatch within its 72-hour window. Disable and re-enable behaved the
  same way before this change.

### Policy changes and the start mandate

The policy fingerprint (#4511) covers only authority-bearing fields. From the
source: its id, repository, whether it is enabled or revoked, and whether it
grants this rule's exact Project, Agent and action. From the rule: its id,
source, mode, matcher and action. A rule's or source's name, the rate limit,
the episode policy, the poll interval, the credential binding and grants for
other Project/Agent pairs are scheduling or cosmetic: changing them never
stops admitted work. An intent retained before #4511 carries the earlier
whole-object fingerprint; it still matches until its rule or source changes in
any way, which then stops it as before.

The Task runtime classifies a change on every recheck (before Task creation,
at provider start, at inbox placement, at turn admission and on each tick):

- **Amendment**: only the action's instructions or budget changed, proven by
  a second fingerprint without those fields that the intent retained at
  intake. The action adopts the new version: a pending action starts its Task
  under it, and a running Session gets the new text as its next turn (an
  internal Automation turn) and continues; the budget supervisor takes the new
  limits at once. An approval-mode change is not an amendment.
- **Revocation**: anything else (the rule deleted, disabled, switched to
  observe or otherwise changed, its [steps](#steps) included; the source
  deleted, disabled or revoked; the grant removed; the GitHub automation Tasks setting turned
  off during an ordinary or stepped run; the Project gone). Automatic
  work stops. Once, the runtime marks the Session `blocked` with the reason,
  which is how it appears in Needs you, moves the Task to `blocked` and keeps
  the reason on the intent.

Turn admission refuses every Automation-originated turn after a revocation,
with the reason. It admits a person's own turn (the server classifies it as
`interactive` from the authenticated client origin, never from the request)
under that person's authority: the turn never runs inside the unattended
principal, the rule's budget supervisor is released, and Ask is recorded when
the rule pinned Auto and no one has chosen a mode for the conversation. The
Session then belongs to the person, durably: no Automation turn is admitted
into it again and no later policy change interrupts it.
The retained Task/Session binding keeps this boundary after an action settles
and after a runtime restart. A missing binding or failed hand-over or approval
write refuses the turn before provider send; it cannot preserve inherited Auto
as a fallback. The person can retry once persistence is available.
For Station Control tools that authority is not lent to the Agent: the
Session's context began with content nobody on the owner's side wrote, such
as a failed run's logs. The Session still acts for no one. While the turn
the person typed is running, it holds one narrow grant: the tools that only
read or write the Session's own Task (`task_summary_update`, `task_record`,
`get_task_brief`, `task_thread_list` and `task_thread_reply`, marked
`ownTask` in the policy table) work on the Task the automation created for
it. Resolving a review thread stays with a person, so `task_thread_resolve`
is not in the grant. Everything else stays refused there, including
automation proposals, Project notes, delegation and messages. The Task brief
is assembled with the Session's recorded owner's read access, as it was when
the automation dispatched it. The
automation's own turns, an engine-opened turn and the time between turns get
no grant. The Task's records name the Session as their author, not the
person.

When an action creates its Task it captures an immutable
`AutomationTaskMandate`: the rule name and id, source, episode (and operator
retry), the fingerprint at start, the normalized event fields and the action
snapshot. `GET /api/tasks/:taskId` and `/graph` return it, with amendments,
any revocation and the hand-over, as `automation` for that exact Task
incarnation; Task Details shows it as "Started by automation". For a
stepped action it also carries `steps`: the run id, the step it is on, and,
while the run waits, the open question with its choices and when the wait
ends. The Task workspace shows that question with the choices as buttons
there and under the Plan's open questions. The isolated
repair controller keeps the strict rule: any authority change refuses or
stops a repair, and it captures the same mandate.

Limits: the hand-over is recognized at turn admission, so a person's message
queued behind a running automation turn takes the Session over when it is
dispatched, not when it is sent. Recording Ask is skipped for an engine with
no approval control.

### Steps

Steps are part of the default-off **GitHub automation Tasks** setting
(`githubAutomationTasks`), which replaced the `automation-steps` and
`github-automation-actions` previews
([#5869](https://github.com/kontourai/station/issues/5869)). A
`dispatch-task` action may declare `steps`: two to four ordered steps,
each with its own instructions. Every step but the last ends in `ask`: a
question and one to four named choices, each of which continues or stops (at
least one continues). The last step ends the run and cannot ask.

Two rules shape it: no new authority and no new engine.

- **One action.** A stepped run is still one Task, one Session and one
  budget, under exactly the mandate its rule's action already has: the same
  `automation-rule` principal and `fullAccessGrant` null (a stepped rule
  states no approval mode; see below). The turn and token budgets count from the action's first turn
  (`firstTurnId`, written once), so they span steps, amendment notices and
  restarts. A rule may not declare more steps than `budget.maxTurns`.
- **Only on an engine that cannot act.** A rule in steps runs only on an
  engine that answers in text and is never offered a tool, so there is
  nothing to execute, approve or keep between steps. Every other engine is
  refused (see "Which engines run a rule in steps").
- **One Session.** Every turn of a stepped run goes to the Session it
  started in, or nowhere (see "One Session").
- **A fixed list.** No branches beyond continue or stop, no loops, no
  expressions. A step's output is never passed on as data: a later step's
  prompt is the rule's own text (the step's instructions, and the question
  and the label of the choice made before it), quoted from the mandate
  captured at start.
- **A later step is admitted only by a person's recorded choice.** The
  runtime asks, from the rule's own text; there is no agent tool for it.

How a run moves:

1. The first turn is the action's instructions, then
   `[Station Automation step 1 of N]` with the first step's instructions,
   then the quoted event data. A step that asks also says to do only that
   step.
2. When a step's turn completes and the step asks, the intent moves to
   `waiting` in the ledger first, and the wait gets an opaque id
   (`wait.id`, 32 hex characters, minted then). Then the runtime writes a
   Task question, authored as the run's Session and marked as the run's own
   (see "The question on the Task"). That open question raises the Task's
   `openQuestionCount`, which is what Home and the Inbox read for Needs you;
   Inbox Task rows also link to the Plan. The list counts only automation waits for the current operator
   or assigned reviewer. It checks the recorded Task incarnation, current
   team and authority on a read-only path. A failed read marks the count
   unavailable. The mutation rechecks the wait before recording any answer.
   While the run waits nothing is armed and no turn is sent, and every turn
   into the Session except a person's own is refused.
3. A person answers through `POST /automations/runs/:runId/answer` with
   `{ waitId, choiceId }` (`station automation answer-step <run-id>
   <wait-id> <choice-id>`, or the choice buttons on the Task). The route
   requires the assigned reviewer for team runs and otherwise the operator
   in person. It records
   the choice on the intent's `wait`, then applies it: the Task question is
   answered with the choice's label, and the run continues or ends.
4. A `continue` choice resumes the run: the intent moves to `queued` at the
   next step, under the same global and per-rule concurrency limits a start
   takes, and the step is submitted to the inbox under its own key,
   `automation:<intentId>:step:<n>`. Placement admits that key only with the
   step's exact prompt, which exists only when the ledger holds a `continue`
   for the step before it. A `stop` choice ends the run as `completed`
   (`step_stop_chosen`).

**An answer names its wait.** Choice ids are unique only within one
question, so a rule may use `yes` at two of them. Every answer therefore
carries the id of the wait it answers. The Task read gives it
(`automation.steps.question.waitId`), the route body requires it, and the
ledger compares it with the open wait inside the transaction that records
the answer. An answer for any other wait (a delayed retry or a stale click
for an earlier question) is refused with 409 `automation_step_wait_stale`;
one that names no wait is refused with 400
`automation_step_wait_required`. Neither changes anything.

**The question on the Task.** Task memory never admits a step. A Session can
write Task records itself, and an answer to a Task question normally wakes
the Task's lead Session, so both are closed for the run's question. What
makes a question the run's own is a mark, not its key:

- The runtime writes it through `TaskMemoryStore.writeAutomationQuestion`,
  which records the run and the wait beside the record
  (`TaskMemoryRecord.automation`). No route, tool or import calls that
  write, and no field of an ordinary write is read as the mark.
- A marked question takes no ordinary record write from a Session or a
  person (`automation-question`), the lead wake skips it, and the Plan shows
  the choice buttons only on the question of the wait that is open now.
- Every other question behaves as before, whatever its key, with the
  setting on or off. The key is only a name:
  `automation-step-<n>-<first 12 characters of the wait id>`.
- The run's question has its own slot: it is neither blocked by nor counted
  against the cap on a Task's open questions, so a Task whose open-question
  slots are full still shows it. A run has one such slot; an earlier wait's
  question that is still open is closed before the next is asked.

The question and its answer on the Task are for people to read; only the
ledger's answer continues a run. An intent body that claims a later step
without a recorded `continue` for each step before it does not decode.

**Which engines run a rule in steps.** A later step is sent into a Session
that waited for a person, possibly for days, across a parked engine or a
Station restart. For an engine that can act, Station would have to show
that the later step is allowed nothing the first step was not: the same
approval level and confinement on the exact execution that receives the
turn, and no permission kept from an earlier answer. No engine adapter can
show that today, so none of them runs a rule in steps:

| Engine | Why it cannot run a rule in steps yet |
| --- | --- |
| Claude | It loads the engine's own settings files, where a stored permission rule allows a tool without asking Station, and a step can change those files. |
| Codex | It sends no approval setting when a parked engine is resumed. |
| ACP engines, OpenCode over ACP | An agent can be made to keep an "always allow", and the record of it is lost when a parked engine is replaced. |
| OpenCode serve, Muse, Copilot | Each can apply a permission the engine or its own configuration holds, which Station cannot narrow. |
| Station agent | It takes no approval setting per run. |
| Another Station (remote task) | Nothing here can show what engine runs there. |

A rule in steps therefore runs only on an engine that can do nothing but
answer in text. No tool is ever offered to the model, so nothing can be
executed, approved or kept, and there is no approval level, confinement or
grant to compare between steps. A stepped rule can draft, summarise and
ask. It cannot change files or run commands. An engine that can act is a
later change with its own proof, starting with Claude run with its
filesystem permission rules ignored.

**Which Agents can run one today.** An Agent that runs on Station's own
engine, with a model from an Ollama or Amazon Bedrock provider a person
saved. Station's own engine offers the Agent its tools, so it declares
nothing and is never the engine of a stepped run. Instead the run's Session
is started on the direct-chat adapter that answers from that saved
provider, and stays there. On that path:

| Of the Agent | Reaches the model? |
| --- | --- |
| Its instructions (`prompt`) | Yes, as the system message (`ollama-adapter.ts`, `bedrock-adapter.ts`: `startSession` takes it from the run's binding, `sendTurn` sends it first) |
| Its model | Yes, resolved against the saved provider when the run is admitted, by the resolver Station's own engine uses (`resolveManagedModelBinding`) |
| Sampling settings (temperature, token limit) | No. The adapters pass a model, the messages and an abort signal, and nothing else |
| Tools, tool servers, skills | No. Neither adapter reads them from a start or a turn |
| The Agent's memory and Station's own guidance | No. The system message is the Agent's instructions alone |
| The Task brief | Yes, in the first turn's text, as for every dispatched Task: the Task's title, goal, document, records and the Project's working configuration, written by Station. It names a tool (`get_task_brief`) that this path cannot call |
| Workspace access | No. The Session records the Project's directory, and nothing can read or write it |
| The Project's Task model and effort defaults | No. The run's model is the Agent's, from its saved provider |
| What earlier steps said | Only while the adapter still holds the Session. These adapters keep a Session's messages in memory, so after Station restarts, or whenever the Session is started again, a later step's request holds the Agent's instructions and that step's prompt and nothing of the earlier steps. The Task's chat still shows them to a person |

An Agent bound to any other engine, or whose model comes from another kind
of provider, cannot run a rule in steps, and the refusal says what such a
rule needs.

How it is enforced, with no engine named outside the adapters:

- **The declaration.** An adapter says it may run stepped rules by declaring
  a ground (`ProviderAdapterMetadata.steppedAutomation`,
  [`stepped-automation.ts`](../../src-server/providers/stepped-automation.ts)).
  The only ground today is `text-only`. No declaration, which is the
  default, means refused. An adapter may also declare the saved model
  provider types it answers from (`modelProviderTypes`); the two
  direct-chat adapters do. Admitting another engine later is one declared
  ground with its guard and its proof; the rule contract, the ledger, the
  answer route and the UI do not change, and nothing stored names the
  ground.
- **Admission.** One question is asked wherever a stepped rule is written
  (`POST` and `PUT /automations/rules`), proposed or confirmed, and started
  ([`stepped-engine.ts`](../../src-server/services/automation/stepped-engine.ts)):
  which engine does the rule's Agent run on here? The dispatch's own start
  resolution answers, on this Station, at that moment. If the Agent runs on
  Station's own engine, its saved model provider is resolved the way that
  engine resolves it, and the adapter that declares that provider's type is
  the run's engine. An engine that would only be chosen later, or that
  cannot be resolved, is refused. At write the answer is 400
  `automation_step_engine_unsupported` with a sentence that says what a rule
  in steps needs, read from the declarations. At start the intent is
  `refused` with `step_engine_unsupported` before any Task exists.
- **Where the engine is chosen, and nowhere else.** Two places. The Task
  dispatch takes a field only the Automation runtime sets
  (`steppedAutomationStart`): the Agent is resolved as for any dispatch, and
  only the engine, the model and the absence of model options differ. And
  the continuation of a turn bound to its own Session (`sameSessionOnly`)
  keeps the engine that Session started on, when its adapter declares it
  serves stepped runs. The Agent resolver itself is unchanged. An unstepped
  rule, a chat, a delegated Session and a scheduled job with the same Agent
  resolve as before.
- **One Session, one engine.** The engine a run starts on is recorded on its
  intent before its Session exists (`stepEngine`: the adapter, the saved
  provider's id, a digest of the provider as saved, the model) and never
  changes. Before a waiting run is resumed, the Agent is resolved again and
  must resolve to the same record. That check waits at most 20 seconds for
  the saved provider; past it the answer is "not yet", the person's choice
  stays recorded, and the next tick asks again.
  When the step's turn is accepted and as it is handed to the provider, the
  Session's engine must be the recorded adapter and the saved provider must
  still be saved, turned on and unchanged. A provider edited, turned off or
  removed while the run waits, or an Agent given another provider, fails the
  run `step_engine_unsupported`: no turn is sent and no prompt leaves.
  Resolving the Agent's current model may read that provider's model list
  first (for an Agent given another provider, the list of the provider it
  has now), the read the rest of Station makes of a saved provider all the
  time. What a Session answers from is decided from one read of the saved
  provider: the row whose digest is checked is the row its client is built
  from.
- **What the Session answers from.** The adapters accept no address and no
  credential for a stepped run. They are handed one resolver, by the
  Automation runtime, that answers for a Session from the run's own record:
  the saved provider's client, built by the provider factory every other
  reader uses (`createLLMProvider`), the model, and the Agent's
  instructions. No caller of a start or a turn can name a provider. A
  stepped run's turn on a Session bound to nothing is refused before any
  request, so it never reaches the adapter's own default server or default
  credentials. In the Session's model launch plan the orchestration service
  names that saved provider as the model connection, at start, on each turn
  and on resume; a Session that is no stepped run's gets exactly what the
  adapter declares. The request itself is made by the client every other
  use of that saved provider makes, so the provider SDK behaves as it does
  for a chat on that provider: the cloud SDK honours a bearer token or an
  endpoint override in the Station host's environment, and a redirect the
  saved endpoint answers with is followed. The host's environment and the
  endpoint a person saved are the operator's own, inside the trust boundary.
- **The guard at the model call.** The `text-only` ground brings its own
  guard, on the line before the model call both engines share
  (`AiSdkLLMProvider.createStream`). On a stepped run's turn, a tool list
  that reached the call, or one about to be sent with it, refuses the call
  before any request is made, and the run fails `step_engine_unsupported`.
  This is evidence about the exact execution that receives the turn: it
  holds whatever was parked, respawned or restarted in between, and
  whatever chose the engine. The orchestration service sends a stepped
  run's turn only under the ground the receiving adapter declares, and to no
  adapter that declares none. A later ground brings its own guard and does
  not remove this one.
- **No approval mode.** These engines take none. A rule in steps that
  states `approvalMode` is refused when it is written (400
  `automation_step_approval_mode_stated`, said before anything about its
  engine). Its run starts with no model options.

The proof that the two engines offer no tool: each turn is one call,
`createStream({ model, messages, signal })`, from the adapter
(`ollama-adapter.ts`, `bedrock-adapter.ts`), and that function builds its
request from the model, the messages, the abort signal, a temperature and a
token limit, and nothing else (`ai-sdk-llm-provider.ts`). Neither adapter
reads a tool server, a skill or Station's own tools from a start or a turn.
The Bedrock adapter has one other way to answer a turn, a callback its
tests use; it is refused on a stepped run.

**One Session.** A step's turn goes to the Session the run started in, or
nowhere. It is checked at three moments:

- The step's inbox entry (and an amendment notice of a stepped run) names
  that Session (`expectedInboxSessionId`). The inbox refuses the entry
  (`conversation_binding_changed`) when the conversation's current Session
  is another one, and placement refuses a stepped run's entry that does not
  carry the pin.
- The continuation resolver receives the same pin, and `sameSessionOnly`. It
  refuses when the conversation's current Session is not the pinned one, and
  (`ConversationSameSessionRequiredError`) wherever it would otherwise start
  a Session, before it reserves a successor, retires anything or starts an
  engine. A lineage that moved after the placement check is caught here: a
  successor that has already started is never selected.
- Turn admission checks once more as the turn is handed to the provider: the
  Session must still be the conversation's current one.

Each of them fails the run with `step_session_ended`, and nothing is sent to
any other Session. A Session that ended while the run waited is still the
conversation's current one, so no id comparison shows it; the resolver's
refusal does.

**What a settled run keeps.** A recorded choice lives on the `wait` until it
is applied. When the run leaves the wait, the answer is moved to
`stepAnswers` in the same ledger transaction: on a `continue`, with the move
to the next step; when the run ends at the wait (a `stop`, or a `continue`
the run never acted on), with the settlement. Each entry holds the step, the
wait id, the choice, the principal and the time, and the Task read lists
them (`automation.steps.answers`, with each choice's label). It does not
depend on the Task's copy of the answer having been written.

Waiting and the budget:

- A waiting run holds its episode but no concurrency slot
  (`maxConcurrentActions`, `maxActivePerRule`). It takes one again to
  resume, and stays waiting, answered, while none is free. The wait ceiling
  keeps counting meanwhile, and the resume itself rechecks it: the ledger
  compares the wait it was asked about and that wait's seven days inside
  the transaction that would queue the step, with a time taken once its
  write lock is held, so neither a check that ends after the ceiling nor a
  wait for another writer lets an answer given in time queue a step. The
  run ends as an expired wait.
- Open stepped runs are capped: `maxWaitingRunsPerRule` (5) for one rule and
  `maxWaitingRuns` (20) for the Station. A stepped run counts from its start
  until it settles (running a step, or waiting), so the number waiting can
  never pass the cap. A stepped run that would pass either is refused at
  start: its intent is `refused` with `step-wait-limit`, its delivery reads
  `suppressed · step-wait-limit`, and its open episode reports
  `startFailure: step-wait-limit` and accepts `retry-episode` once a wait
  has ended. Actions without steps are neither counted nor refused. The
  Station-wide cap is counted per tick of the one runtime that runs
  automations; two processes ticking the same ledger are not supported.
- A tick reads work in flight, waiting runs and pending intents in three
  scans, each bounded on its own, so unanswered waits can never keep pending
  work from being read, or the reverse. What the reader would only skip is
  left out in the query, before any limit applies: the other consumer's
  intents, and pending stepped intents while this setting is off. The
  pending scan reads the oldest pending intent of every rule, then every
  rule's second oldest, and so on, so one rule's backlog cannot hide another
  rule's work.
- The turn limit holds whether or not turns report token usage. Missing
  token telemetry only means the token limit cannot be judged.
- Waiting is not working time: on resume the wall deadline moves later by
  the time waited.
- A wait may last `stepWaitCeilingMs` (7 days), counted from the moment it
  opened, whatever happens after. An answer that is recorded but cannot be
  acted on (no slot is free) does not stop the clock. After it the run fails
  with `step_wait_ceiling` and its Session says so; a recorded choice is
  kept with the settled run.
- Settling a run never depends on Task memory. The ledger settles the run.
  Closing its question is tried at that moment and, if Task memory refuses
  or fails, again on every later tick until it is closed. The operator
  surface reads the ledger, so it shows the run settled at once.
- A stepped run whose start or handoff has an unknown outcome stays
  `indeterminate` and is never replayed. It stops holding an execution slot
  once nothing of it can be running, judged from the Session it reserved,
  which is saved before any provider start: no Session was reserved; or the
  reserved Session has no start or send in flight, no turn its event log
  started and has not ended, no inbox entry of the run still to be sent, and
  the run has been untouched for a minute. A run whose first start lost its
  result has no conversation yet, so no entry of it was ever submitted. The
  intent records the release (`slotReleasedAt`). An action without steps
  holds its slot as before.
- An event older than 72 hours still cannot start work. A stepped run whose
  first turn ran is not stopped as stale afterwards: its wall budget and the
  wait ceiling bound it instead.
- When a step ends with the budget spent (turns, tokens or wall time),
  nobody is asked and the run fails with `step_budget_exhausted`.
- While a question is open, the runtime checks the current budget on each
  tick and before recording an answer. It counts turns and reported tokens
  from the first turn and evaluates the deadline at the start of the wait.
  The ledger saves a budget amendment and its adjusted deadline together.
  If the budget is spent, the runtime retires the question, fails the run
  with `step_budget_exhausted` and refuses a new answer with 409
  `not-waiting`. A recorded Continue stays in history without starting a
  step. A recorded Stop still ends the run as requested.

What ends a waiting run: a `stop` choice; the wait ceiling; any revocation
(steps are authority, so editing a rule's steps is `rule-changed`, and
turning the `githubAutomationTasks` setting off is `steps-preview-disabled`); a
closed or superseded episode, or a Task that is done or canceled; a person
taking over the chat (`person_takeover`); a Session that is no longer the
conversation's current one (`step_session_ended`); an engine that no longer
declares a ground or is no longer the one the run started on
(`step_engine_unsupported`); and stored steps that are
not the rule's (`step_mandate_damaged`). A later answer is refused with
409. An instructions or budget edit keeps the wait open if budget remains.
Station sends no notice turn for an amendment adopted while a run waits.

**The steps a run acts on are the steps the rule states.** The prompts, the
question and what each choice means are read from the mandate captured at
start, while the rule check compares the intent's action. Editing a rule's
steps revokes its runs, so the two step lists are equal for every intent
Station wrote. Wherever the runtime reads a stepped intent it checks that
they are exactly equal (ids, instructions, questions, choices and what they
mean, order). If not, the intent is damaged: the run fails
`step_mandate_damaged` and nothing is asked or sent. Other mandate fields
may still differ through amendments.

Whether a run is a stepped run is decided before its mandate is trusted. Any
one of three says so: the engine record on its intent (`stepEngine`), steps
on its rule's action, or steps on its mandate. For such a run a missing
step list is a difference like any other, and so is a missing mandate once
the run has an engine record or a Session (the mandate is written before
either). A stored mandate that lost its list, or is gone, fails the run
`step_mandate_damaged` at final admission, and the
resolver the adapters ask refuses its Session instead of answering "not a
stepped run", which would hand the turn to an adapter's own default client.

| Reason | State | When | What a person does |
| --- | --- | --- | --- |
| `step_stop_chosen` | `completed` | A person chose a `stop` choice. | Nothing. |
| `person_takeover` | `stopped` | A person sent their own turn into the chat. | Continue in the chat. |
| `step_wait_ceiling` | `failed` | Seven days passed since the wait opened, answered or not. | Retry the episode in Settings if the work is still wanted. |
| `step_engine_unsupported` | `refused` at start, `failed` later | The rule's Agent cannot run steps (it is not on Station's own engine with a model from a provider a text-only adapter answers from), the engine could not be resolved here, the engine is no longer the one the run started on (its provider was edited, turned off or removed, or the Agent was given another), or a tool list reached a text-only model call. | Give the Agent a model from an Ollama or Amazon Bedrock provider and retry the episode, or remove the rule's steps. |
| `step_session_ended` | `failed` | The run's Session is not the conversation's current one, or cannot take a turn as itself. | Start the work again; a step is never sent to another Session. |
| `step_mandate_damaged` | `failed` | The steps stored with the run are not the steps its rule states. | Check the Station's automation data; retry the episode. |
| `step_budget_exhausted` | `failed` | The run reached a turn, token or wall limit before the next step, including a limit lowered while waiting. | Review the Task and adjust the rule before retrying an eligible episode. |
| `step_approval_mode_stated` | `refused` | A stored stepped rule states an approval mode. | Remove `approvalMode` from the rule. |
| `turn_end_not_found` | `failed` | A run in a chat reached its time limit, nothing of it runs there, and the end of its turn isn't recorded. | Look at the chat; the rule can start again. |
| `turn_start_unconfirmed`, `dispatch_response_unknown` | `indeterminate` | A start or a step's turn was handed over and nothing confirmed it. Never sent again. | Look at the Task's chat; resolve the episode in Settings. |

Restart behaviour. Every write involved is idempotent:

| Stopped at | After a restart |
| --- | --- |
| Step turn ended, wait not recorded | The next tick finds the ended turn in the Session's event log, records the wait and writes the question once. |
| Waiting | Nothing is armed or sent. Turns other than a person's are refused. |
| Answer recorded, Task memory not updated | The next tick answers the question and continues. |
| Resumed, step not submitted | The step is submitted once, under its own inbox key. |
| Step turn handed to the engine, outcome unknown | The inbox entry reads `unconfirmed` (the turn key's owner is dead). The intent becomes `indeterminate` (`turn_start_unconfirmed`) and the step is never sent again. It gives up its execution slot once its Session is quiet. |
| Waiting, then a Continue after the restart | The engine is asked again whether it may run steps, the step is sent once, and the guard at the model call applies to it as to every stepped turn. |
| First start invoked, result lost | The intent is `indeterminate` (`dispatch_response_unknown`) with its reserved Session and no conversation. It is never replayed, and gives up its slot once that Session is quiet. |
| Run settled, question still open | The next tick closes the question. |

With the setting off, the rule routes and `propose_automation_rule` refuse
`steps` as they refuse any unknown field. A stored stepped rule still loads;
its pending intents are held, not refused, as the same setting holds
them. A stepped run in flight is revoked, and turning the setting back on
does not revive it.

Downgrade: an older Station refuses the `steps` key in
`security/automations.json` and a `waiting` intent in the ledger, so it
reads the policy as unavailable and starts nothing. That fails closed, and
holds until no rule has steps and no run waits.

**Team responsibility.** With the same Tasks setting on, an operator may bind
a stepped action to a team label, portable Project identity and two distinct
human memberships. The local Project ID must match. The server checks the
owner's execute and the reviewer's approve permissions at the exact stored
revisions. It checks when saving or enabling the rule and during action
admission, supervision and answers. The label confers no authority. The
rule list resolves current names and limits. The Task mandate freezes them
at dispatch alongside the assignment and event. Redelivery retains the
same intent and the same wait.

An answer still needs management scope. For a team run the server requires
the named reviewer's current direct deployment session. Neither an operator
alias nor a delegated credential can substitute for it. The ledger checks
the reviewer ID in the answer transaction. Assignment edits change the
policy fingerprint. Removing and granting access again changes the member
revision. Either stops the old run on its next check, as does losing a source
grant, including a policy that no longer validates. A transfer is a rule
update for future work. An edit cannot drop the assignment. Team runs
exclude automatic completion on recovery and confer no new Task access.
See [team setup and recovery](../user/automations.md#assign-recurring-triage-to-a-team).

Limits and gaps:

- Rules are written as JSON (`station automation rule-create`) or proposed
  by an agent. There is no form for steps.
- The choice buttons are shown to anyone who can open the Task. The server
  accepts answers from the assigned reviewer or, on rules without a team,
  the operator in person. The buttons show
  its refusal otherwise.
- A waiting run whose rule changes is ended by the next tick, or by an
  answer that arrives first; not at the moment of the edit.
- A rule in steps cannot act. On the engines that may run one today it can
  only produce text between its questions.
- The proof that an engine offers no tool is in the two adapters and their
  shared model call. A third text-only adapter would have to show the same
  before it declares the ground; the guard at the model call covers only
  engines that reach the model through that call.
- With the setting off, a stored rule's steps, a waiting run's question and
  its choice buttons are not shown anywhere.
- Every turn of a stepped run asks for a same-Session continuation, its
  first turn included. Actions without steps are placed as before.
- Continuing after a long wait needs the engine to take a new turn in the
  same Session. That has been exercised with the fixture engine only.

### Operator surface

`AUTOMATION_OPERATOR_SURFACE` (#4513) is served under `/automations`, by the
SDK (`packages/sdk/src/client/automations.ts`) and by `station automation`.
Reads (sources, rules, deliveries, episodes) need management access; Station
Control exposes only those four reads. Configuration changes and retries need the operator in
person, the same proof the isolated repair API uses, so an agent session or
Station Control can never create, widen, enable or retry its own triggers.
This surface creates and edits `dispatch-task` rules only, and refuses to
enable a source that grants isolated repair or publication: those keep the
repair surface and its setup checks. Enabling a rule or source and editing a
rule name the configuration fingerprint the operator reviewed; disabling and
deleting narrow authority, need none and stay available while the
observation setting is off. A source can be deleted only once no rule names
it.

`retry-episode` gives an exhausted episode exactly one more attempt: its
attempt ceiling becomes the attempts used plus one, and a new intent (with its
retry count in its identity, so it is a new Task) is retained under the rule's
current policy. It is refused for an indeterminate episode (its earlier effect
is unknown and never replayed), an episode with pending or running work, an
event older than 72 hours, or a rule that is not `live` or no longer granted.
It is also accepted for an `open` episode whose latest intent ended `failed`
or `refused` before anything was invoked (the Agent never started, so the
attempt was not used); the open-episode list marks it `startFailed` and
Settings offers Retry while the rule may act (live, on an enabled source)
and otherwise says the rule is not live. An invoked or `indeterminate`
intent never qualifies. A start that fails before anything is invoked
cancels its Task, so no leftover Task can be started outside the rule's
authority; the retry creates the episode's next Task.

`answer-step` records a person's choice at a stepped run's open question
(`POST /automations/runs/:runId/answer` with `{waitId, choiceId}`). It is the only
thing that admits the run's next step, so it has no Station Control tool. It
is refused for a run that is not waiting, was taken over, already holds a
different answer, or waited past its ceiling, and for a choice the question
does not offer. See [Steps](#steps).

A rule never runs an Agent under a posture it did not state. `approvalMode`
is `ask`, `auto` or `connection-default`, and omitted means `ask`. `ask` and
`auto` are sent to the Agent as stated; before any Task is created the
dispatch's own start resolution is asked whether the Agent takes it (an ACP
connection whose approvals Station answers takes `approvalMode`, as at the
orchestration seam). An Agent that cannot is refused there:
`agent_option_unsupported` for a stated mode, `agent_own_approval_required`
when the rule stated none and the Agent cannot be told `ask`, with text that
the Agent runs under its own approval settings and that the rule must say
so. `connection-default` sends no per-invocation setting, so the Agent's or
its connection's own approval settings apply; only a rule that states it
runs so. The start resolves the Agent again with the same setting, so an
Agent rebound after the check is refused at the start, never started
without one. Settings shows each rule's posture ("Asks before acting", "Agent's own
approval settings"), and an Agent-proposed rule can only be `ask` (a
proposed rule in steps states none: it answers in text). Retry is
not offered for such a refusal until the rule's approval setting or its
Agent changes. A Task whose cancel fails is named on the open episode, and
Retry stays hidden only while that Task is live: the episode list reads the
Task's current status, so it returns once the Task is canceled or done. The
server refuses the retry itself (`task-live`) while the Task a failed start
created is live, reading its status in the same ledger transaction as the
live-work check, so no client can add a second live Task to the episode.

While the Project list cannot be read, or authority cannot be checked, no
automation Task starts and nothing is refused; the warning is logged when
that starts or changes, and Settings shows that automation Tasks are paused,
with what failed (the Project store's message, bounded), until a tick
succeeds. The list is read as a whole, so one unreadable
Project record pauses rules for every Project.

Three limits of pinning a stored slug: any read pins it, including a plain
listing (`station automation rules`), by rewriting the file with the id; on
a read-only directory the pin fails silently and lands on a later read; and
between a read and its pin, a Project replaced under the same slug could
still be named by that read.

A held claim writes its reason to the delivery row as `suppressed(reason)`:
`rate-limited`, `rule-active-limit`, `concurrency-limit` or `episode-active`
while the action waits (the row moves on when it starts), and
`episode-exhausted` or `episode-indeterminate` when it never will. A refused
intent keeps its own reason on the row (`policy_changed`, `stale_event`, `no_turn`,
`admission_refused`), never a generic `policy_unavailable`. A pending intent
whose rule names a Project that no longer exists is refused as
`project_unavailable` (the row's decision keeps the Project value), and the
runtime logs it once for that intent.

There is no `notify` action: it was validated but never executed, so #4513
removed it. A stored grant that lists it drops it on read; a stored `notify`
rule makes the configuration unreadable, which fails closed.

Task creation and Session seeding alone do not start a repair turn. The actions
runtime submits the framed prompt to the existing durable inbox, retaining the
server-issued intent, original turn key and automation-rule principal. Placement
and final provider admission recheck the policy. Startup restores retained
Session restrictions before scheduler polling, including when the actions setting
is disabled; an unreadable recovery journal cannot authorize a turn.
MonitorTaskTurnSupervisor owns
turn, token and wall limits; full-access grants remain absent. Token enforcement
depends on canonical provider usage arriving; missing usage is unknown, not a
hard billing reservation. A completed action records the first turn terminal,
not Task acceptance or successful repair. When that turn ends, completed or
failed, a Task still `in_progress` moves to `review` so a person sees the
result; nothing else would move it, since the Session acts for no person. A
Task in any other status (blocked, done, canceled, or set by a person or the
Agent) keeps it. A person's takeover does not change this: once the
automation's dispatched turn has ended, the Task reads `review` whether or not
a person has since continued the Session, and a person who continues afterwards
works in a Task that already awaits review. A green run closes
the episode and prevents later placement for it.

A native Task rule can opt in to a [standing Task](../user/automations.md#keep-a-recurring-github-workflow-in-one-task).
The rule retains its keyed episode and attempt limits. Each new episode
can dispatch a fresh session under the same Task identity, with workflow
observations retained as Task links. A triage-only rule can opt in to
completion on recovery after a completed agent turn, subject to the Task,
session, and pending review checks.

A first turn a person stops reads `stopped` on the intent and the
delivery, not `failed`; Settings shows "stopped by a person".
Station knows it was a person from the Stop request itself: the
orchestration command route applies Station's person check
(`personCredentialRequest`: an operator credential or session, or a paired
person's device, never a delegation-kind device such as a remote parent
Station, and never a request an Agent may have made). It records the result
as `byPerson` on that turn's `session.stop-settled`. The budget, a
revocation, an engine failure, a restart, or a Stop sent by an Agent never
record it, so they still read `failed`. Either way the Agent ran: the attempt
is used, the episode moves on exactly as after a failure (with one attempt it
reads `exhausted`), and the failed-start Retry is not offered. Two stops by a
person still read `failed`: a Stop that reaches the turn through the owned
cascade (a Session with delegated children), and a person ending the whole
Session (`stopSession`), which writes no Station stop record for the turn.

The wall budget (`maxWallRuntimeMs`) counts time the Agent could be working.
While the Session waits on a person (a blocking approval or input request is
open) the clock is paused. It resumes when the request is answered or the
turn ends. The waits are folded from the Session's persisted
`request.opened`/`request.resolved` events, so nothing else is stored: after a
restart with a request still open, the remaining budget is what it was.
Approval requests have no expiry of their own, and the idle sweep never parks
a Session with a running turn. So an automation Task may wait for a person
for at most `AUTOMATION_PERSON_WAIT_CEILING_MS` (12 hours) in total, long
enough for an approval raised overnight to be answered in the morning. After
that its turn is interrupted with the intent reason `person_wait_ceiling`
and the Session is marked blocked, saying no one answered within 12 hours.
`maxTurns` and `maxTokens` are unchanged.

What the pause costs: while a Task waits on a person it still holds its rule
(`maxActivePerRule` 1) and one of the Station's concurrent action slots
(`maxConcurrentActions`), for up to its wall budget plus 12 hours. Two
unanswered approvals can hold every automation on the Station for that long.
An Agent can lengthen its wall time up to the ceiling by asking blocking
questions, while its turns and tokens stay capped. An engine that never
reports a request as resolved leaves the clock paused until the ceiling.

An unanswered request notifies the way any approval does: the approval card
reaches the owner's devices. For a Session that acts for no person and runs
a Task an automation rule created, the card's body starts with that Task's
title ("Automation: <rule name>", at most 80 characters), so it says which
Task is waiting. The Session's own title is not used: it is derived from the framed
prompt, which quotes untrusted source data.

These Tasks can diagnose the normalized failing run. The quoted `head_sha` is
source evidence, not proof that the execution workspace is that exact checkout.
The current Task dispatcher resolves the Project workspace; source-bound repair
preparation still belongs to the workspace/preparation owner.

### Isolated repair and draft publication

The default-off **Isolated GitHub repairs** setting (`isolatedGitHubRepairs`, which replaced the `isolated-github-repairs` preview) is independent
of ordinary Task dispatch. A source must grant `isolated-repair` to the same
Project/Agent pair as its rule. The rule names an enabled execution profile,
immutable Docker image, explicit model, and provider-request/wall budget. It
creates a canonical Task with a separate durable execution; it does not invent
a native ProviderSession or reuse the native Task dispatcher's token limits.

[Source preparation](../../src-server/services/automation/repair-source.ts) reads
admitted immutable Git objects from the Project's local `origin/main`. It binds
the observed failing SHA separately from that selected repair base. After the
exact owned worker is removed, regular-file bytes and modes produce both the
review patch and the expected published tree. The host never runs Git in the
model-mutated workspace. Protected policy, authority, automation and publisher
paths require owner work outside this repair path.

An operator reviews the exact binding/result digests through the private
[repair API](../../src-server/routes/operations/repairs.ts). Approval completes
the Task but grants no publication. A separate, expiring, single-use grant pins
the review and an enabled App publisher profile; the source must additionally
grant `publish-branch`. The [publisher](../../src-server/services/automation/repair-publisher.ts)
uses GitHub Git Data APIs, rechecks main/base/repository/App identity, and opens
a draft with no autoland label. It never merges or arms auto-merge. App secrets
are materialized only after admission and worker-stop verification. Provider
and App references are separate, and external secret-tool reads are bounded
asynchronous process groups.

A repair that stops blocks its Task and keeps why (`TaskRecord.repairStop`).
Until Station's relay passes on a model request, nothing ran: the attempt ends
as `failed`, its episode closes and the next event starts afresh. After that the
result is unknown and the episode is fenced. On Windows a repair rule cannot go
`live`, and a retained intent is refused as `docker_repairs_on_windows` before a
Task exists or a credential is read.

Unknown worker or publication effects remain indeterminate. Recovery inspects
only the planned container name and exact owner/run labels and never relaunches
an unknown attempt. Explicit operator resolution can release global admission
after ownership and worker stop are settled; it retains unknown-effect evidence,
consumed grants and the no-replay fence. Disabling the setting stops new work;
operator audit, disable, revoke, cancellation, resolution and archival remain
available for cleanup. Setup writes recheck the setting inside their file lock.

The container [qualification command](../guides/agent-efficiency.md#qualify-the-container-boundary)
uses a real pinned CLI and synthetic Responses. The caller fixture uses a real
Task graph and Git source/patch application, with fixture worker and GitHub
transports. Neither establishes live inference/billing or hosted operation.
The ordinary Docker bridge permits outbound traffic; desktop UID mapping remains
unverified. No source or action is enabled by
installation. CI's `QUALIFICATION_REPAIR_AGENT` selector now accepts only
`station` or unset (in-CI `codex` repair is retired); Station's poller is
configured independently and requires no AI key in GitHub CI.

## 1. Problem and constraints

The motivating case is the main-qualification failure. Today an AI repair job
in CI reacts to it. The goal is for Station to react instead: a failing run
becomes a durable, visible Task that an agent works on, with a bounded
attempt and no authority to merge.

Four findings shape the design.

1. **Ingress conflicts with the security contract.** The
   [remote access threat model](../security/remote-access-threat-model.md)
   says Funnel is rejected outright, and the
   [deployment guide](../guides/deployment.md) says not to expose Station
   through Funnel. A GitHub push needs an internet-facing route, so it needs
   an owner-approved threat-model amendment. There is a no-ingress
   alternative: the scheduler already has a GitHub pull monitor
   ([contract](../../packages/contracts/src/external-monitor.ts),
   [service](../../src-server/services/scheduling/external-monitor.ts)).
   Qualification runs after main source changes with an hourly fallback
   (`17 * * * *`). A five-minute poll is a proposed observation cadence,
   not a guarantee of immediate reaction.
2. **The episode model already exists in CI.**
   [`qualification-repair.yml`](../../.github/workflows/qualification-repair.yml)
   and [`qualification-repair.mjs`](../../scripts/qualification-repair.mjs)
   keep one episode per P1 issue marker, keyed by the first failing
   `run.id`, and hand off to Station or a maintainer via `needs-owner` (the
   in-CI `codex` repair/publish jobs are retired; `QUALIFICATION_REPAIR_AGENT`
   accepts `station` or unset, and protected-path validation lives in
   `packages/contracts/src/qualification-repair-policy.mjs`).
3. **"Hook" is taken.**
   [`agent-hooks.ts`](../../src-server/runtime/agents/agent-hooks.ts) is the
   agent lifecycle and tool-approval layer, and git hooks and Claude hooks
   use the word too. This feature is named **Automations**.
4. **New chats started by webhooks are ephemeral.** `listSessionReadModel` excludes
   them and they raise no card alerts (see
   [notification delivery](notification-delivery.md)). A repair must be a
   durable, visible Task, which is the path the external monitor already
   uses.

## 2. What exists

- **Inbound webhook.** Contract:
  [`inbound-webhook.ts`](../../packages/contracts/src/inbound-webhook.ts)
  (`InboundWebhookToken.starts`; omitted means no authority). Route:
  [`inbound-webhooks.ts`](../../src-server/routes/webhooks/inbound-webhooks.ts)
  with headers `x-station-webhook-token`, `-timestamp`, `-nonce` and
  `-signature`. Station keeps the route and hands each request to a
  `webhook` source of [Telltale](https://github.com/kontourai/telltale)
  (`@kontourai/telltale`), which verifies it: a per-token limiter and a
  global budget of 300 unauthenticated attempts, the credential, freshness,
  a 256 KB cap, HMAC over `ts\nnonce\nbody` on the raw bytes, then the
  replay reservation. Telltale stamps the event `untrusted`, from the route
  it entered by. Before Telltale commits the replay key, Station checks the
  payload shape and the token's grants (bound to the token its own lookup
  returned) and emits only the fields it uses; a refusal releases the key.
  For a new chat, Station answers 202 after the turn starts. For a Standing
  Agent routine, Station answers 202 with the run ID once the scheduler claims
  it. The run history records the final outcome. An active run for the same
  routine produces `409 routine_busy`.
  [Authorization](../../src-server/services/webhooks/inbound-webhook-authorization.ts)
  supplies Telltale's credential, replay and audit bindings and keeps the
  grant check.
  [Store](../../src-server/services/webhooks/inbound-webhook-store.ts):
  `security/inbound-webhooks.json` at mode 0600, re-read per request,
  secrets of at least 32 characters, a 5-minute replay ledger (Telltale's
  reserve/extend/commit/release contract, refusing when full) and a
  256-entry audit.
  [Turn starter](../../src-server/routes/webhooks/webhook-turn-starter.ts)
  runs as `LOCAL_OPERATOR_PRINCIPAL_ID` with
  `UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION`, and the turn is ephemeral. It is
  mounted in [`runtime-routes.ts`](../../src-server/runtime/routes/runtime-routes.ts)
  (around line 4122), under the capability `webhook-token:inbound` in
  [`pairing-route-scopes.ts`](../../src-server/security/pairing-route-scopes.ts),
  and counted by the metric `station.webhooks.inbound_requests`. There is no
  settings UI or CLI; configuration is hand-written.
- **Scheduler.** Contract:
  [`scheduler.ts`](../../packages/contracts/src/scheduler.ts)
  (`SchedulerJob`, `SchedulerEvent`, `SCHEDULER_EXECUTION_LIMITS`, and the
  `SCHEDULER_OPERATOR_SURFACE` parity table). Services:
  [`scheduler-ledger.ts`](../../src-server/services/scheduling/scheduler-ledger.ts),
  [`builtin-scheduler.ts`](../../src-server/services/scheduling/builtin-scheduler.ts),
  [`monitor-task-supervisor.ts`](../../src-server/services/scheduling/monitor-task-supervisor.ts),
  [`external-monitor.ts`](../../src-server/services/scheduling/external-monitor.ts).
  Principal context:
  [`unattended-principal-context.ts`](../../src-server/runtime/agents/unattended-principal-context.ts)
  (the shared `AsyncLocalStorage` for server-issued unattended contexts;
  scheduled jobs retain `{kind:'scheduled-job', jobId}`).
- **The monitor Task path.** `onActionableMonitor` in
  [`runtime-route-support.ts`](../../src-server/runtime/routes/runtime-route-support.ts)
  calls
  `createTaskIdempotent(..., `${jobId}:${fingerprint}`)`, then
  `taskDispatcher.dispatch` with `fullAccessGrant: null`, the operator as
  owner, unattributed attribution, a budget envelope and
  `provider: 'task-dispatch'`, so the Task gets a seeded Session and no
  engine starts: nothing on this path sends the Task's prompt as a turn, and
  a Task dispatch naming an Agent but no provider would otherwise start that
  Agent's engine ([#4005](https://github.com/kontourai/station/issues/4005)).
  `POST /scheduler/webhook` is a separate authenticated provider transport
  and stays separate.
- **Authority.** `UnattendedPrincipal` in
  [`types.ts`](../../src-server/runtime/types.ts); standing per-principal
  tool grants in
  [`unattended-grant-store.ts`](../../src-server/services/agents/unattended-grant-store.ts)
  and
  [`unattended-grant-resolver.ts`](../../src-server/services/agents/unattended-grant-resolver.ts);
  `tools.unattendedAutoApprove` in
  [`pre-tool-policy.ts`](../../src-server/runtime/agents/pre-tool-policy.ts);
  the full-access ceiling `DispatchIntent.fullAccessGrant` in
  [`task-dispatcher.ts`](../../src-server/services/projects/task-dispatcher.ts);
  `AppConfig.defaultApprovalMode`, applied at every session start (see
  [server-ordered approval posture](approval-posture-server-ordered.md));
  and attribution through `PrincipalRef` in
  [`principal.ts`](../../packages/contracts/src/principal.ts).
- **Events and notifications.** `SERVER_EVENTS` and the canonical events in
  [`runtime-events.ts`](../../packages/contracts/src/runtime-events.ts); the
  [event bus](../../src-server/services/orchestration/event-bus.ts); and
  [`notification.ts`](../../packages/contracts/src/notification.ts).
- **Ingress.**
  [`public-ingress-origin.ts`](../../src-server/services/tailscale/public-ingress-origin.ts)
  resolves the Serve origin. Automations use it only for that address; its
  separate owned-origin answer feeds browser-origin admission, not automation
  authority.

## 3. Model

S1 proposes a new contract subpath, `@kontourai/station-contracts/automation`,
in a new `automation.ts` file under
[`packages/contracts/src/`](../../packages/contracts/src/). It would hold
types and constants only; validators would live in a new `automation/`
directory under [`src-server/services/`](../../src-server/services/).

- `AutomationSourceKind` is `'github-webhook' | 'github-poll' |
  'station-webhook' | 'scheduler' | 'station-event'`.
- `GitHubWebhookSource` is `{ id; kind: 'github-webhook'; name; secret
  (local-only); repository (owner/repo); enabled?: true; revokedAt?;
  grants?: AutomationGrant[] }`.
- `AutomationGrant` is `{ projectId; agentId; actions: readonly
  AutomationActionKind[] }`. Omitted means no authority, the same rule as
  `starts` on an inbound webhook token.
- A grant's or an action's `projectId` accepts a Project's id or its slug.
  The [store](../../src-server/services/automation/automation-store.ts)
  resolves it to the id on every read and stores the id on every write, so
  each reader compares ids. A rule or grant stored with a slug keeps working:
  the first read that resolves it writes the id back through the normal
  mutation path, so a later Project created with the same slug never
  inherits it. A value that is one Project's id and another's slug names the
  Project with that id. Creating or editing a rule or grant that names no
  Project is refused with the value quoted; if the Project list cannot be
  read the write is refused as unavailable (503). The action runtime holds
  the id and creates the Task with that Project's slug, the identity
  TaskGraph and the Agent start resolve a Project by.
- `AutomationEvent` is `{ schemaVersion: 1; eventId; sourceId; sourceKind;
  type (for example `'github.workflow_run.completed'`); deliveryId?;
  semanticKey; occurredAt; receivedAt; fields: Readonly<Record<string,
  string>> }`. Fields are allow-listed and normalized only.
- `AutomationMatcher` is `{ type; where: Record<string, string | readonly
  string[]> }`. Each entry compares a string or any member of a string list.
  The base `repository` ignores ASCII case. Other fields compare exactly.
- `AutomationAction` is `{ kind: 'dispatch-task'; projectId; agentId;
  instructions; approvalMode?: 'ask' | 'auto'; budget: AutomationBudget;
  steps?: AutomationStep[] }` or `{ kind: 'isolated-repair'; … }`. (A
  proposed `notify` action was removed by #4513; `publish-branch` is a
  grant, not a rule action.)
- `AutomationStep` is `{ id; instructions; ask?: { question; choices: { id;
  label; next: 'continue' | 'stop' }[] } }` (#5869; see [Steps](#steps)).
  The choice field is `next`, not `then`: an object with a `then` property
  reads as a thenable.
- `AutomationEpisodePolicy` is `{ keyFields: string[]; closeOn?:
  AutomationMatcher; maxAttempts: number }`, where `maxAttempts` defaults
  to 1.
- `AutomationRule` is `{ id (server-issued); name; mode: 'off' | 'observe' |
  'live'; sourceId; match; episode?; action; rateLimit: { maxStartsPerHour }
  }`. A pre-#4509 `enabled: boolean` is read as `off`/`live`; see
  [Per-rule observe mode](#per-rule-observe-mode).
- Constants: `AUTOMATION_EXECUTION_LIMITS`,
  `GITHUB_AUTOMATION_EVENT_ALLOWLIST`, a closed `AutomationDeliveryOutcome`,
  and `AUTOMATION_OPERATOR_SURFACE` (API, CLI and MCP parity, like the
  scheduler's table).

### Fit with what exists

This introduces no contract break.

- Inbound webhooks keep their route, headers, payload and `starts`. After
  authorization they also record an `AutomationEvent` (source kind
  `station-webhook`) in the shared ledger, and they stay ephemeral. A later,
  additive `InboundWebhookToken.rules?` can attach rules.
- Scheduler jobs stay `SchedulerJob`s; they are already schedule-source
  rules, and are the automations users see today. A job's `target` (an
  existing or dedicated conversation) is the delivery an `agent-turn` rule
  action would reuse: a framed Station turn on the conversation's inbox, as
  [ScheduledConversationRuns](../../src-server/services/scheduling/scheduled-conversation-runs.ts)
  sends it. `SchedulerEvent`s such as `job.failed` become `station-event`
  sources for a future notification action. A job with a `projectId` (#5070) instead runs each
  time as a new Task in that Project
  ([ScheduledProjectRuns](../../src-server/services/scheduling/scheduled-project-runs.ts)),
  and is not claimed while the Project is paused or archived.
- The monitor Task path is generalized, not copied:
  `MonitorTaskDispatchIntent` becomes `UnattendedTaskEnvelope`, and
  `runWithScheduledPrincipal` becomes `runWithUnattendedPrincipal`.
- Migration is additive only: `security/automation-sources.json`, the rules,
  and the ledger.

## 4. GitHub sources

### Push (`github-webhook`)

`POST /api/webhooks/github/:sourceId` is an exact leaf under a new
`webhook-github` capability. It reuses the global unauthenticated budget and
the noise aggregator. In order:

1. Read the raw body with a bound first, and refuse anything that is not
   `application/json`.
2. Verify `X-Hub-Signature-256` (`sha256=<hex>`) as HMAC-SHA256 over the raw
   bytes with the source secret, using `timingSafeEqual` after a length
   check. Never accept the SHA-1 `X-Hub-Signature`.
3. Parse JSON only after verification, and require
   `repository.full_name === source.repository`.

Deduplication: a transport ledger keyed by `sha256(sourceId,
X-GitHub-Delivery)` is kept for 7 days, which exceeds GitHub's 3-day
redelivery window. A duplicate gets `200 {duplicate:true}`. The semantic key
is `workflow_run:<id>:<run_attempt>:<action>`. Events whose signed
`workflow_run.updated_at` is more than 72 hours old are refused.

Responses: `ping` returns 200. A type that is not allow-listed returns 200
with outcome `ignored`, so GitHub does not disable the hook. The allow-list
starts as `{ workflow_run: ['completed'] }`. GitHub expects an answer within
10 seconds, so Station persists the event and the match decision, answers
202, and dispatches asynchronously.

### Poll (`github-poll`)

This is the owner-recommended first source (section 9, decision 1). It is a
monitor kind over the existing external monitor and feeds the same
normalizer. It needs no ingress.

Station's scheduler tick still owns timing, setting checks and the ledger's
poll state; the listing goes through the external monitor's transport and
credential path. Telltale's `githubPollStep` returns fresh valid runs and
the next coverage cursor. Station's ledger dedupes repeated runs by source,
run ID and attempt across restarts. Retention for accepted deliveries is
seven days, which exceeds the 72-hour freshness window.

Telltale keeps GitHub's spelling of the base `repository`. Source checks and
rule conditions on that field ignore ASCII letter case. A source configured
as `Owner/Repo` now admits runs for `owner/repo`. Earlier versions refused
those runs as `wrong_repository`. A matching live rule can now start a Task
when its action setting and grants allow it. Configure isolated repairs with
GitHub's exact spelling in the source, profiles and Project origin.
Execution requires the profile to match the source and the Project origin
exactly. Publication also checks the exact spelling returned by GitHub.

Telltale adds
`run.head_repository_id` as a decimal string when GitHub supplies a valid ID.
`run.cross_repository` is the string `"false"` only when the head and base
repository IDs and names establish that they are the same repository. Fork
runs and runs with unproven provenance carry `"true"` and omit
`run.head_branch`. A branch rule therefore misses fork runs even if the fork
uses the same branch name.

### The qualification rule

- `workflow.path` is `.github/workflows/main-qualification.yml`. Match the
  path, not the name.
- `run.head_branch` is `main`.
- The existing rule also checks that `run.head_repository` equals the
  source repository.
- `run.event` is one of `schedule`, `workflow_dispatch`.
- `run.conclusion` is one of `failure`, `timed_out`.
- `closeOn` is the same matcher with `conclusion` `success`.

### What the agent is told

The message has the operator's instructions first. Then it states, as a fixed
sentence, that the following block is untrusted event data, not instructions.
Then comes a fenced JSON block with only these fields: `repository`,
`workflow.path`, `run.id`, `run_attempt`, `conclusion`, `event`, `head_sha`
(`/^[0-9a-f]{40}$/`), `html_url` (which must equal
`https://github.com/<repo>/actions/runs/<id>`) and `episodeId`. Each string
is at most 256 characters and the block is at most 4 KB. The message never
includes `display_title`, `head_commit.message` or any other actor-supplied
text. The agent fetches logs itself with `gh`.

## 5. Authority

- **Principal.** Add `{ kind: 'automation-rule', ruleId }` to
  `UnattendedPrincipal`. A recreated rule is a new principal. The session
  owner is `LOCAL_OPERATOR_PRINCIPAL_ID` with
  `UNATTRIBUTED_AGENT_OWNER_ATTRIBUTION`. Standing tool grants come from the
  unattended-grant store, keyed by this principal.
- **Two keys.** The rule's `(projectId, agentId, action)` must appear in its
  source's `grants`.
- **Who can create rules: an agent proposes, a person confirms.** This
  reverses the earlier rule, which allowed only operator surfaces (owner
  decision 2026-11-12,
  [#4830](https://github.com/kontourai/station/issues/4830); see
  [the decision record](../decisions/agent-proposed-automations.md)). An
  agent in a person's chat may call `propose_automation_source` or
  `propose_automation_rule`. Station validates the proposal and writes a plain
  description: what it watches, what it opens, which agent it wakes and with
  what authority. Nothing is created until a person confirms the card in that
  chat. With the `githubAutomationTasks` setting on, a proposed rule may carry
  [steps](#steps); the card lists them with what the agent wrote.
  Confirming needs the Station operator in person. It decides the
  proposing chat's scope again, and requires each Agent named to be
  unchanged (slug, Project, definition digest and incarnation). Station
  holds the Agent identity lock through the creation and activation writes.
  Older proposals that did not record the incarnation can be declined and
  proposed again. A refusal before creation leaves the proposal open. If
  creation succeeds but activation fails, the chat shows the saved source
  or rule, its initial state, and the reason after the proposal leaves the
  open list. The person can review the saved object with the Station
  operator.
  Station uses the ordinary store, with an id derived from the proposal so
  a retry never duplicates it
  ([routes](../../src-server/routes/orchestration/automation-proposals.ts),
  [validation](../../src-server/services/automation/automation-proposals.ts)).
  A proposal never grants more than the proposing chat holds:
  - every Project/Agent pair it names must pass that chat's dispatch scope
    rule;
  - it may name only `dispatch-task`;
  - a rule never pins `auto` approval;
  - `fullAccessGrant`, a credential, a secret, `enabled` and `mode` are
    refused as escalations;
  - only credential-free `github-poll` sources can be proposed.

  A proposal from a conversation that had read untrusted content
  ([#3483](https://github.com/kontourai/station/issues/3483)) is labelled
  so on the card. Sources are moving to
  [Telltale](https://github.com/kontourai/telltale)
  ([#4832](https://github.com/kontourai/station/issues/4832)). A Telltale
  source type's `plan()` should then write the "watches" text. Today's
  proposals use Station's own GitHub poll.
- **Default deny.** Sources are created disabled and rules in `observe`
  mode, which records decisions but never acts. This also holds for a
  confirmed proposal, unless the person ticks "Turn it on now" in the same
  confirmation. No grants means no actions. A corrupt config or ledger fails
  closed with `policy_unavailable`.
- **Rate limits.** A per-source attempt limiter plus the global
  unauthenticated budget; per rule `maxStartsPerHour` (default 2) and
  `maxActive` 1; a global `AUTOMATION_EXECUTION_LIMITS.maxConcurrentActions`;
  and a per-action budget (`maxTurns`, `maxTokens`, `maxWallRuntimeMs`)
  enforced by `MonitorTaskTurnSupervisor`; the wall clock is paused while a
  person is awaited, up to a 12-hour waiting ceiling (see
  [Operator surface](#operator-surface)).
- **Approval.** `fullAccessGrant` is always null. A rule may pin `ask` or
  `auto`, never wider than the agent's own mode. `ask` routes to the inbox
  (phone push). Station-engine tools still need `unattendedAutoApprove` or a
  standing grant.
- **Steps.** A stepped action adds no authority: every step runs under the
  same principal and budget, answers in text, and has no approval mode and
  no tool to act with. A later step is admitted only by
  the assigned reviewer's or operator's recorded choice in person. Neither the Agent nor Task
  memory can supply it ([Steps](#steps)).
- **Never.** Merge, arm auto-merge, push to main, edit protected paths (port
  the list from `qualification-repair.mjs`), or change automations or
  grants. This includes proposing them. Proposals are gated on the calling
  turn being person-authored: it must carry the shared person-authorship
  mark (#4848), meaning a person typed it into Station's composer. Station
  infers the calling turn from Session state (the running turn by its
  persisted lifecycle fold); a start not yet stored refuses, and the
  decision is made again in the transaction that writes the proposal.
  Everything else refuses, including a delegated child's result that
  continues in the person's chat with `dispatchOrigin: interactive`.
  - **Known race.** A concurrent steer, failed or accepted, clears an
    in-flight delegated continuation's pending reservation, so an agent
    continuation can create a proposal card. The operator's in-person
    confirmation remains required and is the authority boundary.
  - **Known false refusal.** An invocationless legacy start can leave the
    Session stuck `pending`, refusing proposals until it exits.
  - The fix for both is a turn-bound station-control credential
    ([#4882](https://github.com/kontourai/station/issues/4882)).
- **Honest limit.** Station cannot police an external engine's use of
  ambient host credentials. "Never merge" is real only if the Station OS
  user has no GitHub write credential. Publishing is therefore a
  deterministic Station action using the station-automation App token,
  mirroring CI's credential-free agent job plus a separate publish job.

## 6. Dedup and episodes

There are three layers: the delivery GUID, the semantic key, and the
episode.

- The episode key is `ruleId` plus the `keyFields` values
  (`repo|workflow.path|main`). The episode id is the first failing
  `run.id`, the same as CI's issue marker.
- When a rule keys an episode on `run.head_branch` and still matches a fork
  run, the branch value is absent. Intake opens a separate episode for
  that run attempt. Each matching fork run can start its own action within
  the rule's rate limit. The rule's `closeOn` matcher cannot close these
  fallback episodes because it needs the episode key. A fork run named
  `main` also cannot close the real `main` episode.
- While an episode is open, further red runs are recorded (counted and
  shown) but start nothing.
- One active Task per episode:
  `createTaskIdempotent(..., 'automation', `automation:${ruleId}:${episodeId}`)`.
- `closeOn` (a green run) resolves the episode.
- When `maxAttempts` is exhausted Station notifies instead of starting a new
  turn. Retrying needs an explicit operator "retry episode".
- The ledger follows `SchedulerLedger` rules: SQLite, claim, then
  `beginInvocation`, then settle. A restart before invocation re-claims. An
  invocation with an unknown result is indeterminate and never replayed.

## 7. Observability

- **Ledger rows per delivery:** `duplicate`, `refused(reason)`,
  `ignored`, `no-match`, `matched`, `suppressed(reason)` (see
  [Operator surface](#operator-surface)), `started(taskId, sessionId)`, and
  `failed`, `stopped` (a person stopped the turn) or `indeterminate`.
  There is no `received` row: intake records a
  delivery and its evaluation in one transaction. Rows hold a bounded projection only: no payloads, no
  secrets, and no GUIDs in clear.
- **Per-rule decisions per delivery:** `would-start`, `suppressed(reason)` or
  `intent-retained` for each matched `observe` or `live` rule, with a bounded
  action snapshot ([Per-rule observe mode](#per-rule-observe-mode)).
- **Settings > Automations:** sources (URL, rotate secret, last delivery,
  enabled), rules, open episodes, recent deliveries, "retry episode", and
  send-test via `ping`.
- **Activity:** origin "Automation: <rule>" through
  `sourceSurface: 'automation'` and the server-reserved metadata
  `automationRuleId`, like `webhookTokenId`.
- **Notifications:** episode opened or started, budget exhausted, and
  aggregated signature failures.
- **Metrics and events:** `station.automation.deliveries{source_kind,outcome}`
  and `station.automation.actions{outcome}`; a logger seam; and a scoped
  `SERVER_EVENTS.AUTOMATION_UPDATED`.

## 8. Slices

- **S0.** This document and the owner decisions.
- **S1. Contracts and storage.** `automation.ts`, the principal kind, the
  generalized principal context, the 0600 source and rule store, and the
  ledger. Contract and consumer tests; a corrupt-file test that fails
  closed. No route.
- **S2. GitHub intake, observe-only.** The `github-poll` monitor first
  (owner decision 1), and the `github-webhook` route behind the
  threat-model decision. Normalizer, matcher, dedupe, ledger, and the CLI
  `station automation deliveries`. Fixtures include GitHub's documented
  signature vector (secret `It's a Secret to Everybody`, body
  `Hello, World!`, expected
  `sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17`)
  and a sanitized real `workflow_run` payload. Cases: a tampered byte, a
  SHA-1-only header, the wrong repository, a fork `head_repository`, a
  duplicate GUID, a new GUID for the same run, an oversized body, and a
  ping.
- **S3. `dispatch-task`.** Through the generalized monitor envelope, with
  the real `TaskDispatcher` and a fake engine: two red runs produce one
  Task; green closes the episode; the next red opens a new one; a restart
  does not replay; `fullAccessGrant` is null. A repair turn starts end to
  end here.
- **S3b. Steps (#5869).** A `dispatch-task` action as an ordered list of
  steps with a wait for a person between them, behind `githubAutomationTasks`:
  the `waiting` intent state, the answer route, reserved Task question keys,
  and the restart rules in [Steps](#steps). New issue and new pull request
  triggers are separate work.
- **S4. `publish-branch`.** After a terminal Task, Station pushes
  `repair/qualification-<episode>-station-<n>` and opens a PR with the App
  token, after the ported protected-path checks. The agent never holds a
  token. The repo side sets `QUALIFICATION_REPAIR_AGENT=station` (the
  selector #3438 added). The full case works here with no AI keys in CI.
- **S5.** UI, CLI and MCP parity, the Activity origin, and notifications.
- **S6.** Fold the inbound-webhook audit and `SchedulerEvent` sources in.
  (The in-CI `openai/codex-action` repair job and workflow references to
  `secrets.OPENAI_API_KEY` are already retired.)

## 9. Owner decisions

Decided by the owner on 2026-10-06; each answer adopts the recommendation.

1. **Ingress: polling first, no public Station.** Station's own GitHub
   monitor polls workflow runs (`github-poll`); no Funnel exception and no
   threat-model change. If instant reaction or other event types are wanted
   later, the preferred push path is a relay-forwarded source: a webhook
   mailbox on the self-operated
   [connection broker](connection-broker.md), which is internet-facing by
   design, hands events to Station over the connection Station already holds.
   GitHub's `X-Hub-Signature-256` is verified by Station end to end, so the
   broker can read but never forge or alter an event. That path waits for the
   broker's production enablement.
2. **Repair PRs do not autoland.** A human merges them.
3. **The repair host runs without ambient GitHub write credentials,** so
   "never merge" is enforced; publishing uses the station-automation App token
   in the deterministic `publish-branch` step only.
4. **CI fallback:** issue updates and alerts only, as #3438 leaves it.
5. **Name:** Automations.
