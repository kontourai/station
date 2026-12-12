# Project/Task room collaboration acceptance

`tests/project-task-room-collaboration.spec.ts` is the retained real-browser acceptance fixture for the personal Station Task room. It starts an isolated production server/UI, creates a Project and Task through shipped HTTP/UI entry points, pairs a second browser as a distinct device, and targets the rendered Task workspace rather than injected pane props.

In the [guest Task journey](../../tests/project-guest-shared-task-live.spec.ts),
the operator sends a message, edits the brief, publishes the Task and invites
a Commenter. The operator compares roles by keyboard and checks which of
two published Tasks the link opens. An unpublished Task in the same Project
stays out of the list. The recipient sees the role before sign-in without
any of the three Task titles. A second browser creates an account, accepts the invitation and
requests access. The operator reviews the request in **Devices** and selects
the guest's Project access. The isolated home has no trusted consent origin.
The test checks the command offered by the dialog and runs the host CLI with
the displayed number, explicit local endpoint and noninteractive confirmation.
This leaves the [owner passkey path](../guides/operator-passkeys.md) untested.
The guest lands on the brief, checks reply access with Enter and still sees
a read-only Task. The operator finds the browser by its approved account,
checks its current grant and chooses **Participate in shared Projects**.
The test saves each theme through Appearance and reopens Devices at 390 and
1440 pixels. The list and editor must agree on the saved grant each time.
The guest checks again and both browsers exchange messages.
The guest keeps an unsent draft through an incoming reply and reopens the Task
after reload. The test shows the guest's Chat and editable reply field, then
uses **Revoke sharing** in the operator's Task. The open Chat must show the
access change and remove the conversation and reply field before navigation.
Reopening the bookmarked publication in the same browser must show the same
recovery state. History requests return 404. The other published Task stays
in the guest's list. Membership
revocation is a separate operation. The same account and Device remain active.

Run the [multiplayer checks](../plans/multiplayer-validation.md#run-the-local-checks)
to reproduce this one-host journey. The fixture uses the operator API for
Project and Task creation, enabling Project sharing, publishing the second
Task, checking Device identity
and removing membership. First-time participants still need to try the
journey themselves. Active Chat has a live history stream. An idle Brief,
an offline phone and a suspended browser need separate observations.

The recipient sees the Project name, Task title and brief before the reply box.
The following captures show the November 17 layout.
[Phone capture](../reviews/project-sharing-20261117/task-brief-phone.png) ·
[Desktop capture](../reviews/project-sharing-20261117/task-brief-desktop.png)

The separate `renders Task collaboration member names and avatars` case in
the [personal Task room suite](../../tests/project-task-room-collaboration.spec.ts)
uses an explicit browser history and SSE fixture to render two member
names and the header stack at 390 and 1440 pixels in both themes. It checks
presentation only; those fixture actors are not a real two-account browser
journey or a deployed/native acceptance receipt.

The brief review case uses two tabs of the same operator account. One tab edits
and saves the brief. In the other, **Preview brief** reads the saved content.
After another edit, Send must show the updated text before any delegation.
The case supplies a selectable agent through a discovery fixture and blocks
delegation. It checks the decision in both themes at 390 and 1440 pixels.
It does not exercise provider delivery or an invited member's compute access.

The workspace opens on **Overview**. **Conversation**, **Work chats**, **Plan**
and **Details** remain directly accessible. The selected view is retained in
the URL through authority re-verification; protected pane state is recreated
for the current authority and Task incarnation.

When it passes, the lane checks both browsers receive the same server-owned room generation;
implicit join and durable publication; symmetric named presence; autosave;
watch/follow fixture commands and local-input stop; exact revision-bound cursor/selection projection; message and
document convergence over the shared SSE connection; revoked-device access recovery with protected editing and sending controls removed; autosaves leaving immutable revision links unrequested; and same-home SQLite
restoration after a full server restart. Reconnect checks the selected Plan tab
and converged preview before explicitly reopening the editor. It does not claim
draft or edit-mode continuity across authority re-verification. After restart,
the fixture waits for the viewer's published presence before issuing heartbeat;
recovered live snapshots must contain no old cursors or follow panes.

The retained fixture exercises its conversation and document through normal
user actions. Retained watch/follow
protocol setup uses explicitly named real HTTP fixture commands because those
controls are not on the primary chat surface. The lane is not a claim that a
human watch/follow picker is currently shipped there.

The browser contract deliberately does not expose CRDT operations, writer
epochs, raw live-work receipts, document IDs, channels, recovery state, or
SQLite. Cursor state is ephemeral: the runtime binds it to the current Task,
derived document, room generation, and working revision; bounds selection,
rate, count, and TTL; reauthorizes every publication/delivery; and never writes
it to room history or recovery.

The lane also checks an authoritative Agent edit and its Session/Run links.
The private, non-HTTP
[acceptance control](../../src-server/runtime/diagnostics/task-room-acceptance-control.ts)
asks runtime composition to dispatch the Task, then calls
[publishAgentDocumentEdit](../../src-server/services/orchestration/project-task-room-runtime.ts)
with that dispatch's actual Session association. Its `task-dispatch` provider
uses the [seeded Session branch](../../src-server/services/projects/task-graph-service.ts),
so it does not start an external Agent runtime. Both browsers must show the
new text and links, which must survive restart. The fixture supplies the edit
text; this checks attribution and persistence, not an external model deciding
what to write. It does not forge Agent attribution in pane props or browser
room records.

Run the focused browser proof with:

```sh
npm run test:e2e:smoke-live -- --spec=tests/project-task-room-collaboration.spec.ts
```

The helper starts an isolated Station home and ports with deterministic E2E
readiness and a private control socket. This is a production server/UI fixture,
not proof of a deployed Station or native device. Keep the run's revision,
result and screenshots with any acceptance claim.

The #2892 synthetic command remains smoke evidence only. Reference performance
is verified only by the named Windows production target and bridge
described in `interactive-workspace-performance.md`; an absent target or bridge
is `NOT_VERIFIED`, never a substitute PASS.

The [revision evidence composition suite](../../src-server/services/orchestration/__tests__/project-task-room-revision-evidence-bridge.test.ts) and composed Task Review routes own exact plan-reference freezing. Saving alone no longer publishes an immutable revision link; the [freeze policy](../decisions/revision-evidence-freeze-policy.md) separates those outcomes.
