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
a signed-out browser sees sign-in and no invitation or Brief. An incomplete
link offers **Shared Projects** without retrying a missing invitation. Verify
**Show** and **Hide** with an empty password field before entering a password. A second browser creates an account, accepts the invitation and
requests access. The operator reviews the request in **Devices** and selects
the guest's Project access. The isolated home has no trusted consent origin.
The test checks the command offered by the dialog and runs the host CLI with
the displayed number, explicit local endpoint and noninteractive confirmation.
This leaves the [owner passkey path](../guides/operator-passkeys.md) untested.
The guest lands on the brief, activates **Check access** with Enter and still sees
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
By default, both links use the configured guest HTTPS origin even when the
operator uses loopback. Choosing an alternate for an invitation leaves member
links on the configured origin. The [test ingress](../../tests/helpers/guest-https.ts) supplies
a private test certificate and forwards only to the isolated UI. This tests
the browser flow without establishing public DNS or certificate trust.

With a loopback or wildcard sign-in address, verify **This computer only**
and **Sign-in address** replace link creation and copying. The raw address
must stay hidden. In the [browser fixture](../../src-ui/src/__tests__/project-settings.browser.test.tsx),
switch to an HTTPS LAN address and verify the invitation uses it. Check the
right inset and 44-pixel touch target in both states. Enable Routes, choose an
alternate and verify the URL uses that hostname. With a verified-email
restriction, **Use default** must retain the email and create nothing.

In the [admin journey](../../tests/project-guest-admin-live.spec.ts), add
the second test address in **Settings → Devices** from a fresh browser.
Reopen **People and access**. Choose the saved address and **Project admin**.
Check the same-Station response and follow the generated link in a separate
browser. Sign in, then switch accounts in a second tab. Choose **Accept
invitation** in the original tab. Expect a 403, unchanged membership and
a pending invitation. Check the updated account name before accepting again.

The guest must stay on the chosen address. **Review** must open the request
for the second account. Confirm the number on the host. The admitted admin
can cancel a pending link and inspect
**Invitation history**, but cannot read the operator’s route list. The
[DNS fixture](../../tests/helpers/guest-dns.cjs) and temporary certificate
apply to the isolated Station process tree. Verify public DNS, certificate
trust and access from a separate network on a deployed Station.

The waiting Commenter must see **Can reply** and an editable composer
without a reload or another click.

