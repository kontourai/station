# Project/Task room collaboration acceptance

`tests/project-task-room-collaboration.spec.ts` is the retained real-browser acceptance fixture for the personal Station Task room. It starts an isolated production server/UI, creates a Project and Task through shipped HTTP/UI entry points, pairs a second browser as a distinct device, and targets the rendered Task workspace rather than injected pane props.

The [guest Task journey](../../tests/project-guest-shared-task-live.spec.ts) uses an
operator browser to publish a Task and invite a Commenter. A second browser
creates its own account, accepts the invitation, requests approval and lands on
the brief. The fixture approves the browser and promotes its scope through the
operator API. After that, both browsers exchange messages. The guest keeps an
unsent draft through an incoming reply, reopens the Task after reload and loses
access after revocation. This is a controlled one-host journey. First-time
participants still need to try the approval screens themselves.

The recipient sees the Project name, Task title and brief before the reply box.
[Phone capture](../reviews/project-sharing-20261117/task-brief-phone.png) ·
[Desktop capture](../reviews/project-sharing-20261117/task-brief-desktop.png)

The separate `renders Task collaboration member names and avatars` case in
that file uses an explicit browser history and SSE fixture to render two member
names and the header stack at 390 and 1440 pixels in both themes. It checks
presentation only; those fixture actors are not a real two-account browser
journey or a deployed/native acceptance receipt.

The workspace opens on **Overview**, which includes **Linked chats**.
**Chat**, **Plan** and **Details** remain directly accessible. The selected view is retained in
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
