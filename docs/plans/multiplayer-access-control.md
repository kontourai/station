# Multiplayer access control

Use this review with the [multiplayer pilot](multiplayer-validation.md). It
covers the personal Station host, an invited account and a published Task.
The final section separates preview checks from release criteria. The [deployment
guide](../guides/deployment-authentication.md) owns current configuration.

## Choose the smallest useful grant

| The operator wants to… | Start here | What to make explicit |
| --- | --- | --- |
| Work privately or continue on a phone | Use personal work and [pair a personal Device](../user/getting-started.md#connect-your-phone) if needed | Sharing stays optional. A teammate needs their own account. |
| Send a single result for reading | Create an [answer link](../user/sharing-answers.md) when available | Anyone with the link can read the selected answer until expiry or revocation. No membership or replies. |
| Let a teammate read published work | Invite a Viewer and approve the browser | A Task link opens one publication. Membership covers the Project, including other and future published Tasks. |
| Return to a Task someone can already read | **Shared → Copy link** | The address names the current publication and contains no invitation. It grants nothing, even when forwarded. |
| See who chose to appear in a shared Task | Enable **Shared Task presence**. An approved read-only browser can see visible guests. | Each guest needs a participating browser to show their own label. A Viewer can do this without gaining reply permission. |
| Show when you type a reply | Be visible on a participating browser with Project **Discuss**. | **Show when I’m typing** starts unchecked each visit. Read-only guests can see the indicator. |
| Ask for feedback | Invite a Commenter and explicitly allow **Participate in shared Projects** on their approved browser | New browsers start read-only. The Device choice applies across that browser's Projects, subject to each role. |
| Delegate people management | Use Project admin with **Participate in shared Projects** on the approved browser | They can invite another admin and change other non-owner roles. A participating browser may do more than send replies. |
| Let someone refine an answer with an agent | Use the Shared Task agents preview with a Contributor and a participating browser | Contributor alone cannot start a shared Task run. Never give out a personal Device or operator session to fill the gap. |

**Recommendation.** Keep Project roles and the independent Device ceiling.
Offer the choice between one result and a Project before generating a link.
If someone needs discussion of just one Task, use a separate Project with
only the intended published work. A Task-only invitation would need its own
resource grant, catalogue, history and revocation behavior.

## Assignment and enforcement today

For each operation, identify the person, the client they are using, the
Project and the resource. Each applicable check must succeed. A role name
on a screen describes the assignment. The server decides whether the
specific action is available now.

| Decision | Who assigns it | Where Station applies it |
| --- | --- | --- |
| Host and personal access | The operator configures the Station and approves personal Devices. Station groups cap grants for Devices tied to a person. | [Device authority](../architecture/modules/identity-and-access.md) and [route scopes](../../src-server/security/pairing-route-scopes.ts) restrict operations. A Station Admin and a Project admin are different assignments. |
| Enable sharing | An eligible Station operator enables sharing for one Project. A passkey session needs fresh confirmation. | [Membership service](../../src-server/services/projects/project-membership-service.ts) establishes the initial owner against the current Project. Enabling participation does not publish Tasks. |
| Invite and accept | An active owner or Project admin chooses a role. The recipient signs in and accepts once. Optional email restrictions require a verified address. | [Membership store](../../src-server/services/projects/project-membership-store.ts) checks expiry, cancellation, inviter authority and recipient, then records acceptance and membership together. Cancelling an unused link differs from removing a member. |
| Approve a browser | An operator reviews the account and the matching number with an [owner passkey or host command](../guides/operator-passkeys.md#change-device-access-from-the-browser). | The [account-bound Device gate](../../src-server/runtime/bootstrap/account-bound-device-gate.ts) limits the browser to specific routes and requires the matching current account. Personal access tokens have a separate, narrower policy. |
| Permit participation | An authorized Device administrator chooses **Change access** under **Devices**, selects **Participate in shared Projects** and saves. | [Device editor](../../src-ui/src/views/station/StationDevices.tsx) sends the observed scope with the change. Read and operate still require the appropriate Project action. A Viewer stays a Viewer. |
| Publish or withdraw a Task | A Station operator selects a particular Task. | [Publication service](../../src-server/services/projects/project-shared-task-service.ts) checks operator and Project authority. [Task admission](../../src-server/runtime/routes/task-member-admission.ts) checks Project identity, Task creation time, publication and active membership. Publishing a Task does not share its private Sessions. |
| Show a guest's presence | The operator enables the preview. Only the signed-in guest can choose **Show me here** for their visit. | [Presence service](../../src-server/services/projects/shared-task-presence.ts) checks direct sign-in, the approved browser, Project `view` and this publication. Showing and renewing require participation. [Delivery](../../src-server/routes/projects/shared-task-change-stream.ts) filters queued notices again. |
| Signal typing | The guest opts in separately for this visit. | The [service](../../src-server/services/projects/shared-task-presence.ts) also requires `discuss`, the current visible lease and an increasing sequence. A late start cannot undo a newer stop. |
| Reply | The author needs discussion rights and a participating browser. | [Reply UI](../../src-ui/src/views/account/GuestTaskReply.tsx) supplies the expected person, publication and Task creation time. The [runtime](../../src-server/runtime/routes/runtime-routes.ts) resolves the actual actor, checks Device and membership again and binds the write to that publication. |
| Manage shared models | The operator opens **Project settings → Agents → Manage models**. Project roles alone cannot change this list. | The [Agent update route](../../src-server/routes/agents/shared-task-models.ts) rechecks the operator, Device, Project, preview and saved Agent under the write lock. Replacement requires current installed models. Confirmed removal works offline and leaves the personal model, audience and published answers intact. |
| Ask an agent | An operator enables the preview and selects a local model for a Project Agent. The member needs execute access on a participating browser. | [Requester checks](../../src-server/services/projects/task-room-shared-service.ts) bind the sign-in and browser grant to the published Task. Eligible teammates see published answers. The original requester alone can inspect their request or withdraw it while waiting. |
| Comment on a published answer | Enable **Task review** and **Shared Task agents**. Use a Contributor account in a participating browser. | [Each request](../../src-server/routes/orchestration/task-room-shared-http.ts) checks the signed-in author, execution permission, publication and exact answer version. The current grant and preview are checked again before release. Closing or reopening a thread never changes Task permissions. |
| Send selected comments | Any eligible Contributor can [choose comments](../guides/agent-configuration.md#comment-on-a-shared-answer) by any participant from open threads on one answer. The original Agent and model must still be eligible. | The [selection check](../../src-server/services/projects/shared-answer-review-selection.ts) verifies each event and its exact text. [Dispatch and publication](../../src-server/services/projects/task-room-shared-inference.ts) recheck access and both previews. Threads must remain open through dispatch. The new answer is shared with eligible readers. |
| Change roles and ownership | A manager must hold every action in both the old and proposed roles. Only the owner can transfer to an active member. | [Membership transactions](../../src-server/services/projects/project-membership-store.ts) check the target revision. Transfer promotes the recipient and makes the previous owner an admin. [Delivery checks](../../src-server/services/projects/__tests__/project-membership-delivery-guard.test.ts) cover lost authority while returning sensitive results. |

### Role assignments and effective access

The [role contract](../../packages/contracts/src/project-membership.ts) is
the source of the presets. Each row adds to the previous one. The permissions
are cumulative, but a client still needs a supported operation.

| Role | Added Project actions | What the invitation recipient can actually do |
| --- | --- | --- |
| Viewer | View | Read published Tasks, Project Room messages, files shared in those rooms and shared layouts from an approved browser. |
| Commenter | Discuss | Send human replies after browser promotion. |
| Contributor | Edit, execute | Reply in the guest Task view. [Runtime tests](../../src-server/runtime/routes/__tests__/runtime-routes-task-room-members.test.ts) exercise planning an edit and refusal to save the batch. With **Shared Task agents**, ask an eligible Agent and refine published answers. Add **Task review** to comment on an answer without starting an Agent. |
| Project admin | Approve, manage members and layouts | Manage people and invitations with a participating browser. The approval action does not confer operator consent or a shared Task approval flow. |
| Owner | Manage extensions and compute | Transfer ownership and manage Project policy where supported. Host, provider and tool authorization stay independent. |

The [SDK](../../packages/sdk/src/client/project-access.ts) requires a current
manager for an administration view. The [picker](../../src-ui/src/components/people/projectRoles.ts)
also requires active membership and management authority, excludes ownership
and checks the chosen actions. The [form](../../src-ui/src/components/people/InviteFlow.tsx)
rechecks its selection on submit. Server checks remain authoritative for
another client or a change made while the form is open.

**Withdrawal.** The [publication service](../../src-server/services/projects/project-shared-task-service.ts)
wakes readers of the exact withdrawn publication after the store succeeds.
Each [stream](../../src-server/routes/projects/shared-task-change-stream.ts)
closes without sending a final message. Connected clients recheck the
original publication, including when a Task was opened from the list.
The Task ID alone cannot select a later publication. This is a delivery
safeguard. Offline copies and other Project grants remain separate.

The [guest reply control](../../src-ui/src/views/account/GuestTaskReply.tsx)
checks the Task room’s current write permission. TaskGraph may store the
Project slug or the local ID. The room must match one of those keys on the
publication. A guest can see the Project role from **My access**
when the account, Project ID and slug all match. This role tells the guest
whom to ask. It cannot enable the composer. The open Task checks again
when the tab returns to the foreground and while a Commenter or higher
waits for participation. An unavailable check offers a retry.

The Project catalogue shows only `view` to every invited member. **My access**
identifies the admin or owner for this account, Project ID and slug. Only
then does the Project request **People and access**. Its own server read
determines whether to show the list. Changes additionally require the
browser grant, current actor, membership, scope and revision.

### Other paths that matter for a team

- [Project Rooms](../../src-server/runtime/routes/project-room-access.ts)
  compose membership with transport permission. Only the Station owner may ask a Room
  agent. The request also needs execution authority and a verified execution root. [Context tests](../../src-server/services/projects/project-room-agent-task-context.test.ts)
  cover published summaries, late withdrawal and result delivery. This path
  is separate from the guest Task composer.
- [Agent audience](../design/project-membership.md#agent-audience) controls
  discovery. A visible agent grants no turn, provider, host or tool access.
  [Project tool policy](../reference/api.md#project-tool-library) remains
  owner-controlled. Personal layouts, shared layouts and Project files have
  separate rules.
- An [Agent maintainer](../guides/agent-configuration.md#name-a-maintainer)
  needs current `execute` and gains no action from the role. They can suspend,
  resume and hand over that one Agent. Test the handover with two people on
  separate Devices.
- On a personal Station, [Project schedules](../../src-server/services/scheduling/scheduled-project-runs.ts)
  run only for the Station owner. A member's `execute` permission alone
  cannot start a scheduled run.
  [Project memory](../../src-server/services/projects/project-memory-store.ts)
  remains owner-only. Publish a selected lesson explicitly in a future pilot.

## What losing access means

| Change | Expected effect | Evidence still needed |
| --- | --- | --- |
| Cancel or expire an invitation | Prevent acceptance. Existing membership requires its own change. | Repeat with two people racing to accept a general link. |
| Hide a visit or disable Shared Task presence | **Hide me** ends one visit. A second visible tab can keep the person listed. Turning the preview off clears all visits and keeps the Brief and Chat available. | Close one of two visible tabs on separate Devices. Disconnect the other and observe expiry. |
| Stop sharing typing | Unchecking keeps the label visible. A lost stop expires after five seconds on the server. | Blur the reply and verify the indicator clears while the draft stays editable. Check that a new visit starts unchecked. |
| Remove participation from one Device | Keep reads if otherwise allowed. Stop new presence announcements, renewals, replies and membership changes there. | Show the change with an unsent draft and a second Device for the same person. |
| Revoke a Device or end a session | That credential or session stops working. Membership remains a separate record. | Repeat with physical devices, a disconnected client and reconnect. |
| Demote a member | The new action set applies across their clients. Old decisions cannot authorize later writes. | Observe the same change in a second open browser, an active job and a queued request. |
| Withdraw a Task | Remove that publication. Old bookmarks cannot open a later republication. | The idle Windows Brief cleared in the [three-computer check](multiplayer-validation.md#three-computer-checks-on-december-12-2026). Test a suspended phone and republication on a live host. |
| Revoke membership | Stop Project access across the person's Devices. The removal dialog also offers to cancel open general links and invitations they sent, checked by default. Agents they maintain stop until someone accepts them. Keep their account, other Projects and authorship. | Show the other Project and another active member still working on a second host. |

Already read or downloaded copies cannot be recalled. Separate a live
screen clearing, a refused new request, a closed stream and a stopped job
in every receipt. Each is a different observation.

## Evidence and limits

On December 11, 2026, four local `npm run test:focused --` selections
exercised the checks below. The server suites use isolated stores, test
principals and controlled dependencies. The UI suites include simulated
network responses. Passing them does not prove deployment isolation, a
human approval, a provider charge or a physical device.

| Code under test | Result | Boundary checked |
| --- | --- | --- |
| `43d93294f8` | 331 tests in 10 files | Membership service, store and delivery, publication service and routes, Task member runtime, Room access, agent audience, pairing approval and route scopes |
| `c8450d0676` | 86 tests in 7 files | Invitation form and role picker, access panel, recipient sign-in, guest administration and replies, SDK access client |
| `c8450d0676` | 126 tests in 8 files | Station groups, account tokens, layout ownership and routes, Room agent dispatch, context and publication, scheduled work |
| `34bc89131e` | 101 tests in 3 files | [Station Devices](../../src-ui/src/views/station/__tests__/StationDevices.test.tsx), Connect scope editor and Device activity. Checked account names, saved grants, extra permissions and personal Device labels. |

At `443b03bb01`, the same 28 files passed together in one focused run
(644 tests). The [guest journey](multiplayer-validation.md#local-observations-on-december-11-2026)
also passed separately after the invitation and Device identity refactor.

The [three-computer presence check](multiplayer-validation.md#guest-presence-on-december-12-2026)
separates a participating Commenter from a Viewer using a read-only browser.
The [route tests](../../src-server/routes/projects/__tests__/shared-task-presence.test.ts)
also cover a Viewer with a participating Device, stale consent, lease expiry,
access loss before delivery and isolation after a Task is shared again.
Those tests use fixture identities. The [mounted test](../../src-server/runtime/routes/__tests__/runtime-routes-task-room-members.test.ts)
exercises signed accounts and revocation. None measures human understanding.

For release review, run the [browser checks](multiplayer-validation.md#run-the-local-checks)
and repeat the focused suites for every changed boundary. Start with the
[membership tests](../../src-server/services/projects/__tests__/project-membership-store.test.ts),
[shared Task responses](../../src-server/routes/projects/__tests__/project-shared-tasks.routes.test.ts),
[account tokens](../../src-server/runtime/routes/__tests__/runtime-routes-account-personal-tokens.test.ts),
[Station groups](../../src-server/services/access/__tests__/station-groups.test.ts)
and [job creator checks](../../src-server/services/scheduling/__tests__/project-schedules.test.ts).
Inspect the actual writes and released data alongside the status codes.

## Improve onboarding without widening access

1. **Before sending**, the [Task invitation](../../src-ui/src/components/people/InvitationScope.tsx)
   shows the published Tasks and active members. It checks the publication
   again before creating the link. The list can change after that check.
   Project invitations start at Viewer. A Task invitation suggests Commenter
   when available. Verify reachability from the recipient's network and
   test whether senders notice the difference between reading and managing.
2. **During approval**, show the specific person, browser, current role
   and Project together. Offer a direct route to the approved browser's
   access editor. The editor now shows the account on the Device and explains
   the effect across Projects. Keep read-only as the default. A one-click reply
   grant should first support a Project-specific ceiling.
3. **After acceptance**, show what the person can do here, what is missing
   and who can change it. Distinguish a missing role, read-only browser,
   withdrawn publication and temporary check failure using only information
   the caller may see. Reuse **My access** and **People and access**.
4. **When removing access**, preview what remains. Offer separate controls
   for publication, role, membership and Device. Keep unrelated personal
   work and the other members' access intact.

## Release conditions for shared agent work

Start with the [model-only design](../design/task-room-agent-requests.md#shared-work-negotiation).
Require a current account, participating browser, exact publication, active
Contributor or higher, an eligible agent and an explicit host, model and
budget grant. Keep tools, private history, memory and filesystem access off.
Record the human requester separately from the agent, approver, host, payer
and external account. No personal fallback when a grant is missing.

The [direct account session check](../design/project-membership.md)
compares the original sign-in after a host restart. It refuses replacement
sessions and unsupported continuation grants. The [admission check](../../src-server/services/projects/task-room-shared-admission.ts)
also verifies the original Device grant, membership revision, Agent audience
and local model selection. The [inbox](../../src-server/services/projects/task-room-shared-inbox.ts)
checks the saved Agent and provider generations before dispatch. Model-only
requests have a bounded output and a single attempt. The pilot does not
supply per-person spending limits or approval of paid external compute.

Before release, remove each grant independently before acceptance, while
queued, during execution and before publication. Require a visible outcome
for both people, one durable effect per request and no publication to a
former audience. A lost acknowledgement needs reconciliation. A withdrawal
request alone cannot establish that an external effect stopped. Bind any
future approval to an exact reviewed revision and action, handle competing
decisions once and test changes to the approver's eligibility.

Run the [two-person pilot](multiplayer-validation.md#two-person-pilot)
with an unrelated private Project and a second authorized member as controls.
Treat tools, unattended schedules, shared memory, native clients and another
execution host as separate qualifications.
