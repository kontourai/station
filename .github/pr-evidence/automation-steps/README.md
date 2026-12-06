# Automation steps: the question on the Task, and steps in Settings

Retention: kept as the rendered evidence for #5869 part 1 (the
`automation-steps` preview). Superseding captures may replace this directory
after review.

Captured in Chromium from the running app on an isolated Station (its own
home, instance `tf-auto`, server port 4360, UI port 6360) built from this
branch. Every engine was turned off first and no engine or GitHub request was
made: the source the rule sits on was created disabled and never enabled, so
nothing was polled.

What is real and what is injected:

- **Settings rules list**: real. The source and both rules were created
  through `POST /automations/sources` and `POST /automations/rules` with the
  `automation-steps` preview on; the list is the server's own read.
- **Task surfaces**: the Task is real (created through `POST /api/tasks`).
  Its `automation` block and the open step question in Task memory are
  injected into the two reads in the browser, because a rule cannot fire on
  this instance without polling GitHub. These images show how the surfaces
  render, not a live stepped run.
- **The refusal**: real. Pressing "Open it" sent
  `POST /automations/runs/<id>/answer` to the server, which answered that no
  such run exists.

All 17 PNGs were opened at native size. They are cropped to the surface.

| Surface | 390 light | 390 dark | 1440 light | 1440 dark |
| --- | --- | --- | --- | --- |
| Task Overview, "Needs your answer" | [PNG](task-overview-390-light.png) | [PNG](task-overview-390-dark.png) | [PNG](task-overview-1440-light.png) | [PNG](task-overview-1440-dark.png) |
| Task Plan, open question | [PNG](task-plan-390-light.png) | [PNG](task-plan-390-dark.png) | [PNG](task-plan-1440-light.png) | [PNG](task-plan-1440-dark.png) |
| Task Details, "Started by automation" | [PNG](task-details-390-light.png) | [PNG](task-details-390-dark.png) | [PNG](task-details-1440-light.png) | [PNG](task-details-1440-dark.png) |
| Settings, rules with steps | [PNG](settings-rules-390-light.png) | [PNG](settings-rules-390-dark.png) | [PNG](settings-rules-1440-light.png) | [PNG](settings-rules-1440-dark.png) |

A refused answer on Overview: [PNG](task-overview-refused-1440-light.png).

The 390 Task Details captures are tall region screenshots; the fixed chat
dock covers the region's lower part at the viewport edge. No pre-feature
baseline was captured: with the preview off these surfaces render as on
`main` (no stepped run can exist), which the component tests assert.
