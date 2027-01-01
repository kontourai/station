# Flow Agents Skill inventory

Station can use Flow checks and Knowledge stores without enrolling any Skill.
The [runtime service bundle](../../src-server/runtime/bootstrap/runtime-service-bootstrap.ts)
takes read-only Skills from installed Agent Plugins and an explicit operator
root. Local, Project and separately installed Skills keep their existing
discovery rules. No upstream files, desktop assets, saved selections or Task
history are deleted. This is a prelaunch change to the default catalog.

## Baseline and evidence

At Station `dccb282c341`, an empty temporary home with
`@kontourai/flow-agents@11.5.1` disclosed 26 Skills in 5,711 characters when
the selection was omitted. With no package roots the same service disclosed
zero characters. Each table lists a directory in that package. For example,
the Builder Skill named `deliver` lives at
`@kontourai/flow-agents/kits/builder/skills/deliver/SKILL.md`.
Counts are JavaScript string lengths of the **single selected** catalog
(including instructions) and activated body. Each row used the same path.

1. [Bootstrap](../../src-server/runtime/bootstrap/runtime-startup.ts) passes
   the active Project to discovery. Before the cutover the dependency's general
   directory and every eligible Kit directory were added automatically. This
   did not install a Kit or write an Agent configuration.
2. [Runtime Agent construction](../../src-server/runtime/agents/runtime-agent-builder.ts)
   passes the saved selection to [SkillService](../../src-server/services/agents/skill-service.ts).
   For this baseline an omitted list included every discovered entry, an empty
   list included none and a one-name list disclosed only that name, its
   description and resource names. These are managed-runtime measurements.
3. Calling `activate_skill` with that exact name returned the body in every
   case. No row declared a Station slash command, so none competed for a
   command or enabled a global command. None was assigned in the empty home.
   The measurements establish availability and delivery only.

Dependencies below include workflow handoffs and expected tools mentioned in
the instructions. They are not grants. Optional means use only for the named
practice. Author examples require adaptation. Retired applies to automatic
Station distribution only. No entry has comparative evidence for recommendation.

### General

Package directory `@kontourai/flow-agents/skills/`

| Skill | Catalog / body | Disposition | Evidence and replacement |
| --- | ---: | --- | --- |
| agentic-engineering | 470 / 2461 | Author example | Prescribes evaluation loops and model routing. Use the team's own acceptance and cost policy. |
| browser-test | 477 / 1814 | Optional | Needs Playwright and a browser. Offer with a browser testing setup. |
| dependency-update | 498 / 2558 | Optional | Assumes package managers and install access. Use a reviewed maintenance Skill for the chosen manager. |
| eval-rebuild | 509 / 1156 | Author example | Specifies project build paths for an eval Agent. Substitute the project's own build commands. |
| github-cli | 435 / 2802 | Optional | Requires GitHub CLI access. Keep provider operations in the configured GitHub integration. |
| search-first | 467 / 2547 | Optional | Suggests external registries and installation. Try the narrower [local search example](../../examples/search-before-building/skills/search-before-building/SKILL.md). |

### Builder

Package directory `@kontourai/flow-agents/kits/builder/skills/`

| Skill | Catalog / body | Disposition | Evidence and replacement |
| --- | ---: | --- | --- |
| builder-shape | 529 / 3920 | Optional | Calls idea-to-backlog and a provider. Use Builder shaping for backlog proposals. |
| continue-work | 496 / 2693 | Optional | Needs an unfinished Builder increment. Use the Builder continuation handoff. |
| deliver | 513 / 8324 | Optional | Coordinates pickup, planning, execution, review and verification. Use the selected Builder run. |
| design-probe | 475 / 3646 | Author example | A one-question interview can be adapted into a project discovery Skill. |
| evidence-gate | 502 / 4211 | Optional | Reads verification and scope evidence. Use Builder evidence review and retain actual Flow checks. |
| execute-plan | 459 / 5923 | Optional | Expects a structured plan and workers. Use Builder execution after plan-work. |
| fix-bug | 488 / 2548 | Optional | Layers diagnosis onto the build primitives. Choose the Builder bug-fix profile. |
| gate-review | 467 / 3266 | Optional | Reviews completed trust bundles. Use Builder's advisory review for a disputed gate. |
| idea-to-backlog | 488 / 6937 | Optional | Shapes provider work before pickup. Use the Builder backlog proposal. |
| learning-review | 483 / 7641 | Optional | Records learning evidence and calls knowledge-capture. Select the Knowledge destination separately. |
| observe-work | 508 / 3238 | Optional | Expects acceptance files and a Stop hook. Use Builder's observation profile. |
| pickup-probe | 441 / 7619 | Optional | Grounds design questions in provider data. Use the Builder pickup step. |
| plan-work | 447 / 6898 | Optional | Refers to search-first, pickup and acceptance files. Use Builder planning with reviewed research access. |
| pull-work | 432 / 17106 | Optional | Requires provider-backed ready work. Use configured work-item selection. |
| release-readiness | 492 / 7758 | Optional | Consumes CI and gate evidence. Use Builder's release decision with the provider's actual checks. |
| review-existing | 514 / 11613 | Optional | Needs a specific existing Git revision. Use Builder's existing-change flow. |
| review-work | 501 / 8733 | Optional | Records critique in the workflow. Use Builder review for a bound run. |
| tdd-workflow | 498 / 2650 | Optional | Requires test-first evidence through plan and execution. Choose Builder's test-first profile. |
| verify-work | 489 / 8111 | Optional | Records command evidence in a trust bundle. Use Builder verification for the selected run. |

