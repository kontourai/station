# Multiplayer validation

**Proposed release criteria for [#4647](https://github.com/kontourai/station/issues/4647).**
Start with a developer who already has useful work. They can finish alone,
send someone an answer, or invite a teammate to help. The first multiplayer
milestone ends when the teammate can improve an exact published result and
both people can find the revision later.

GitHub owns live work and blockers. Use this plan to decide what a result
proves. [#497](https://github.com/kontourai/station/issues/497) also requires
two runners and a viewing client. A successful one-host pilot leaves that
broader obligation open.

Start with [multiplayer access control](multiplayer-access-control.md)
to choose the smallest grant and check which actions the client and server
actually support. Include both a positive and a refused action for every role.

## What to show

**Start alone. Bring someone in at the decision.** Open a private Project,
publish a launch checklist and invite support to confirm the rollout window.
Show the Project role and what else it covers before sending the link. Follow
the guest from the invitation to the brief, through browser approval and into
the discussion. End with the operator back in private work. Demonstrate this
with synthetic data and show the waiting time. A link to one Task still
grants a Project role when the recipient accepts the invitation.

[Kiro Crew's release notes](https://github.com/kirodotdev/KiroCrew/releases/tag/v0.15.0)
describe replies attached to the initiating message and recovery after a
crash. Its [attribution code](https://github.com/kirodotdev/KiroCrew/blob/v0.15.0/src/kiro_crew/shared_crew/attribution.py)
distinguishes session creator from message author. Its [admission code](https://github.com/kirodotdev/KiroCrew/blob/v0.15.0/src/kiro_crew/shared_crew/admission_gate.py)
accounts for capacity by requester and handles uncertain outcomes after
restart. Those are useful tests for a team sharing one host. This comparison
comes from source and release notes. We have no comparative usability timing.

Start a bug fix on a laptop. Time how long it takes the developer to
connect a phone, find the same Task and inspect the latest test result.
Record each time they need help or have to copy context between devices.

Ask a teammate to review the fix in the Task conversation. Can they find
the checks beside the answer and identify which revision changed, who
requested it, where it ran and who can approve it? Label unknown costs and
missing checks. Show what happens when a run is interrupted and how the
team recovers before making reliability claims.

The [development pilot](#discussion-links-and-past-answers-on-december-12-2026)
adds a second step. Select one comment, see what the model will receive
and open its revision from the original thread. Include the model turning
off and the discussion staying readable. The run used a local model.
Keep cost attribution, unassisted setup and live restart recovery out of
release claims until each is measured.

## Evidence by journey

Read each row independently. The evidence column covers December 11–14,
2026 source review and development builds. Check the candidate build
again before changing release copy. **No journey here has independent
first-time user evidence.**

| Journey | Strongest evidence in this assessment | Next observation needed |
| --- | --- | --- |
| Work alone | Desktop and phone-width [first run](../../tests/first-run-live.spec.ts) with an isolated home and a local model fixture for the phone reply | Repeat on an installed build. Compare setup and private work before sharing, during sharing and after turning it off. No new team steps. |
| Send one answer | At `0b650f7379`, an [unpaired Chromium reader](../../tests/answer-share-live.spec.ts) on the same Mac saw only the answer and limited provenance. Reopening in the same tab after revocation or expiry cleared the answer. | Have a first-time reader open the [link](../user/sharing-answers.md) on another device. Check whether both people understand that it grants no replies and revocation cannot recall a delivered copy. |
| Invite a Commenter | [Guest browser journey](../../tests/project-guest-shared-task-live.spec.ts) on macOS, Linux and Windows with Project activation from a private Task and host approval | Have two people set up access, accept, approve the browser with an owner passkey, allow replies and exchange feedback using only visible controls. |
| Choose an invitation route | [Invitation controls](../../src-ui/src/__tests__/project-settings.browser.test.tsx) use a simulated route report and handshake. The [guest admin fixture](../../tests/project-guest-admin-live.spec.ts) saves a route on first use, selects it after reload and opens the generated invitation in another browser with isolated DNS and TLS. | From a different network, choose a real reachable VPN route, accept the Task link and confirm its role. Withdraw the route before creating a second link. Verify no invitation is issued and the default remains usable. |
| Return through a sign-in provider | [Keycloak with an approved browser](#external-sign-in-on-december-12-2026) reopened the exact published Task and refused it after membership removal. | Repeat on a reachable HTTPS Station with a separately administered identity provider. |
| See who is here | [Separate Linux and Windows browsers](#three-computer-recheck-on-december-14-2026) checked per-tab consent, hiding, expiry after simulated network loss, fresh consent on return and disabling the preview. | Ask first-time guests who can see them. Repeat on a suspended phone and with two tabs for the same person. |
| Work concurrently | [Personal room fixture](../reference/project-task-room-collaboration-acceptance.md) with two paired devices. The [typing pilot](#selected-feedback-and-typing-on-december-12-2026) checked focus and privacy while a draft was open. | Two accounts send while one is reading. Preserve draft, focus, position and attribution. Observe simultaneous edits and stale revisions separately. |
| Withdraw access | Open Chat and Brief cleared on two computers. Saved links and history were refused. Membership was removed separately. [Account lab](../guides/local-collaboration-lab.md) covers session changes. | Repeat on a suspended phone and while typing, queued and running. Check the affected stream, delayed result and reopened link. Another authorized person's work continues. |
| Resume after interruption | Personal room persistence and local account restart checks | Interrupt a real request before and after acknowledgement. Reconnect, restart and upgrade. Verify one effect, the original author and result, or an explicit unknown outcome. |
| Hand off to an agent | [Two automated guests](#combined-guest-journey-on-december-14-2026) refined one answer with a preloaded model and checked access after model removal. The [earlier run](#three-computer-recheck-on-december-14-2026) exposed a cold-start failure. | Have two people set up the Agent and refine the same answer unaided. Check how they handle a request with no confirmed answer. |
| Comment on a published answer | [Two accounts sent one selected note](#selected-feedback-on-december-14-2026) and opened the revision with keyboard and emulated touch. | Check whether first-time readers can choose the right note and find the original discussion again. |
| Approve a shared decision | [Shared approval plan](https://github.com/kontourai/station/issues/4139) | Two eligible people answer one pending decision. Observe one effect and the same actor and outcome for both. |
| Reuse a lesson | [Project memory](../../src-server/services/projects/project-memory-store.ts) is owner-only | Deliberately publish a correction. Show its source in a second person's fresh Task, then remove it. Private notes and another Project stay separate. |
| Run ongoing work | [Project schedules](../user/automations.md#project-schedules) act for their creator | Show requester, runner, funding and tool account. Exhaust the budget and remove the creator. Work must pause or use an explicitly accepted transfer. |
| Join remotely | Separate [transport and enrollment profiles](../guides/local-collaboration-lab.md) | Join on a different network from a clean browser, then a physical phone. Test an unreachable address, a sleeping host and a resumed connection. Record each transport separately. |

## Local observations on December 11, 2026

Development builds on macOS, Node 24.23.0, Chromium and isolated homes.
The observations below span several revisions. They do not qualify a release.

- The security lab initially returned 403 on number matching. With the
  approval wiring in `773dc4e0ae`, the security and account profiles passed
  separately. Both first-run cases passed on that base with guest UI edits
  in progress. The phone case used a local provider fixture.
- At `d3a2ae3223`, the three personal room cases and guest administration
  passed. The guest test tried to refresh a Task the live view had already
  removed. At `cb24cecb02`, reopening the original bookmark passed with API
  approval and permission changes.
- At `5a3ea84d87`, 146 focused tests passed. A separate browser run received
  HTTP 503 while seeding the first message. The host logged a locked database
  during configuration reconciliation and a room shutdown error. The cause
  remains open. The revised test writes the message and brief through the
  operator UI and checks both before sharing.
- At `cb80ea9bd6`, the operator reached account review. The number entry
  field expected by the test belongs on a separate passkey page. Record the
  host CLI and browser passkey journeys separately.
- At `eb0440a51d`, the [guest case](../reference/project-task-room-collaboration-acceptance.md)
  passed using the number visible to the guest, the host approval command
  offered by Station and the **Devices** permission editor. Both people
  exchanged messages in separate browser contexts. Reopening after unsharing
  showed the recovery notice and history returned 404. The test retained eight
  local captures. Project setup and membership removal used the API.
- At `43d93294f8`, the guest case passed with the Project-wide scope shown
  to both people and a separate assertion that the open Chat lost access
  before navigation. A previous combined attempt failed at startup because
  a documentation commit changed HEAD mid-build. Keep HEAD fixed for the
  entire browser suite, including setup and shutdown.
- At `c8450d0676`, all five cases in the combined Chromium command below
  passed in one run with no retries. The guest followed the host CLI approval
  route. The [access review](multiplayer-access-control.md#evidence-and-limits)
  records the separate UI, SDK and server checks.
- At `8834faaa4d`, host sleep interrupted setup. The system log showed
  sleep intervals longer than the fixture deadlines. With sleep prevented,
  four cases passed. The guest test set the operator's theme locally, but
  the account preference restored dark mode. The disk also filled during
  trace capture. At `77a5150539`, the guest case passed after selecting
  the operator's theme in Appearance and checking the saved response.
- At `34bc89131e`, all five Chromium cases passed together without retries.
  The operator found the right browser by its approved account. The list
  and editor showed the saved participation grant in both themes at 390 and
  1440 pixels. After the UI refactor at `443b03bb01`, the guest case passed
  separately, including the same checks, replies and live withdrawal.

## Invitation checks on December 12, 2026

- At `9e62ea59c0`, 656 focused tests passed across 29 files. Earlier
  captures showed radio buttons above their labels and an isolated fourth
  choice. The revised grid kept four 44-pixel targets in two rows at both
  widths. All five Chromium cases passed together.
- At `895f8edc15`, a verifier removed the comparison of Task titles during
  the invitation check. The rename case failed as intended. All 18 cases
  passed before the change and after byte-for-byte restoration.
- Two further tests caught a request sent after the dialog closed and a
  paused submission while offline. At `33ce3ab090`, all 132 tests in the
  eight affected UI files passed. The five live Chromium cases passed
  together without retries. Before sign-in, the guest saw the offered role
  and no Task titles. After approval, they saw both published Tasks. After
  the operator withdrew the linked Task, the other one remained available.
  The email draft, dismissal and offline checks used a controlled transport.
- At `4146fc5723`, the [invited administrator](../../tests/project-guest-admin-live.spec.ts)
  journey passed in 57.7 seconds without retries. The admin saw the same
  **Participate in shared Projects** label as the operator. Restricting
  browser access disabled link creation. Restoring it required no new
  pairing. The test changes Device grants through the operator API.
  A separate Linux run passed 229 focused tests across 12 files, including
  Chromium checks for changed model choices and retained answers.

## Three-computer checks on December 12, 2026

The operator used a development build on macOS. Separate Chromium browsers
on Linux and Windows used different local accounts. Playwright Core 1.65.1
connected through private SSH forwards. The operator approved the displayed
numbers with the host CLI. The test used the Device editor for the Commenter
and the API for the Viewer. This setup measures behavior across machines.
It cannot measure whether two people understand the flow without coaching.

- At `f8e2f324f9`, the Viewer could read the discussion and the server
  refused a valid write. After withdrawal, the Windows Brief remained on
  screen past the 15-second check. The idle heartbeat was 30 seconds.
  The host now closes the exact publication's streams on withdrawal.
- At `1c1e66ae03`, both guests received the messages. After the operator
  closed the invitation, the sharing panel still covered **Edit brief**.
  The new test uses an ordinary pointer click and checks focus on return.
- At `411b2b2927`, the three-machine Chromium case passed without retries.
  The operator closed the invitation and edited the Brief. Both guests
  saw the change. The Commenter kept a focused draft. Both open views
  cleared within 15 seconds of withdrawal, both saved links refused the
  old publication and the other Task stayed published. Removing the
  Commenter's membership left the account and approved browser intact.
- At `759cf37abe`, the member link opened the original publication on
  Windows without another invitation or approval. The Commenter cancelled
  a voluntary exit and kept their reply. Withdrawal cleared the view with
  a new draft still open. The guest admin case passed at 390 and 1440
  pixels, including Device scope changes and self-demotion.
- At `afae293ca9`, both computers received the operator's message, but a
  429 on the Commenter's final session check prevented display. The shared
  network address pooled both guests' successful checks with login attempts.
  Verified session reads now use a separate allowance per person and peer.
- At `8a2c39dd1b`, the three-machine case passed without retries in 4.5
  minutes. The Commenter saw both replies, returned to the Project without
  triggering an administration read and used the keyboard to reopen the
  Brief. Both withdrawal checks passed. The fixture now spreads parallel
  instances across more port blocks after another build claimed a port
  before startup. Matching boot and shutdown identities are still required.
- The invited admin test at `8a2c39dd1b` could not find **People and access**.
  The catalogue returns only `view` even to admins. The Project now uses
  **My access** to discover administrators and independently verifies the
  list and browser permission.
- At `c0cfb22b8d`, the three-computer case passed in 2.5 minutes and the
  invited admin case in 58 seconds, both without retries. The operator
  opened **Share** on a private Task in both themes at 390 and 1440 pixels.
  Enabling sharing created neither a publication nor an invitation. The
  Commenter saw **Can reply** without reloading after the operator allowed
  participation. The Viewer still could not write. The admin opened the
  list read-only, managed invitations after approval and saw the effect
  of giving up the admin role. Runtime includes setup and teardown.
  The private forwards made the local address reachable for this test.
  A separate public address or deployment still needs its own check.
- In a separate provider check, the Station Codex adapter completed a
  synthetic checklist request with `gpt-6-luna` in read-only mode without
  tool calls. Haiku and a free OpenCode provider hit quota limits. This
  proves only that the tested adapter reached Luna. The [shared Task preview](../guides/agent-configuration.md#inspect-shared-task-models)
  uses a separate restricted Ollama connection.

## Two-account model check on December 12, 2026

At `7752e53aaa`, the [extended guest journey](../reference/project-task-room-collaboration-acceptance.md#shared-agent-extension)
passed in 7.8 minutes with no retries. A Mac hosted an isolated Station.
Linux and Windows ran separate Chromium clients with independent accounts.
The Windows computer served its installed `qwen3.6:27b` over a private
loopback forward for this experiment. The Station adapter still addressed
its standard local endpoint. This setup does not qualify a remote provider
configuration or a second Station execution runner.

1. The Viewer and Commenter could not access shared compute. With the
   preview enabled and both promoted to Contributor, the first asked about
   the revised Brief. Both browsers read the same Friday 11 am answer.
2. The second Contributor selected that answer and requested a change.
   Both browsers read the revision beginning “Support confirmed” with a
   different turn, the same original thread and the second requester.
3. Returning the second person to Viewer removed the Agent controls and
   answer from their open page. The first retained access. Restoring the
   roles and disabling the preview preserved the Brief. Task withdrawal
   then cleared both pages.

The model used synthetic data. The operator API configured the Agent,
connection, preview and roles. Browser approval used the host CLI.
The test leaves unassisted human onboarding, restart during actual inference
and work on an independent execution runner open.

At `38ed9ad77b`, the three-computer run passed in 6.4 minutes without
retries. The operator used **Project settings → Agents → Set up** to create
Release editor. The test checked the saved audience and model, then both
guests inspected the original answer and its revision. After demotion,
the second guest retained discussion access. General room history no
longer included “Support confirmed”. The earlier test checked only the
answer panel and publication list and missed that exposure. A mounted
test also checks both history readers for the original answer.

This run still used the API for the preview, provider and role changes
and the CLI for browser approval. The setup and guest controls ran in
Chromium. A separate remount test caught a stale offer on immediate
return. Queries now belong to one visit and recheck access on reopen.

## Guest presence on December 12, 2026

At `dd239ba45e`, the [automated guest journey](../../tests/project-guest-shared-task-live.spec.ts)
passed in 3.8 minutes. An isolated macOS Station served Chromium on Linux and
Windows with independent guest accounts. The operator used the API to toggle
**Shared Task presence** and the host CLI for browser approval.

| Action | Observation on the other computer |
| --- | --- |
| A Commenter typed a private draft and opened **Show me here** with Enter. | The Viewer saw no one. Their read-only browser had no action to publish their own presence. |
| The Commenter confirmed the displayed label. | **Here now · 1** appeared. The Viewer saw that three-digit participant label and no draft text. |
| The Commenter chose **Hide me**. | The Viewer's list closed. Escape returned focus to the Commenter's trigger and the original draft remained editable. |
| The Commenter appeared again and the operator disabled the preview. | Both controls disappeared. The Commenter could still reply. |

The [presence assertions](../../tests/helpers/guest-task-presence.ts) run before
the Viewer receives a participating browser grant. The rest of the journey
checked discussion, Brief updates and withdrawal. The preview was off during
withdrawal. The run does not demonstrate an interrupted lease expiring across
machines, a suspended phone, or two people completing onboarding without help.

## Answer comments on December 12, 2026

At `b6af8bd331`, the [automated guest journey](../reference/project-task-room-collaboration-acceptance.md#shared-agent-extension)
passed in eight minutes with zero retries. An isolated macOS Station served
separate accounts in Chromium on Linux and Windows. Both read the same
Friday 11 am answer from `qwen3.6:27b` on Windows through a private tunnel.

| Action | What the other account saw |
| --- | --- |
| The writer selected the plain text and posted “Please credit Support.” using Enter. | The reviewer saw the quote and comment on Answer 1. |
| The reviewer tapped **Reply**. The writer resolved the thread and the reviewer reopened it. | The other browser showed each change. The open discussion fit at 390 and 1440 pixels in both themes. |
| The reviewer chose **Refine this answer** and supplied new instructions. | Answer 2 began with “Support confirmed” in the same Agent thread. The new version had no comments. Returning to Answer 1 restored the discussion. |
| The operator changed the reviewer's role to Viewer. | The affected browser lost answer and review access. The writer could still ask the Agent. |

The operator set up the Agent through Project settings. Browser approval used
the host CLI. The API configured the provider, roles and previews. Touch was
emulated. This run covers member comments and a separate refinement. It does
not establish selected feedback delivery, physical phone use or unassisted
onboarding. [Mounted requests](../../src-server/runtime/routes/__tests__/runtime-routes-task-room-members.test.ts)
also checked that a held response could not release comments after a preview
cycle or a downgrade.

## Selected feedback and typing on December 12, 2026

The [live journey](../../tests/project-guest-shared-task-live.spec.ts) at
`e76a3dfef2` passed in 7.5 minutes with no retries. The macOS operator used
an isolated personal Station. Two automated accounts ran in Chromium on
Linux and Windows. The operator used Project settings to create the Agent
with a local Windows Ollama model (`qwen3.6:27b`) over a private tunnel.
Setup used the API for previews, roles and the provider, and the host CLI
for browser approval. The run used emulated touch.

| Interaction | Observed result |
| --- | --- |
| A Commenter enabled typing for one visit, then typed and left the reply field. | The read-only Viewer saw the alias and a typing indicator that cleared on blur. The request had exactly six fields, with no draft. Focus and the unsent draft stayed with the writer. |
| Two Contributors discussed one published answer and selected just the first comment. | The preview and submitted selection omitted the second note. Only the selected comment supplied the words “Support confirmed”. The revised answer began with those words and kept Friday at 11. |
| Each account opened the attributed reply from the source discussion. | Both read the same revision. Its comments started empty. Returning to Answer 1 restored the discussion. Demotion removed answer access for the affected account. |
| Both accounts used the review controls at 390 and 1440 pixels. | Light and dark captures showed the action groups aligned at the right. The measured Refine, Resolve and Select feedback targets were at least 44 pixels tall. |

An earlier run at `b2c13fc7eb` repeated the requested phrase in the prompt.
That checked delivery but could not establish that the selected comment made
a difference. Two subsequent attempts at `5285746050` and `4e08ad722f`
hit HTTP 429 on account checks and lost the Brief. Grouping simultaneous
checks alone was insufficient. The passing run also used the revised
[verified read allowance](../guides/deployment-authentication.md).

At `dea1d4dc7a`, the same three-computer journey passed in 7.4 minutes
with no retries. Both accounts opened the revision, used **Back to comments**
by keyboard or emulated touch, and regained focus on the exact open thread.
The later password toggle and Devices header changes were outside this run.

Playwright and the Station shutdown both exited successfully. The Windows
SSH launcher returned 255 during cleanup. These observations cover one
Station and automated guests. They leave two execution runners, independent
people, a physical phone and unassisted onboarding unverified.

At `3b3df064a5`, a separate three-computer run without Agent requests
passed in 3.4 minutes. It covered an incomplete invitation, password masking
before entry, Device controls and reply access. The recovery action looked
centered even though the test passed. Its wrapper fit the button, so the
follow-up checks placement against the whole alert. Both remote launchers
closed normally. The Linux desktop and phone first-run cases also passed at
that revision. The phone used a local model fixture for its streamed reply.

## Discussion links and past answers on December 12, 2026

At `a460062f9f`, the three-computer [guest journey](../../tests/helpers/guest-agent-handoff.ts)
passed in 4.5 minutes with no retries. The macOS operator, automated Linux
and Windows guests and local Windows model used the same topology as the
selected feedback check. Both remote browser launchers closed normally.

| Action | Observation |
| --- | --- |
| Copy a discussion after a revision arrives | The other Contributor followed the link, saw Answer 1 and retained keyboard focus on its thread after the text rendered. The link used a publication and an opaque selector. |
| Reduce that Contributor to Viewer | The open answer and comments disappeared. Reopening the discussion failed. Returning through **Tasks** restored the ordinary Task bookmark. |
| Confirm **Turn off** in the operator’s model dialog | The personal model and connection stayed in place. The remaining Contributor reloaded and opened **Past answers**. They could read the revision, original answer and thread. Agent requests and editing controls were absent. **Reply** remained editable. |
| Withdraw the Task | Both browsers cleared the publication. The guest’s unsent text could not keep it open. |

An earlier check at `d5be1bea8d` stopped on a saved change awaiting
activation (HTTP 202). The corrected check verifies the saved binding and
the guest’s effective access. At `8aa0f799d5`, the test compared a discussion
link with a Task bookmark. The passing run checks both destinations separately.
The local HTTP suite also refused a new request after removal without starting
model work. Browser visibility alone cannot prove that refusal.

## External sign-in on December 12, 2026

Tested a local Keycloak 26.8.2 realm and a fresh Chromium profile against
an isolated Station. The confidential client required S256 PKCE and the
exact [Station callback](../guides/deployment-authentication.md#optional-oidc-choices-with-local-accounts).
The Station held two Projects, one private and one with a published Task.

| Step | Observed |
| --- | --- |
| Open a verified-email invitation while signed in under a different local username | The browser offered **Sign out** and withheld **Accept invitation**. Signing out and reloading kept the invitation. |
| Check the sign-in choices at 390 and 1440 px, in both themes | Keycloak appeared first. Keyboard and touch opened and closed **Other sign-in methods**. The form offered no new username registration. |
| Decline Keycloak consent, then retry | The browser returned to the same invitation. No membership appeared. The same link still worked. |
| Sign in from an invitation at 390 px | A verified email matched the invitation. The membership list stayed empty until **Accept invitation**. |
| Accept as Viewer | No Task title appeared before the browser request and matching six-digit approval on the host. The published Task then appeared. The private Project stayed hidden. |
| Sign out and open the saved Task at 1440 px | With the browser callback and discovery fixes alone, Keycloak returned to the Project list. With the saved-link fix, keyboard sign-in restored the identical URL and the selected Task content loaded. |
| Remove the Viewer and reload | The account remained signed in. The Task disappeared and the account had no shared Projects. |

One operator controlled this run on loopback. It covers no hosted Kontour
account, public social provider, physical phone or independent participant.
Repeat the last two steps with the real member link. A generic “Shared Task”
heading can appear before the content check finishes.

## Three-computer recheck on December 14, 2026

On `425533c427` the first model request never left the guest browser.
Five session checks returned 429. The Brief disappeared, and narrowing
the window clipped the question. The [account limits](../guides/deployment-authentication.md)
now allow the checks before and after protected reads while retaining the
peer limit for pending, failed and excess attempts.

At `19a0c1dde8` the same automated journey passed in 10.6 minutes without
retries. The Mac hosted Station, Linux and Windows ran the two guest
browsers, and the Windows computer served `qwen3.6:27b` over loopback.
The test checked the full draft and send button at 390 and 1440 pixels.
Both guests saw the same revision in the original thread. Demotion removed
answer access from one browser while the other retained it. Withdrawing the
Task cleared both views.

The operator created the Agent in Settings. The test still used the API
for roles, provider and preview, and the CLI for approval. Window widths
do not qualify a physical phone. This run predates the audience review
step added in [#6413](https://github.com/kontourai/station/pull/6413).

At `664a8890a9`, both guests completed the [presence check](../reference/project-task-room-collaboration-acceptance.md#guest-presence)
after the operator reviewed the Task audience. The Linux Commenter went
offline through Playwright with the tab open. The Windows Viewer received
the same guest label and then an empty roster from the same publication.
The list closed while the Brief stayed available. Reconnecting left the
Commenter hidden until they gave fresh consent. The host used its normal
clock. A sleeping device and loss of the physical network remain untested.

The first model request in that run was accepted and marked dispatched.
The second browser still had no published answer after 315 seconds. The
host retained the uncertain request. A separate load of the Windows model
without a prompt exceeded two minutes. This makes startup time worth
measuring separately but does not establish why the answer was missing.

In a fresh home at the same revision, the isolated Windows Ollama server
loaded `qwen3.6:27b` with an 8,192-token context in 181 seconds before the
test. The guest journey then passed in 6.5 minutes without retries. Both
guests read the original and revised answers, checked attribution and saw
the effect of demotion and Task withdrawal. The operator used the CLI for
browser approval and the API for roles, preview and provider setup. These
are automated accounts. Cold loading within the normal request deadline
and independent human onboarding remain open.

## Selected feedback on December 14, 2026

At `3ded00cc9c` both automated guests followed one review comment to
the revision it requested. Demotion removed the answer and discussion.
The last reload failed while the first browser was still reading the Brief.
The five-second assertion expired with the document request outstanding.
The [handoff check](../../tests/helpers/guest-agent-handoff.ts) now allows
15 seconds for that specific publication read after reload. It checks the
HTTP status, Project, Task and text before verifying the visible Brief.

At `f0da0b257f` the complete journey passed in 6.9 minutes without retries.
The Mac hosted Station. Linux and Windows ran separate Chromium accounts.
The isolated Windows Ollama process loaded `qwen3.6:27b` before the trial.

1. Both guests read Answer 1. One posted a comment asking for the opening
   words “Support confirmed”. The other replied with a different note.
   Both saw the thread resolve and reopen.
2. The second guest selected only the first comment. The preview included
   the saved Brief and original answer, and excluded the reply. The Agent
   produced Answer 2 beginning with the requested words. Both guests
   followed the link from the original discussion to the same new turn.
3. After demotion the Viewer could still read the Brief but lost the answer
   and discussion. Both browsers reopened the same Brief with the previews
   off. Withdrawing the Task then cleared both pages.

The host CLI approved browsers and the operator API changed roles, provider
and previews. Touch input was emulated. This verifies the automated path
with synthetic content. Independent human use remains untested.

## Combined guest journey on December 14, 2026

At `79433f5db8`, the [full guest journey](../../tests/project-guest-shared-task-live.spec.ts)
passed in 6.8 minutes without retries. The Mac hosted Station. Automated
Chromium guests ran on Linux and Windows over private port forwards.
Loading `qwen3.6:27b` in Windows Ollama without a prompt took 177 seconds
before the run.

- The Viewer saw the other browser’s visit expire after a simulated
  disconnect. On return the writer had to choose visibility and typing
  again. The Viewer saw the typing indicator without receiving the draft.
- Both Agent submissions used the definition offered to their sender. Only
  the chosen comment went to the Agent. Both guests followed the revision
  back to the original discussion. The copied link stopped opening that
  discussion after the reader was demoted.
- Turning off shared requests preserved the operator’s model and the
  Contributor’s access to both past answers. After both previews were off,
  each browser reopened the saved Brief. Withdrawing the Task cleared both
  views.

A separate mounted Chromium check used controlled responses to exercise
reordered requests, keyboard withdrawal and an interrupted send at nine
widths from 320 to 1440 pixels in both themes. Only rows marked **Answer
unconfirmed** shared the no-resend description. A failed status check
followed by an empty result did not enable another send.

This evidence covers one Station with a preloaded model. Independent human
onboarding, public HTTPS, cold model loading during a request and a second
execution runner remain unverified.

## Check independent reading

At `020ad4eb5e`, the local Chromium journey passed in 4.3 minutes with
two guest accounts and no retries. In a separate test with an 80-item
checklist, the reader pressed **End** before Markdown loaded. At
`857a800c93`, formatting left the reader 35 pixels above the bottom at
390 pixels wide and 1,168 pixels above it at 1440. At `020ad4eb5e`,
both readers stayed at the bottom in light and dark themes.

Use the [guest journey](../../tests/project-guest-shared-task-live.spec.ts)
below. Inspect the matching `reading-<width>-<theme>` and
`reading-jump-<width>-<theme>` captures. Keep the reply draft selected
while the operator sends. Compare the reader’s place before and after
choosing **New messages**. Check the other reader independently.
A change to the Brief or a private event alone must leave Chat unmarked.
On the Brief, a dot on **Chat** signals a new shared message. In Chat,
**Load more messages** advances through longer histories in order.
Only loaded messages can trigger a jump.

This position belongs to the current visit on this browser. Reloading
starts another visit. See [guest acceptance](../reference/project-task-room-collaboration-acceptance.md)
for the two-account checks. These leave following another person and
recovery of unsent drafts across reloads unverified.

## Shared answer acceptance on December 14, 2026

At `d21c9ecc7f` the [extended guest journey](../reference/project-task-room-collaboration-acceptance.md#shared-agent-extension)
passed in six minutes with zero retries. One isolated Mac Station served
two local Chromium contexts with separate accounts and participating
Devices. A private loopback forward supplied `qwen3.6:27b`. The operator
used the API for previews, roles and the connection, the CLI for Device
approval and Project settings to create the Agent. All content was synthetic.

Both accounts saw the first answer. The operator and requester pages then
unloaded while the host stayed online. The admin asked for a revision in
the same conversation. The host refused the older answer. After checking
the second answer at 390 and 1440 pixels in both themes, the admin pressed
Enter to accept it. Repeating the submission returned the same decision.
The requester reopened the accepted text and receipt from the original
shared Task. Demotion removed the admin’s visible decision and blocked
reads and replay. Withdrawal cleared both pages.

The retained screenshots put 131 seconds between the initial Task sharing
dialog and the first draft ready to send. Less than one second separated
the requester’s view of answer one and the admin’s revision draft. The
requester saw the accepted revision 52 seconds after viewing answer one.
These intervals include automation and screenshots. Two requests produced
two published answers and one decision, with no manual context copying or
operator intervention during the handoff.

The successful run cleaned up its Playwright timing attachment. The helper
now also writes the measurements to the private evidence directory. Runs
before and after this check stopped at model selection when the loopback
service was unavailable. Exact pairing and submission timings remain
unverified. SQLite reopen is covered separately by the [store test](../../src-server/services/orchestration/__tests__/task-review-store.test.ts).
Live restart, delayed delivery, a physical phone, independent participants
and return to a separate private conversation remain open under
[#6396](https://github.com/kontourai/station/issues/6396). This one-host
check does not qualify [#497](https://github.com/kontourai/station/issues/497)
or [#3480](https://github.com/kontourai/station/issues/3480).

## Decision and recovery checks on December 16, 2026

The [headless review journey](../../tests/helpers/independent-task-review.ts)
ran with two isolated Stations, one operator and Muse echo. After the peer
grant was revoked, the source imported a signed review of a Plan, rejected
it explicitly and reopened the journal. Repeating that decision returned
the same receipt. An opposite choice and a replay after Plan replacement
were refused. The 19-case [portable receiver suite](../../tests/portable-receiver-live-proof.spec.ts)
passed. The review is a human message about one revision. It grants no
execution or Git authority. Independent operators, real billing, transport
between organizations and the quality of a review remain unverified.

Keep the [Buzz delivery experiment](../guides/integrating-station.md#offline-buzz-thread-experiment)
separate. The pinned client signed one reply per case on a scripted relay.
The acknowledged reply was delivered and the lost acknowledgement stayed
unconfirmed. Both refused replay. The test used synthetic membership.

## Run the local checks

Use the [development setup](../guides/development.md) in a sibling worktree.
Use the pinned Node and package manager. The browser suites allocate their own
homes, instances and ports. These checks need no paid provider.
If enabling sharing returns `project_access_unavailable`, check whether
Git discovers a repository above the temporary home. For a clean run,
set `TMPDIR` to a private directory outside any checkout. Leave existing
repositories and Git trust settings alone.

```sh
npm run dependencies:ci
npm run build:connect
npm run install:playwright
npm run typecheck:e2e
npm run test:fixtures:check
npm run lab:collaboration -- --check=security
npm run lab:collaboration -- --check=accounts
npm run test:e2e:first-run -- --spec=tests/first-run-live.spec.ts
npm run test:e2e:extended -- --spec=tests/answer-share-live.spec.ts
npm run test:e2e:smoke-live -- --spec=tests/project-guest-shared-task-live.spec.ts --spec=tests/project-task-room-collaboration.spec.ts --spec=tests/project-guest-admin-live.spec.ts
```

Keep the exit status and selected case names for **each** command. The
combined lab option `--check=all` deliberately exits 3 for incomplete
coverage. Skips, absent prerequisites, zero matching cases and a missing
receipt leave the corresponding claim unverified. Diagnose a failure before
running that case again.

For screenshots, set `STATION_GUEST_ACCEPTANCE_EVIDENCE_DIR` to a fresh,
private absolute directory before running the guest suite. Inspect the
audience review, invitation, sign-in preview, read-only and reply states and the operator's
saved Device setting at 390 and 1440 pixels in both themes. Compare the
published list to the guest's actual reads. Use the keyboard and check the actual
control after a permission change. Keep
synthetic screenshots separate from real participant evidence. Never
publish invitation URLs, accounts, credentials or whole Station homes.

### Run the guest journey across computers

By default the [guest journey](../../tests/project-guest-shared-task-live.spec.ts)
opens two clean local browser contexts. For a network check, run the same
version of Playwright Core on two trusted computers. Use
`playwright-core run-server` on each, bound to `127.0.0.1` with a fresh random
path, a dedicated port and `--max-clients 1`. Forward each port over SSH to a
different loopback port on the operator computer. Keep both endpoint URLs
private. Close both servers and tunnels after the run.

Set `STATION_COMMENTER_BROWSER_WS` and `STATION_VIEWER_BROWSER_WS` to the
forwarded `ws://127.0.0.1:<port>/<path>` endpoints for the guest suite.
[Guest setup](../../tests/helpers/guest-browser.ts) requires both when either
is supplied. Choose one unused high port (32768–65535) on all three machines
and set `STATION_GUEST_HTTPS_PROXY_PORT` to that number on the operator host.
For each SSH connection add `-o ExitOnForwardFailure=yes` and
`-R 127.0.0.1:<port>:127.0.0.1:<port>` using that same number on both ends.
This forwards only the [test HTTPS proxy](../../tests/helpers/guest-https.ts).
It accepts `station.test:443` and connects to the isolated Station UI. The
guest contexts accept its temporary self-signed certificate. Local runs
allocate a free port automatically. Both modes need OpenSSL on the operator host.
Verify the operating system and host at each end before claiming distinct machines.
A tunnel supplies reachability for this test. It leaves public link setup,
independent human use and execution on a second runner unverified.

## Two-person pilot

1. **Start alone.** Use a fresh install with sharing off. Open a Project,
   start a Task and return to it after restart. Record the setup decisions.
   Save a distinctive harmless private note and a separate unpublished Task.
2. **Invite from the work.** Publish a harmless launch checklist. Before
   sending the link, ask the operator to describe who can read it and what
   else becomes visible. A Task link opens a particular publication. The
   invitation grants a Project role covering other published Tasks too.
   Include another published Task to verify the distinction.
3. **Observe without coaching.** Give a first-time participant only the link
   and the goal “Tell me whether Friday at ten works for support.” Use a
   separate computer and account. Follow the [actual sign-in and browser
   approval flow](../guides/deployment-authentication.md#browser-invitation-entry).
   Record every detour and operator intervention. An operator who needs
   the CLI has left the browser-only path. Time that route separately.
   A direct API call ends the usability attempt at that step.
4. **Check visibility with two guests.** When a second guest can join, enable
   **Shared Task presence** and reopen the Task. Ask each person who can see
   them before and after confirmation. Try hiding, changing tabs and losing
   connectivity. Have the observer record when the label disappears. Check the
   draft on the sender's screen and confirm no draft text reaches the observer.
5. **Return and revoke.** Exchange replies while one person has a draft.
   Reopen from a bookmark. Show the protected message before withdrawing
   access. Check the open view, refresh and reopen. Repeat separately for
   Task publication, membership and Device changes. Check private work and
   the operator's ability to continue throughout.
6. **Refine a result when supported.** Start a clean, explicitly shared
   thread. A Contributor selects the published checklist and asks the agent
   to add a rollback step. Record exactly which revision, agent, model,
   payer and execution host were used. Both participants should find the
   revised answer without pasting history. Verify that a Viewer and a
   Commenter cannot launch work. No private context, tools or filesystem
   access belongs in the model-only pilot.
7. **Hand off.** Close the initiator's client with the execution host still
   available. Have the other person explain what changed, what remains
   uncertain and who should act. Repeat with the host offline. Record the
   difference between closing the client and stopping the host.

For the single-host [acceptance check](../reference/project-task-room-collaboration-acceptance.md),
enable **Task review** alongside **Shared Task agents**. Use a Contributor
and a Project admin in separate participating browsers. Have both discuss
the first answer and preview one selected comment. Leave the operator
and Contributor pages blank while the admin sends only that comment and
accepts the revision. Time setup from operator pairing through both accounts
opening the agent. Time the revision request and visible acceptance from
departure. Count manual context transfers, operator interventions, requests
and durable decisions.
The scripted run includes viewport changes and screenshots. Keep those
numbers separate from unassisted human timings.

Open the original shared Task again as the Contributor. Follow **Open
accepted answer 2** and compare the Markdown and decision with the admin’s.
Use **Copy decision link** and open the link from a second participating
browser. Confirm it shows the same accepted version. Replace the digest
and check that no substitute answer opens. Test an older link after
withdrawal and confirm the room cannot be read.
Demote the admin and check the live view, decision read and replay. Record
restart evidence separately. The personal coordinator requires sharing off,
so this check cannot qualify a return to a private chat or named channel.

Prioritize the first observed failure in the invitation path under
[#4141](https://github.com/kontourai/station/issues/4141). Keep the shared
agent [operator setup](https://github.com/kontourai/station/issues/4664),
[member permissions](https://github.com/kontourai/station/issues/3277)
and [Task integration](https://github.com/kontourai/station/issues/4136)
behind the existing pilot boundary. Expand to tools, approvals, durable team
knowledge and recurring jobs only with separate evidence for each claim.

## Record a result

Attach this short record to the owning issue or review. Keep earlier failed
attempts alongside the fix and its confirming run.

- **Claim and scope** — user outcome, role, host, client, network and feature previews.
- **Build** — exact revision, local edits, install channel, OS, engine and model.
- **Method** — commands and exit codes, human steps, fixtures, skipped steps and captures.
- **Result** — observed outcome, expected refusal, recovery, solo regression and remaining unknowns.
- **Usability** — time, decisions, manual intervention, context repeated and successful return.
- **Next step** — first failure, accountable issue and the evidence needed to change the claim.

Time “share one answer” from opening Share to copying a usable link. Time
“first contribution” from opening the invitation to the operator seeing the
reply. Include waiting for approval. Record host setup separately. Initial
targets are 15 seconds and two minutes on an already reachable Station.
Report attempts and failures as well as timings. These are proposed targets.

Describe a capability as *designed* for a contract, *implemented* for code,
*integrated* for a reachable caller, and *verified* for a passing journey in
its named environment. Reserve *qualified* for the claimed platform and
failure matrix, *validated* for independent human use and *marketable* for a
reproducible demonstration on an available build. Revisit the [public
promise](../strategy/differentiators.md), README, setup guide and product
site together when those conditions change.
