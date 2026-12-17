# Project/Task room collaboration acceptance

`tests/project-task-room-collaboration.spec.ts` is the retained real-browser acceptance fixture for the personal Station Task room. It starts an isolated production server/UI, creates a Project and Task through shipped HTTP/UI entry points, pairs a second browser as a distinct device, and targets the rendered Task workspace rather than injected pane props.

In the [guest Task journey](../../tests/project-guest-shared-task-live.spec.ts),
the operator sends a message and edits the brief in a private Task.
**Share** opens setup. **Enable sharing** must leave the Project’s invitation
and publication lists empty. With Task collaboration enabled, the operator
reviews the Project name, Task title and current members in both themes.
At 390 and 1440 pixels, **Share Task** stays visible on the right.
The test closes one review and checks that the Task remains private.
It then confirms by keyboard, checks the review sent to the host and
verifies that only this Task was published. The operator opens **Invite**,
compares roles by keyboard and invites a Commenter. They check which of two
published Tasks the link opens. An unpublished Task in the same Project
stays out of the list. The recipient sees the role before sign-in without
any of the three Task titles. The operator also copies a member link. Its
fragment must contain only the Project and publication IDs. Before joining,
a signed-out browser sees sign-in and no invitation or Brief. A second browser creates an account, accepts the invitation and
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
Select **Read-only** and choose **Cancel**. Focus must return to **Change
access** and reopening must show the saved participation grant.
The operator uses a paired browser here. It can change the guest’s device
access, but **Allowed addresses** remains read-only. Check that the list
shows who can edit it and offers no address field, **Add** or **Remove**.
At both widths, keep **Copy link** and **Invite** together on the right.
For a loopback address, show **This computer only** and the settings action
before copying or creating a link. Check that the final action in each
row aligns with the right inset and keeps a 44-pixel touch target on phones.
The waiting Commenter must see **Can reply** and an editable composer
without a reload or another click.

A third browser accepts a Viewer invitation to the same publication with
a different account. Reopen the used invitation and choose **Open shared
Projects** with Enter. Reloading must leave the Viewer in the Project list
without showing the invitation or its former Task.
The Viewer can reopen the member link without another
invitation or approval. Both browsers get participation permission. A Viewer
must see who can change their role, have no reply field and receive
`404 Room not found` for a well-formed write to the visible Task.
The Commenter sends a reply and keeps an unsent draft through the
operator's response. The Viewer must see both messages. The Commenter
returns from the Task to its Project and the Project list, then reopens
the same Brief with the keyboard. The unpublished Task must stay absent.
The Project must offer **My access** without making an administration request
or showing a panel about controls the Commenter cannot use.

Closing the invitation returns focus to the sharing button and leaves the
operator's Brief editor reachable. Save a new time while both guests read
the Brief. Both must see the change within 15 seconds without reloading.
The Commenter's unsent text and keyboard focus must survive the update.
Before saving, the Commenter cancels navigation and keeps the draft.
A later withdrawal must clear the view even with an unsent reply, without
asking whether to discard it. After a fresh access check, the Viewer can
choose **Browse shared Tasks** to find the other publication. Losing Project
membership must also remove that action and the Project name.

| When the operator chooses **Revoke sharing** | What must disappear before navigation |
| --- | --- |
| Commenter reading Chat | Visible messages and the editable reply field |
| Viewer reading Brief | Visible brief text |

The test gives each open view 15 seconds to clear, less than one idle
heartbeat. Both browsers reopen their saved links and see the recovery state. History
requests from the Commenter return 404. The other published Task stays in
the list. Removing the Commenter from the Project separately leaves the
account and approved Device active.

Run the [multiplayer checks](../plans/multiplayer-validation.md#run-the-local-checks).
The fixture uses the operator API to create the Project and Tasks,
publish the second Task, invite the Viewer, change the Viewer’s
browser permission, check Device identity and remove membership.
The guest accounts and browser approvals are real. Automation leaves
first-time human use, offline clients and suspended browsers unverified.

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

## Shared agent extension

Leave `STATION_GUEST_AGENT_PILOT_MODEL` unset for the ordinary guest journey.
To exercise [two real model requests](../../tests/helpers/guest-agent-handoff.ts),
set it to an exact installed local Ollama tag for the guest suite. Use an
isolated Station, approved compute and synthetic content. The operator API sets
the provider, preview and roles. The operator creates the Agent in Project
settings and checks the saved audience, connection and model. The helper
enables **Task review** after checking its disabled state. The admin role
also grants broader Project administration. Use disposable local accounts.
The Playwright attachment `handoff-metrics` reports elapsed milliseconds
and the number of decisions. Set `STATION_GUEST_ACCEPTANCE_EVIDENCE_DIR`
to an empty private directory to retain `handoff-metrics.json` and screenshots
after the runner cleans up. Keep account and invitation details private.

| Step | Required observation |
| --- | --- |
| Preview off, then on | The disabled host identifies the preview. The Viewer and Commenter still cannot discover models or read answers when it is enabled. |
| Contributor and Project admin | Each account can open **Ask agent**. One asks about the edited Brief. Both read the same published answer naming Friday at 11. |
| Operator and requester away | With both pages unloaded, the admin requests the revision. The host refuses acceptance of the old answer. Review at 390 and 1440 pixels in both themes. Enter accepts the exact second answer. A repeated submission returns the same decision. |
| Requester returns | Open the accepted answer from the shared Task. Check its exact text, publication and approver. Use **Copy decision link** to reopen it as a Contributor. Change the digest and verify no other answer opens. A demoted admin loses the visible decision and can no longer read or replay it. |
| Roles restored | The demoted Viewer loses answer access while the remaining Contributor retains it. Both can still read the Brief after the preview is disabled. |

Report the model, host, actual browser locations, assistance, revision and
outcome. This extension cannot establish unassisted setup or two human users.