### Knowledge

Package directory `@kontourai/flow-agents/kits/knowledge/skills/`

| Skill | Catalog / body | Disposition | Evidence and replacement |
| --- | ---: | --- | --- |
| knowledge-capture | 658 / 1840 | Retired | Proposes automatic writes and refers to contacts, meeting-notes and post-write outside this set. Use an authorized Knowledge store and review the destination before saving. |

## Existing references and recovery

The checkout's Project and example configurations did not pin these names.
A person's home can. Check Project Skills under `projects/<slug>/skills`,
Agent `skills`, Task `skillName` and dispatch links before removing a source.
[Task dispatch](../../src-server/services/projects/task-graph-service.ts)
records a `uses_skill` link. That historical name does not select a package.
Open Factory worker Skills keep their own file and shadowing rules. A local
override wins over package discovery. Check the actual source before changing
an assignment. A missing catalog entry means the instructions are unavailable.
Selections saved through the Agent editor or API now bind each Skill to its
source. A changed package can leave the old selection unavailable, even if a
Skill has the same name. Review the new source, remove the old entry, save,
then attach the replacement. Inspect legacy name-only records separately.

The [operator override](../../src-server/services/flow/flow-agents-skills-source.ts)
`FLOW_AGENTS_SKILLS_ROOT` still selects one directory of Skill folders.
Use a directory containing only reviewed folders. Changes inside that root
participate in the next scan. An empty, absent or invalid setting adds
nothing. Pointing it at a whole upstream tree opts into that tree's changes.
The normal installer uses reviewed, revision-bound local artifacts instead.
[Agent Plugins](../reference/agent-plugins.md) supplies installation. No
composition profile or signed distribution is assumed by this example.

## Reproduce

With dependencies installed, run each check separately in the Station checkout.

```sh
npm run test:focused -- src-server/services/__tests__/flow-agents-skills.test.ts
npm run test:focused -- src-server/runtime/bootstrap/__tests__/skill-package-enrollment.integration.test.ts
```

The first reads each real dependency root explicitly and compares activation
with its file. The second builds the production service bundle and reopens the
home and installation journal. It exercises a Skill-only package and a second
author's package through the managed installer. It saves assignments through Agent routes, suspends admission, removes and
restores packages offline, and checks an unchanged source binding against
a same-name replacement across restarts before explicit reattachment.
Suspending package admission is distinct from disabling a plugin's browser
code. These tests do not run an external model or restart a desktop process.

For a local trial, inspect [the manifest](../../examples/search-before-building/plugin.json)
and its one Skill. With a running authenticated local Station and the matching
CLI, run `station plugin install ./examples/search-before-building` from the
checkout. Review the preview. Attach `search-before-building` in Agent settings.
The distinct name keeps old `search-first` references unresolved. See the
[local author walkthrough](../../examples/portable-author-kit/README.md) for
host discovery and an independently installable writing example.

## Comparison for #7163 and #7164

A manual service-level comparison used the same build and explicit selections.
The plain control had an empty catalog. No model was asked to choose, so
wrong selections, user corrections, elapsed time and model turns remain
unmeasured. The operator chose one package and one assignment per trial.

| Task | Plain | With the selected Skill | Outcome |
| --- | --- | --- | --- |
| Find the existing slash-command collision rule | 0 characters. Inspect the contract directly. | 463 characters. Search before building asks for an actual caller and a check. | Both paths locate [resolveSkillCommands](../../packages/contracts/src/skill-command.ts), its SkillService caller and [the collision tests](../../packages/contracts/src/__tests__/skill-command.test.ts). No new resolver needed. |
| Brief an operator on the catalog change | 0 characters. Summarize the inventory. | 449 characters. [draft-brief](../../examples/portable-author-kit/skills/draft-brief/SKILL.md) separates facts, assumptions and questions. | The measured change is 26 to zero automatic entries. Whether a particular home relies on them requires inspection. |

These are reviewer observations from reading the delivered instructions.
Neither trial establishes a better task result. Keep both optional pending
independent same-build trials with real turns and correction counts.
