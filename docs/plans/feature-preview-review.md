# Feature Preview review for January 2027

[Issue #6294](https://github.com/kontourai/station/issues/6294) tracks decisions.
Use the [current records](../../config/feature-previews/) for deadlines and
promotion criteria. Fifteen previews remain. A build can offer fewer.
Device experiments and the desktop installer have separate controls.

## December 21 retirement

On December 21, 2026 the owner chose to keep **Chat workspace** and retire
the other previews. Later decisions kept 14 more switches. Of the original
129, this change retires 114. Of those, 86 become ordinary behavior and
28 move to settings, including the existing Wi-Fi listener setting.

The new settings start off by default. They cover work that can spend credits,
share data, widen access or run unattended. Startup carries each saved choice
over once. Current clients no longer check a preview for a feature that is
available everywhere. Older clients may hide that feature until updated.
Host-specific capabilities and settings can still appear as read-only
`graduated` entries. Where graduating would quietly turn back on background work or
data sharing that a saved "off" held back, startup keeps it off once
([`retired-preview-choices.ts`](../../src-server/services/feature-previews/retired-preview-choices.ts)).

`chat-workspace` is still offered, by the owner's decision.

Postponed: Apps library and Plugin apps stay previews; Release 14's single
Apps page replaces them.

Postponed: Orbit stays a preview, so it adds no sidebar entry for everyone.

Changed on 2026-12-24: Private memory is no longer held as a preview. It is
the default-off `privateMemory` setting in **Your knowledge**, which gates
both collection and the brief new chats start with. A saved on choice
carries over once. Rejecting a suggestion keeps its text under **Decided**
until the owner deletes it. See [Delete a memory](../guides/knowledge.md#delete-a-memory).

Postponed: Learning lifecycle review stays a preview; Release 06 turns it
into Project memory.

Postponed: Task capabilities stays a preview; its evidence panel would be a
second place beside Release 05's "Was it checked?" on the Task, which takes
over whatever is useful in it.

Postponed: Visual assistance and Walkthroughs stay previews; they become one
feature, "Show it", after the first Stable.

Context compaction stays a preview. Making automatic shortening the default
still requires a billing policy and a way to honor saved opt-outs.

Postponed: the four Open Factory previews stay previews pending the owner's
decision on whether they remain in Station's screens.

Work map stays a preview. It includes private follow-ups and inactive review
drafts under All Tasks. A draft grants no authority and starts no schedule.

Portable setup bundles stays in preview while the CLI review-copy and restore
flows are validated for private text, inactive imports and explicit overwrites.

New settings: `continueUnattendedAfterRestart`, `coordinatorChat`,
`projectSchedules`, `githubAutomationObservations`, `githubAutomationTasks`,
`isolatedGitHubRepairs`, `pullRequestAgentFeedback`, `taskTrackerFollowUps`,
`pinnedLocalHost`, `conversationRetention`, `desktopNearbyDiscovery`,
`stationDefaultTools`, `codexBoundTools`, `durableStationAgent`,
`peerDelegationRecovery`, `fleetConsumerProbes`, `dynamicRoutePublications`,
`localV1Gateway`, `memberPasskeys`, `pluginToolGateway` and
`storageSizeSamples`, all off by default. See
[the settings reference](../reference/config.md) and
[Settings that replaced Feature previews](../user/settings.md#settings-that-replaced-feature-previews).

The sections below record the reviews before this decision; their "stays in
preview" outcomes are superseded.

| Preview | Name | Area | Outcome |
| --- | --- | --- | --- |
| `adaptive-skill-questions` | Adaptive skill questions | Chat | Graduated. |
| `appearance-studio` | Appearance studio | Chat | Graduated. |
| `attention-snooze` | Attention snooze | Chat | Graduated. |
| `automation-steps` | Automation steps | Projects | Folded into `githubAutomationTasks`. A saved "off" holds that setting off. |
| `autopilot-mode` | Autopilot mode | Engines | Graduated. |
| `browser-artifacts` | Browser artifacts | Chat | Graduated. |
| `browser-experience` | Browser experience | Chat | Graduated. |
| `citations` | Citations | December additions | Graduated. |
| `cli-session-groups` | Session groups | Engines | Graduated. |
| `codex-bound-browser-device-tools` | Codex browser and device tools | Engines | Setting `codexBoundTools`, off by default. A saved "on" carries over. |
| `codex-tool-families` | Codex tool families | Engines | Graduated. |
| `connected-app-data` | Connected app data | December additions | Graduated. |
| `context-cache-inspector` | Context and cache inspector | Chat | Graduated. The cache numbers in a chat's Usage show only with Developer tools on. |
| `context-tool-folding` | Tool folding | Chat | Graduated. |
| `continue-in-project` | Save to Project | Projects | Graduated. |
| `continue-unattended-after-restart` | Continue unattended work after restart | Projects | Setting `continueUnattendedAfterRestart`, off by default. A saved "on" carries over. |
| `conversation-mcp` | Station in other apps | Chat | Graduated. |
| `conversation-resolution` | Open and Settled inbox | Chat | Graduated. |
| `conversation-retention` | Conversation database retention | Chat | Setting `conversationRetention`, off by default. A saved "on" carries over. |
| `coordinator-session` | Coordinator chat | Projects | Setting `coordinatorChat`, off by default. A saved "on" carries over. |
| `copilot-sdk-engine` | GitHub Copilot through the Copilot SDK | Engines | Graduated. |
| `delegation-grants` | Delegation grants | Engines | Graduated. Grants give this Station's own child agents extra access, so they matter on one Station too. With no grant, Permissions shows one line with Add a grant, which opens the form; once a grant exists the full section shows (2026-12-24). |
| `desktop-nearby` | Desktop nearby discovery | Chat | Setting `desktopNearbyDiscovery`, off by default. A saved "on" carries over. |
| `device-access-chat-approval` | Device access requests in chat | Chat | Graduated. |
| `device-developer-loop` | Device developer loop | Chat | Graduated. |
| `device-lab` | Device lab | Chat | Graduated. |
| `draft-references` | Draft references | Chat | Graduated. |
| `durable-station-agent` | Crash-durable Station Agent | Engines | Setting `durableStationAgent`, off by default. A saved "on" carries over. |
| `dynamic-route-publications` | Dynamic HTTPS routes | Engines | Setting `dynamicRoutePublications`, off by default. A saved "on" carries over. |
| `engine-launch-settings` | Engine program and environment | Engines | Graduated. |
| `fleet-consumer-probes` | Fleet consumer probes | Engines | Setting `fleetConsumerProbes`, off by default. A saved "on" carries over. |
| `github-automation-actions` | GitHub automation Tasks | Projects | Setting `githubAutomationTasks`, off by default. A saved "on" carries over. |
| `github-automation-new-items` | GitHub new issue and pull request triggers | Projects | Folded into `githubAutomationObservations`. A saved "off" holds that setting off. |
| `github-automation-observations` | GitHub automation observations | Projects | Setting `githubAutomationObservations`, off by default. A saved "on" carries over. |
| `github-issue-import` | GitHub issue import | Projects | Graduated. |
| `github-task-updates` | GitHub Task updates | December additions | Graduated. |
| `global-find` | Global find | Chat | Graduated. |
| `hidden-warnings` | Hide warnings until they change | Chat | Graduated. |
| `host-reachability` | Reachable from Connect a device | Engines | Graduated. Everyone sees the diagnosis; Make reachable shows only with Developer tools on (Connect's `developerTools` prop, no server check); Stop sharing shows whenever the Station shares. |
| `html-reply-choices` | Visual reply actions | Chat | Graduated. |
| `inline-browser-activity` | Inline browser activity | Chat | Graduated. |
| `installation-analytics` | Installation analytics | Engines | Graduated. A saved "off" stops that enrollment's sharing once. |
| `integration-content-trust` | Content trust settings | December additions | Graduated. |
| `isolated-github-repairs` | Isolated GitHub repairs | Projects | Setting `isolatedGitHubRepairs`, off by default. A saved "on" carries over. |
| `kept-worktree-sizes` | Kept worktree sizes | Projects | Graduated. |
| `lan-listener` | Wi-Fi connections | Engines | Graduated into `lanListenerEnabled`. A home without a saved "on" turns the listener setting off once. |
| `linked-conversation-history` | Linked conversation history | December additions | Graduated. |
| `linux-tray-actions` | Linux tray actions | Chat | Graduated. |
| `local-speech` | Local speech | Chat | Graduated. |
| `local-v1-gateway` | Local API gateway | Engines | Setting `localV1Gateway`, off by default. A saved "on" carries over. |
| `lsp-code-intelligence` | LSP code intelligence | Engines | Graduated. |
| `member-passkeys` | Member passkeys | Engines | Setting `memberPasskeys`, off by default. A saved "on" carries over. |
| `milestone-feed` | Milestone feed | Projects | Graduated. |
| `native-attention-badge` | iPhone attention badge | Chat | Graduated. |
| `native-project-browser` | Native Project browser | Chat | Graduated. |
| `navigation-history` | Back and Forward | Chat | Graduated. |
| `opencode-native-engine` | OpenCode native engine | Engines | Graduated. |
| `ops-cockpit` | Ops Cockpit | Projects | Graduated. |
| `owner-task-connections` | Local task connections | December additions | Graduated. |
| `parallel-worktree` | Parallel worktree changes | Projects | Graduated. |
| `peer-delegation-recovery` | Remote delegation recovery | Engines | Setting `peerDelegationRecovery`, off by default. A saved "on" carries over. |
| `permissions-preview` | Preview approval modes | Engines | Graduated. |
| `pinned-local-host` | Private connection for the Station app | December additions | Setting `pinnedLocalHost`, off by default. A saved "on" carries over. |
| `plugin-agent-engine-choice` | Plugin Agent engine choice | Engines | Graduated. |
| `plugin-operational-contributions` | Plugin operational contributions | Engines | Graduated. |
| `plugin-recovery-inventory` | Plugin recovery inventory | Engines | Graduated. |
| `plugin-tool-gateway` | Plugin tools for external engines | Engines | Setting `pluginToolGateway`, off by default. A saved "on" carries over. |
| `plugin-updates` | Plugin updates | December additions | Graduated. A saved "off" pins each followed app once. |
| `project-coordination` | Project memory, models and usage | Projects | Graduated. |
| `project-pause-archive` | Pause Projects | Projects | Graduated. |
| `project-room-coordinator` | Coordinator in #general | Projects | Graduated. |
| `project-schedules` | Project schedules | Projects | Setting `projectSchedules`, off by default. A saved "on" carries over. |
| `project-sharing-setting` | Project sharing setting | Projects | Graduated. |
| `project-supervision` | Project supervision | Projects | Folded into `coordinatorChat`. A saved "off" holds that setting off. |
| `prompt-links` | Prompt links | Chat | Graduated. |
| `provider-failover` | Provider failover | Engines | Graduated. A home without a saved "on" clears saved fallbacks once. |
| `pull-request-agent-feedback` | Pull request agent feedback | Projects | Setting `pullRequestAgentFeedback`, off by default. A saved "on" carries over. |
| `pull-request-head-review` | Pull request head review | Projects | Folded into `pullRequestAgentFeedback`. A saved "off" holds that setting off. |
| `pull-request-references` | Pull request references | December additions | Graduated. |
| `pull-request-workspace` | Pull request workspace | Projects | Graduated. |
| `remote-task-engines` | Remote task engines | Engines | Graduated. |
| `repository-auth-details` | Repository sign-in details | Projects | Graduated. |
| `reviewed-usage-tariffs` | Reviewed tariff sources | Engines | Graduated. |
| `scoped-recall` | Scoped recall | Engines | Graduated. |
| `security-posture` | Security posture and audit | Engines | Graduated. |
| `send-and-start-another` | Send and start another | Chat | Graduated. |
| `session-cli-reads` | Session reads from the station CLI | Engines | Graduated. |
| `session-goals` | Session goals | Engines | Graduated. |
| `settle-when-done` | Settle when merged | Projects | Folded into `pullRequestAgentFeedback`. A saved "off" holds that setting off. |
| `several-model-start` | Start on several models | Projects | Graduated. |
| `shared-task-agents` | Shared Task agents | Projects | Graduated. |
| `shared-task-presence` | Shared Task presence | December additions | Graduated. |
| `staged-agent-changes` | Stage chat Agent changes | Projects | Graduated. |
| `stale-project-checkout` | Stale checkout warning | Projects | Graduated. |
| `start-workspace-choice` | Chat workspace choice | Projects | Graduated. |
| `station-default-tools` | Station tools in chats | Chat | Setting `stationDefaultTools`, off by default. A saved "on" carries over. |
| `station-fleet-dashboard` | Station Fleet | Engines | Graduated. Manage fleet, the Fleet page entry and Project → Task connections show only once a second Station exists (saved or paired); the routes stay. |
| `station-voice` | Station Voice | Chat | Graduated. |
| `storage-report` | Database storage report | Engines | Setting `storageSizeSamples`, off by default. A saved "on" carries over. |
| `task-answer-handoff` | Task answer handoff | Projects | Graduated. |
| `task-collaboration` | Task collaboration | Projects | Graduated. |
| `task-inbox-actions` | Task Inbox actions | Projects | Graduated. |
| `task-resume` | Resume ended Tasks | Projects | Graduated. |
| `task-review` | Task review | Projects | Graduated. |
| `task-tracker-follow-ups` | Task tracker follow-ups | Projects | Setting `taskTrackerFollowUps`, off by default. A saved "on" carries over. |
| `tracker-issues` | Jira and Linear | December additions | Graduated. |
| `usage-by-agent` | Usage by agent | Engines | Graduated. |
| `usage-status-capsule` | Usage status in the header | Engines | Graduated. |
| `usage-views` | Usage views | Engines | Graduated. |
| `notification-inbox` | Notification inbox | Chat | Graduated. |
| `paired-station-chats` | Paired Station chats | Chat | Graduated. |
| `settings-overview` | Settings overview | Chat | Graduated. |
| `side-chats` | Side chats | Chat | Graduated. |


## Earlier reviews

The December 21 inventory above supersedes the recommendations and deadlines
below. These notes preserve the evidence behind the earlier decisions.
Use the [current records](../../config/feature-previews/) for the 15 remaining previews.

## January 8 decisions after #6601

Two of the original 14 reviews remain due **January 8, 2027**.

| Preview | Evidence through [#6601](https://github.com/kontourai/station/pull/6601) | Remaining decision |
| --- | --- | --- |
| `chat-workspace` | Handoffs, partial history and review are still under development. | Keep the switch independent. Compare first unread, handoffs and patch review on desktop and phone. |
| `fleet-consumer-probes` | A [loopback peer](../../src-server/runtime/bootstrap/__tests__/station-runtime-fleet-consumer-probes.test.ts) saw no completion while off, one while on and no more after switching off. | Verify with a contributing Station and keep separate consent for spending a completion. |

Workload budget settings graduated in #6579. Ten other reviews moved to
**January 22**. Content trust and plugin recovery moved in #6579. Attention
snoozes, GitHub automation observations, local speech, CLI Session reads,
Session goals and Task review moved in #6601. Walkthroughs moved with its fix below. Each record gives its own reason.

The [December 16 inventory](https://github.com/kontourai/station/tree/f62fef8f4e3742b2ad135b0965c161d5a5ed6413/config/feature-previews)
had 123 records. [The inventory after #6601](https://github.com/kontourai/station/tree/04d552f5b4d235028342475a19a27f72161acb5e/config/feature-previews)
had 125. Station retired two switches and added four (`connected-app-data`,
`github-task-updates`, `plugin-updates` and `tracker-issues`).

Retiring **Chat apps** in #6601 preserved Task history and its
[read API](../reference/api.md#integration-capability-status-and-task-write-back).
The **GitHub Task updates** and **Jira and Linear** previews control which
linked Tasks show history. A saved Chat apps choice alone cannot show it.

## December 18 owner decisions

After the December 17 fixes, the owner decided on December 18, 2026 to retire
four previews without waiting out their 30-day windows. Each section below
records what changed.

| Preview | Decision |
| --- | --- |
| `chat-host-images` | Graduated into a Station setting, on by default. A saved off choice stays off. |
| `coordinator-picture` | Graduated into Coordinator chat. Removing a coordinator keeps the person's notes. |
| `external-session-history` | Graduated into a setting, off by default, with consent for each engine. |
| `chat-server-log-approval` | Replaced by a setting, off by default. It governs only the chat card, not a standing grant. |
| `device-access-chat-approval` | Stays in preview. The chat card now reports the tool install. |

## How to work through the list

1. Start with the five January 8 reviews above. Work by product area and
   check the next two weeks of deadlines at each weekly review.
2. Follow the [preview lifecycle](../guides/feature-previews.md#lifecycle-review-by-and-outcomes).
   For each candidate, record the disabled test by name, compare the actual
   operation off, on and off again on an isolated Station, and inspect fixes
   since introduction. Check the individual stability window. Exercise access
   loss, recovery, resource use and older clients where applicable.
3. Land small changes that remove the switch and its plumbing. Verify the
   supported workflow with defaults and with the remaining previews enabled.
   Record any missing evidence and a dated extension before the deadline.
   Count additions as well as retirements each week. Since December 21, 2026
   the [preview budget](../guides/feature-previews.md#preview-budget) refuses
   a change that adds a preview without retiring one while more than 15 are
   offered, so additions can no longer outpace retirements.

**Qualify** means gather evidence for ordinary supported behavior.
**Setting** means keep a meaningful choice or consent step with the feature
once it qualifies. Prefer an existing control where one already exists.
**Combine** requires checking all switch combinations and preserving existing
choices and access. **Review removal** requires a migration for existing users.
**Hold** keeps the experiment independent until the named gaps are resolved.

Rows marked “Live” describe individual checks on disposable local Stations.
Some runs included work in progress on the budget editor. They establish
the listed behavior only and do not qualify an exact release build.
The CLI checks used a scripted provider and the image check used seeded
provider events. These checks do not establish physical-device behavior,
paid-provider compatibility or Linux memory enforcement. Other observations
come from code, tests and change history. The tables record the original
recommendations.

## First retirement on December 16

This change moves **Workload budget settings** to Host options for owners
who enable Developer tools. It retires one of the 123 switches. It leaves
existing limits and cleanup warnings in place. Opening the editor uses the
existing status read and starts no workloads.

- At the reviewed revision, the disabled cases were “renders nothing while
  its Feature Preview is off” and “the settings write is refused, with nothing
  written, while its preview is off”. The live comparison is in the
  [host settings table](#host-and-integration-settings).
- No editor or save-path fix landed in the preceding 30 days. #4763 changed
  error reporting on November 10. #5106 added cleanup notices. The later
  monitor and prompt changes in #5743 and #6387 did not change editing.
- After retirement, the old toggle returned 404. The editor read the saved
  limits, accepted new values and rejected invalid ones. Tests cover an older
  client reading the catalog, an older host with the preview off, hosted
  deployments without these routes and cleanup notices with Developer tools off.
- On a local Station, the owner saved 768 MiB per engine and 1024 MiB total,
  reloaded and cleared both. The editor fit at 390 and 1440 pixels in light
  and dark themes. With all 121 offered Station previews and nine device
  previews enabled together, the editor remained visible, its old switch was
  absent and Chat workspace was still listed. The check restored the choices.

## Content trust settings stay in preview

The December 16 review moved the January 8 deadline to **January 22**.
On an isolated Station, switching the editor off hid the controls and
switching it back on showed the saved policy. Restarting twice reproduced
a reset to trusted on Station Docs. A custom server kept the policy.

Built-in definitions now refresh without replacing the person's trust
choices. With the switch off, two restarts preserved Untrusted, the Deny
default, the read-only hint choice and the original history entry for
Station Docs, Station Control and Station Knowledge. The second restart
left all three definition files untouched. The fix cannot recover choices
already lost to a previous reset.

Before promotion, verify actual tool approvals on supported engines, check
restricted accounts and allow 30 days without a relevant fix after this
one lands. The disabled cases in [IntegrationsView.test.tsx](../../src-ui/src/__tests__/IntegrationsView.test.tsx)
check that an ordinary save omits trust fields while the preview is off,
unavailable or loading.

## Plugin recovery inventory stays in preview

The command `station plugin recovery-backups` failed to authenticate even
when the operator supplied a credential. It now uses the CLI's credential
resolver. The December 16 review moved the deadline to **January 22**.

In a second drill, the operator used a sample retained backup to restore one
plugin manifest from version 2 to version 1 with Station stopped. After
restart, the installed plugin list showed version 1. Before and after the
restore, the CLI and the API listed the same backup while the preview was on
and omitted a backup belonging to another home. The API denied a paired
reader in every state and denied the operator when the preview was off.

The sample used the production ownership and retention markers. It did not
exercise a failed install and rollback. Check that path with a real retained
backup, preserve newer grants and verify 30 days without a further fix
after the CLI change lands. The disabled route test is “recovery inventory
is available to the operator and refuses other callers” in
[plugin-person-approval.routes.test.ts](../../src-server/routes/plugins/__tests__/plugin-person-approval.routes.test.ts).

## Stability checks after the follow-up

For host images, #5327 and #6387 shortened the instructions sent to agents.
They left file eligibility unchanged. The December 16 focused run passed both disabled cases,
“preview off: nothing is read or stored, and the agent is not told” and
“turning the preview off between settle and publish publishes nothing”.

For CLI Session reads, #6601 fixed missing `waitingOnPerson` details and
interrupted replies reported as complete. The 30-day window runs through January 17,
2027 (UTC), if no further fix lands. Repeat the pending approval and mid-turn
restart checks, then verify access loss and Project visibility across people.
The retired switch no longer controls either operation.
[Project activity](../../src-server/runtime/routes/__tests__/runtime-routes-station-control-project-activity.test.ts)
checks that callers see only their own Project, owner and host.
[Session control](../../src-server/runtime/routes/__tests__/runtime-routes-station-control-session-control.test.ts)
checks that a caller can wait only on Sessions belonging to the same owner.

## Stale checkout warning

The [next review](https://github.com/kontourai/station/blob/004eefedc7dab1a8afc5eb0883c1c86a7e7b2340/config/feature-previews/stale-project-checkout.json)
moves from January 15 to January 29. Allow 30 days without a further fix after
the reader starts reporting the commit behind an annotated tag and matching
`FETCH_HEAD` against that same commit. Recheck the warning on a live Station
when a fetch changes the upstream during a read.

The [route test](../../src-server/routes/projects/__tests__/project-checkout-freshness.routes.test.ts)
“refuses with the preview discriminant, and reads no git, while the preview is off”
checks the disabled path. Shared members get the same response as for an
unknown Project in both states, before any Git read. The [SDK tests](../../packages/sdk/src/__tests__/client-project-checkout-freshness.test.ts)
cover older hosts. Older clients still need an enabled, graduated catalog
entry if the warning graduates.

## Inline Browser activity stays in preview

The December 17 review found two defects. The card ignored a live change to
**Browser experience**, and a refused session read left the live page on
screen. Both are fixed in this change. The review keeps its January 22
deadline. Once the fix lands, allow 30 days without a further fix, which
makes about January 17 the earliest qualification date. Before then, record a
live off, on and off comparison in a real browser, with renders at 390 and
1440 pixels in both themes.

Folding it into Browser experience, due January 15, means waiting for this
review or qualifying Browser experience first. Either way it stays off until
the person turns it on. The [preview tests](../../src-ui/src/components/browser-activity/__tests__/InlineBrowserActivity.previews.test.tsx)
cover all four switch combinations, including no reads with inline off.

## Usage by agent stays in preview

The December 17 review found that turning **Usage by agent** off while an
edited Agent tab was open left no tab selected and kept a hidden saved view's
save form. Any Agent tab now falls back to **By day** while the preview is off,
and returns when it is on. Both Usage previews keep their January 24
deadline. Once the fix lands, allow 30 days without a further fix, which makes
about January 17 the earliest qualification date.

Only Usage by agent controls `groupBy=agent` on the API. **Usage views** does
not affect it, and daily rollups answer the same with either switch. The
[attribution test](../../src-server/services/orchestration/__tests__/connection-usage-attribution.test.ts)
covers the four switch combinations through the route, and
[UsageViews.test.tsx](../../src-ui/src/components/usage-stats/UsageViews.test.tsx)
covers the fallback to **By day** and verifies that preset tabs leave old
saved views untouched. Keep the switch separate in the
API and combined with Usage views in the interface. Promote both once Usage
views qualifies, after a live off, on and off check on an isolated Station.

## Storage report stays in preview

The December 17 review found that the Station Control `storage_report` tool
had never answered an agent. The authority guard refused every current
operator caller with 403 in both states. A scan already running when the
preview was turned off also still saved its sample. Both are fixed in this
change. The [next review](https://github.com/kontourai/station/blob/004eefedc7dab1a8afc5eb0883c1c86a7e7b2340/config/feature-previews/storage-report.json)
moves from January 13 to January 29 so the 30-day window can pass first.

On an isolated Station the preview saved nothing while off, including after a
restart. Once on, it saved one 214-byte sample. Reading the report saved
nothing. A month of daily samples for 12 stores stays in one file under
8 KiB. The [runtime test](../../src-server/runtime/routes/__tests__/runtime-routes-storage-report-preview.test.ts)
covers off, on and off again across a restart, a scan cut off by turning the
preview off, and the tool refusing members in every state. Before retiring
it, confirm that a real engine can call `storage_report`. Older Settings pages
need an enabled, graduated catalog entry to keep showing the report.

## Walkthroughs stays in preview

The December 17 review found that turning Walkthroughs off during an agent's
Browser Task recording still let capture run and FFmpeg encode the clip.
Only publication then refused it, with a generic `recording-unavailable`.
Every Browser and Device source now stops at its next frame, before encoding,
removes its staging and refuses with `feature_preview_disabled`. The
[next review](https://github.com/kontourai/station/blob/004eefedc7dab1a8afc5eb0883c1c86a7e7b2340/config/feature-previews/walkthroughs.json) moves from
January 8 to January 22 so the 30-day window can pass first.

The [capture tests](../../src-server/routes/__tests__/browser-agent-capture.test.ts)
use the real Walkthroughs and Local speech switches. They cover an agent clip
recorded with dictation off and cut off mid-capture, a person's
**Add to Task clips** refused while off and accepted after it is turned back
on, and a Device source stopping at its next frame. Local speech never stands
in for Walkthroughs, and neither grants download consent. Decide at the review
whether the switch becomes an explicit Station setting, since it keeps
recordings away from agents for the whole Station.

## Pull request workspace stays in preview

The preview switches the Pull requests pane to its new design rather than
hiding it. Turned off, the original panel and review keep reading pull
requests, job logs are refused and job IDs are removed from checks. Saved chat
links and linked pull request tabs are not gated.

The December 17 review found that with agent feedback off the new design
still offered a **Head review** tab that could only say it was unavailable.
The tab now appears only when agent feedback and its head review are on. The
[next review](https://github.com/kontourai/station/blob/004eefedc7dab1a8afc5eb0883c1c86a7e7b2340/config/feature-previews/pull-request-workspace.json)
moves from January 10 to January 22. #6422 reworked check navigation on
December 14, and this fix restarts the window, so January 16 is the earliest
qualification date.

The [panel tests](../../src-ui/src/components/coding-layout/__tests__/PullRequestsPanel.test.tsx)
cover switching while a review is open and reopening an earlier linked pull
request in both states. The [review tests](../../src-ui/src/components/coding-layout/__tests__/PullRequestReviewPanel.status.test.tsx)
cover the three feedback combinations and no job log read once turned off. The
[browser journey](../../tests/conversation-pull-request-links.spec.ts) checks
the original design at 390 and 1440 pixels in both themes. A live on and off
comparison is still owed. Older clients fall back to the original design.

## Coordinator notes graduated into Coordinator chat

The December 17 review found two defects. Deleting a conversation removed its
designation but kept every person's note about it, and notes for work still
in flight never expired. Unreadable notes also kept their places, so thirty of
them filled the picture for good. Deleting a conversation now removes its
notes, and a full picture drops the oldest note its person can no longer read.
A note the person still sees on Home is never dropped, even when the
coordinator's narrower scope cannot read it.

On December 18, 2026 the owner retired the separate switch and waived the rest
of its window. Coordinator chat now gates the notes alone: with it on they are
always available, and with it off nothing is read or written. A saved notes
switch is ignored. Removing a coordinator, rather than replacing it, keeps the
person's notes. Nobody reads them until the next designation, which shows them
again, as the [personal coordinator decision](../decisions/personal-coordinator-session.md)
records. Personal Stations keep an enabled, graduated `coordinator-picture`
catalog entry for older Home pages, and it cannot be switched.

The [route tests](../../src-server/routes/orchestration/__tests__/coordinator.routes.test.ts)
cover removing and then designating a coordinator again, eviction and the
refusal when every note is still visible. The [mounted routes](../../src-server/runtime/routes/__tests__/runtime-routes-coordinator-preview.test.ts)
cover notes following Coordinator chat alone, the ignored saved switch and
expiry across a restart. No live on and off comparison was recorded before
the owner's decision.

## Host images graduated into a setting

No host image fix landed after #4755 on November 18, so the original window
closed December 18. The December 17 review then found that a chat on another
Station showed or hid its stored images by this client's own choice, though
the copies come from that Station. It now reads that Station's catalog.

On December 18, 2026 the owner graduated the preview into **Chat images from
the host** under **Settings → Agent runs**, on by default, and waived the rest
of the window after the cross-Station fix. Only the operator can change it. A
home whose operator had turned the preview off keeps it off, and every other
home has it on, as [visual replies](../user/html-replies.md#images-saved-on-the-host)
describes. Older clients show stored images only while the catalog lists this
preview as enabled, so the host serves a graduated entry that follows the
setting. A transitional entry is dropped by the SDK, as the
[catalog tests](../../src-ui/src/components/chat/__tests__/host-images-catalog.test.tsx)
show. A chat on another Station still reads that Station's entry, whether it
has graduated or still offers the preview. Which files are admitted is
unchanged. The [runtime test](../../src-server/runtime/bootstrap/__tests__/station-runtime-feature-previews.test.ts)
covers the saved choice through upgrade, restart and reset.

## Dynamic route publications stays in preview

The December 17 review found that the operator could not clear a saved
approval origin while the preview was off, and that Reset Station settings
failed whenever one was saved. The origin then took effect again when the
preview was turned back on. Clearing now needs only the operator, in either
state, and restores the legacy startup origin. Saving a new origin still needs
the preview. The [next review](https://github.com/kontourai/station/blob/004eefedc7dab1a8afc5eb0883c1c86a7e7b2340/config/feature-previews/dynamic-route-publications.json)
moves from January 10 to January 22.

The [config route tests](../../src-server/routes/system/__tests__/config.routes.test.ts)
and [consent listener tests](../../src-server/runtime/consent/__tests__/consent-listener.test.ts)
cover clearing in both states, turning the preview off with a review open,
and removed origins across a restart. Physical-device pairing and a live on
and off comparison are still owed. Combining it with other network previews
must keep discovery, the saved origin and listener publication separate, and
keep the per-request origin check.

## External session history graduated into a setting

The December 17 review found that a canceled, refused or failed first import
still kept start records naming the provider, session, working folder and
owner, though no conversation was saved. Station Control and conversation
search use those records to find candidates. A request that would create the
conversation now saves it whole or not at all. Records left by earlier
canceled imports on existing homes are not removed.

On December 18, 2026 the owner approved replacing the switch with an ordinary
setting, off by default, with consent for each engine. **Host options** now has
one switch and a choice per engine. A request is refused unless both the
switch and that engine's consent are on, checked on every request and before
each import write. A home whose preview was on keeps working, with the engines
it could already reach consented. Listing ACP sessions still also needs
`STATION_EXTERNAL_ACP_SESSIONS=1`, because that variable controls the
capability probe that background follow uses. Refusals keep the
`feature_preview_disabled` code, and personal Stations keep a graduated
catalog entry that follows the switch. Hosted Stations still mount none of
these routes. See the [session API](../reference/session-api.md).

The [lifecycle tests](../../src-server/routes/__tests__/external-session-history.lifecycle.test.ts)
use fixture transcript stores with the real routes. They cover the switch off,
one engine consented and another refused, consent withdrawn between requests
and during an import, the migration, refused changes by a non-owner or an
agent, importing twice and after a restart without duplicates, and imports
surviving withdrawn consent.

## Device access chat approval reports its install

The December 17 review found no defect, so its January 12 review stands. The
last fix on the approval path landed November 28, so it can qualify from
December 28. The [route tests](../../src-server/routes/__tests__/device-agent.routes.test.ts)
cover a Station agent with operator credentials being refused a decision,
a pending request refused once the preview is off, and an install failure
followed by revocation. Every control call rereads Agent access, so turning it
off refuses the next action in an open session.

A failed install leaves Agent access on, which the device control decision
documents. On December 18, 2026 the owner asked the chat card to say so. An
approved request now carries an optional install outcome, read from the
toolchain each time, and the card shows the install in progress, the installed
version, or the failure with its reason and a **Retry** that only reinstalls
the tool. Older clients ignore the field and show a plain approval, as
[browser and devices](../reference/browser-and-devices.md) describes. The
[card tests](../../src-ui/src/components/chat/__tests__/DeviceAccessProposalCard.test.tsx)
cover each state. The switch should still become an ordinary setting that
stays off by default, and a live on and off comparison is still owed.

## Task resume stays in preview

The December 17 review found that turning the preview off did not stop a
resume already waiting for the Task's worktree custody and the store lock: the
write still moved the Task to ready. The service now rechecks the preview
under the lock, before authority, any write or any retry, and refuses with
`task_resume_unavailable`. The [next review](https://github.com/kontourai/station/blob/004eefedc7dab1a8afc5eb0883c1c86a7e7b2340/config/feature-previews/task-resume.json)
moves from January 12 to January 22.

Main already covered the 14-day boundary, canceled Tasks, an eligible Task
resumed and dispatched, and refused agents and devices. The new
[route test](../../src-server/runtime/routes/__tests__/runtime-routes-task-resume.test.ts)
covers turning the preview off after admission, an in-progress Task and an
unknown Task. Older clients show **Resume** only while the catalog lists the
preview as enabled, so graduation needs an enabled, graduated entry for
personal Stations. A live comparison with an eligible Task on a Project board
item is still owed.

## Server log approval replaced by a setting

The December 17 review found that turning the preview off refused the next
log read but kept each session's grant in memory, so turning it back on let
that agent read logs again without a new approval. A card already open could
also still be approved. Turning it off now ends every grant and cancels open
cards, and an approval admits a read only while the choice is still on and
unchanged since the card opened.

On December 18, 2026 the owner replaced the preview with **Log requests in
chat** under **Settings → Permissions and safety**, off by default, and waived
the rest of the window. Only the owner in person can change it. A home whose
preview was on keeps the setting on; every other home has it off. The setting
governs only agents asking in chat. A standing `diagnostics-session` grant the
owner gives a session through unattended grants is separate, survives
restarts and keeps working with the setting off, and the setting's description
says so. No client read the old catalog entry, so none is kept. See
[configuration](../reference/config.md).

The [read scope test](../../src-server/runtime/routes/__tests__/runtime-routes-station-control-read-scope.test.ts)
covers the off path, owner-only answers, single-query and session grants,
revocation, asking again after turning it back on, a card opened before a
change, and the standing grant with the setting off. The
[migration test](../../src-server/services/feature-previews/__tests__/retired-preview-choices.test.ts)
covers saved on, saved off and no saved choice. The
[approval integration tests](../../src-server/services/orchestration/__tests__/claude-inline-approval.integration.test.ts)
cover card expiry after 60 seconds and a restart asking again.

## Browser experience stays in preview

The December 19 review found no new defect. The December 18 tests from #6601
already cover turning the preview off mid-operation. In the
[registry test](../../src-server/services/browser/__tests__/browser-session-registry.test.ts),
turning it off refuses zoom and appearance, drops zoom on the next viewport
change and drops both when the tab reopens. The
[route test](../../src-server/routes/__tests__/browser.routes.test.ts) refuses
zoom before it has any effect. The
[live view test](../../src-server/runtime/routes/__tests__/runtime-routes-live-surface.test.ts)
shows agent actions following the switch off, on and off for every viewer.
The [pane test](../../src-ui/src/workspace-panes/browser-pane/__tests__/BrowserPane.test.tsx)
keeps tab shortcuts reserved while it is off.

A tab that is open when the preview is turned off keeps its chosen appearance
until it reopens, and keeps its zoom until the next viewport change. The
registry test records this as intended. The last fix on the gated path was the
Float control on phones in #6573 on December 17, 2026, so the earliest
qualification date is January 16, 2027, a day after the
[review](https://github.com/kontourai/station/blob/004eefedc7dab1a8afc5eb0883c1c86a7e7b2340/config/feature-previews/browser-experience.json) on January 15.
Still owed: a live off, on and off comparison covering keyboard, touch,
permission loss and tab recovery with recording off.

## Context compaction rechecks the preview before spending

The December 19 review found that a manual or automatic compaction admitted
while the preview was on still generated a paid summary if the preview was
turned off while the request observed its conversation. That step can wait on
the model inventory. The boundary was then refused, but the generation had
already run. A policy change observed the same way was still saved, so turning
the preview back on would start automatic compaction under a policy saved
while it was off. Both now recheck the preview after observing.

The [service tests](../../src-server/services/orchestration/__tests__/context-compaction.test.ts)
now cover the preview off before a request, which observes, generates and
stores nothing, and the preview turned off during observation, which generates
no summary and saves no policy. A later request starts fresh. Before this
change no server test exercised the disabled path. The
[slash command test](../../src-ui/src/__tests__/useSlashCommands.test.ts)
offers Station compact only with the preview on. A summary boundary that was
already reserved still applies at the next cold start after the preview is
turned off.

The [next review](../../config/feature-previews/context-compaction.json)
moves from January 15 to January 18. Generation spends model credits, so
graduating it needs an owner decision on consent. Still owed: a live
comparison with the actual token cost and unknown capacity, and a check that a
person can see and cancel a reserved summary with the preview off.

## Open and Settled inbox rechecks the preview before writing

The December 19 review found that a settle, snooze or hide admitted while the
preview was on still wrote if the preview was turned off while the route read
the request body and checked conversation access. Each write now rereads the
preview after those reads and answers `feature_preview_disabled`.

The [route tests](../../src-server/routes/chat/__tests__/conversation-work-state.test.ts)
cover the preview off before a request and turned off during the access check,
for all three writes, with nothing written. The
[inbox test](../../src-ui/src/__tests__/inbox-hide-and-window.test.tsx)
keeps today's local dismissal with the preview off, and the
[CLI test](../../packages/cli/src/__tests__/conversation-settle-command.test.ts)
reports a Station with the preview off. Settle when merged reads both previews
once per decision and awaits nothing before its write.

Snooze sync landed on December 13 and Task request review on December 15, so
the feature is still changing. The
[next review](https://github.com/kontourai/station/blob/004eefedc7dab1a8afc5eb0883c1c86a7e7b2340/config/feature-previews/conversation-resolution.json)
moves from January 15 to January 18. Still owed: two devices, Task auto-close,
reopening, and off and on state preservation on a real Station.

## Conversation database retention stays in preview

The December 19 review found no defect, and nothing has been fixed since the
preview landed on November 29. Turning it off stops new moves on the next pass
and kills a running compaction within a quarter second. Archived conversations
stay readable, and a new message restores one whatever the switch says.

The [retention tests](../../src-server/services/orchestration/__tests__/conversation-retention.test.ts)
already covered waiting for opt-in and a process killed before the hot commit.
A new test turns the preview on, off and on again. Nothing moves while it is
off, the archived conversation stays readable throughout, and moves resume
once it is back on. No test covers the compaction kill when the preview turns
off. The [January 13 review](https://github.com/kontourai/station/blob/004eefedc7dab1a8afc5eb0883c1c86a7e7b2340/config/feature-previews/conversation-retention.json)
stands. Still owed: measured disk use and a decision on whether this becomes a
setting.

## Learning lifecycle review stays in preview

The December 19 review found no defect. Every read, Task brief and owner
transaction rechecks the preview, and a Task brief placed after guidance is
withdrawn is refused. Before this review no test exercised turning the preview
off after a lesson was active.

A new [runtime test](../../src-server/runtime/__tests__/learning-review-runtime.test.ts)
activates a lesson and then turns the preview off while a retirement is in
progress. The retirement is refused, new Tasks get no guidance and the
published lessons route answers 404. Turning the preview on again restores the
same active lesson. Removing the preview recheck from the authority check makes
the retirement succeed, so the test exercises that check.

Lesson publication and handoffs changed through December 17. The last fix was
copy in #4890 on November 16. The
[January 15 review](https://github.com/kontourai/station/blob/004eefedc7dab1a8afc5eb0883c1c86a7e7b2340/config/feature-previews/learning-lifecycle-review.json)
stands. Approval changes future Task guidance, so graduation needs an owner
decision. Still owed: a live approval, publication, retirement and rollback
across a fresh Task, and a check on Windows, where the preview stays off.

## Reviewed tariff sources rechecks the preview before writing

The December 19 review found that a tariff review waiting on the file lock
still wrote after the preview was turned off. The review rechecks authority
under the lock, and that check now rereads the preview too, answering
`feature_preview_disabled` before anything is written.

The [route tests](../../src-server/analytics/__tests__/reviewed-tariff-routes.test.ts)
now cover reads and reviews refused with the preview off, before
authorization, and a review already waiting on the lock refused when the
preview turns off, with nothing written once it is back on. Before this change
no test exercised the disabled path. Usage capture rereads the preview after
loading reviewed rates and falls back to the default capture when it is off.
No test covers that fallback yet.

Nothing had been fixed since the preview landed on October 31. The
[next review](https://github.com/kontourai/station/blob/004eefedc7dab1a8afc5eb0883c1c86a7e7b2340/config/feature-previews/reviewed-usage-tariffs.json) moves
from January 15 to January 18. Still owed: a live off, on and off comparison
of review and capture, frozen historical snapshots, and an owner decision on
whether this becomes an operator setting.

## GitHub automation Tasks stays in preview

The December 19 review found no defect. With nothing running, a tick while the
preview is off reads no ledger and starts nothing, and pending intents wait.
With work in flight, the next tick interrupts a
running Task's turn, records a `preview-disabled` revocation and ends a run
that is waiting for an answer. Turn admission checks the rule's authority again
before each automation turn, so a turn being prepared when the switch goes off
is refused. The last fix on the action runtime was #6409 on December 13, so the
earliest qualification date is January 12. The January 15 review stands.

The [runtime tests](../../src-server/services/automation/__tests__/automation-actions-runtime.test.ts)
“turning the actions preview off ends a waiting run on the next tick”,
“actual engine-start capacity refusal retains one pending intent/Task and
consumes no attempt until admitted” and “controller recovery enforces retained
Automation authority before polling or tick even with the preview disabled”
cover the disabled path. No test names an ordinary running Task, without steps,
being interrupted when the switch goes off, and no live off, on and off
comparison is recorded. The proposal is still a setting, because starting a
Task spends provider credits beyond observing a source. That needs the owner's
choice.

## Isolated GitHub repairs stays in preview

The December 19 review found that turning the preview off did not end a
publication grant the operator had already given. A grant lasts 15 minutes, so
turning the preview off and back on within that time let the operator publish
the draft without granting again. Each grant is now tied to the preview choice
it was given under. Publication refuses a grant from an earlier choice, and
every tick revokes an unused grant the current choice no longer covers. The
run goes back to review. A running repair already stopped within a second of
the switch going off. The [next review](https://github.com/kontourai/station/blob/004eefedc7dab1a8afc5eb0883c1c86a7e7b2340/config/feature-previews/isolated-github-repairs.json)
moves from January 15 to January 18.

The [controller tests](../../src-server/services/automation/__tests__/repair-controller.test.ts)
now use the real preview switch. “turning the preview off ends an unconsumed
publication grant; turning it back on publishes nothing until the operator
grants again” and “a grant held while the preview is off is revoked by the next
tick, before it is turned back on” cover the change. “refuses authority result
before a proposal or publication credential can exist” covers the switch going
off during a run. Revocation, cancellation and audit stay available while the
preview is off. The proposal is still a setting, with consent to publish kept separate.
A live comparison with Docker and a real repository is still owed.

## Project sharing setting stays in preview

The December 19 review found no defect. While the preview is off, the operator
routes refuse to read or change the setting and stage nothing. Approving a
review opened before the switch went off is also refused. A choice that is
already committed, or one set by deployment variables, keeps working, so
turning the preview off signs no one out. The Settings section disappears
while the preview is off.

#6391 fixed the section on December 14 so that it waits for sign-in setup to
finish saving after the restart. That makes January 13 the earliest
qualification date, so the preview cannot graduate today. The January 15
review stands. If no further fix lands, it can graduate then, with an enabled,
graduated catalog entry so older clients keep showing the section.

The [route tests](../../src-server/routes/system/__tests__/account-sharing-routes.test.ts)
“with the Feature Preview off, both routes refuse with the preview envelope and
nothing is staged” and “turning the Feature Preview off after review was
requested refuses approval” cover the off path. The same file covers refusing
members, deployment locks, supervised handoff and rollback. The
[section tests](../../src-ui/src/views/settings/__tests__/AccountSharingSection.test.tsx)
cover the hidden section and the server's refusal. A live supervised apply and
rollback on an isolated Station is still owed.

## Project supervision stays in preview

The December 19 review found no defect. Supervision needs both this preview
and Coordinator chat. With either off, the route refuses and reconciliation
observes nothing. A wake already waiting in the coordinator's inbox is
checked again when the inbox places it, so turning the preview off refuses it
and nothing is sent. Turning the preview back on resumes active supervisions
within their saved wake and stop limits. No fix has landed on supervision
since it was introduced. The last change was #5932, a feature, on December 6.
The January 15 review stands.

The [runtime test](../../src-server/runtime/__tests__/context-efficiency-runtime.test.ts)
“project supervision also needs the coordinator-session preview, and its route
names that preview” covers the route and reconciliation with the preview off.
The [controls test](../../src-ui/src/__tests__/ContextEfficiencyControls.test.tsx)
“supervision is not offered while the coordinator-session preview is off”
covers the interface. No test covers the inbox refusing a queued wake after
the switch goes off. The proposal is still a separate opt-in under Coordinator
chat, because each wake can spend credits. That needs the owner's choice.

## Task collaboration stays in preview

The December 19 review found no defect. Since #6397 the server reads the
preview before a new Agent maintainer, offer, suspension or saved team.
Accepting, declining, withdrawing and resuming ignore it, and a held Agent
stays held with it off. In the interface it controls audience review before sharing, member names, Agent profiles and team
invitations in the interface. With it off, a member's name shows as Teammate
and the invitation choice disappears. An invitation already open closes when
the switch goes off. The sharing dialog then shares with one **Share Task**
click, without the separate audience review. #6358 last fixed the gated sharing control on December 14.
The January 15 review stands.

The [composer test](../../src-ui/src/__tests__/TaskRoomComposer.test.tsx)
“only the preview in a readable, writable Task offers team invitations” and the
[conversation test](../../src-ui/src/__tests__/ProjectTaskRoomConversation.test.tsx)
“reveals a member author name when Task collaboration is enabled” cover both
states. Sharing across two devices and losing membership with the preview off
are still owed.

## Delegation grants stays in preview

The December 19 review found no defect. While the preview is off, Station
reads no grants. A new child inherits nothing, and a running child's next turn
is refused with “Delegation grant expired or was revoked”. A turn already
running finishes under the access it started with, as it does after an
operator revokes the grant. The grants stay saved, so turning the preview back
on restores them, including for children that are still running. #6652 changed
the Codex sandbox that applies a grant's Git paths on December 18, which makes
January 17 the earliest qualification date. The January 13 review stands.

The [route test](../../src-server/routes/system/__tests__/delegation-grants.test.ts)
“an operator can create and revoke a grant only with the preview enabled”
covers the settings. The [confinement test](../../src-server/services/orchestration/__tests__/confinement-start.test.ts)
“a standing full-access child cannot inherit again or send another turn after
%s” covers revocation and a corrupt file, but not turning the preview off. No
test drives a running child through that switch. The proposal is still an
explicit setting, which needs the owner's choice.

## Member passkeys stays in preview

The December 19 review found no defect. Every passkey request checks the
preview. While it is off, the sign-in page offers no passkey operations, each
passkey route refuses, and saved passkeys stay stored but cannot sign in. A
session that began with a passkey is an ordinary account session and lasts
until it ends or is revoked. The last fix on this path was #4555 on November
5. #4779 and #6358 later changed only button labels. The January 15 review
stands.

The [passkey test](../../src-server/services/identity/__tests__/local-account-passkeys.test.ts)
“with the member-passkeys preview off nothing is offered or answered; the
choice applies without a restart” covers off, on and off again. The
[startup test](../../src-server/runtime/__tests__/runtime-cold-start-custom-agent.test.ts)
“stored sharing passes the live member-passkey preview into the actual account
provider” covers the live switch. The proposal is still a setting, because
changing the sign-in hostname orphans passkeys. Enrollment and recovery on real
platforms are still owed.

## Original December 16 assessment

The tables below preserve the original January dates and proposals for
comparison. Use the current records linked above when scheduling reviews.

## Chat, interface and devices

| Preview | Due in January | Proposal | Evidence or risk | Next check |
| --- | --- | --- | --- | --- |
| `attention-snooze` | 8 | Hold | Live API gave 404 for both writes off and 200 on. A seeded failure woke on expiry, stayed snoozed across restart, and resurfaced on a newer failure. | Check account isolation, phone actions and failures across successor Sessions after #6376. |
| `chat-host-images` | 8 | Qualify | Live API with seeded events produced 0, 1, 0 copies off/on/off. Operator and paired reads returned identical bytes, revoked and anonymous 401. Temporary folder fixes landed Nov 18. | Recheck stability from Dec 18 and preserve the operator opt-out, file restrictions and old client rendering. |
| `chat-workspace` | 8 | Hold | Handoffs, review and mobile navigation are still changing. | Keep an independent switch. Compare partial history, first unread, handoffs and patch review on desktop and phone. |
| `local-speech` | 8 | Setting | Live checks covered all four speech and walkthrough combinations. Only speech let an empty upload reach validation. Tool download refused without consent. | Validate dictation with Walkthroughs off, denied microphone access and cancellation. |
| `walkthroughs` | 8 | Setting | The live Project list returned 200 only with Walkthroughs on. Media tool status worked with either switch and downloads required consent. | Verify import and Task recording with dictation off, cancellation and cleanup. |
| `chat-server-log-approval` | 11 | Setting | Session-scoped access to private server logs needs owner consent. | Check single-query and session grants, grant expiry and restart revocation. |
| `desktop-nearby` | 11 | Setting | Foreground local-network discovery may prompt for OS access. | Verify denied permission and scan shutdown on Windows and macOS, retaining manual pairing. |
| `device-access-chat-approval` | 12 | Setting | Approval installs a tool and enables agent control of local devices. | Check operator-only approval, expiry, denial, installation failure and revocation. |
| `conversation-retention` | 13 | Setting | Moving event history into SQLite changes storage and compaction work. | Verify interrupted archive, retrieval and recovery after restart and measure disk use. |
| `browser-experience` | 15 | Qualify | Pane shortcuts and placement use existing Browser and Device controls. | Test keyboard, touch, permission loss and tab recovery while recording stays off. |
| `chat-apps` | 15 | Hold | Task Details checks this flag for write-back history. The advertised Tools status gate was not found in that path. | Trace Customize status reads on and off, then reconcile the label and the real consumer. |
| `context-compaction` | 18 (was 15) | Setting | Threshold compaction can spend credits and omit live tool and approval state. | Verify consent, unknown capacity, recovery and the actual token cost. |
| `conversation-resolution` | 18 (was 15) | Hold | Explicit settlement changes grouping and switches chat snoozes between sync and local state. | Exercise two devices, Task auto-close, reopening and off/on state preservation. |
| `prompt-links` | 19 | Qualify | A link pre-fills a draft and requires an explicit Start. | Verify invalid links, unauthorized Projects, existing drafts and no automatic send. |
| `global-find` | 20 | Qualify | The command palette switches between Project and cross-Project search. | Verify keyboard focus, search scope and access removal for Tasks and messages. |
| `apps-library` | 22 | Qualify | The personal launcher uses existing Board permissions. | Verify finding and editing an owned layout as a member and confirm inaccessible layouts stay hidden. |
| `browser-artifacts` | 22 | Setting | Recording and network capture can expose page content and use temporary disk. | Require explicit capture, then verify redaction, cancellation and cleanup. |
| `context-cache-inspector` | 22 | Qualify | The usage panel reads per-provider cache and prompt estimates. | Check unknown measurements, restricted accounts and render cost with folding both on and off. |
| `context-tool-folding` | 22 | Hold | Folding alters later model inputs while the inspector only exposes measurements. | Compare follow-up turn correctness and prompt size with original results still available. |
| `device-developer-loop` | 22 | Hold | App logs and clips can contain private data and clips also require Walkthroughs. | Test independent gates, device changes, recording cleanup and restricted users. |
| `inline-browser-activity` | 22 | Combine | Inline and pane placement share a Browser session and permission checks. | Fold into Browser experience only after testing all switch combinations, focus and session continuity. |
| `paired-station-chats` | 22 | Hold | The selected Station supplies permissions, history and provider credits. | Exercise lost pairing, reconnection, approvals and retained unsent drafts. |
| `pane-apps` | 22 | Combine | Pane and layout installation both produce personal Boards in Apps. | Review with Apps library and verify duplicate adds, edited Boards and plugin uninstall. |
| `side-chats` | 22 | Hold | The first reply re-reads parent context and the menu depends on Chat workspace. | Test both workspace layouts, parent access loss, long history cost and return navigation. |
| `station-default-tools` | 23 | Hold | Off by default while its review findings are open (`docs/decisions/html-replies.md`). On, each chat a person starts gets a bounded set of Station tools, held to that list per engine. It replaced `chat-station-tools` on December 18. | Check a delegated child, an agent-started chat and each opt-out on Claude, Codex and one ACP engine, and compare context cost on and off. |
| `html-reply-choices` | 23 | Qualify | Choices fill a draft. Board and Task actions retain separate permissions. | Verify no automatic send, malformed replies, expired access and failed saves. |
| `hidden-warnings` | 24 | Qualify | Dismissals are scoped to a person, Station and device until a warning changes. | Check changed warnings return and dismissals do not cross accounts. |
| `send-and-start-another` | 24 | Qualify | The dock retains draft text until Station accepts the first send. | Check failure recovery, duplicate sends and preserved setup without enabling several-model execution. |
| `settings-overview` | 24 | Qualify | The overview reads saved Station access and controls preview filters. | Check member read-only behavior, offline Stations, direct links and initial request cost. |
| `conversation-mcp` | 26 | Setting | Local MCP grants chat reads and optional control to a paired client. | Verify read-only denial, two clients, live withdrawal and device revocation. |
| `navigation-history` | 26 | Qualify | History is scoped to a tab and Station and has platform-specific shortcuts. | Check Back and Forward across dialogs and Station changes with both shortcut families. |
| `adaptive-skill-questions` | 27 | Hold | Guided and Alongside change answer review for grouped questions. | Compare corrections and sending on touch and desktop against the standard form. |
| `device-lab` | 27 | Hold | Reservations can incur charges and disabled cleanup must remain available. | Verify account isolation, cost ceilings, cancellation and restart recovery. |
| `draft-references` | 27 | Hold | Selections can enter Task memory and launch isolated work. | Exercise draft review, access loss, restart and cancellation before saving. |
| `linux-tray-actions` | 28 | Hold | Tray clicks and tooltips depend on desktop support. | Check actual GNOME and KDE tray actions and pending requests. |
| `native-attention-badge` | 28 | Setting | A badge can reveal inbox activity on the device home screen. | Verify account switches, Undo, permission denial and disable clearing on supported hardware. |
| `native-project-browser` | 28 | Hold | Native browser profiles differ by platform and account. | Use packaged apps to verify cookie isolation, deletion and child window resizing. |
| `station-voice` | 28 | Hold | Provider delivery can send audio or text remotely and use chat allowances. | Test cancellation, provider changes and per-call consent before automatic sending. |
| `appearance-studio` | 29 | Hold | Portable themes include images and approved changes persist when disabled. | Check imports, rollback and the plain approval surface after reload. |
| `notification-inbox` | 29 | Hold | The new list and detail view changes grouping and request selection. | Compare exact request selection, completion and Undo on phone and desktop. |
| `visual-assistance` | 29 | Hold | Screen sharing can send private pictures to a paid model. | Test consent, pause, handoff and exact destination chat across form factors. |

## Projects, Tasks and automation

| Preview | Due in January | Proposal | Evidence or risk | Next check |
| --- | --- | --- | --- | --- |
| `coordinator-picture` | 8 | Combine | Home displays notes tied to a designated coordinator and rechecks access to their sources. | Check #5063, revocation and expiry before grouping notes under Coordinator chat. |
| `github-automation-observations` | 8 | Setting | Source polling uses GitHub requests and retains private delivery history. | Measure idle cost and ensure in-flight results are discarded on disable, with actions off. |
| `task-review` | 8 | Hold | The gate covers both feedback and independent code review, which may launch reviewers. | Complete the shared review journey and verify approval, delivery cost and recovery with interrupted reviews. |
| `pull-request-workspace` | 10 | Qualify | The pane adds search, side-by-side review and linking. #6422 changed check navigation. | Check phone and desktop layouts with feedback disabled and confirm old linked PRs reopen. |
| `task-resume` | 12 | Qualify | Live missing-Task probe returned 404 off and 403 on, also after restart. It did not exercise an eligible Task. | Verify the 14-day boundary, refusal of canceled Tasks and operator-only access. |
| `github-automation-actions` | 15 | Setting | Starting durable Tasks spends credits beyond the permission to observe a source. | Keep execution grants separate and verify that disabling dispatch stops matching rules. |
| `isolated-github-repairs` | 18 (was 15) | Setting | Docker repair runs and draft publication require distinct permissions. | Validate independent publication consent and audit, cleanup and cancellation after disablement. |
| `project-sharing-setting` | 15 | Qualify | Live operator read and update were refused off. On, the control exposed disabled sharing, rejected an unoffered origin and kept sharing disabled after restart. | Verify supervised apply and rollback, environment overrides and member refusal before removing the extra switch. |
| `project-supervision` | 15 | Setting | Supervision requires Coordinator chat and can queue paid turns for Task checkpoints. | Keep a separate opt-in under Coordinator chat and verify wake limits and replay deduplication. |
| `stale-project-checkout` | 15 | Qualify | Live Git comparison returned typed 404 off, 200 at 51 commits behind on and after restart, then 404 off. Local refs stayed unchanged. | Review #6258’s December 12 upstream pinning and warning changes, then verify shared-member refusal and older clients. |
| `task-collaboration` | 15 | Hold | The switch now includes audience review, member identities, Agent profiles, maintainers, suspension and invitations. | Verify two-device sharing, an Agent handover, loss of membership and private Task visibility with the preview off. |
| `task-answer-handoff` | 20 | Qualify | The optional inclusion control changes the brief future agents receive and retains prior selections. | Check size limits, selective inclusion and persistence with the control off. |
| `automation-steps` | 22 | Hold | Stepped rules spend tokens and stop waiting runs when disabled. | Exercise a paused question across restart, budget exhaustion and disablement. |
| `continue-unattended-after-restart` | 22 | Setting | Restart continuation can initiate paid Task and delegated turns without a person present. | Verify a single replay under capacity pressure, excluding completed work and private chats. |
| `coordinator-session` | 22 | Setting | A designated chat can wake automatically and act with the owner’s permissions. | Confirm disabled delivery, cost visibility and restart behavior with a queued wake. |
| `milestone-feed` | 22 | Qualify | Live feed returned 404 off, 200 on and after restart, then 404 off. The CLI exited 1, 0 and 1 and accepted its cursor on an empty Project. | Check real event pagination, duplicate handling and refusal for members and agents. |
| `parallel-worktree` | 22 | Hold | The gate combines overlap detection, diff viewing and Undo, which edits the checkout. | Check conflicting edits and recovery, including line comments with Chat workspace on and off. |
| `pull-request-agent-feedback` | 22 | Setting | Polling and agent messages can run repeatedly for watched pull requests. | Verify per-Project consent, idle polling cost, stop limits and revocation on active watches. |
| `repository-auth-details` | 22 | Qualify | Live metadata request returned 404 off and 200 with unknown sign-in for an isolated account on, including after restart. | Verify an actual signed-in account, scope redaction, member refusal and no credential refresh. |
| `settle-when-done` | 22 | Setting | Automatic settlement requires Open and Settled inbox and changes user state when the last PR merges. | Move to inbox preferences and verify reopening, busy chats and no backfill of disabled merges. |
| `task-capabilities` | 22 | Combine | Task Overview links existing views but its inspector performs scoped catalog reads only when opened. | Retain the explicit inspection action and verify equivalent scoped access in Project tools before retiring the duplicate UI. |
| `task-tracker-follow-ups` | 22 | Setting | The poller reads GitHub repeatedly and can wake the lead agent on member feedback or failed checks. | Confirm bot and self-comment filtering, actor identification and no polling after disablement. |
| `several-model-start` | 23 | Hold | Each model starts a separate billable chat and requires an independent worktree receipt. | Validate partial starts, cleanup and accurate spend disclosure when one model fails. |
| `standing-agents` | 23 | Hold | New standing agents retain chats, memory and routines that can initiate paid work. | Check paused defaults, consent and suppression of new routine turns after disablement. |
| `github-automation-new-items` | 24 | Combine | Issue and pull request polling depends on GitHub automation observations and adds API calls. | Offer triggers inside source setup and check that no new polling or execution begins without opt-in. |
| `kept-worktree-sizes` | 24 | Hold | The size scanner reads up to one million entries or one minute per worktree. | Measure large and missing folders, partial results, cache reuse and shutdown under #6049. |
| `ops-cockpit` | 25 | Review removal | Only the installed example pane checks this ID. Older plugin builds explicitly require a positive catalog entry. | Use installation as opt-in after qualifying the pane, preserve old builds and keep Standing Agents checks. |
| `github-issue-import` | 26 | Hold | The December 12 import uses the host GitHub identity and can stage an interview. | Check both import paths for duplicate Tasks and no tracker writes, then review stability. |
| `shared-task-agents` | 26 | Hold | The new shared answer path sends a Brief and selected answers to a local model. | Verify two-member edits, revocation and no duplicate delivery after restart. |
| `start-workspace-choice` | 26 | Hold | The December 12 choice allows a chat to share files with an existing checkout. | Verify concurrent edits, empty repositories, failed worktree creation and the two composer entry points. |
| `work-follow-up` | 27 | Hold | The December 13 Work map combines private follow-ups, graph navigation and scheduled notices. | Check owner isolation, notice recovery and replay of incomplete or overlapping calls. |
| `task-inbox-actions` | 28 | Hold | The December 14 Chats controls depend on Task review for threads and keep reviewed failures on the device. | Check question, snooze and repeated failures across desktop, phone and multiple Stations. |
| `continue-in-project` | 29 | Qualify | Save to Project and Setup recommendations share this UI gate. #5195 added partial-save recovery. | Retry a partial save with Chat workspace on and off and prove no duplicate Task. |
| `project-coordination` | 29 | Setting | The gate controls brief injection and memory indexing, with prompt cost on each engine. | Separate explicit Project instructions from memory and verify existing Projects and token impact. |
| `project-library` | 29 | Qualify | Live list and upload returned 404 off. Enabling allowed upload, rejected a hidden path and preserved content through restart and off/on until deleted. | Check member and Session tool boundaries, retained uploads and deletion with multiple Projects. |
| `project-overview` | 29 | Qualify | The Task grouping surface also reads GitHub queue state and activates notification choices. | Verify cached queue reads and muted Projects under realistic Task volume. |
| `project-pause-archive` | 29 | Qualify | Live empty Project refused Pause and Archive off, allowed both on and retained Archive through restart. Resume and Unarchive worked off. | Check interruption and scheduled work across restart before graduating Archive separately from Pause. |
| `project-room-coordinator` | 29 | Setting | The room coordinator can route messages and start paid Tasks for shared Projects. | Verify per-Project limits and consent when membership changes between proposal and start. |
| `project-schedules` | 29 | Setting | Project schedules start paid Tasks and the preview currently holds all schedules while off. | Preserve disabled schedules on upgrade and verify Run now and failed Task links. |
| `pull-request-head-review` | 29 | Setting | Reviewing new heads needs feedback enabled and starts additional paid reviewers. | Retain explicit per-PR consent and test concurrent pushes, daily caps and restart. |
| `staged-agent-changes` | 29 | Hold | Staging changes engine and context on the next send while accepted turns continue. | Check failed sends, canceled changes and pending handoffs across engine combinations. |

## Engines, infrastructure and usage

| Preview | Due in January | Proposal | Evidence or risk | Next check |
| --- | --- | --- | --- | --- |
| `fleet-consumer-probes` | 8 | Setting | A model probe can spend a completion on a contributing Station. | Exercise remote acceptance, refusal and timeout. Prove disabled routing sends no probe and preserve explicit consent. |
| `plugin-recovery-inventory` | 8 | Qualify | Live backup listing returned 403/200/403 off/on/off. The enabled operator saw instructions and an empty inventory. | Recover a real retained backup using the instructions, then compare member and operator views before and after disabling. |
| `session-cli-reads` | 8 | Qualify | Live CLI off/on/off exits were 1/0/1 for activity, digest and idle wait. Scripted turns verified timeout 5, cursor resume 0 and failure 3. #5294 fixed output on November 19. | Recheck stability on December 19 or later. Verify Project visibility and decide if CLI output should carry the API’s waitingOnPerson field. |
| `session-goals` | 8 | Hold | Live goal reads returned 404/200/404. The Station engine correctly reported unsupported. Codex and Muse have different operations. | Test Codex paused edits, pause and clear on both supported engines, and access with Chat workspace off. Check #6277 inspector changes. |
| `dynamic-route-publications` | 10 | Hold | Discovering a route and saving an approval origin are distinct from publishing a new listener. | Check legacy addresses, changed and removed origins, and physical-device pairing before combining controls. |
| `external-session-history` | 11 | Setting | Browsing touches provider stores and import retains older conversations locally. | Exercise a selective import twice, permission loss and disabled browsing. Preserve per-source consent. |
| `delegation-grants` | 13 | Setting | Named grants transfer checkout, network or host access to child agents. | Require explicit grants, prove revocation for running and newly spawned children, and preserve audit access. |
| `storage-report` | 13 | Hold | Live Diagnostics returned 404/200/404 with a populated report. The daily sampler and Station Control tool are separate entry points. | Verify no scan or saved sample when disabled, including at restart, and test the direct Station Control refusal and disk cost. |
| `learning-lifecycle-review` | 15 | Hold | An owner decision changes future Task guidance on personal POSIX hosts. | Trace approval, published guidance, retirement and rollback across a fresh Task. Check unsupported hosts. |
| `member-passkeys` | 15 | Setting | Changing the sign-in hostname can orphan passkeys and switching off disables login with saved keys. | Verify enrollment, recovery after hostname changes and fallback login on real platforms. |
| `reviewed-usage-tariffs` | 18 (was 15) | Setting | Live local-grant reads returned 404/200/404, with no configuration saved. A separate bearer credential received 403. Runtime pricing capture uses this API configuration. | Verify reviewed capture and frozen historical snapshots. Check operator use before considering removal. |
| `autopilot-mode` | 22 | Setting | Arming removes routine prompts across a chat tree or operator chats. Turning the preview on alone is not consent. | Verify expiry, restart, revocation and policy denials. Keep arming explicit and time limited. |
| `codex-bound-browser-device-tools` | 22 | Setting | Bound sessions can access private screens. #6379 fixed pending approvals after a bound call ended on December 13. | Verify approval cleanup and stale bindings on browser and device. Keep opt-in and recheck stability on January 12 or later. |
| `durable-station-agent` | 22 | Hold | Journaling stores model and tool steps locally and can increase turn latency. | Compare latency and disk use, then interrupt a turn and check replay, uncertain requests and pending approvals. |
| `opencode-native-engine` | 22 | Hold | The local server and ACP paths depend on version, effort settings and session history. | Compare policy and resume across supported versions, verify idle shutdown and test fallback. |
| `private-memory` | 22 | Setting (2026-12-24) | Disabling hides retained personal records and the documented flow lacks full erasure. | Verify erasure, owner isolation, restoration and the contents of new engine prompts before expanding availability. |
| `provider-failover` | 22 | Setting | An ordered fallback can transmit a prompt to another provider and incur charges. | Keep routing consent explicit and check eligible refusals, uncertain outcomes and a disabled fallback. |
| `host-reachability` | 23 | Setting | Making a host reachable can create a Tailscale Serve listener visible to its tailnet. | Prove publish and undo with an occupied port, a managed host and another application sharing Serve. |
| `local-v1-gateway` | 23 | Setting | Loopback inference needs a scoped credential and can spend provider credits. | Verify revocation, spending controls and loopback-only behavior. Keep an explicit enable setting. |
| `lsp-code-intelligence` | 23 | Setting | Read-only navigation still launches host processes selected by the operator. | Test process cleanup, unsupported workspace handling, resource caps and disabling during a request. |
| `plugin-agent-engine-choice` | 23 | Qualify | Registry installs and updates gained engine selection in #6092. Choices must survive changes to existing Agents. | Check source and registry installs, updates adding Agents, and a Station with no configured engine. Review recent fixes. |
| `setup-bundles` | 23 | Hold | Imports can overwrite existing setup when requested and must leave schedules disabled. | Round-trip selected settings between isolated Stations and verify conflicts, invalid input and schedule state. |
| `engine-launch-settings` | 24 | Setting | The program change requires command authority. Saved programs stay effective if the preview is disabled. | Verify operator changes, broken-program recovery, hidden secrets and direct CLI refusals. Keep choices in Engine settings. |
| `lan-listener` | 24 | Setting | Accept connections from Wi-Fi already needs a second opt-in and exposes a local HTTP listener. | Exercise network changes, policy refusal and listener shutdown. Keep Wi-Fi sharing off by default. |
| `permissions-preview` | 24 | Qualify | This read-only explanation uses saved permissions and starts no chat. | Compare the displayed mode and source with the next chat across Agent, Project and engine overrides. Review the December 14 changes in #6345. |
| `station-fleet-dashboard` | 24 | Hold | The Station page combines local and remote resource data with different permissions. | Compare desktop and mobile after disconnection, reconnect and role changes. Check local disk visibility and the stability window. |
| `usage-by-agent` | 24 | Combine | Across all four live combinations only Usage by agent determined agent rollup access. Daily rollups stayed available. The UI also requires Usage views. | Check saved Agent tabs and older clients. Preserve direct API access or graduate the grouping independently before removing its switch. |
| `usage-status-capsule` | 24 | Setting | The header can refresh opted-in provider allowances independently of local usage charts. | Check zero reads when hidden, visibility changes and provider failures. Keep header display and provider consent independent. |
| `usage-views` | 24 | Qualify | Monitoring selects the new board separately from agent grouping. The board had fixes on December 12 in #6283 and #6333. | Verify saved views, legacy fallback and per-provider rollup cost. Recheck the 30-day window no earlier than January 11. |
| `peer-delegation-recovery` | 25 | Hold | Accepted attempts can deliver after switching off, and waking the caller may incur charges. | Restart both peers around acceptance, revoke the grant and verify a result is delivered at most once. |
| `plugin-operational-contributions` | 25 | Hold | External chat delivery depends on a host adapter. Operator binding and stop controls remain incomplete. | Verify consent, identity mapping, and stopping new sends before enabling delivery. Review catalog discovery separately. |
| `scoped-recall` | 25 | Hold | Knowledge tools can search personal or Project stores over several agent channels. | Prove scope isolation, revocation and disabled behavior per channel, including cited local results without embeddings. |
| `security-posture` | 27 | Hold | Every operator read verifies the full audit log. Audit writes and revocation are independent. | Measure large-log cost and verify role restrictions and disabled reads on Windows and POSIX. |
| `installation-analytics` | 28 | Hold | Separate consent covers a persistent identifier on supported official builds. | Verify consent, withdrawal, deletion, bounded retries and receiver expiry with a packaged build. |
| `plugin-tool-gateway` | 28 | Hold | Approved tool calls can run plugin code or contact external services. | Verify Codex and OpenCode discovery and invocation, stale calls after revocation and 30 days without a relevant fix. |
| `cli-session-groups` | 29 | Hold | Starting groups can spend credits and leaves individual Sessions running after disable. | Test partial starts, interruption, restart and control of existing Tasks with the gate off. |
| `codex-tool-families` | 29 | Qualify | Only compatible Codex header-token sessions use the family index. Bound browser and device channels bypass it. | Compare discovery and resume across Codex versions and both transports. Keep the legacy catalog for older engines. |
| `copilot-sdk-engine` | 29 | Setting | The SDK invokes an installed Copilot CLI with its own sign-in and request allowance. | Qualify sign-in, approval, restart and disabling with open requests. Keep engine choice explicit. |
| `remote-task-engines` | 29 | Setting | Cloud tasks transfer code and prompts beyond the local sandbox and can incur vendor charges. | Preserve per-vendor consent. Verify policy, credential removal, polling shutdown and the effect of Stop for each engine. |

## Host and integration settings

| Preview | Due in January | Proposal | Evidence or risk | Next check |
| --- | --- | --- | --- | --- |
| `integration-content-trust` | 8 | Qualify | The preview controls the editor. Saved trust policy applies independently of the switch. | Compare saved policy, editing, recovery and access with the editor off and on. Preserve enforcement and the existing approval defaults. |
| `workload-budget-settings` | 8 | Qualify | Live operator saves returned 404, 200 and 404 off/on/off. Invalid limits returned 400. A paired device could read both limits but could not change them (403). Both survived restart. | Check the retired switch on mixed host and client versions. Keep cleanup warnings visible with Developer tools off. |
