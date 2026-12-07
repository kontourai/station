# See Station in use

These captures illustrate the named inspection and connection journeys at the
revisions recorded in the media manifest. Some show earlier controls; each
caption retains its evidence limits. All were taken before the visual refresh
of status words, buttons and corners, so a status such as Backlog or To do
now appears as a sentence-case chip with a dot, not an uppercase tag, and
buttons and corners look different from what is pictured. Onboarding comparisons live in the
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

The Task's shared plan and conversation keep revisions and discussion with
that work. The historical capture below shows the earlier Brief tab;
the document was saved through the real autosave path. This historical capture
also shows revision evidence from the earlier per-save policy. Current saves
retain an unlinked candidate; a [revision reference](../design/revision-bound-evidence.md#freeze-and-retention-decision)
requests an immutable receipt. This does not demonstrate an external Agent editing alongside
them. The current editor uses the available width and gives a multi-paragraph
brief room to breathe. [#2844](https://github.com/kontourai/station/issues/2844)
also tracks heading/focus and revision-label usability; this capture does not
establish that every part of that issue is resolved.

![A saved shared Task document and its revision history.](media/shared-task-document.png)

The Project capture shows a saved Task in Backlog with Overview, Project room,
Tasks, and Files & connections in its navigation. It retains the revision and
evidence limits recorded in the media manifest; it does not verify Room
interaction or Agent execution. Use [the getting-started guide](../user/getting-started.md)
for the current controls.
The Task
document capture was replaced after actual single-user save/send/reopen checks.
The current Task workspace opens on **Overview**. **Conversation** opens the
shared discussion, **Plan** opens the document, and **Work chats** links separately
authorized Agent conversations. **Details › Task identity and workspace** holds
technical identity and the **Local workspace** section. The older captures do
not qualify the current layout or its responsive behavior. The captures above do not verify agent participation,
two-human collaboration, or every issue in #2844. The [shared-work delivery ledger](../plans/shared-work-delivery.md)
records the broader channel, board, agent and preview work still to deliver.

Continue with [Starter Work](../guides/starter-work.md),
[shared working state](../design/shared-working-state.md), and the
[Task room acceptance boundaries](../reference/project-task-room-collaboration-acceptance.md).
The [Task room runtime](../../src-server/services/orchestration/project-task-room-runtime.ts)
owns the server composition.

## Connections

Providers are what agents run on: a subscription signed in through an engine,
or a key or local model Station keeps. Engine connections reach an agent app
that owns its own loop. Customize lists Providers and Engines separately.

This screenshot uses **sample API responses**. Its Ready label shows how that
state is presented; it is not a successful test against a live model service.
The detail pane exposes the endpoint, chosen model, last check and test action.
The replacement screenshot shows the resting selection. Earlier captures
recorded reduced selected-row hover contrast; [#2843](https://github.com/kontourai/station/issues/2843)
tracks that usability work. The shared SplitPane stylesheet now preserves normal
text colors over a selected-row tint and retains that treatment on hover. This
capture alone does not measure hover contrast across every consuming view.
Its connection headings and test explanation predate the newer intent-first
wording and the disclosure before Create. The current form explains credential
prerequisites and its immediate, potentially billable check before creating a
connection; this older capture does not show that guidance. The recorded
capture revision and sample-data limits remain explicit. Both captures here
also predate the Customize page: they show the retired Connections section
tabs, where Models is now **Customize → Providers** and Engines is
**Customize → Engines**. They also predate the Providers pages: a saved provider now has its own page,
and Add provider is a catalogue that checks a key before it saves anything.

![The Models page with an example local connection selected.](media/connections-models.png)

This short, silent walkthrough opens the model's settings, switches to Engines,
and expands an engine's details. The sample engine still needs setup. It does
not run a connection test or log in to an account. These Connections captures
also predate the row status badges, the inset tab frame and the in-pane Add engine journey; use the
Connections guide for current setup actions and layout.
They also predate the optional Chat apps integration-status disclosure; they
do not demonstrate its probes or write-back history.

![Open model settings and inspect an engine that needs setup.](media/connections-tour.webm)

Read [Connections](../guides/connections.md) for the readiness states and
[smoke confidence](../reference/agent-smoke-confidence.md) for what an explicitly
requested test establishes. The [connection form](../../src-ui/src/views/provider-settings/ProviderConnectionForm.tsx)
is the UI owner; the [connection service](../../src-server/services/connections/connection-service.ts)
owns runtime observations.

## Inspect an approval

An attention item can point to an exact pending request. An approval answers
on its row: **Details** shows the request, and **Approve once** or **Deny**
answers that exact version. A review request opens **Inspect request**,
pictured below; **Request identity** exposes the underlying identifiers, and
opening the panel does not approve the action.

![A request inspector with Deny and Approve once actions.](media/inspect-request.png)

The picture predates the shared dialog layout: the link under the buttons now
reads **Open chat**, and it sits in a footer beside **Close**.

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

The clip predates the shared dialog layout too: its footer link and type are the earlier ones.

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

Follow the [repository graph guide](../guides/repository-knowledge-graph.md) to
create a fresh snapshot, or the [Knowledge Library example](../../examples/knowledge-library/README.md)
to understand the UI and its read-only permissions.

## Follow the implementation

Use the [learning branches](README.md#reading-branches) to move from a scenario to
its modules and source. The [repository knowledge graph](../guides/repository-knowledge-graph.md)
connects those explanations to referenced code, tests and decisions. A screenshot
or graph link is evidence to inspect, not proof of every platform or failure path.
