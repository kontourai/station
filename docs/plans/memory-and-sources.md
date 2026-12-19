# Memory and sources rollout

**Status** — implementation in progress. [Knowledge](../guides/knowledge.md)
describes the current behavior. The target below covers
[#1228](https://github.com/kontourai/station/issues/1228),
[#4484](https://github.com/kontourai/station/issues/4484),
[#4027](https://github.com/kontourai/station/issues/4027) and
[#6043](https://github.com/kontourai/station/issues/6043).

## User experience

Memory is what carries forward. Sources are places to look things up. Context
is what Station supplied to an agent for this turn. Keep the distinction in
the composer, Settings, agent setup, the CLI and both MCP servers.

| Conversation | Start with | Carry forward | Required check |
| --- | --- | --- | --- |
| Private chat | Confirmed preferences and relevant personal facts | Explicit saves for me | Change engines, verify the next first turn and inspect the source |
| Private Project chat | Personal presentation preferences and the Project brief | A note for me or an approved Project decision | Show recipients before sharing, then open as another member |
| Project Room | Channel messages and shared Project sources | Decisions visible to this audience | Ask the same question as two members with different access |
| Task Room | Task brief, summary, open questions and previous attempts | Update Task state and offer lessons on completion | Replace the agent, reject a stale revision and verify one promotion across retries |
| Standing Agent | Role instructions, approved sources and the last completed run | Experience by agent and Project, checkpoints by routine | Repeat a trigger after restart and verify no duplicate notification |
| Delegated work | A bounded handoff and the permitted subset of sources | Findings for the parent Task | Revoke a source while the child works, then inspect parent output |

Use the shared section header and row patterns across screens. Test touch
targets, keyboard order, focus recovery, overflow, pending, retry, empty and
partial results in both themes at 390px and 1440px, plus narrow desktop panes.

## Delivery sequence and release evidence

1. **Source scope and first answer.** The Scoped recall preview covers
   registered file records and the agent store boundary. Start with no
   embedding connection. Create a personal source, save a unique phrase, read
   it back with the correct ID, then repeat in two Projects with conflicting
   answers. Verify empty selections, inaccessible roots, a reused slug, stale
   registrations, expiry, cancelled reads and preview off. Repeat through
   real Station, Claude Code, Codex and supported ACP turns. Record citations,
   time to first correct answer and whether a second prompt was needed.
   Target a first cited answer in under a minute. A successful tool response
   alone cannot establish that the model used it.
2. **One context policy.** Bind the owner, Station, audience, Project ID,
   Task incarnation, agent instance, routine, memory mode and source
   registrations before retrieval. Retain each existing owner's authority.
   Check the same scope at lookup, capture and delivery. Default to a small
   brief, rank additional evidence by exact ID, words and optional semantic
   signals, and open details on demand. Show available, supplied and cited
   evidence separately. Validate a revoked membership during a streamed reply,
   unbound legacy records and a changed Station while a request is pending.
   No title, excerpt, count or cached response should cross audiences.
3. **Personal control and learning.** Offer Normal, Don't remember this and
   Temporary. Explicitly describe transcript retention. Test every combination
   of automatic reads, tool reads, writes and later distillation. A correction
   should propose a sourced replacement. Agents may propose experience but
   cannot widen visibility or make a rule through repetition. At milestones,
   update Task memory. At completion, show an editable lesson with its target
   audience. Verify correction, rejection, restart, supersession and erasure,
   including dependent claims, old indexes and rebuild recovery. Keep erasure
   unavailable until [#4593](https://github.com/kontourai/station/issues/4593)
   has working end-to-end evidence.
4. **Standing runs.** Keep instructions, notes and execution state distinct.
   Bind a checkpoint to the agent instance, routine and Project. Commit a
   checkpoint only after acknowledged delivery, with an idempotent delivery
   key for recovery. Check repeated wakes, simultaneous routines, permission
   changes and an interrupted delivery. Keep private home chats separate from
   the narrower context used for external replies.
5. **Bring existing sources.** [Live Markdown folders](../guides/knowledge.md#search-a-live-folder-or-obsidian-vault) cover read-only plain folders and ordinary
   Obsidian Markdown. Keep the byte-for-byte check for unchanged files.
   Extend to repositories, Notion, Confluence, Drive, GitHub, Linear, MCP and
   custom providers through explicit read, search, citation, change and write
   capabilities. Verify live permissions, pagination, incremental refresh,
   disconnect and revocation for each connector. Distinguish live sources
   from imported copies. Offer explicit publishing and per-scope replacement
   only after conflict resolution and recovery tests. A failed provider must
   report unavailability without switching destinations.
6. **Adaptive improvements.** Suggest duplicate cleanup, outdated facts and
   repeatable skills with evidence. Require approval for broader use.
   Run [memory task evaluation](../guides/knowledge.md#measuring-whether-review-is-worth-it)
   on equivalent fresh workspaces. Compare task success, repeated corrections,
   time spent reviewing, unnecessary recalls and token use. Retain negative
   cases where memory should stay silent.

## What the previews cover

The [source picker](../../src-ui/src/views/KnowledgeSearchPanel.tsx) can
search across file registrations by text or combine their text and index
rankings. Tasks and messages use the workspace search resolver with their
own permissions. An answer's recorded context links to the current controls.
A private correction targets one current personal fact. A repeated approved
routine can become a downloaded skill after review.

The [snapshot command](../guides/knowledge.md#copy-one-item-from-another-system)
imports one selected item. It does not provide continuous sync, remote
revocation or publishing. Keep those checks open per provider.
The [retrieval comparison](../guides/knowledge.md#compare-retrieval-on-synthetic-notes)
measures local source selection and support in the returned excerpts.
Qualify independently on held-out questions and fresh accounts before
drawing conclusions about answer quality or competing products.

## Evidence owners

| Evidence | What it can establish |
| --- | --- |
| [Snapshot integration](../../scripts/__tests__/knowledge-snapshot-integration.test.ts) | CLI through a local HTTP fixture, real registry, search, citation read and disconnect. External credentials and service availability require separate checks. |
| [Retrieval scorer](../../scripts/__tests__/knowledge-retrieval-bench.test.ts) | Real folder reads plus controls for forged evidence, changed question order and missing cases. |
| [Onboarding smoke](../../tests/knowledge-onboarding-smoke.spec.ts) | Browser and isolated host, personal Markdown copy, direct record lookup, source picker, citation IDs, empty result and preview toggle. The live folder journey checks an ordinary vault note, a change on disk and disconnect separately from the writable Kit connection. |
| [Mounted routes](../../src-server/runtime/routes/__tests__/runtime-routes-station-control-read-scope.test.ts) | Caller and Project checks through the local server. Native MCP search before and after publishing a Task decision, live folder reads, Project and Task room restrictions, binding a Standing Agent during a read, preview disable and disconnect. No model reasoning. |
| [Source and inspector browser](../../src-ui/src/__tests__/memory-sources.browser.test.tsx) | Production picker, search and Standing Agent note controls with fixture data, hit testing and keyboard focus in both themes. |
| [Index route](../../src-server/routes/knowledge/__tests__/knowledge-index.routes.test.ts) | Pinned and ordinary search over the same SQLite index with a deterministic embedding fixture. |
| [Project settings browser](../../src-ui/src/__tests__/project-coordination-settings.browser.test.tsx) | Production controls, routed API fixtures, draft protection and layout. |
| [Private memory decisions](../../src-server/routes/knowledge/__tests__/memory-review.routes.test.ts) | Operator proposals, approval, rejection, correction, stale replacements and what reaches the next brief. |
| [First send](../../src-server/routes/orchestration/__tests__/approval-confinement.routes.test.ts) | Recorded choice before dispatch, person-authored requests, reviewed capture, refusals and retries. |
| [First request in Chromium](../../tests/chat-multi-turn-context.spec.ts) | Save a memory through Settings, choose each restricted mode on Home and check the persisted setting and the exact first request received by a local Ollama fixture. |
| [Delegated findings](../../src-server/services/orchestration/__tests__/delegation-result-delivery.test.ts) | Recheck local Project source identity and access after restart and before passing findings up a chain of agents. |
| [Chat controls](../../src-ui/src/components/chat-dock/__tests__/ChatMemoryDialog.browser.test.tsx) | Keyboard selection, touch targets, saved setting and focus return in both themes. |
| [Brief delivery](../../src-server/routes/chat/__tests__/chat-primary-stream.memory-brief.test.ts) | Changes to access, review and chat preferences between retrieval and the Station engine invocation. |
| [Project dispatch](../../src-server/services/projects/__tests__/project-session-context-seam.test.ts) | Text delivered to adapter boundaries. |
| [Task destination](../../src-ui/src/__tests__/task-learning.browser.test.tsx) | Keyboard selection, full store names, narrow and wide layouts, and preserving the draft when a store is replaced. |
| [Task learning](../../src-server/services/projects/__tests__/task-learning-promotion.test.ts) | Candidate selection, store identity and reviewed publication. [Mounted Task routes](../../src-server/runtime/routes/__tests__/runtime-routes-task-learning.test.ts) exercise completion and indexed search. |
| [Channel binding](../../src-ui/src/__tests__/standing-agent-channels.browser.test.tsx) | Audience notice and keyboard binding controls. [Gateway tests](../../src-server/services/discord/__tests__/discord-gateway-service.test.ts) exercise admission with a simulated Discord connection. A bound home keeps its prior conversation history. |
| [Standing Agent routes](../../src-server/routes/orchestration/__tests__/standing-agents.routes.test.ts) | Home chat ownership, Project identity and permissions at delivery, edited notes, independent checkpoints, duplicate triggers and interrupted delivery across a scheduler restart. |

For each release, keep the exact revision, enabled previews, engines, accounts,
inputs, observed outputs and remaining gaps with the result. Distinguish a
missing prerequisite from a passing case. A route fixture, live provider,
physical device and hosted deployment each qualify only their own environment.
