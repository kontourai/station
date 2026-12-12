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

Station's next demonstration should let the teammate ask an agent to revise
that exact checklist. Show both people who asked, what the agent could see,
who paid and which revision changed. Keep this part out of the demo until
shared execution, attribution and recovery pass together.

## Evidence by journey

Read each row independently. The evidence column describes the December
11, 2026 source review and local checks below. Check the candidate build
again before changing release copy. **No journey here has independent
first-time user evidence.**

| Journey | Strongest evidence in this assessment | Next observation needed |
| --- | --- | --- |
| Work alone | Desktop and phone-width [first run](../../tests/first-run-live.spec.ts) with an isolated home and a local model fixture for the phone reply | Repeat on an installed build. Compare setup and private work before sharing, during sharing and after turning it off. No new team steps. |
| Send one answer | [Browser control](../../src-ui/src/components/chat/ShareAnswerButton.tsx) and [route tests](../../src-server/routes/share/__tests__/answer-share-routes.test.ts) separately | Open an expiring [answer link](../user/sharing-answers.md) from an independent browser. Check what the reader sees, then verify expiry and revocation. This link grants no commenting rights. |
| Invite a Commenter | [Guest browser journey](../../tests/project-guest-shared-task-live.spec.ts) on one host with API setup and host approval | Start with sharing off. Have two people set up access, accept, approve the browser with an owner passkey, allow replies and exchange feedback using only visible controls. |
| Work concurrently | [Personal room fixture](../reference/project-task-room-collaboration-acceptance.md) with two paired devices. The guest test separately checks an unsent draft. | Two accounts send while one is reading. Preserve draft, focus, position and attribution. Observe simultaneous edits and stale revisions separately. |
| Withdraw access | Guest history refusal after unsharing and a separate membership removal. [Account lab](../guides/local-collaboration-lab.md) covers session changes. | Revoke while idle, typing, queued and running. Check the affected stream, delayed result and reopened link. Another authorized person's work continues. |
| Resume after interruption | Personal room persistence and local account restart checks | Interrupt a real request before and after acknowledgement. Reconnect, restart and upgrade. Verify one effect, the original author and result, or an explicit unknown outcome. |
| Hand off to an agent | [Shared request negotiation](../design/task-room-agent-requests.md#shared-work-negotiation) and [SDK](../../packages/sdk/src/client/task-room-work.ts). Shared Task execution is unavailable. | Two independent people refine the same published answer through a real model. A Project Room request or personal turn cannot substitute. |
| Review and approve | [Review and comment work](https://github.com/kontourai/station/issues/4137) and [shared approval plan](https://github.com/kontourai/station/issues/4139) | Bind a review to one version. Two eligible people answer a pending decision. Observe one effect and the same actor and outcome for both. |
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

## Run the local checks

Use the [development setup](../guides/development.md) in a sibling worktree.
Use the pinned Node and package manager. The browser suites allocate their own
homes, instances and ports. These checks need no paid provider.

```sh
npm run dependencies:ci
npm run build:connect
npm run install:playwright
npm run typecheck:e2e
npm run test:fixtures:check
npm run lab:collaboration -- --check=security
npm run lab:collaboration -- --check=accounts
npm run test:e2e:first-run -- --spec=tests/first-run-live.spec.ts
npm run test:e2e:smoke-live -- --spec=tests/project-guest-shared-task-live.spec.ts --spec=tests/project-task-room-collaboration.spec.ts --spec=tests/project-guest-admin-live.spec.ts
```

Keep the exit status and selected case names for **each** command. The
combined lab option `--check=all` deliberately exits 3 for incomplete
coverage. Skips, absent prerequisites, zero matching cases and a missing
receipt leave the corresponding claim unverified. Diagnose a failure before
running that case again.

For screenshots, set `STATION_GUEST_ACCEPTANCE_EVIDENCE_DIR` to a fresh,
private absolute directory before running the guest suite. Inspect the
invitation, sign-in preview, read-only and reply states and the operator's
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
is supplied. Playwright forwards only the isolated Station UI port. Verify
the operating system and host at each end before claiming distinct machines.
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
4. **Return and revoke.** Exchange replies while one person has a draft.
   Reopen from a bookmark. Show the protected message before withdrawing
   access. Check the open view, refresh and reopen. Repeat separately for
   Task publication, membership and Device changes. Check private work and
   the operator's ability to continue throughout.
5. **Refine a result when supported.** Start a clean, explicitly shared
   thread. A Contributor selects the published checklist and asks the agent
   to add a rollback step. Record exactly which revision, agent, model,
   payer and execution host were used. Both participants should find the
   revised answer without pasting history. Verify that a Viewer and a
   Commenter cannot launch work. No private context, tools or filesystem
   access belongs in the model-only pilot.
6. **Hand off.** Close the initiator's client with the execution host still
   available. Have the other person explain what changed, what remains
   uncertain and who should act. Repeat with the host offline. Record the
   difference between closing the client and stopping the host.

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
