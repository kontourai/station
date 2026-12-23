# Design: Station's AI SDK engine

> **Status: implemented on the `feat/ai-sdk-engine` branch (#6820,
> [#6882](https://github.com/kontourai/station/pull/6882)), 2026-12-22.**
> This record designed slice 4 of #6634: an engine that drives Station's
> agent loop on the AI SDK directly. It is selected by the internal
> `runtime` setting's `ai-sdk` value; the Feature Preview this record
> proposed was dropped (2026-12-21, [§0](#0-implementation-record)). §0
> records what shipped and where the code differed from this design; the
> sections after it are the 2026-12-18 proposal, corrected where it is now
> false. The [AI SDK adapter](../../src-server/runtime/frameworks/ai-sdk-adapter.ts),
> the other [framework adapters](../../src-server/runtime/frameworks/), the
> [runtime types](../../src-server/runtime/types.ts) and the
> [configuration reference](../reference/config.md) own current behavior.
>
> **Evidence snapshot:** source inspection of `origin/main` at `cfded76c8d`,
> plus:
>
> - the consolidation record at `712ba19ca5`, on the #6640 branch;
> - the durable engine registry at `7394243dbe`, on the
>   [#6647](https://github.com/kontourai/station/pull/6647) branch;
> - Conduit's `src/ai-sdk.ts`, `docs/framework-bindings.md` and
>   `docs/reference.md` at tag `v0.9.0` (`6d3d0fe`);
> - the type definitions of `ai@6.0.350` and `ai@7.1.14`, unpacked with
>   `npm pack` on 2026-12-18. Station installs `ai@6.0.346`.
>
> No tests were run and no provider was called for the proposal. Line
> numbers are from these revisions, and they will drift. §0 is from the
> implementation and its tests.

## 0. Implementation record

What shipped, on `feat/ai-sdk-engine`, and how it differs from the proposal
below.

**Decisions changed after the proposal:**

- **No Feature Preview** (2026-12-21). Feature Previews are being retired
  and capped (#6845), so `ai-sdk` is a value of the internal `runtime`
  setting (`userFacing: false`), which is the opt-in. There is no
  `ai-sdk-engine` preview, selecting framework, write refusal or lifecycle
  record. Startup selects each `runtime` value by name, once; an unknown
  value boots VoltAgent with a warning and never selects another engine.
- **Strands is unchanged** for `topP` with `temperature` (§8.3) and for
  tool-filter matching (§8.4). Slice 5 decides whether Strands stays. The
  AI SDK engine follows VoltAgent on both (temperature wins; the VoltAgent
  loader's matching).
- **A denied turn records its usage.** The loop ends a denied turn with a
  real `finish`, so `afterInvocation` counts the tokens the denied step
  spent, once. VoltAgent's `onEnd` receives no output on a denial and
  records nothing (#5390). This is a deliberate difference.

**Corrections to the proposal, found in code:**

- **The seam carries 15 event types, not 14** (§6). #6653 kept `usage` on
  the stream, because Strands writes it to SSE, and added
  `tool-approval-request` (with `allowedDecisions`) and
  `mcp-elicitation-request`. The adapter maps each AI SDK part onto that
  union (`mapAiSdkStreamPart`); the SDK's own approval part is dropped.
- **Stored responses** (§4.3). Outside a durable turn the response is
  written at each step under the turn's one message id, and the file store
  appends every write, so a tool turn is stored as one record per step.
  VoltAgent stores it the same way. Read back as is, a 12-call turn reached
  the next prompt as 84 tool calls and lost its question (#6883). The prompt
  view and native-memory history now read each message once
  (`latestMessageVersions`): a run of consecutive records with one id keeps
  its last record, and where a mid-turn steer was stored between two step
  records, the later record keeps only the parts the earlier one lacks, so
  the steer stays after the tool result it followed and before the response
  to it (the order `session-api.md` requires; moving the whole response to
  either side of the steer broke it). The history limit applies afterwards;
  stored files are not rewritten.
- **Tool output form.** VoltAgent stores a tool part's output in the
  model-message form `{ type: 'json', value }` and unwraps it before its
  model call. The AI SDK engine stores and reads the same form, so a
  conversation reads the same on either engine.
- **History window.** VoltAgent reads its default 10 stored messages,
  because Station sets no `contextLimit`. The AI SDK engine reads the same
  window.
- **Tool schemas.** Only an AI SDK schema or a real Zod schema is handed to
  the SDK as a schema. Zod 4's `z.toJSONSchema` returns a JSON schema that
  keeps a `~standard` property (the station-knowledge tools), which the SDK
  would otherwise convert as Zod and fail on. Found by the live chat turn.
- **Steering.** The post-tool inbox step stores a dispatched steer through
  the turn's staged store; its memory type is narrowed from VoltAgent's
  `Memory` to the one `addMessages` method it uses.
- **Conduit** (§5.4). Station's capabilities now declare influence per
  phase: a native decision on `before-tool` only. On the existing two rows
  this changed four decision cells from `native` to `unavailable`
  (session-start, before-model, after-tool and stop), not only the two
  §5.4 named: the deprecated `blocking: 'native'` had granted a decision on
  every phase. All three rows pass the probe. The `station-ai-sdk` row
  declares after-tool lifecycle `native` (Station's wrapper runs it per
  call) and names that, and provider-executed tools, as limitations.
- **Telemetry** (§7). The chat route did not make its `station.chat` span
  active, so nothing could nest under it; the engine now runs inside it.
  `recordInputs: false` and `recordOutputs: false` keep content off span
  attributes, but the SDK still records a failure's message on the span, so
  the engine passes a tracer that keeps only the exception's name and the
  status code.

**Test plan as built** (§9): the durable suite and the behavior matrix
(`engine-behavior-matrix.test.ts`) run on all three engines through the
registry. Strands' seven known gaps are skipped for Strands alone, by name,
under #6828. A VoltAgent-written conversation reads back on the AI SDK
engine with the same next prompt. A live turn through
`/api/agents/:slug/chat` (a tool call, an approval and a denial) ran on this
engine with `runtime: "ai-sdk"`, and on VoltAgent with `runtime` unset.

## 1. Decisions requested

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | `ToolLoopAgent`, or `streamText`/`generateText` directly? | Call `streamText` (and `generateText` outside durable turns) directly, from one Station-owned loop function ([§3](#3-the-loop-streamtext-not-toolloopagent)) |
| 2 | How are messages persisted mid-stream without VoltAgent's `Memory`? | The engine writes them itself: the authored input before the loop starts, then the response at each step, through the existing `durableAgentMemory` staging proxy. The journal alone is not enough ([§4](#4-message-persistence-and-the-durable-journal)) |
| 3 | Run Station's hooks through Conduit's `createAiSdkLoopCallbacks`, or Station's own projection? | Use Station's own projection for decisions, as the VoltAgent and Strands engines do. Use Conduit's `createAiSdkAdapter` profile for the conformance row. Adopt the loop callbacks once Conduit's deny outcome can carry Station's denial markers ([§5](#5-hooks-and-conduit)) |
| 4 | What event union does the seam carry? | 15 type strings are consumed today. The typed seam should carry 14 of them: 12 engine events and 2 that Station injects. `usage` moves to the result promises ([§6](#6-the-stream-event-union)). *As built: all 15, with `usage` kept on the stream ([§0](#0-implementation-record)).* |
| 5 | Trace store and `/observability/*`? | No Station trace store in slice 4. Emit AI SDK OpenTelemetry spans into Station's existing OTel pipeline, gated by managed policy. Retire `/observability/*` with slice 1 ([§7](#7-observability)) |
| 6 | Settings | Add `ai-sdk` to `runtime`, accepted and selected only while the `ai-sdk-engine` preview is on. Give step limits, sampling and tool filters one definition each, for every engine ([§8](#8-settings)). *As built: no preview; `ai-sdk` is a value of the internal `runtime` setting, and Strands keeps its own sampling and filter rules ([§0](#0-implementation-record)).* |

The test plan is [§9](#9-test-plan), and the PR-sized breakdown is
[§10](#10-slice-4-breakdown).

## 2. What the engine must do

The engine implements `IAgentFramework`
([runtime types](../../src-server/runtime/types.ts), line 520) in a new
`ai-sdk-adapter.ts` under `src-server/runtime/frameworks/`. It must reproduce, behind
the seam, what the two current engines do:

| Need | VoltAgent today | Strands today |
| --- | --- | --- |
| Step limit | `maxSteps: resolveMaxSteps(...)` ([voltagent-adapter.ts](../../src-server/runtime/frameworks/voltagent-adapter.ts), line 1514) | Ignored: `resolveStationRunMaxSteps` returns `undefined` for Strands ([constants.ts](../../src-server/constants.ts), line 43) |
| Tool denial | `onToolStart` throws `ToolDeniedError` (line 1141). VoltAgent aborts the turn, and Station synthesizes the missing `tool-result` and a `finish` with `tool-denied` (`appendObservedToolDenials`, line 389) | The denial becomes a tool error result and the loop continues ([strands-tool-loader.ts](../../src-server/runtime/frameworks/strands-tool-loader.ts)) |
| Approval | Inside `beforeToolCall`, which waits on the approval registry. The stream orchestrator injects `tool-approval-request` chunks ([stream-orchestrator.ts](../../src-server/runtime/conversation/stream-orchestrator.ts), lines 243–254) | Same hook, through `BeforeToolCallEvent` ([strands-agent-hooks.ts](../../src-server/runtime/frameworks/strands-agent-hooks.ts)) |
| Prepare-messages composition (#3112) | Composes only the tail that VoltAgent appended, matched exactly (`composeInputAtModelSeam`, line 454), and chains the hook that it replaces (`chainAfterComposition`, line 521) | Known gap: the composed input is stored as the user turn ([strands-adapter.ts](../../src-server/runtime/frameworks/strands-adapter.ts), line 353) |
| Per-call step preparation | `createInboxStepPreparation` for mid-turn steering, plus a prompt-token inspection wrapper, both built per call (voltagent-adapter.ts, lines 640–676) | None |
| Usage and cost | `onStepFinish` calls `afterModelGeneration` (line 1103). `onEnd` reads `totalUsage ?? usage` for `afterInvocation` (line 1341) | Sums `modelMetadataEvent` usage (strands-adapter.ts, lines 440–490) |
| Structured output | `generateObject(prompt, schema)` with no tools. Callers that need tools run a tool pass, then a separate format pass with `tools: []` ([invoke-global.ts](../../src-server/routes/agents/invoke-global.ts), lines 196–219) | `structuredOutputSchema` on Strands (strands-adapter.ts, line 526) |
| Abort | `abortSignal` passed through (line 789). Durable turns pass the lease signal ([durable-agent-invocation.ts](../../src-server/runtime/agents/durable-agent-invocation.ts)) | `cancelSignal` (strands-adapter.ts, line 228) |
| Durable turns | `stationVoltModel` journals the model (line 1417). `native-entry:voltagent` records history (line 1395) | `durableStrandsModel` ([framework-model-factory.ts](../../src-server/runtime/frameworks/framework-model-factory.ts), lines 379, 394 and 492) plus `native-entry:strands` (strands-adapter.ts, line 399) |

## 3. The loop: `streamText`, not `ToolLoopAgent`

### 3.1 Recommendation

Call `streamText` directly. Use `generateText` only for `generateText` and
`generateObject` calls outside a durable turn. All three go through one
Station-owned function, for example `runStationLoop(settings, call)`, which
builds the AI SDK options from the agent's fixed settings and the call's own
state. `ToolLoopAgent` adds nothing that this function would not also need
to do, and it cannot accept the per-call state Station already depends on.

### 3.2 Evidence

In `ai@6.0.350` `dist/index.d.ts`:

- **`prepareStep` is constructor-only on `ToolLoopAgent`.**
  `ToolLoopAgentSettings` takes `prepareStep` (line 3432). The per-call
  `AgentCallParameters` (lines 3496–3544) accept only `prompt` or `messages`,
  `options`, `abortSignal`, `timeout` and `onStepFinish`. `stream()` adds only
  `experimental_transform` (line 3545). `prepareCall` (line 3490) can override
  `model`, `tools`, `stopWhen`, `activeTools`, `experimental_context` and
  sampling settings, but not `prepareStep`. `streamText` takes `prepareStep`
  per call (line 2822).
- **Station's step preparation is per call.** `createInboxStepPreparation`
  ([inbox-model-step.ts](../../src-server/runtime/conversation/inbox-model-step.ts),
  line 74) captures the turn's authorized correlation and keeps per-stream
  steer state in a closure. The VoltAgent adapter builds it, and the
  prompt-token inspection wrapper, fresh on every `streamText` call
  (voltagent-adapter.ts, lines 640–676). Conduit's binding also says its
  callbacks must be created fresh for each run
  ([`src/ai-sdk.ts`](https://github.com/kontourai/conduit/blob/v0.9.0/src/ai-sdk.ts),
  the `createAiSdkLoopCallbacks` comment). With `ToolLoopAgent`, every call
  would construct a new agent, so the class would only add a layer.
- **Per-call callbacks.** `streamText` takes `onAbort` (line 2864), `onError`
  (2856), `onChunk` (2850), `experimental_onToolCallStart` (2882) and
  `experimental_onToolCallFinish` (2886). `ToolLoopAgent` takes
  `onStepFinish` and `onFinish` in its settings, and only `onStepFinish` per
  call.
- **Structured output per call.** `ToolLoopAgent` takes `output` only in its
  settings (line 3428). Station's `generateObject` passes its schema per call.
  `streamText` and `generateText` take `output` per call (lines 2804, 1404).
- **Defaults differ.** `ToolLoopAgent` stops at `stepCountIs(20)` by default
  (line 3413), and `streamText` at `stepCountIs(1)` (line 2779). Station sets
  its own limit either way ([§8.2](#82-step-limits)).

`ai@7.1.14` widens the per-call `ToolLoopAgent` parameters (`onStart`,
`onStepStart`, `onToolExecutionStart`, `onStepEnd` and `onEnd`; see
`AgentCallParameters` in `dist/index-DkhrJIJo.d.ts`, line 6042), but still has
no per-call `prepareStep`. Re-evaluate at the AI SDK 7 upgrade (slice 6), not
before.

### 3.3 How each need maps onto `streamText`

- **Step limit.** `stopWhen: stepCountIs(resolveMaxSteps(...))`, from the one
  resolver in [§8.2](#82-step-limits).
- **Tool denial.** Station wraps every `ITool` in its own AI SDK `tool()`,
  whose `execute` runs the shared `beforeToolCall` gate through
  `conformAgentHooks`. A denial throws a Station error whose message is the
  composed reason, or `GENERIC_TOOL_FAILURE_MESSAGE` when the reason is not
  marked `stationComposedReason` (runtime types, lines 47–67). The SDK reports
  it as `tool-error`. The adapter's stream mapper turns that into the seam's
  `tool-result` with `error` and `policyDenied`, as VoltAgent's does today.
  The adapter owns both the error and the map, so the denial markers never
  need to cross the SDK as error properties. This removes the reason
  `normalizeVoltAgentToolErrors` exists (line 191).
- **A denial ends the turn** (decided 2026-12-18). The engines disagree
  today: VoltAgent ends the turn, and Strands lets the model continue. For
  parity with the default engine, add a stop condition that is true after any
  step with a denial, and report `finish` with `TOOL_DENIED_FINISH_REASON`. The
  stop condition ends the loop cleanly after the step, where VoltAgent aborts
  its own controller. Letting the model recover instead would be a separate
  product change across every engine.
- **Approval.** Keep Station's in-band approval inside `beforeToolCall`. Do not
  use tool `needsApproval` (`@ai-sdk/provider-utils` `Tool.needsApproval`).
  It stops the loop and emits a `tool-approval-request` part (line 737), so
  the turn must be called again with the answer in its messages, and in
  `ai@6` it carries no reason. Conduit's binding declines it for the same
  reasons (`docs/reference.md`, lines 288–290). The durable journal already
  records and decides approvals itself
  ([turn-approvals.ts](../../packages/agent-runtime/src/turn-approvals.ts)),
  and its approval-timeout cases run through the tool gate.
- **Prepare-messages composition (#3112).** The engine assembles the model's
  messages itself, as `[...history, composed(authored)]`, where history comes
  from the prompt-only memory view and `composeModelInput` applies only to the
  model-facing copy. There is no framework-appended tail to match, so
  `composeInputAtModelSeam` and `chainAfterComposition` have no counterpart,
  and the Strands known gap does not exist on this engine. Tool-work folding
  (`foldFinishedToolWork`) applies to the history before it is passed in.
- **Step preparation.** One `prepareStep` chain per call: inbox steering, then
  prompt-token inspection, then (later) any Conduit `prepareStep`. Each step
  returns the merged result. Station owns the composition order, which the
  VoltAgent adapter today expresses by wrapping `prepareStep` and
  `onPrepareMessages` on the agent instance (lines 581–724).
- **Usage and cost.** `onStepFinish` gives each step's `usage`, which goes to
  `afterModelGeneration`. `ModelGenerationObservation.source` (runtime types,
  line 381) gains `'ai-sdk-step'`. The `finish` part's `totalUsage` (line
  2616) feeds `afterInvocation` and the `IStreamResult.usage` promise. Reuse
  the VoltAgent adapter's cache-token mapping rather than copying it.
- **Structured output.** Keep the seam's `generateObject(prompt, { structuredOutputSchema })`
  contract, implemented with `output: Output.object(...)`. One-pass structured
  output with tools is possible on `streamText` (line 2804), but changing
  `invoke-global.ts` from two passes is a seam change for later, not part of
  this engine.
- **Abort.** Pass `abortSignal`. Durable turns pass the lease signal, which
  `bindDurableAgent` already supplies as both `abortSignal` and `signal`. Map
  the SDK's `abort` part ([§6](#6-the-stream-event-union)), settle the result
  promises in `onAbort` and `onError`, and call `endInvocation` from a
  `finally` path, as the hook contract requires (runtime types, line 356).
- **Durable turns stream.** `durableLanguageModel` refuses `doGenerate`
  inside a turn (`DURABLE_AGENT_GENERATE_UNSUPPORTED`,
  [turn-model.ts](../../packages/agent-runtime/src/turn-model.ts), line 45),
  so inside a durable turn every model call goes through `streamText`, as on
  the other engines.

## 4. Message persistence and the durable journal

### 4.1 What happens today

- **Without a durable turn,** VoltAgent's `Memory` writes as the stream runs.
  The `patches/voltagent-core-2.11.0.patch` hunk in `MemoryManager` (patch
  lines 30–36) awaits `ensureConversationExists` and `saveCurrentInput` before
  the model call, instead of running them as background operations, so that
  a fast reply cannot be written before its input.
  [voltagent-memory-order.test.ts](../../src-server/runtime/frameworks/__tests__/voltagent-memory-order.test.ts)
  (line 9) proves it.
- **Within a durable turn,** `persistDurableAuthoredMessage` writes the
  authored input before the agent is invoked
  ([durable-agent-owner.ts](../../src-server/runtime/agents/durable-agent-owner.ts),
  lines 328 and 592). Every other framework write goes through the
  `durableAgentMemory` proxy
  ([durable-agent-memory.ts](../../src-server/runtime/agents/durable-agent-memory.ts),
  line 90). The proxy stages writes under journaled identities
  (`memory-id:<ordinal>`, line 129), and `flushDurableAgentMemory` applies
  them in order once `native-terminal-summary` is recorded (owner, lines
  624–629).

### 4.2 Why not the journal alone

The journal is only active inside a durable turn. Outside one,
`currentAgentTurn()` is undefined and the proxy writes straight through
(durable-agent-memory.ts, lines 94–95), and `durable-station-agent` is a
Feature Preview ([station-runtime.ts](../../src-server/runtime/bootstrap/station-runtime.ts),
lines 5266–5271). An engine that relied on the journal would lose
conversation history whenever that preview is off. The journal also records
model tapes and entries, not the stored `UIMessage` form the UI and
`getMessages` read.

### 4.3 Recommendation: the engine writes, through the proxy

1. **Before the loop,** await the conversation check and
   `addMessage(authored input)` on the proxied store, and only then call
   `streamText`. The input is written before the response by construction,
   with no patch. Inside a durable turn the proxy recognizes the authored
   text and reuses the journaled id (lines 112–133), as it does for
   VoltAgent's write today.
2. **At each `finish-step`,** upsert the assistant response under a stable
   message id. Build the `UIMessage` from the AI SDK's own accumulation
   (`result.toUIMessageStream()` read with `readUIMessageStream`) rather than a
   hand-written converter, so the stored parts match what the SDK, and
   VoltAgent today, produce. Slice 4b must confirm that VoltAgent writes the
   same `UIMessage` shape, with a test that opens a VoltAgent-written
   conversation on the new engine.
3. **Inside a durable turn,** the same writes are staged and flushed after the
   terminal summary, with no engine-specific code.

### 4.4 Registering the engine with the journal

"Registering" covers six bindings. All of them already exist as Station
helpers, so `packages/agent-runtime` needs no new module. Its model-only
`/ai-sdk` binding (`bindDurableAiSdkModel`) is a separate, older layer.

| Binding | What the AI SDK engine does |
| --- | --- |
| Model | Wrap with `durableStationLanguageModel` ([framework-model-factory.ts](../../src-server/runtime/frameworks/framework-model-factory.ts), line 46), as `stationVoltModel` does. Provider-executed tools are refused in a turn (turn-model.ts, line 78) |
| Native entry | Before the first model call, `lease.entry('native-entry:ai-sdk', messages)` with the assembled history and the composed input, then call `noteDurableModelInput`, as Strands does (strands-adapter.ts, lines 399–414). On recovery, the recorded value replaces the freshly assembled one |
| Invocation | `bindDurableAgent` on the agent's `streamText` (durable-agent-invocation.ts, line 19), with a `durableAgentDefinition` that includes `framework: 'ai-sdk'`, so that a turn journaled by another engine is not replayed on this one |
| Tools | Every tool is a Station wrapper, so `durableAgentHooks` and the durable tool gate ([durable-agent-tools.ts](../../src-server/runtime/agents/durable-agent-tools.ts), lines 35–60) decorate them all. As with Strands, no native tool can escape decoration |
| Memory | `durableAgentMemory(createPromptOnlyMemoryView(...))`, as VoltAgent's `Memory` storage is today (voltagent-adapter.ts, line 1453) |
| Stream | One `finish` at the end. The owner buffers everything after the first `finish` and refuses more than 128 chunks (owner, lines 612–616). `streamText` emits `finish` once per call and `finish-step` per step. Strands emits a `finish` per model message ([strands-stream-events.ts](../../src-server/runtime/frameworks/strands-stream-events.ts), line 63), which looks like a hazard for durable Strands turns but has not been reproduced |

## 5. Hooks and Conduit

### 5.1 Station hook points

`IAgentHooks` (runtime types, lines 323–372) has `afterModelGeneration`,
`beforeToolCall`, `afterToolCall`, `endInvocation` and `afterInvocation`. It
has no before-model, session-start or prepare-messages hook: VoltAgent's
composition runs outside it. `conformAgentHooks`
([conduit-framework-adapter.ts](../../src-server/runtime/frameworks/conduit-framework-adapter.ts),
lines 92–152) projects those hooks through Conduit.
`stationFrameworkCapabilities` (lines 28–39) declares session-start and before-model unavailable,
before-tool and after-tool native, stop approximated, and context injection
unavailable; it omits per-phase `influence` and sets deprecated
`blocking: 'native'`, which Conduit expands to `decision: 'native'` on every
phase.

### 5.2 Option one: Conduit's loop callbacks

`createAiSdkLoopCallbacks({ adapter, sessionId, system, evaluate })` returns
`prepareStep`, `wrapTools`, `onStepFinish` and `onFinish` (Conduit
`src/ai-sdk.ts`, lines 55–78). Before-model and context injection become
native through `prepareStep`. A deny throws `AiSdkToolDeniedError` before
`execute` runs (lines 80–95). Adopting it now would:

- **lose the denial markers.** The error carries only `toolName`,
  `toolCallId` and `reason`. Station's stream needs `policyDenied`, and its
  redaction rule needs `stationComposedReason`. The binding shows `reason` to
  the model verbatim, so Station would have to pre-redact it in `evaluate`
  and keep a side table, keyed by `toolCallId`, to restore the markers;
- **downgrade after-tool.** The binding evaluates after-tool once per step,
  per tool part, and skips denied calls (lines 199–206). Station's
  `afterToolCall` runs per tool, as it finishes, and carries MCP
  `trustedContent`. Conduit rates the AI SDK after-tool phase approximated
  (`docs/reference.md`, lines 126–136), where Station declares it native;
- **move context into `system`.** The binding rebuilds the step's `system`
  from the base prompt and each phase's context. Station composes turn
  context into the user tail (#3112), and changes to `system` between steps
  would also defeat prompt caching keyed on the prefix;
- **project phases nothing reads.** Station has no before-model or
  session-start policy for `evaluate` to call;
- **wait for a Station bump.** Conduit 0.9.0 is on npm (published
  2026-12-17T23:25Z as `latest`, with provenance), but Station pins `0.8.0`
  ([package.json](../../package.json), line 377), which has no `./ai-sdk`
  export. Step 4a took the bump: Station now pins `0.9.0`.

### 5.3 Option two: Station's own projection (recommended)

Station's tool wrapper calls the `conformAgentHooks` view of `IAgentHooks`,
and its `prepareStep` chain and `onStepFinish` call the rest, as the two
current engines do. Conduit's `createAiSdkAdapter` becomes the framework
bridge inside `createStationFrameworkConduitAdapter`, beside
`createStrandsAdapter` and `createVoltAgentAdapter`, wrapped in Station's
narrower capability set through `createInProcessHostAdapter`. That dogfoods the
Conduit profile and puts the AI SDK in the conformance matrix without routing
Station's decisions through it.

Adopt the loop callbacks when Conduit's binding can:

- carry host data on a deny outcome through to the error (the markers);
- evaluate after-tool per tool call, through `experimental_onToolCallFinish`
  in `ai@6` or `onToolExecutionEnd` in `ai@7`;
- compose with a host `prepareStep` and inject context into messages, not
  only `system`.

These are requests for Conduit, to file there.

### 5.4 What becomes native, and the matrix

On this engine, Station's own `prepareStep` runs before every model call, so a
before-model event, and context injection through `messages`, are available
without a framework hook. Slice 4 should still declare the same
`stationFrameworkCapabilities` for all three, so the rows compare like with like. Upgrading before-model
belongs with a new `IAgentHooks.beforeModel` that has a real consumer.

The [host conformance matrix](../conformance/station-runtime-conformance.md)
gains a third row:

- `StationFrameworkKind` (conduit-framework-adapter.ts, line 16) adds
  `'ai-sdk'`, built with `createAiSdkAdapter`;
- `scripts/generate-runtime-conformance.mjs` adds a third evidence input,
  with the installed `ai` version as the host version;
- [conduit-framework-adapter.test.ts](../../src-server/runtime/frameworks/__tests__/conduit-framework-adapter.test.ts)
  runs over three engines;
- the row's limitations add that provider-executed tools cannot be blocked
  (Conduit `docs/reference.md`, lines 132–133), which the journal also
  refuses.

Inspecting Conduit `v0.9.0` (`src/index.ts`, lines 387–406, 582–589 and
784–803) shows two distinct probe behaviors. First, `lifecycle-after-tool`
checks only `unavailable` versus non-`unavailable`, so Station's `native`
after-tool lifecycle claim passes over `aiSdkCapabilities`'s `approximated`.
Second, `decision-after-tool`, `decision-context-after-tool`, `decision-stop`
and `decision-context-stop` fail as currently written:
`stationFrameworkCapabilities` omits per-phase `influence` and relies on legacy
`blocking: 'native'` (expanding `decision` to `native` on `after-tool` and
`stop`), whereas `aiSdkCapabilities` declares `decision: 'unavailable'` on both
phases and downgrades `deny` to `observe`. Step 4e must give
`stationFrameworkCapabilities` explicit per-phase `influence` with
`decision: 'native'` only on `before-tool` (matching `IAgentHooks`, where
`afterToolCall` and `afterInvocation` only observe), which also updates the
`after-tool` and `stop` decision cells on the Strands and VoltAgent rows
([open question 3](#11-open-questions)).

## 6. The stream event union

The seam's only `fullStream` consumer is the chat route
([chat-primary-stream.ts](../../src-server/routes/chat/chat-primary-stream.ts),
lines 711 and 867), plus the durable owner (line 609) and recovery
([durable-agent-recovery.ts](../../src-server/runtime/agents/durable-agent-recovery.ts),
line 207). Chunks pass through `InjectableStream`, then
`stripOutputDeclarationHandles`
([native-output-declaration.ts](../../src-server/runtime/native-output-declaration.ts),
line 622), then the handlers in order: Reasoning, ToolCall, Metadata and
Completion (stream-orchestrator.ts, lines 316–325, handlers in
[`runtime/streaming/handlers/`](../../src-server/runtime/streaming/handlers/)).
SSE then writes each chunk as `data: <json>` (stream-orchestrator.ts, line
393), and the Station agent relay maps it to orchestration events
([station-agent-adapter.ts](../../src-server/providers/adapters/station-agent-adapter.ts),
lines 693–870).

**15 distinct type strings are consumed:**

| Type | Fields read | Producers | Consumers |
| --- | --- | --- | --- |
| `text-start` | `id` | VoltAgent; Strands (synthetic) | ReasoningHandler |
| `text-delta` | `text`, `id` | VoltAgent; Strands (no `id`) | ReasoningHandler, CompletionHandler, MetadataHandler, relay |
| `text-end` | `id` | VoltAgent; Strands (synthetic) | ReasoningHandler |
| `reasoning-start` | none | VoltAgent; ReasoningHandler | MetadataHandler (counter) |
| `reasoning-delta` | `text`, `id` | VoltAgent; Strands (no `id`) | ReasoningHandler, CompletionHandler, relay |
| `reasoning-end` | `text` (set by no producer) | VoltAgent; ReasoningHandler | MetadataHandler |
| `tool-call` | `toolCallId`, `toolName`, `input` | VoltAgent (purpose stripped from `input`); Strands (`input` always `{}`) | ToolCallHandler, MetadataHandler, relay |
| `tool-result` | `toolCallId`, `toolName`, `output`, `error`, `policyDenied`, `status` (set by neither engine) | VoltAgent (rewritten, plus synthesized denials); Strands (no `toolName`) | MetadataHandler, relay, `appendObservedToolDenials` |
| `start-step` | type only | VoltAgent; Strands (synthetic) | MetadataHandler (step count), SSE (payload stripped) |
| `finish-step` | type only | VoltAgent; Strands (synthetic) | SSE (payload stripped) |
| `finish` | `finishReason` | VoltAgent (and synthesized `tool-denied`); Strands (once per model message, Strands stop reasons) | CompletionHandler, durable owner, relay |
| `error` | `error` | VoltAgent only; Strands throws | `streamErrorPartCause`, durable owner, recovery |
| `tool-approval-request` | `approvalId`, `toolName`, `tool`, `server`, `toolArgs`, `toolDescription`, `guardianReason`, `purpose` | Station (stream-orchestrator.ts, lines 243–254) | relay |
| `mcp-elicitation-request` | `approvalId`, `inputRequest` | Station (stream-orchestrator.ts, lines 90–94) | relay |
| `usage` | `promptTokens`, `completionTokens` | Strands only | Strands adapter itself; nothing downstream |

**Produced but not consumed by type:** `start`, the `tool-input-*` parts,
`tool-error` (the relay ignores it, so such a call never gets
`tool.completed`), `tool-output-denied`, `source`, `file`, `abort`, `raw`,
VoltAgent's `input-guardrail-blocked`, and Strands' `tool-call-delta`, an AI
SDK 4 name. All still reach SSE clients. The durable frame allowlist
([durable-agent-lifecycle.ts](../../src-server/runtime/agents/durable-agent-lifecycle.ts),
lines 97–117) also lists `tool-input-available` and `tool-output-available`,
which nothing produces.

**Recommendation for #6653:**

- Type the 12 engine events (`start-step`, `finish-step`, the three `text-*`,
  the three `reasoning-*`, `tool-call`, `tool-result`, `finish` and `error`)
  and the 2 Station-injected requests as a discriminated union of 14 variants.
  Carry a Station `finishReason` vocabulary (the relay recognizes `stop`,
  `tool-calls`, `max-tokens`, `length` and `cancelled`/`canceled`/`aborted` at
  station-agent-adapter.ts, lines 435–448, mapping anything else to `other`,
  while `CompletionHandler` records `TOOL_DENIED_FINISH_REASON`, `'tool-denied'`,
  from runtime types, line 80) instead of each engine's own words.
- Move `usage` off the stream into the `IStreamResult.usage` promise, which is
  what the route reads.
- Have each adapter map its native events into the union and drop the rest.
  On this engine, `tool-error` becomes `tool-result` with `error`, and `abort`
  becomes `finish` with `cancelled`. Before dropping the pass-through types
  from SSE, check `src-ui` and the SDK for readers; this survey covered
  `src-server` and `packages/sdk` only.
- Rename Station's injected `tool-approval-request`, or type it as a distinct
  variant. The string collides with the AI SDK 6 part of the same name (line
  737), which has a different shape.

`ai@7` has 28 `TextStreamPart` variants, where `ai@6` has 23 (line 2539). The
new ones are `custom`, `reasoning-file`, `tool-approval-response`,
`steering-message` and `ping` (`dist/index-DkhrJIJo.d.ts`, line 3542). A
Station-owned union absorbs them in the adapter.

## 7. Observability

- **Today.** Under managed policy that forbids telemetry,
  `installManagedVoltAgentObservability` registers a local-only
  `VoltAgentObservability` with VoltOps sync off
  ([voltagent-observability.ts](../../src-server/runtime/bootstrap/voltagent-observability.ts),
  lines 27–43). With no storage passed, VoltAgent keeps spans in memory, up to
  10,000, cleaned every 60 seconds. Only VoltAgent's own `/observability`
  routes read them
  ([runtime-initialize.ts](../../src-server/runtime/bootstrap/runtime-initialize.ts),
  line 1359). No Station server code, UI or SDK calls those routes. The CLI
  proxy forwards the prefix and notes that no `src-ui` caller uses it
  ([ui-proxy-prefixes.ts](../../packages/cli/src/commands/ui-proxy-prefixes.ts)),
  and [pairing-route-scopes.ts](../../src-server/security/pairing-route-scopes.ts)
  (lines 529–530) classifies `/observability` and `/setup-observability`.
- **Station already has OpenTelemetry.** [telemetry.ts](../../src-server/telemetry.ts)
  starts a `NodeSDK` (lines 170–190) when an operator configures an OTLP
  destination. Chat turns get a `station.chat` span
  (chat-primary-stream.ts, line 368), and token counters live in
  [metrics.ts](../../src-server/telemetry/metrics.ts). Nothing passes
  `experimental_telemetry` today.

**Recommendation.** The AI SDK engine passes
`experimental_telemetry: { isEnabled, recordInputs: false, recordOutputs: false }`,
with `isEnabled` from `telemetryAllowedByManagedPolicy()`. The AI SDK records
spans through the global OpenTelemetry API, so they should reach Station's
existing pipeline, nested under the turn's span (slice 4f verifies this).
There is no vendor exporter to suppress. Prompt and response content stays out of spans unless a
later decision allows it. Usage and cost stay on Station's own path
(`afterInvocation`, `calculateUsageCost`), not on spans.

Do not build a Station-owned trace store in slice 4. Nothing reads the
current one, and a local trace viewer would be a new product feature that
needs its own design. Retire `/observability/*`, its CLI proxy prefix and its
pairing-scope rows in slice 1, when `@voltagent/server-hono` goes. (Done in
#6654: the routes, the proxy prefix and the rows are gone. The local-only
VoltAgent observability above stays until VoltAgent is retired, so no span
leaves the machine under the limit.) `ai@7`
renames the option to `telemetry` and keeps `experimental_telemetry` as an
alias (`dist/index-DkhrJIJo.d.ts`, lines 4381 and 4387).

## 8. Settings

### 8.1 `runtime` and the Feature Preview

> **Superseded (2026-12-21).** No preview was built: `ai-sdk` is a value of
> the internal `runtime` setting, selected at startup
> ([§0](#0-implementation-record)). The rest of this subsection is the
> proposal. Its list of call sites that special-case `'strands'` was
> implemented: each now asks `stationRuntimeAppliesStepLimit` or names every
> runtime explicitly.

`runtime` is `'voltagent' | 'strands'` in
[config.ts](../../packages/contracts/src/config.ts) (line 52), in the
[settings registry](../../packages/contracts/src/settings-registry.ts) (lines
868–884, `userFacing: false`, default `voltagent`) and in
[app.schema.json](../../schemas/app.schema.json) (lines 128–133). Startup
selects with a two-way ternary in which anything other than `'strands'`
becomes VoltAgent (runtime-initialize.ts, lines 507–513). Several call sites
special-case `'strands'`: `resolveStationRunMaxSteps`, the completion event's
`maxSteps` ([chat-lifecycle.ts](../../src-server/routes/chat/chat-lifecycle.ts),
line 333), [invoke.ts](../../src-server/routes/agents/invoke.ts) (line 193),
tool folding ([context-efficiency-runtime.ts](../../src-server/runtime/context-efficiency-runtime.ts),
line 1036), the durable definition digest, `/capabilities` and `/runtime`
([system-status-routes.ts](../../src-server/routes/system/system-status-routes.ts),
lines 1479 and 1541), and the agent editor's disabled `maxSteps` field
([AgentEditorModelSection.tsx](../../src-ui/src/views/agent-editor/AgentEditorModelSection.tsx),
lines 297–319). Each needs an explicit `ai-sdk` answer. Falling into the
VoltAgent branch by default would be wrong.

The [Feature Preview guide](../guides/feature-previews.md) requires a select
at every consuming branch and never a cached boot value (lines 89–93), but
`runtime` is read once at startup. Recommended shape:

- Add `'ai-sdk'` to the three enums. The durable registry completeness test
  (#6647, `durable-agent-conformance.test.ts`, line 284) then fails until the
  engine has a registry entry, which is the intended order.
- Bind `ai-sdk-engine` in runtime composition, skipped on hosted runtimes for
  now, like `copilot-sdk-engine` (station-runtime.ts, lines 2413–2425). Add
  its lifecycle record under `config/feature-previews/` and its row in
  [settings](../user/settings.md).
- Select the engine when an agent is built, not at boot: a small selecting
  `IAgentFramework` checks the preview in `createAgent`, `createTempAgent` and
  `createModel`, and uses the AI SDK engine only when `runtime` is `ai-sdk`
  and the preview is on. Turning the preview off triggers the existing agent
  reload. Running agents keep their engine until they are rebuilt.
- Refuse writes of `runtime: "ai-sdk"` while the preview is off, as
  `engine-launch-settings` refuses its values
  ([engine-launch-write.ts](../../src-server/routes/connections/engine-launch-write.ts),
  lines 20–60). A saved `ai-sdk` value with the preview off boots VoltAgent
  and reports why.

### 8.2 Step limits

One resolver for every engine. `resolveMaxSteps` (constants.ts, lines 28–33:
the agent's `maxSteps`, then `defaultMaxTurns`, then `DEFAULT_MAX_STEPS`,
200) already exists. `resolveStationRunMaxSteps` (lines 36–50) should stop
special-casing an engine. The AI SDK engine applies the result as
`stopWhen: stepCountIs(n)`. The completion event, `invoke.ts` and the agent
editor read the resolver instead of comparing the `runtime` string. Strands
continues to ignore the limit until it either applies it or is retired;
document that as a limit of Strands, not of the setting.

### 8.3 `topP` with `temperature`

> **Dropped for Strands (2026-12-21).** Strands keeps passing both; slice 5
> decides whether Strands stays. The AI SDK engine applies VoltAgent's rule.

VoltAgent drops `topP` with a warning when `temperature` is also set, and
binds `topP` per call because its constructor discards it (voltagent-adapter.ts,
lines 536–560 and 1534–1547). Strands passes both through
(framework-model-factory.ts, lines 376–377, 400–401 and 498–499). Define the
rule once, as a Station function over `guardrails` applied before any engine
receives settings. Keep VoltAgent's documented rule, temperature wins. This
is the default engine's behavior, and the adapter comment notes that
`@ai-sdk/anthropic` already applies it. For Strands this is a behavior change,
so update the [configuration reference](../reference/config.md) (lines
884–897).

### 8.4 Tool-filter matching

> **Dropped for Strands (2026-12-21).** Strands keeps its own matcher; the
> AI SDK engine loads tools through the VoltAgent loader and its matching.

There are two matchers. VoltAgent's `matchesToolPattern`
([mcp-tool-names.ts](../../src-server/runtime/tools/mcp-tool-names.ts), lines
127–161) matches exact runtime or original names, plus `_*` and `/*`
suffixes. Strands' `applyStrandsAvailableToolFilter` (strands-tool-loader.ts,
lines 168–192) matches any trailing-`*` prefix. Use one matcher in
`runtime/tools/` for every engine. Recommended: VoltAgent's narrower rule,
because it is the default engine's behavior and a narrower filter fails
closed. Warn at config validation when a pattern would have matched under the
Strands rule and no longer does ([open question 4](#11-open-questions)).

## 9. Test plan

### 9.1 Durable registry entry

Add a third `durableEngines` entry in the durable engine registry,
`durable-engine-registry.ts` under `src-server/__test-utils__/` (from #6647):

```ts
{
  id: 'ai-sdk',
  // The adapter journals a raw AI SDK model itself, as VoltAgent's does.
  bind: (model) => ({
    createAgent: (options) =>
      new AiSdkFramework().createTempAgent({ ...options, model }),
  }),
  // Every ITool is wrapped in a Station tool, so no undecoratable tool exists.
},
```

The existing cases then run on three engines: interrupted safe and unsafe
tool bodies, completed-tape replay, a crash before tool intent, a mid-stream
crash, and approval timeouts across a restart. The registry entry can land
before the `runtime` enum value. The completeness test requires only that
enum values have entries.

### 9.2 Engine behavior matrix

Move the framework-neutral cases from the per-engine suites under
`runtime/frameworks/__tests__` into a seam-level matrix over the same kind of
registry, asserting only on stream events, persisted messages, journal
records and hook calls:

| Behavior | Today's case |
| --- | --- |
| Input persisted before a fast reply | `voltagent-memory-order.test.ts`, line 9 |
| Stored turn is authored; the model reads composed context; prepare hooks still run | `voltagent-model-input.test.ts`, lines 138–300 |
| Step limit | `voltagent-step-cap.test.ts` |
| `topP` and `temperature` | `voltagent-guardrails-top-p.test.ts`, lines 80–123 |
| Usage counted per step, on failure, on Stop and after abort | `voltagent-turn-stats.test.ts`, lines 148–211 |
| `station-agent` run gate refuses before the model | `station-agent-run-gate.test.ts` |
| Structured output forwards limits and cancellation | `structured-output-adapters.test.ts`, line 27 |
| Temp agents gate tools and isolate per-invocation context | `strands-temp-agent-gate.test.ts`, lines 229–338 |
| Denial redaction, markers and finish reason | `voltagent-adapter.test.ts`, `strands-stream-events.test.ts` |
| A conversation written by one engine reads back on another | New |

Per-adapter tests then cover only adapter internals: the AI SDK stream
mapper, the denial stop condition, the `prepareStep` chain order, and
isolation between interleaved streams. Use `MockLanguageModelV3` from
`ai/test`, as the current suites do. Each moved case must still fail when its
behavior breaks; per [test evidence](../../AGENTS.md#test-evidence), record a
fault injection for the denial and ordering cases.

### 9.3 Conduit host conformance

Run `conduit-framework-adapter.test.ts` over three engines, regenerate the
matrix with `npm run conduit:conformance:generate`, and keep
`npm run conduit:conformance:check` passing.

## 10. Slice 4 breakdown

Each step was proposed as one PR; all six landed together on
`feat/ai-sdk-engine` (#6882), with 4d built without a preview
([§0](#0-implementation-record)).

| Step | Scope | Exit criteria | Risks |
| --- | --- | --- | --- |
| 4a. Prerequisites | #6647 (registry) and #6653 (typed seam) merged. Station bumped to Conduit 0.9.0 (published 2026-12-17) | `runtime/types.ts` imports no `@voltagent/*` type; `conduit:conformance:check` passes on 0.9.0 | The 0.9.0 bump may change probe output for the existing rows |
| 4b. Engine core | `ai-sdk-adapter.ts`: the `streamText` loop, the tool wrapper and hook projection, the stream mapper, usage, abort, `generateText` and `generateObject`, message assembly and persistence, the journal bindings. A registry entry, no setting yet | Durable conformance passes on three engines; adapter-internal tests pass; a VoltAgent-written conversation reads back | `UIMessage` shape differences from VoltAgent; denial parity (a denial ends the turn, [§3.3](#33-how-each-need-maps-onto-streamtext)) |
| 4c. Behavior matrix | Move the [§9.2](#92-engine-behavior-matrix) cases into a seam-level suite | VoltAgent and Strands pass unchanged; the AI SDK engine passes, or each divergence has an issue | A moved case that stops reaching its behavior. Prove each one with fault injection |
| 4d. Setting and preview | `ai-sdk` in the enums, the `ai-sdk-engine` preview, the selecting framework, the write refusal, and the single definitions in [§8.2–8.4](#82-step-limits), with their docs | With the preview off, the value is refused and VoltAgent runs; with it on, a turn runs on the AI SDK engine through `/chat`. Enabled and disabled paths tested at each entry point | Behavior changes for Strands users (`topP`, tool filters); a saved value on a downgraded Station |
| 4e. Conduit row | `StationFrameworkKind`, the generator and the test add `ai-sdk`; give `stationFrameworkCapabilities` explicit per-phase `influence` (`decision: 'native'` on `before-tool` only) | Three rows, `conduit:conformance:check` passes | Explicit per-phase `influence` changes the `after-tool` and `stop` decision cells on the existing `station-strands` and `station-voltagent` rows from `native` to `unavailable` |
| 4f. Telemetry | `experimental_telemetry` gated by managed policy | With telemetry forbidden, no AI SDK span is created; with an OTLP destination, the turn's spans nest under `station.chat` | Span content leaking prompts if `recordInputs` defaults change |

**Slice 4 exit:** conformance parity with the VoltAgent engine: the durable
suite, the behavior matrix and the Conduit row all pass on `ai-sdk`.

Risks that span the slice:

- A durable turn journaled under one engine fails closed after the `runtime`
  setting changes, because the definition digest includes the framework and
  the owner refuses a mismatch (durable-agent-owner.ts, line 325). That is
  safe, but slice 5's migration must drain or report in-flight turns.
- `packages/agent-runtime` pins `ai` 6.0.300 and `@ai-sdk/provider` 3.0.18 as
  exact optional peers ([package.json](../../packages/agent-runtime/package.json)),
  while Station installs `ai` 6.0.346. Slice 4 adds no new peer, but slice 6
  must update these.
- VoltAgent's HTTP host stays in place until slice 1, whatever engine runs
  turns (runtime-initialize.ts, lines 1411–1420).

## 11. Open questions

1. **Does a tool denial end the turn?** Decided 2026-12-18: yes, matching
   VoltAgent ([§3.3](#33-how-each-need-maps-onto-streamtext)). Letting the
   model recover would change every engine at once, so it is out of scope
   here.
2. **Should the preview alone select the engine,** instead of `runtime: "ai-sdk"`
   plus the preview? `runtime` is not user-facing, so the preview is the only
   control a person sees. *Answered 2026-12-21: neither; no preview, and the
   internal `runtime` setting is the opt-in.*
3. **Should the `station-ai-sdk` row declare `after-tool` lifecycle `native` or
   `approximated`?** Conduit `v0.9.0`'s probe accepts `native` (`lifecycle-*`
   checks only `unavailable` vs non-`unavailable`), and fails instead on
   `after-tool` and `stop` `decision` unless `stationFrameworkCapabilities`
   declares explicit per-phase `influence`
   ([§5.4](#54-what-becomes-native-and-the-matrix)). Whether the row claims
   `native` (Station's per-tool wrapper) or `approximated` (matching Conduit's
   AI SDK profile) is a reporting choice, not a probe blocker. *Answered:
   `native`, with the per-tool wrapper named in the row's limitations.*
4. **Which tool-filter rule wins?** VoltAgent's narrower one is recommended.
   Check saved agents for trailing-`*` patterns that only Strands matches
   before deciding. *Dropped for slice 4: Strands keeps its rule until slice
   5 decides whether it stays.*
5. **Should the seam carry the AI SDK UI message stream protocol on the
   wire?** The consolidation record leaves this open. This design keeps the
   SSE output unchanged and types only the in-process union.

## 12. Sources

- `ai@6.0.350` and `ai@7.1.14` type definitions (`dist/index.d.ts` and
  `dist/index-DkhrJIJo.d.ts`), unpacked with `npm pack` on 2026-12-18
- Conduit at tag `v0.9.0`:
  [`src/ai-sdk.ts`](https://github.com/kontourai/conduit/blob/v0.9.0/src/ai-sdk.ts),
  [`docs/framework-bindings.md`](https://github.com/kontourai/conduit/blob/v0.9.0/docs/framework-bindings.md)
  and [`docs/reference.md`](https://github.com/kontourai/conduit/blob/v0.9.0/docs/reference.md)
- The [consolidation record](ai-sdk-engine-consolidation.md), updated on [#6640](https://github.com/kontourai/station/pull/6640)
- The durable engine registry, on [#6647](https://github.com/kontourai/station/pull/6647)
- npm registry metadata for `ai` and `@kontourai/conduit`, read on 2026-12-18
