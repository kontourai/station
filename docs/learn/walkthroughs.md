# See Station in use

These captures illustrate the named inspection and connection journeys at the
revisions recorded in the media manifest. Some show earlier controls; each
caption retains its evidence limits. Older images may use previous status
tags, button styling or navigation. Onboarding comparisons live in the
[October improvement round](../plans/onboarding-improvement-rounds.md).

These captures put the architecture next to the application. They use isolated
Station instances and sample data. Each caption distinguishes persisted behavior
from a controlled response or provider fixture. The capture revisions are
recorded in [the media manifest](media.json), and each capture's reviewed source
files in the [review ledger](review-ledger/captures/docs/learn/media/).

## Projects and Tasks

A Project gives work a workspace and a durable identity. Here, the Project
contains a saved Task even though no Agent Session has started. That distinction
matters: work can exist before an engine is ready to execute it.

![A Project Tasks view with one saved Task in Backlog.](media/project-with-task.png)

The historical **Plan** tab below shows the **Brief** after a single user
saved it through autosave and reopened it. The old “shared plan” hint did
not indicate whether the operator had published the Task. Check **Share**
on the Task to see its audience. In the current editor, the autosave hint
appears when editing a writable Brief.

![The Plan tab showing a saved Brief with a goal, checklist, decisions and blockers.](media/shared-task-document.png)

The screenshot shows no revision history. Current saves retain an unlinked
candidate. A [revision reference](../design/revision-bound-evidence.md#freeze-and-retention-decision)
requests an immutable receipt.

The current Task workspace opens on **Overview**. **Conversation** opens the
discussion, **Plan** opens the Brief, and **Work chats** links separately
authorized Agent conversations. **Details › Task identity and workspace**
holds technical identity and the **Local workspace** section.
See [Getting started](../user/getting-started.md) for current controls.

These dated images leave responsive behavior, collaboration between people,
Agent participation and the usability work in [#2844](https://github.com/kontourai/station/issues/2844)
unverified. The [shared-work delivery ledger](../plans/shared-work-delivery.md)
covers the broader channel, board, Agent and preview work.

Continue with [Starter Work](../guides/starter-work.md),
[shared working state](../design/shared-working-state.md), and the
[Task room acceptance boundaries](../reference/project-task-room-collaboration-acceptance.md).
The [Task room runtime](../../src-server/services/orchestration/project-task-room-runtime.ts)
owns the server composition.

## Connections

Providers are what agents run on: a subscription signed in through an engine,
or a key or local model Station keeps. Engine connections reach an agent app
that owns its own loop. Customize lists Providers and Engines separately.

The example provider's detail page shows its address, last check and **Retry
check** action. The sample API reports **Ready** while the last check says
**Not checked**. The browser fixture makes no requests to a live provider. This frame shows the
resting page. The earlier selected-row hover finding is recorded in
[#2843](https://github.com/kontourai/station/issues/2843).

![Provider details for an example local connection.](media/connections-models.png)

The silent walkthrough shows the Providers list, opens the example provider,
and switches to the Engines overview. The fixture has no connected engines
and the walkthrough ends before any check, sign-in or setup action.

![Browse Providers, inspect an example provider and open Engines.](media/connections-tour.webm)

Read [Connections](../guides/connections.md) for the readiness states and
[smoke confidence](../reference/agent-smoke-confidence.md) for what an explicitly
requested test establishes. The [connection form](../../src-ui/src/views/provider-settings/ProviderConnectionForm.tsx)
is the UI owner; the [connection service](../../src-server/services/connections/connection-service.ts)
owns runtime observations.

## Inspect an approval

An attention item can point to an exact pending request. An approval answers
on its row: **Details** shows the request, and **Allow once**, **Deny** or an
**Allow for this session** grant answers that exact version. A review request opens **Inspect request**,
pictured below; **Request identity** exposes the underlying identifiers, and
opening the panel does not approve the action.

![A request inspector with Deny and Approve once actions.](media/inspect-request.png)

The picture predates the shared dialog layout: the link under the buttons now
reads **Open chat**, and it sits in a footer beside **Close**. It also predates
the current decision labels: **Approve once** now reads **Allow once**, and a
request whose engine offers session grants adds an **Allow for this session**
menu.

This example uses a controlled provider behind real request routes and an event
store. It inspects a synthetic file-read request without deciding it or contacting
an external provider. In ordinary work, read the request before choosing a response;
a changed or unavailable request needs a fresh inspection.

Continue with [approval and receipt inspection](../guides/starter-work.md#inspect-approval-and-review-evidence)
and the [Session API](../reference/session-api.md). A request decision authorizes
an action; it is not a review of the resulting work or a passed gate.

The silent clip follows those steps: open **Inspect request**, expand
**Request identity**, then close the inspector. Neither decision button is used.

![Inspect a pending request without approving or denying it.](media/inspect-request.webm)

The clip predates the shared dialog layout too: its footer link, type and decision labels are the earlier ones.

## Explore repository knowledge

The Knowledge Library example can display the repository graph through Station's
public Knowledge API. Select a record on the left to read its canonical content
on the right. The list and detail panes scroll independently, so a deep selection
does not move the detail out of reach. At narrow widths they stack vertically.

![Repository records and the selected KnowledgeStoreProvider explanation.](media/repository-knowledge.png)

![The same record list and detail at a narrow browser width.](media/repository-knowledge-narrow.png)

These captures use an actual imported snapshot: 1,656 records and 3,278 links.
Those counts describe this capture, not a fixed application limit or the latest
repository. The record identifies the snapshot and attributes its purpose text
to the module map. No model, embedding service or vector index was used.

To create a fresh snapshot, follow the [repository graph example](../../examples/repository-knowledge-graph/README.md#export-without-changing-a-store):
export the graph, then import it into a separate Station. A first import of
this repository makes about 4,600 paced writes, so expect it to take around
20 minutes; a run stopped at its deadline resumes when you repeat the command.
The [repository graph guide](../guides/repository-knowledge-graph.md) explains
what the records and links mean, and the [Knowledge Library example](../../examples/knowledge-library/README.md)
explains the UI and its read-only permissions.

## Follow the implementation

Use the [learning branches](README.md#reading-branches) to move from a scenario to
its modules and source. The [repository knowledge graph](../guides/repository-knowledge-graph.md)
connects those explanations to referenced code, tests and decisions. A screenshot
or graph link is evidence to inspect, not proof of every platform or failure path.
