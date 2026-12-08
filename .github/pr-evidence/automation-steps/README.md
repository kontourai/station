# Automation steps: a run that waits for a person, on a running Station

Retention: kept as the rendered evidence for #5869 part 1 (the
`automation-steps` preview). Superseding captures may replace this directory
after review.

Captured in Chromium from the running app on an isolated Station (its own
home, instance `tf-auto`, server port 4360, UI port 6360) built from this
branch. Every engine connection was off. The only model provider was the
free scripted model on loopback, saved as an Ollama provider, and the rule's
Agent runs on Station's own engine with that provider. No repository was
contacted.

What is real and what is not:

- **Everything on screen is the server's own read.** The rule was written
  through `POST /automations/rules`, its Task and Session were started by
  the Station's automation runtime, the question was written by the runtime
  when step one ended, and the answer was given by pressing the button in
  the browser.
- **The event is a fixture.** A rule fires on a live Station only through
  the GitHub poller. A recorded `workflow_run` fixture, renamed to a
  placeholder repository, was handed to the intake function the poller calls
  for each delivery. Nothing was fetched.
- **The model is scripted.** It answers every request with fixed text, at no
  cost. Its request log is what the counts in the pull request come from.

All 24 PNGs were opened at native size. Each is cropped to its surface.

| Surface | 390 light | 390 dark | 1440 light | 1440 dark |
| --- | --- | --- | --- | --- |
| Home, the waiting Task under Needs you | [PNG](needs-you-row-390-light.png) | [PNG](needs-you-row-390-dark.png) | [PNG](needs-you-row-1440-light.png) | [PNG](needs-you-row-1440-dark.png) |
| Task Overview, "Needs your answer" | [PNG](task-overview-390-light.png) | [PNG](task-overview-390-dark.png) | [PNG](task-overview-1440-light.png) | [PNG](task-overview-1440-dark.png) |
| Task Plan, the open question | [PNG](task-plan-390-light.png) | [PNG](task-plan-390-dark.png) | [PNG](task-plan-1440-light.png) | [PNG](task-plan-1440-dark.png) |
| Task Details, "Started by automation", waiting | [PNG](task-details-390-light.png) | [PNG](task-details-390-dark.png) | [PNG](task-details-1440-light.png) | [PNG](task-details-1440-dark.png) |
| Settings, the rule and its steps | [PNG](settings-rules-390-light.png) | [PNG](settings-rules-390-dark.png) | [PNG](settings-rules-1440-light.png) | [PNG](settings-rules-1440-dark.png) |

Task Details after **Draft it** was pressed and step two ran:
[light](task-details-answered-1440-light.png),
[dark](task-details-answered-1440-dark.png).

The 390 Task Details captures are tall region screenshots; the fixed chat
dock covers the region's lower part at the viewport edge. No pre-feature
baseline was captured: with the preview off these surfaces render as on
`main` (no stepped run can exist), which the component tests assert.

The proposal card of a rule in steps, with the **Automation steps** preview
[on](proposal-card-preview-on-1440-light.png) and
[off](proposal-card-preview-off-1440-light.png) (1440 light only). With it
off the card reads as the card of the same rule without steps: nothing of
steps or of a wait, and the authority line of a rule without steps (retaken
after that line was gated too). The proposal is real data
read by the server, with one exception: no agent with tools ran on this
instance, so it was stored while the instance was stopped, by Station's own
planner and proposal store, as the proposal route does after its checks.
