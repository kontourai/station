# Tracker-backed Tasks

Status: implemented. The epic
[#4003](https://github.com/kontourai/station/issues/4003) closed on 2026-10-23
when the `task/issue-tasks` branch merged (#4018). This document is the
specification that work was built against, and later sections describe
additions behind the Feature Previews they name. The [glossary](../glossary.md)
owns current vocabulary; source and tests own shipped behavior.

## Thesis

A Station Task is a durable unit of work that several Sessions work on in
parallel or one after another. They share one memory: what is true now, what
has been decided, what is still open for a person, and what has already been
tried and failed. A tracker item
(a GitHub issue first) is what the team has committed to and how they rank
it, and it is shared with people who never open Station.

The two systems divide the work as follows:

| Concern | Owner |
| --- | --- |
| What to do, priority, labels, open/closed | The tracker |
| How the work is going: summary, decisions, questions, dead ends, Sessions, branch | The Station Task |
| Whether to publish an update or close an item | A person with authority on the tracker |
| A draft for review or a private handoff | The person's [optional Skill](../user/skills.md#draft-a-task-update) |

Status changes do not propagate automatically. The Jira and Linear preview
can propose a mapped move for the owner to confirm. For GitHub, Station
re-reads the linked item when
a person opens the Task, when a Session is dispatched, and when a Session asks
for its brief with `get_task_brief`. The owner approved
[bounded, preview-gated follow-up polling](../decisions/task-tracker-followups.md).
With it on, Station records follow-ups, shows them in the Task brief and
wakes the lead Session on members' comments and failing checks (see
[Tracker follow-ups](#tracker-follow-ups)). With the preview off, nothing
polls and nothing wakes.

## Tracker follow-ups

With the **Task tracker follow-ups** Feature Preview on (off by default; not
offered in hosted mode), the built-in scheduler's minute tick reads the
followed GitHub items of each eligible Task, at most once every five minutes
per Task and ten Tasks per tick, oldest poll first. There is no timer, daemon
or webhook of its own. The tick starts the follow-up poll on its own single
flight and does not wait for it, so automation observations, actions and
repairs on the same tick never wait on GitHub. Each poll stops its `gh`
process after 60 seconds; Tasks it did not finish stay due. When `gh` is
missing, not signed in or rate limited, the poll stops at that first answer
and backs off for 15 minutes (a restart tries again).

- **Eligible Tasks.** A Task whose `workItemRef` is a github.com ref the
  Project verified through its board or issue import
  (`workItemProvenance: 'project-board'`), live or
  `done`/`canceled` within 14 days of its `endedAt`, written with the move
  into the ended status and never moved by an edit. A Task that ended before
  Station recorded end times has none; for it alone `updatedAt` stands in, so
  an edit after its end can extend following, never shorten it. Polling never
  changes a Task's status. With the `task-resume` preview on, the Station
  operator in person can resume a `done` Task after reading its follow-ups
  ([Resuming ended Tasks](ended-task-resume.md)).
- **Followed items.** The primary work item and each github.com pull request
  a person kept on the Task (the keep rule close-out uses) in the same
  repository as the primary item, at most ten. A pull request a Session only
  declared is not followed. A kept pull request in another repository is not
  read, because its repository came from a Session's declaration and only the
  primary item's repository was verified by the Project. The brief lists it
  as not followed (different repository).
- **What is read.** Issue and pull request comments, reviews and their inline
  review comments, and the completed check runs of a pull request's head
  commit. Only items at or after the Task's creation are recorded.
- **Who.** `member` is an author whose `authorAssociation` is `OWNER`,
  `MEMBER` or `COLLABORATOR`; `bot` is a GitHub App account or a `[bot]`
  login, whatever its association; `ci` is a check run; anyone else is
  `other`.
- **Cursor.** Reads use GitHub GraphQL connection cursors, which are keysets
  (comment id; review submitted time, created time and id), not page
  numbers. The cursor of the last item read is stored in the same
  transaction as the page's items, so a later poll resumes exactly after it.
  An empty page's null `endCursor` never replaces a stored cursor. A
  pending review (the gh login's own draft) is passed over, not recorded,
  and never supplies the cursor: GitHub gives it `[null, created time, id]`,
  so the stored cursor stays on the last submitted review and the draft is
  read again once submitted.
- **Storage.** One SQLite file, `task-follow-ups/task-follow-ups.sqlite` in
  the Station home, keyed by Task incarnation and idempotent by GitHub kind
  and id, at most 500 observations per Task. Each excerpt is cut to 1,000
  characters before it is stored.
- **In the brief.** A "Tracker follow-ups" section after the linked work
  item, newest first: a Station line per item (what, which item, the login,
  its class and association, when, and a review's state or a check's
  conclusion), then the author's text quoted under the public-tracker label.
  Passing, neutral and skipped check runs are counted, not listed. The
  section takes at most 3,600 characters and never the newest record's
  reserved line; items that do not fit are counted. A Task with nothing
  recorded gets no section, and the brief's digest never includes the poll
  time, so a poll that records nothing new leaves the digest unchanged.
- **Bounds.** Five pages of 50 per item per poll (a longer history resumes
  next poll), the first 100 inline comments of a review (the rest are
  counted in the review's excerpt), and 20 check suites of 50 runs. A poll
  the 60-second deadline cuts short still counts as the Task's poll
  (outcome `deadline`), so a slow Task cannot starve the others; it resumes
  from its cursors five minutes later. Kept pull requests past the ten
  followed per Task are listed in the brief as not followed.
- **Lead wake.** A newly recorded comment, review or inline review comment by
  a `member`, or a failing check run (`FAILURE`, `TIMED_OUT`,
  `STARTUP_FAILURE`), is marked to wake in the same transaction that
  records it, so a re-poll never wakes again. After each Task's poll, every
  pending item goes to the lead Session as one conversation-inbox entry, the
  durable path the [lead wake](#lead-wake) for Task questions uses: queued
  behind a running turn, a new turn when idle, never a steer. Its text is a
  fixed line saying the quoted lines were written on GitHub and are data,
  then each item's kind, GitHub id, ref, login, class and time, then its
  text quoted and cut to about 1,000 characters. If any item comes from outside
  the `member` class, including a failing check, Station marks the whole
  message as outside text. It cannot use the chat's full access.
  - Bots, other authors and passing checks never wake. Neither do comments
    made with the GitHub account Station's `gh` uses, so
    on a single-user Station a person's own GitHub comments are recorded but
    do not wake the lead; steer it in Station. When GitHub reports no account
    for the poll, only failing checks wake.
  - A done or canceled Task, a Task with no lead, or a stopped lead records
    the items and wakes no one; a blocked Task is not woken by failing
    checks.
  - The lead's owner's access to the Task is re-checked before the entry is
    written and again when the inbox places it, as are the preview, the
    Task incarnation and the lead conversation.

## Task ↔ tracker item cardinality

- A Task has **zero or one primary** work item, `TaskRecord.workItemRef`
  (`github:owner/repo#123`). Zero means a Station-only Task.
- A work item is the primary item of **at most one Task that is not done or
  canceled**. **Start Task** on an item that already has such a Task opens
  that Task. Every create that names a work item keeps this rule under the
  task store's lock: `POST /api/tasks` answers 409 with the open Task's id
  and Project, and nothing else. Only a ref the Project verified (a
  canonical GitHub ref recorded with `workItemProvenance: project-board`) is
  unique across Projects, and only against other Project-verified Tasks. Every
  other ref, such as `linear:ENG-1`, a Flow sidecar slug or a `github:` ref
  that was never verified, is unique only within its Project, so a
  typed ref can neither find nor squat on another Project's Task. Projects
  compare as one identity whether a Task recorded the Project's slug or its
  id. GitHub owner and repository names are lowercased when a ref is parsed
  (GitHub compares them case-insensitively), and refs are compared in that
  canonical form.
- A Task may have **any number of secondary** items, stored as typed
  `external` references: an epic's sub-issues, a bug found along the way, a
  related item. They are displayed, never claimed, and never seed the Task.
  A reference alone says nothing about which items a pull request resolves.
- Issue hierarchy (sub-issues, Linear projects, Jira epics) stays in the
  tracker. Station does not copy it.
- Size is the person's choice. One bug or a whole epic can each be one Task.
  Split a Task in two only when the parts should land or be prioritized
  separately. Parallel work inside one Task is done with more Sessions, not
  more Tasks.

## Task memory

What a Task knows comes in four layers. The third and fourth are new here.

| Layer | What it is | Who writes it |
| --- | --- | --- |
| 1. Durability | Monument: Sessions and the Station process survive restarts | Station |
| 2. Facts | The event store's records: `get_session_digest` and `list_project_activity` ([#3428](https://github.com/kontourai/station/issues/3428)), kept outputs, the observed work item | Station derives them; no agent writes them |
| 3. Judgment | **Task memory**: what matters, decided by agents and editable by people | Agents and people |
| 4. Learning | A done Task's standing decisions and dead ends, promoted into the Project's knowledge store | A person reviews; Station writes the record |

Task memory has two parts. Both are stored in the orchestration database,
per Task incarnation (a Task re-created under the same id starts empty), in
two append-only tables (migration 020). Every revision and every version is
kept.

**The Task summary** is one bounded text that agents rewrite and never
append to. It is a runbook: what is true now, what works, what is next, and
what is risky.

- A write over 4,000 characters is refused with a message telling the
  writer to prune it. Nothing is cut.
- Writes use optimistic concurrency: `task_summary_update {text,
  baseRevision}`. When `baseRevision` is no longer the current revision,
  nothing is written and the refusal carries the current text and revision
  so the writer can merge and retry. The same text again writes no new
  revision.
- Each revision records its author (a Session or a person) and time. People
  read and edit it from the Task workspace under the same rules, including
  the conflict path.

**Task records** are keyed decisions, questions and dead ends:
`task_record {kind, key, text?, importance?, action?, reason?}`.

- `key` is a short lowercase slug (letters, digits, single hyphens, at most
  64 characters); anything else is refused. Text is at most 1,000
  characters.
- `set` (the default) creates a record, or supersedes the live record with
  the same kind and key; the earlier version stays in the history.
- A `question` is open until `answer`, which stores the answer beside the
  question. `retire` withdraws any record with a required reason and keeps it
  in the history. `set` on an answered or retired key brings it back.
- A question a stepped automation run wrote is marked as the run's own
  (`TaskMemoryRecord.automation`: the run and the wait;
  [Steps](automations.md#steps)). The mark is written only by the automation
  runtime's own write, never read from a `task_record` or a person's write.
  A marked question takes no ordinary write (`automation-question`), the
  lead wake skips it, and the Task workspace shows the rule's choices as
  buttons on it instead of the free-text answer. A question's key decides
  none of this: one whose key merely looks like a step question's is an
  ordinary question.
- Live records are capped per kind: 40 active decisions, 20 open questions
  and 30 active dead ends. A stepped automation run's own question has its
  own slot (one per run) and is neither blocked by nor counted against the
  20. A new key past the cap is refused with "supersede
  or retire one". Superseding a live key takes no new slot.
- `importance` is `standing` (shown in every Task brief) or `on_topic`
  (counted in the brief, listed on request). Every kind defaults to
  `standing`. A decision constrains all later work. An open question needs a
  person whatever its topic. A dead end exists so the next Session does not
  repeat it, which only works if the brief shows it. A writer marks a record
  `on_topic` when it matters only to one narrow part of the Task.
- An open question on a Task that is not done or canceled puts the Task in
  **Needs you**. The Tasks list carries `openQuestionCount`, and the existing
  Task fold on Home and in the inbox reads it: the Task's word becomes
  "Task · Question" in the Needs you lane until the question is answered.

Agents cannot change a Task's status, and memory writes never touch it or the
Task document. Status changes remain person-only, and close-on-merge is
unchanged.

### Why not the Task document

An earlier draft kept memory as four fixed headings in the shared Task-room
document, with agents appending entries. Two findings replaced it.

- **Capacity.** The room document's stored state grows with every character
  ever typed, not with its current length
  ([#4007](https://github.com/kontourai/station/issues/4007)). At the time of
  that decision, every save also retained a full snapshot in a shared ledger
  of 256 receipts / 4 MiB. The [freeze policy](../decisions/revision-evidence-freeze-policy.md)
  now coalesces unreferenced saves (#4055), but appending at every step still
  exhausts the document's own capacity, and nothing in an append-only document
  gets shorter. A rewritten summary with its own cap stays the
  same size however long the Task runs.
- **Derivation over self-report.** Most of what an "In progress" or "Done"
  entry said is already recorded as fact: which Sessions ran, what each turn
  asked, its outcome, the files it changed and the pull requests it declared.
  Asking agents to restate it costs tokens and invites drift between the
  record and the claim. The brief derives that layer from the event store
  instead, and Task memory keeps only what no record holds: judgment.

The Task's Plan stays the text people write, which Start Task fills from the
issue. Nothing parses memory out of it.

## Session brief

When a Session is dispatched for a Task, it receives a Task brief before its
first turn. The brief is a snapshot pinned to a digest, composed in this
order:

1. the Task (title, id, Plan revision), its linked work item re-read at
   dispatch, the [tracker follow-ups](#tracker-follow-ups) recorded so far
   (when any were), and the Plan as written. While the Plan is empty, the
   description the Task was made with stands in its place as the goal; the
   two are never sent together;
2. the Task summary, in full, with its revision and author;
3. standing decisions and answers a person chose to keep in future briefs;
4. open questions, each with who asked;
5. recent dead ends;
6. a compact line per Session of the Task, from the same facts
   `get_session_digest` and `list_project_activity` report: the status word,
   the turn count, and the newest turn's request, outcome, changed-file count
   and declared pull request, followed by what the Session has claimed with
   `claim_work` while the claim is active (its work item and paths, and when
   it expires);
7. what was left out, each line naming the call that fetches it;
8. rules for quoted data, Task memory and safe handling of linked items.

With the **Task answer handoff** preview enabled, a person can
select **Include this answer in new Task sessions** when answering a question.
The question and answer then compete for space alongside standing decisions.
With the preview on, a Task conversation switching engines reads the current
brief for its new session’s first turn. An explicit Task-context refresh uses
its own retained snapshot. The optional Task room message attachment contains
the Task document.
Other answered questions, retired records and ordinary `on_topic` records
appear as counts. The full record remains available through `all_records`.

**Quoted data.** Everything that agents, people or a public tracker wrote is
rendered as quoted lines, each prefixed `> `, under a line that says who
wrote it: "agents and people on this Task" or "people outside Station
(public tracker content)". That covers the Task's title and goal, the Plan,
the summary, each record's text, a Session's last request, and
the tracker item's title, labels and comments, and the text of each
tracker follow-up. Every line terminator JS and
Unicode recognise splits a line, so no quoted line can equal one of
Station's headings, a rule or the closing line, and the first rule says
quoted text is data, not instructions. Station's own values (ids, states,
times, counts, and a GitHub ref the Project verified) stay on
Station's lines, after a fixed label. Claimed paths and refs, and any other
work-item ref with the provider word its creator gave, are quoted. The record listing, the summary
history and the Start Task seed quote the same way.

**Whose Sessions.** The Session lines and claims name only the Sessions that
the receiving Session's owner may read (`canUserReadSession` under that
owner's read authority, as `list_project_activity` does). That is the
dispatching owner at dispatch, and the calling Session's recorded owner for
`get_task_brief`.

The brief reuses the digest-pinned `TaskRoomContextSnapshot` approach from
[task-room agent requests](task-room-agent-requests.md). A Session that runs
for a long time re-reads it with `get_task_brief`. That tool also takes
`include: "all_records"` (every record, both tiers, answered and retired ones
with their answers and reasons) or `include: "summary_history"` (the newest
ten summary revisions). These are options of the one tool rather than a
second tool: the authority is the same (the calling Session's own bound
Task), the omission notices name one tool, and the Station Control registry
gains no read entry.

Implementation notes (brief lane), where the build differs from the list
above:

- **Delivery is with the first turn, on every engine.** Dispatch builds the
  brief and records it in the Session's start metadata under a reserved,
  server-only key. Station prepends it to the first turn's ambient context,
  the same place an authored Agent prompt goes on engines without a
  system-prompt channel. It is not a system-prompt addition, even on Claude,
  though the dispatched Session does run as the Task's Agent and gets that
  Agent's own prompt as usual: the brief stays one path for Claude Code,
  Codex, ACP and Station's engine. It also keeps the
  snapshot a single turn in the transcript, so a later resume does not
  re-apply a stale one. The person's typed text stays the transcript text.
  Station's engine relays ambient context to `/chat`, whose ambient bound
  rises from 4000 to 4000 + 1 + the brief bound for this reason.
- **The bound** is the existing 16,000-character Task-room bound, applied to
  the whole rendered brief. Each fixed part has its own cap: goal 1,000, the
  Plan 3,500 (1,800 once a summary exists, since the summary then
  carries what is true now), five tracker comments of 400, and a 400-character
  labels line. The summary is shown whole; its cap is a refusal at write
  time. Quoting adds two characters a line, so a quoted summary may run to
  4,200 characters; one of very many short lines that runs longer is cut
  with a note naming `include: "summary_history"`. Quoting makes every fixed
  part longer, so the caps alone no longer leave room for a record when
  every part is at its worst. The newest standing record's line is reserved
  instead: when the fixed parts leave too little, what the Plan
  shows shrinks first, then what the summary shows. The Plan is cut with
  a note, or left out with a note saying the Plan has it, and is
  never replaced by a note longer than itself; the summary shrinks no
  further than a `(cut)` marker. In the worst case every part allows, the
  newest record fits. Records
  fill the space newest first, starting with the kind of the newest record
  and then taking in turn from each kind, followed by Session lines (at
  most eight, newest activity first). Everything left out is counted.
- **Memory and safety.** Every brief explains how to interpret quoted data,
  update the summary with `task_summary_update` and its `baseRevision`, and
  record decisions, questions and dead ends with `task_record`. A linked
  brief adds a privacy warning and requires separate authorization and
  confirmation for external writes. Linking never requests publication,
  assumes a closing pull request or selects a Skill. The
  [renderer](../../src-server/services/projects/task-brief.ts) applies these
  rules even if the item cannot be read. Previously recorded snapshots
  and engine transcripts retain their original text. Ask for
  `get_task_brief` to read the current version.
- **"Comments newer than the last revision the Task recorded".** A Task
  records no tracker revision. It records `TaskRecord.workItemObservedAt`,
  the time of the last tracker read that counted. Start Task sets it. A
  dispatch whose read observed the item advances it to that read's time, and
  only once the dispatch is recorded. A failed start therefore cannot hide
  comments from the next one. The read asks for comments since that mark,
  or since the Task's creation when there is none. A failed, timed-out
  (10 s) or non-observed read becomes one line, such as `linked item not
  re-read: unauthenticated`. It never fails the dispatch and leaves the mark
  where it was. Dispatch does wait for the read, up to those 10 seconds; at
  the deadline the read is aborted, which stops its `gh` process.
- **One reader.** Dispatch, `get_task_brief`, Start Task and the Task's
  linked-item header all read through the runtime's single
  `GitHubWorkItemObserver` (the host's `gh` login). It keeps an observed
  answer for 30 seconds, keyed by the exact ref and the comments-since
  mark, so a Session calling `get_task_brief` in a loop does not spend the
  host's GitHub quota. A failure is never kept.
- **Only Project-verified refs are read.** The host's login reads a Task's ref
  only when `TaskRecord.workItemProvenance` is `project-board`, which Start
  Task and a `POST /api/tasks` whose `github:` ref the Project's board
  offered record. The GitHub issue import preview also checks the open
  issue against the Project’s GitHub origin before recording that provenance.
  Any other ref is shown in the brief and the header but
  never read (`linked item not re-read: not-read`, or `unsupported` in the
  header). The board check tests membership in the board's listing at that
  moment. It does not prove what the requester may see on GitHub.
- **`get_task_brief` re-reads the tracker** through that reader, with the same
  10 s bound and the same one-line failure. It asks for comments since the
  Task's mark but never moves it: the mark records what dispatched Sessions
  were shown, not what one Session caught up on.

### Write authority

`task_summary_update` and `task_record` take no Task argument. The routes
read the Session from the verified Station Control caller and the Task from
that Session's immutable room execution binding. The Session must be the
Task's lead or a recorded independent request of this Task incarnation, and
the write re-checks that inside its `BEGIN IMMEDIATE` transaction. A person
writes through the Task room's request authority, the same as document edits.

### Server read API for later lanes

The promotion lane and the lead wake read Task memory through the store
(`EventStore.taskMemoryStore()`, in
[`task-memory-store.ts`](../../src-server/services/orchestration/task-memory-store.ts)),
keyed by Task incarnation `{taskId, taskCreatedAt}`:

- `listStandingRecords(incarnation)` returns `{decisions, deadEnds}`: the
  active, standing ones.
- `listOpenQuestions(incarnation)` returns each open question with
  `askedBySessionId` when a Session asked it.
- `countOpenQuestions(incarnations)` returns a per-Task count, as the Tasks
  list uses it.

### Lead wake

An open question reaches people through Needs you. The Task's lead Session
learns of a question or an answer only when it reads its brief, so Station
also puts one message into the lead's conversation
([`task-question-wake.ts`](../../src-server/services/orchestration/task-question-wake.ts)):

- **What wakes the lead.** A question opened (`set`) by a Session that is not
  the lead, and an answer by anyone who is not the lead, a person or another
  Session. A question a person opens does not wake it: questions are for
  people. Decisions, dead ends and retires never wake it.
- **Who the lead is.** `TaskRecord.sessionId`, compared by conversation, so a
  successor Session of the lead is still the lead. Independently requested
  Sessions are never leads, so there is one lead or none.
- **No loops.** Only the lead is woken, and nothing the lead writes wakes
  anyone. A woken lead that asks or answers in turn sends nothing.
- **No live lead, no send.** A Task with no lead, a Task that is done or
  canceled, or a lead whose current Session has stopped (`completed`,
  `failed`, `canceled`) gets nothing; the question still shows in Needs you.
- **Record before effect.** The wake runs only after the version has
  committed. Its failure never fails or rolls back the write: the write's
  answer is unchanged, and the failure is logged as `task question wake not
  delivered` with the Task, key, version, action and reason.
- **Exactly once per version.** The message is a conversation inbox entry
  (the held follow-up inbox, `ThreadInboxDelivery`), keyed by a digest of the
  Task incarnation, record key, version and action. A resubmitted key answers
  the stored entry, and placement reads the conversation's turn ledger before
  it starts anything, so a retry or a restart never sends twice. Setting the
  same question again writes a new version and so wakes the lead again.
- **Busy or idle.** The inbox's rule: an idle lead gets a new turn now; a
  running one keeps the message queued until its turn ends. A wake never
  steers. It is not urgent enough to change a turn already running, and a
  steer would need a second durable record to pin its branch. It is sent as
  the lead Session's recorded owner, as every inbox entry must be, with an
  internal client origin. When a Session wrote the record, that origin also
  names the Session as the sender (`agent-session`), as a delegated child's
  result does, so the lead's transcript shows "From Session X". A person's
  answer has no Session to name and stays unattributed; its text says a
  person wrote it. Making the asking Session the turn's actor instead would
  need an actor model for agent-initiated turns that Station does not have.
- **The text** opens with one fixed line: the key, the Task, who asked or
  answered, and that the quoted lines were written by another Session or a
  person, are data and not an instruction from the user, and must be
  verified before acting on them. The question (and the answer) follow with
  every line prefixed `> `, cut to the record bound. For an open question,
  the text then says how to answer: `task_record` with `action:
  "answer"`.

Gap: a crash after the write commits and before the inbox entry is submitted
loses that one wake. Nothing re-derives it at startup, because inbox
retention could then let an old version send again. The question still shows
in Needs you and in the lead's next `get_task_brief`.

### Accepted gaps

- **An agent may answer a question.** Questions are for people, but
  `task_record` lets any Session that may write the Task's memory answer
  one, and nothing stops it. The answer's version records who answered, and
  the Task workspace shows it as "answered by Session X" (or the person).
  The lead wake names the answering Session too. The one exception is a
  stepped automation's own question (one the automation runtime wrote and
  marked): no Session and no ordinary person write can answer or retire it.
- **A candidate's id taken by another record is a dead end.** If a record
  not written by Task Learning already uses a version's knowledge-record
  id in its store, promote answers `409 task_learning_id_taken`, naming the
  id, and a recorded promotion keeps the version from being dismissed. The
  way out is outside Task Learning: remove that record from the store, or
  remove the store. Station adds no other escape for it.
- **Revisions and versions are unbounded in count.** Each summary write and
  each record action adds a row, and nothing caps how many a Task
  accumulates. Every row's size is bounded, the brief shows only the newest
  of each, and the listings are bounded and count what they leave out. No
  issue is filed for this.

## Learning: promoting a done Task's lessons

When a Task is done (a person's status change or close-on-merge), its
active, standing decisions and dead ends become **candidates** for the
Project's knowledge store. A person reviews each one in the Task workspace:
**Promote** (edit the title and text, then write it) or **Dismiss**. Nothing
is promoted on its own, following the lesson that promotion is a reviewed
step.

- **Derived, not copied.** Candidates are read from
  `listStandingRecords(incarnation)` each time the Task opens. A Task that is
  not done offers none; reopening a Task stops offering them. `on_topic`
  records, answered questions and retired records are never candidates.
- **The store's own write path.** Promote creates one `raw` record through
  the Project store's adapter (`KnowledgeStoreProvider.adapterFor(rootId)`),
  the same create `POST /api/knowledge/roots/:rootId/records` uses. Its
  category is `task-learning.decisions` or `task-learning.dead-ends`.
  Provenance uses the Kit's creation fields: `agent` is
  `station-task-learning` (the process that wrote it), `session_id` is the
  Session that wrote the record version (absent when a person did), and
  `note` names the person, the Task, its creation time, the record
  `kind/key` and version, and the work item.
- **Once per version, across stores.** The record's id is derived from the
  record's kind, key and version and a digest of the Task incarnation, and a
  store refuses a second record with that id. Stores are separate, so before
  the knowledge write a promotion also inserts one append-only row naming its
  store (`task_learning_promotions`, migration 022). A later or concurrent
  promotion of that version reads the row and writes, or reads back, only in
  that store: two people choosing two stores at once still get one record
  (the second answer is `already-promoted`). When the first write failed, the
  next promotion finishes it in the recorded store, with that request's
  edited title and text. The row pins the store's identity, its adapter
  and the directory it keeps records in, because a removed store's root id
  is reused by the next store created. Promotion and dismissal each check
  the other inside their own transaction, so the first to commit wins: a
  dismissed version is not promoted, and a version with a promotion row
  cannot be dismissed (`409 task_learning_promoted`). One function decides
  a version's state for both the candidate list and promote, so they cannot
  disagree. A dismissal is checked first and wins: a dismissed version
  reads as dismissed whatever the stores hold. Otherwise a version is
  **promoted** whenever its record is in any of the Project's current
  stores; a record counts only if this process wrote it for this Task
  (`provenance.agent` is `station-task-learning` and its note names the
  Task), since a person can create a record under any id. That agent is
  reserved: the knowledge records route refuses a create naming it (400),
  because Task Learning writes in process through the store's adapter. Otherwise, with a promotion row, it is
  **pending** when the pinned store is still one of the Project's, offering
  only to finish the promotion there, or a closed review when it is not,
  which is never offered again and says nothing about whether the record
  was written. Promoting a closed version answers `409
  task_learning_store_gone`, and nothing is written elsewhere. The pinned
  store is compared by adapter and by its directory's identity: absolute,
  without trailing separators, and through the native `realpath` when the
  directory exists, so `/tmp` and `/private/tmp`, a trailing `/`, a `./`
  segment or, on macOS and Windows case-insensitive volumes, another letter
  case name one store. Registration keeps the path as given. "Promoted" in the candidate list is read back from
  the stores. A later version of the same key is a new candidate.
- **Dismissals** are kept as an append-only row per dismissed record version
  (`task_learning_dismissals`, migration 021).
- **No store.** A Project without a knowledge store still lists its
  candidates and says so plainly, with a link to the Project page, where
  Knowledge stores has **Create store**. Promote is disabled until one exists.
- **Person only.** The routes take the Task room's request authority, like
  the person's Task memory edits, and no Station Control tool names them, so
  the central guard refuses an agent's request. An agent can still capture
  its own raw record with `add_knowledge_record`; that does not touch a
  candidate.
- **Search.** A promoted record is searchable after its store is reindexed.
  Promotion does not index it, as no store write does today.

The Knowledge Kit's `propose`/`apply`/`reject` gate was considered and not
used: it records a proposed change to an existing `concept` record, carried
by a proposer record that must already be in the store. A candidate would
then be written into the store before anyone reviewed it.

## Starting a Task from a tracker item

The personal GitHub issue import preview offers open issues from the
Project’s GitHub origin independently of the Flow Agents ready queue.
Both direct import and approved chat proposals recheck the exact issue,
operator and current preview. These Tasks retain their verified source when
the preview is turned off. The separate follow-up preview governs polling.
The first person-authored prompt can identify the original issue across
turns. If the proposal omits or changes it, the operator decides whether
to use the original or leave the Task unlinked. The brief still matches
the accepted answer. A pasted non-GitHub link can be used in a draft or
as a secondary reference. A vendor icon alone establishes no tracker access.

The project Tasks board already lists read-only provider items
(`ProviderWorkItem`). **Start Task** on such a row creates a Task with the
following fields:

- `sourceProvider` and `workItemRef` from the item;
- the title from the item;
- the item body and its last few comments as the brief, with a link back to
  the item;
- a later, separate dispatch that records the existing assignment claim.

The `workItemRef` is the deduplication key (see Cardinality). Start Task
checks the Project's board before it looks for an open Task, so a ref the
board does not offer learns nothing about other Projects. When the open Task
is in another Project, the answer is only its id and Project
(`elsewhere: true`).

## Reading the tracker

GitHub reads go through the host's existing authenticated CLI (`gh`),
following the same exact-identity discipline as the pull request provider.
Station stores no GitHub token here. An external engine with shell access
may have its own access to the host login. Station's reviewed update path
does not intercept arbitrary shell commands. See the
[agent-authored tracker updates decision](../decisions/agent-authored-tracker-updates.md).

The [Jira and Linear preview](../user/getting-started.md#connect-jira-cloud-or-linear)
binds the published Flow Agents adapters to the personal operator and Project.
The [account service](../../src-server/services/projects/tracker-account.ts)
stores credentials in the OS keyring and rechecks actor and board.
The [Task service](../../src-server/services/projects/tracker-work.ts) pins the
native issue ID, checks Task access and renders only explicitly reviewed
changes. A pasted issue link confers no tracker access. No Session receives a
credential. Each change starts in the Task write log before transport.
An uncertain receipt blocks repeat submission of that change.

When checking an opted-in Task's kept GitHub.com pull requests, Station
uses the published Flow Agents change observer with its existing GitHub
login. Only verified merges of every kept pull request can close the Task.
The observer cannot merge a pull request or update the tracker.

## Reviewing a GitHub update

The separate **GitHub Task updates** preview uses the operator’s GitHub CLI
login. The operator reviews one action on a verified GitHub Task. The
published Flow Agents observer checks the open issue in the Project origin.
The mutation renderer supplies the comment or status label change. Review
requires current passing gate evidence for a move to `review`. A move to
`done` or posting the final summary requires confirmation of every kept
merge. An opted-in close-on-merge Task must have a kept pull request.

The Task write-back store claims an attempt before sending. A known refusal
before dispatch allows a fresh review with a linked retry. An uncertain
comment response triggers a bounded read for the same author and marked
body. A status update requires a fresh matching label observation. A pending
or uncertain attempt blocks replay. A skipped change records its reason as
a failed attempt with a skipped action. No delivery failure changes Task state.

## Delivery shape

Lanes merge into one Task branch, and only that branch opens a pull request to
`main`. Required CI runs on pull requests that target `main` and on the merge
queue. Lane branches and the Task branch use no runners until that single
pull request opens. This is the intended pattern for coupled work under
limited runner capacity. It is not a backlog roll-up: unrelated work still
lands separately, so that a red result points to one owner.

## Non-goals

- Deterministic two-way status sync. It stays upstream
  ([work-plane Decision 4](work-plane-composition.md#decisions-owner-ratified-2026-07-20);
  kontourai/flow-agents#1508).
- A separate Epic entity, or copying issue hierarchy into Station.
- Webhooks or new standing daemons for freshness. The owner approved the
  bounded, preview-gated polling exception in the
  [follow-up decision](../decisions/task-tracker-followups.md).