A third browser accepts a Viewer invitation to the same publication with
a different account. Reopen the used invitation and choose **Open shared
Projects** with Enter. Reloading must leave the Viewer in the Project list
without showing the invitation or its former Task.
The Viewer can reopen the member link without another
invitation or approval. The [presence check](#guest-presence) runs while the
Viewer's browser is still read-only. Both browsers then get participation
permission. A Viewer
must see who can change their role, have no reply field and receive
`404 Room not found` for a well-formed write to the visible Task.
The Commenter sends a reply and keeps an unsent draft through the
operator's response. The Viewer must see both messages.
The [reading check](../../tests/helpers/guest-task-reading.ts) presses
**End** in each reader's long Chat, checks the bottom after the checklist
renders, then presses **Home**. A [Chromium reflow test](../../src-ui/src/views/account/__tests__/GuestTaskHistory.browser.test.tsx)
holds back a height change to verify the last loaded message stays in view
until a reader scrolls up or a new reply arrives. The operator posts another message.
Both readers keep their place, the Commenter keeps a selected draft and
the Viewer keeps selected message text. **New messages** takes each reader
to the end independently by keyboard or touch. Returning from the Brief
and refreshing the Task must restore the Commenter's place and draft
when access still holds. Repeat at 390 and 1440 pixels in each saved theme.

The Commenter returns from the Task to its Project and the Project list, then reopens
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
first-time human use, offline history and suspended browsers unverified.
The [presence check](#guest-presence) simulates a dropped connection in
one tab while a second browser stays online.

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

The workspace opens on **Overview**. **Chat**, **Plan** and **Details** remain directly
accessible. **Linked chats** on Overview opens authorized Agent conversations. The selected view is retained in
the URL through authority re-verification; protected pane state is recreated
for the current authority and Task incarnation.

When it passes, the lane checks both browsers receive the same server-owned room generation;
implicit join and durable publication; symmetric named presence; autosave;
watch/follow fixture commands and local-input stop; exact revision-bound cursor/selection projection; message and
document convergence over the shared SSE connection; revoked-device access recovery with protected editing and sending controls removed; autosaves leaving immutable revision links unrequested; and same-home SQLite
restoration after a full server restart. While both browsers are offline, the
fixture restarts Station to close existing streams, then uses the dispatcher
to publish a new Brief revision. Reconnect checks the selected
Plan tab, the updated preview when shown, and the exact text and revision in
both editors. Both viewers must join and announce exactly once in the same
new generation and see only themselves, each other and the Agent. After
revocation and another restart, only the owner and Agent remain. A live
snapshot can cancel a document read. The check does not require both
transports to deliver the same revision. It does not claim
draft or edit-mode continuity across authority re-verification. After restart,
the fixture waits for the viewer's published presence before issuing heartbeat;
recovered live snapshots must contain no old cursors or follow panes.

After the owner recovers the saved Brief and room history, the revoked
browser opens the original Task link again. It must show the connection
screen without the Task title, Brief, message, editor or composer. The
original Device credential must return 401 for the same room read that
returned 200 before revocation.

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

## Guest presence

The [guest presence check](../../tests/helpers/guest-task-presence.ts) uses
the operator API to enable the preview and reloads both guest browsers.
It checks a publication shared by two accounts, separately from the Task
workspace's automatic room announcement.

1. A participating Commenter types a draft and opens **Show me here** with
   Enter. The dialog must show **Hidden** and a three-digit participant label.
   **Show when I’m typing** must start unchecked. The read-only Viewer must
   see neither the participant nor a publish action.
2. The Commenter confirms. The Viewer must see **Here now · 1** within
   15 seconds and find the same label in the list. No draft text may appear.
3. **Hide me** must close the Viewer's open list and remove the count.
   Escape must restore focus to the Commenter's trigger and preserve the draft.
4. Clear the draft and show the label again. Disconnect the Commenter while
   the tab is open. The online Viewer must receive a successful roster read
   that still includes the label, then an empty roster for the same publication.
   The open list and count must disappear while the Task remains available.
5. Reconnect. The Commenter must be hidden, with **Show when I’m typing**
   unchecked. Select the checkbox, choose **Show me here** and press Escape.
   The Viewer’s **Typing activity** status must still be empty.
6. Type an unsent reply. Verify that the accepted [typing request](api.md#shared-task-presence)
   has exactly six fields and no draft text. The Viewer must see the same
   label followed by **is typing…** and no draft. The writer keeps focus.
7. Tab out of the reply. The indicator must clear and the draft must remain.
   Open **Visible here** and verify the choice is still checked. Disabling
   the preview must clear both guests’ presence controls within 15 seconds
   and leave the unsent reply editable.

The [three-computer recheck](../plans/multiplayer-validation.md#three-computer-recheck-on-december-14-2026)
covers expiry after network loss. The [typing and feedback run](../plans/multiplayer-validation.md#selected-feedback-and-typing-on-december-12-2026)
checks opt-in, the outgoing fields and clearing the indicator. The [route tests](../../src-server/routes/projects/__tests__/shared-task-presence.test.ts)
use a controlled clock for expiry. The live case uses the real host clock and
Playwright’s offline mode on the Commenter’s browser only. The [guest tests](../../src-ui/src/views/account/__tests__/GuestTaskPresence.test.tsx)
cover activity and consent separately from the browser journey.

## Shared agent extension

Leave `STATION_GUEST_AGENT_PILOT_MODEL` unset for the ordinary guest journey.
To exercise [two real model requests](../../tests/helpers/guest-agent-handoff.ts),
set it to an exact installed local Ollama tag for the guest suite. Use an
isolated Station, approved compute and synthetic content. The operator API sets
the provider, roles and both previews (`shared-task-agents` and `task-review`).
The operator [creates the Agent](../guides/agent-configuration.md#inspect-shared-task-models)
in Project settings and checks the saved audience, connection and model.
The helper enables **Task review** after checking its disabled state.
Use disposable local accounts. The admin can also manage the Project.
The Playwright attachment `handoff-metrics` reports elapsed milliseconds
and the number of decisions. Set `STATION_GUEST_ACCEPTANCE_EVIDENCE_DIR`
to an empty private directory to retain `handoff-metrics.json` and screenshots
after the runner cleans up. Keep account and invitation details private.

| Step | Required observation |
| --- | --- |
| Preview off, then on | The disabled host identifies the preview. The Viewer and Commenter still cannot discover models or read answers when it is enabled. |
| Writer promoted to Contributor, reviewer to Project admin | Decision reads return 404 before **Task review** is enabled. Then `canApprove` is true for the reviewer and false for the writer. Both can open **Ask agent**. The writer asks about the edited Brief. Both read the same published answer naming Friday at 11. Check that each submission carries the Agent definition fingerprint offered to its sender. |
| [Quote and reply](../../tests/helpers/guest-answer-review.ts) | The writer selects the answer in **Plain text** and uses Enter on **Quote** and **Post**. The reviewer taps **Comments**, sees the same quote and note, then taps **Reply** and **Post**. The writer sees the reply. |
| Resolve and reopen | The writer resolves with a reason. The reviewer sees the reason and reopens by touch. Both see the reopened thread. Capture both browsers at 390 and 1440 pixels without horizontal overflow. Use light mode for the writer and dark mode for the reviewer. |
| Preview one note | In both browsers, choose **Select feedback**, select only “Begin with the exact words Support confirmed.” and open **Preview**. Check the original Agent and model spelling at both widths. Expand **Task brief and selected answer**. The preview includes the selected note and omits the reply. The writer goes back and cancels. The reviewer stays in the preview. Only one answer exists. |
| Send feedback | Unload the writer and operator pages. The reviewer adds instructions and chooses **Send feedback**. Only the selected note supplies the opening words. Verify the submission contains ordinal 1 alone. Require a newly accepted request and a revision starting with “Support confirmed” that omits “Pineapple”. |
| Follow the result | Each reader sees the Agent and requester on the open source thread. **View answer 2** opens the same revised answer with a new turn in the original conversation. **Back to comments** by touch and keyboard restores focus to the exact thread. Open the revision again and confirm its comments are empty. **Answer 1** restores the original note and reply. |
| Accept the revision | Accepting Answer 1 returns 404. Reload and check Answer 2 at 390 and 1440 pixels in both themes. Press Enter on **Accept this answer**. Repeating the submission returns the same decision. |
| Writer returns | From the shared Task, choose **Open accepted answer 2**. Compare the exact text, publication and approver. Follow the link from the original discussion to the same revision. Use **Copy decision link** to reopen it from another Contributor browser. Change the digest and verify no other answer opens. |
| Copy a discussion | Copy the link on the original answer. Open it as the Project admin. Verify focus on the thread after the answer renders. Demote the reviewer to Viewer. The answer, comments and decision disappear. Decision reads and replay return 404. Try the same link again and verify the discussion stays unavailable. Return through **Tasks** (accessible name **Shared Tasks**) and verify the original Task bookmark. |
| Stop shared requests | The operator checks **Manage models** and confirms **Turn off**. While confirmation is open the Contributor still sees the offer. After saving, the personal binding remains and the offer disappears. Read both references through the API and both answers in **Past answers**. Inspect the original comments. Check that model actions are absent and human **Reply** still works. |
| Roles restored | The demoted Viewer loses the answer and comments. The remaining Contributor retains answer access. After both previews are disabled, each browser reloads and receives a successful Brief snapshot for the same Project, Task and publication. It displays the saved text with neither **Ask agent** nor **Past answers**. Check that no account session request received HTTP 429. |

Separate controlled tests check boundaries the browser journey cannot establish.

- [Member routes](../../src-server/runtime/routes/__tests__/runtime-routes-task-room-members.test.ts)
  reject mismatched actors, quotes and answer versions, and withhold response
  bodies after a preview cycle or role downgrade. Inspect model input for
  no comments in ordinary refinement and only the chosen note in an explicit
  request. Verify one publication after a lost acknowledgement.
- [Inbox recovery](../../src-server/services/identity/__tests__/local-account-provider.test.ts)
  checks withdrawal and resolution while waiting, then a new request after
  reopening. Restoring the inbox must produce one linked reply.
- [Selection checks](../../src-server/services/projects/__tests__/shared-answer-review-selection.test.ts)
  cover event order, size, exact text and all-or-nothing rejection.

Record whether the model was already loaded. For a slow first answer, check
whether the host accepted and dispatched the request before trying again.
An unconfirmed dispatch can still have an effect. Use a fresh isolated home
for an independent trial and retain the original failure in the report.

Report the model, host, actual browser locations, assistance, revision and
outcome. This extension cannot establish unassisted setup or two human users.
