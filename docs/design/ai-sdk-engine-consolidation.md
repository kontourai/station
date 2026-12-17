# Design: Consolidate Station's engine on the AI SDK

> **Status: proposal, needs a decision.** Tracking issue: #6634. Nothing
> here has shipped. The [configuration reference](../reference/config.md)
> still owns the `runtime` setting (`"voltagent"` default, or `"strands"`).
> The [runtime types](../../src-server/runtime/types.ts) and the
> [framework adapters](../../src-server/runtime/frameworks/) own current
> behavior.
>
> **Evidence snapshot:** source inspection of `origin/main` at `3cdbc43ef9`,
> plus npm registry metadata read on 2026-12-17. No tests were run and no
> live provider was exercised for this record. Package versions and release
> dates will drift, so re-check them before acting on a slice.

## 1. Decision requested

Station's engine runs on one of two agent frameworks, VoltAgent (the default)
or Strands, and both sit on top of AI SDK model providers. This record
proposes that Station:

1. Own the HTTP application and the storage interface that VoltAgent provides
   today. This is worthwhile whatever engine Station keeps.
2. Add a third engine that drives the agent loop with the AI SDK directly,
   behind a Feature Preview, and prove it against the runtime conformance
   suite.
3. Retire VoltAgent, and then Strands, once the AI SDK engine matches them,
   leaving one engine.
4. Take the Hono 5 upgrade after step 1, as a separate change.

The alternatives are in [§5](#5-options).

## 2. How Station uses VoltAgent today

62 files import `@voltagent/*`: 30 production files (including one
benchmark script) and 32 tests or fixtures. Usage falls into five areas.

### 2.1 Agent loop (low coupling)

The [VoltAgent adapter](../../src-server/runtime/frameworks/voltagent-adapter.ts)
uses `Agent.streamText`, `generateText` and `generateObject`; the
`onToolStart`, `onToolEnd`, `onStepFinish`, `onPrepareMessages` and `onEnd`
hooks; and `createTool` and `ToolDeniedError`. It already sits behind
Station's framework-neutral `IAgentFramework` interface in
[runtime types](../../src-server/runtime/types.ts), which the
[Strands adapter](../../src-server/runtime/frameworks/strands-adapter.ts) also
implements. The [Conduit adapter](../../src-server/runtime/frameworks/conduit-framework-adapter.ts)
projects both as `'strands' | 'voltagent'`.

Much of the adapter's 1,757 lines works around framework behavior rather
than expressing Station behavior. Examples documented in its comments:
recognizing a genuine `ToolDeniedError` despite how its `name` is set,
VoltAgent aborting its operation controller on a denial, and composing one
`onPrepareMessages` per call (#3112). Separately,
[voltagent-hono-runtime.ts](../../src-server/runtime/frameworks/voltagent-hono-runtime.ts)
must import `@modelcontextprotocol/server` first because VoltAgent's Hono
surface changes Zod's object helpers when it loads.

### 2.2 HTTP application shell (high coupling)

`stationHonoServer` already replaces VoltAgent's server provider so it can
bind through the supervisor's listener link. It still calls
`createVoltAgentApp` ([voltagent-hono-runtime.ts:66](../../src-server/runtime/frameworks/voltagent-hono-runtime.ts))
to build the Hono app that every Station route mounts onto through
`configureFullApp` in
[runtime-initialize.ts](../../src-server/runtime/bootstrap/runtime-initialize.ts).
Route files derive their app type from VoltAgent's config type, as in
`Parameters<NonNullable<HonoServerConfig['configureApp']>>[0]`. That pattern
appears in [runtime-http.ts](../../src-server/runtime/bootstrap/runtime-http.ts),
[runtime-routes.ts](../../src-server/runtime/routes/runtime-routes.ts),
[openapi/runtime.ts](../../src-server/openapi/runtime.ts) and
[pairing-endpoint-check-route.ts](../../src-server/runtime/routes/pairing-endpoint-check-route.ts).

`@voltagent/server-hono` 2.0.14 lists `hono ^4.7.7` as a direct dependency,
so this coupling is what blocks Hono 5 ([§8](#8-hono-5)).

### 2.3 Framework routes (mounted, mostly unused)

`configureFullApp` mounts ten VoltAgent route groups after Station's own:
`agents`, `workflows`, `tools`, `logs`, `updates`, `observability`, `memory`,
`triggers`, `mcp` and `a2a`, plus `/doc` and `/ui`. Each must be classified
in [pairing-route-scopes.ts](../../src-server/security/pairing-route-scopes.ts)
before startup succeeds.

A search for literal route paths in `src-ui`, `src-desktop`, `packages/cli`
and `packages/sdk` found only two consumers:

- The plugin SDK's `sendMessage` and streaming calls post to VoltAgent's
  `/agents/:id/text` and `/agents/:id/stream`
  ([api-agent-runtime.ts:223](../../packages/sdk/src/api-agent-runtime.ts)).
  This is a public contract.
- The CLI's UI dev proxy forwards `/tools` and `/observability`
  ([ui-proxy-prefixes.ts](../../packages/cli/src/commands/ui-proxy-prefixes.ts)).

Nothing found calls `logs`, `memory`, `triggers`, `a2a` or `updates`.
**Limit:** the search matched literal paths only. A URL assembled at runtime,
or an external client, would not appear. Slice 1 must confirm this with
request logging or route-hit telemetry before removing any group.

### 2.4 Storage interface (medium coupling)

[FileMemoryAdapter](../../src-server/adapters/file/memory-adapter.ts) and its
siblings (2,232 lines across the `memory-adapter*.ts` files) implement
VoltAgent's `StorageAdapter`, using its `Conversation`, `WorkflowStateEntry`,
`WorkingMemoryScope` and `GetMessagesOptions` types. The storage code is
Station's; only the interface shape is VoltAgent's. VoltAgent's `Memory`
class persists messages while a stream is in flight.

### 2.5 Observability (net cost)

Station keeps VoltAgent's local trace store, which its observability routes
read. Under `limits.telemetry`, Station must also prevent VoltAgent from
exporting to its vendor service when `VOLTAGENT_PUBLIC_KEY` and
`VOLTAGENT_SECRET_KEY` are set
([voltagent-observability.ts](../../src-server/runtime/bootstrap/voltagent-observability.ts);
[managed policy decision](../decisions/managed-policy.md)). Recent dependency
work includes removing vulnerable VoltAgent telemetry resolutions (#6537).

### 2.6 Not used

VoltAgent workflows, subagents and supervisors, guardrails, and the VoltOps
console are unused or switched off. Station's own orchestration, approval
registry, pre-tool policy and durable journal cover that ground.

## 3. AI SDK and Strands in the same codebase

- 24 production files in `src-server` import `ai` directly, outside both
  engines. For example,
  [ai-sdk-llm-provider.ts](../../src-server/providers/llm/ai-sdk-llm-provider.ts)
  calls `streamText`.
- Both engines build their models from AI SDK providers in
  [framework-model-factory.ts](../../src-server/runtime/frameworks/framework-model-factory.ts).
  Strands uses its native `BedrockModel` only when there is no provider
  connection or the connection is Bedrock. Every other Strands model is an
  AI SDK `LanguageModelV3` wrapped in Strands' `VercelModel`.
- The [agent runtime](../../packages/agent-runtime/README.md) binds durability
  at the AI SDK model interface (`bindDurableAiSdkModel`), and its README
  lists native Strands Bedrock among the cases that refuse durable opt-in. It
  pins VoltAgent 2.10.0 and Strands 1.19.0 as exact peers and registers each
  framework's stream entry points.

So the AI SDK stays in Station whichever engine is chosen. Strands and
VoltAgent are each an extra layer on top of it.

## 4. Problems with the current arrangement

### 4.1 VoltAgent holds Station on AI SDK 6

Registry facts on 2026-12-17:

| Package | Latest | Relevant constraint |
| --- | --- | --- |
| `ai` | 7.1.10 (7.0.0 published 2026-06-25) | `ai@7` uses `@ai-sdk/provider` 4.x |
| `@voltagent/core` | 2.11.1 (2026-11-04) | peers `ai ^6.0.0`, `@ai-sdk/provider-utils 4.x` |
| `@voltagent/core` `next` | 3.0.0-next.1 (2026-07-10) | peers `ai ^7.0.0`; no publish in five months |
| `@voltagent/server-hono` | 2.0.14 (last publish 2026-07-09) | depends on `hono ^4.7.7` |
| `@strands-agents/sdk` | 1.29.0 (2026-12-15) | optional peer `@ai-sdk/provider ^3.0.0` for `VercelModel` |

VoltAgent's recent releases are 2.9.0 (2026-07-08), 2.10.0 (2026-08-27),
2.11.0 (2026-09-28) and 2.11.1 (2026-11-04). Strands has released roughly
weekly since October.

Note that Strands' `VercelModel` also targets the AI SDK 6 provider
specification, so keeping Strands does not unblock AI SDK 7 for non-Bedrock
models either.

### 4.2 Two engines double every behavior

Every runtime behavior must be implemented and tested twice, and the two
already diverge in documented ways (see the
[configuration reference](../reference/config.md)):

- `maxSteps` and `defaultMaxTurns` apply only to VoltAgent; Strands uses its
  own limits.
- VoltAgent ignores `topP`, with a warning, when `temperature` is set;
  Strands passes both through.
- Tool filters match differently: VoltAgent through its MCP name mapping,
  Strands through mapped names and trailing-`*` prefixes.

### 4.3 Framework surface Station must defend

Ten mounted route groups each need a pairing-scope classification, and the
vendor telemetry path needs active suppression. Neither delivers user value
Station relies on, as far as [§2.3](#23-framework-routes-mounted-mostly-unused)
could establish.

## 5. Options

| Option | Summary | Assessment |
| --- | --- | --- |
| A. Stay | Keep VoltAgent default and Strands optional | Keeps Station on AI SDK 6 and Hono 4 for as long as VoltAgent does; both engines stay in maintenance |
| B. Wait for VoltAgent 3 | Upgrade when 3.0 ships | Unblocks AI SDK 7 only if 3.0 ships; `server-hono` 3.0.0-next.0 still depends on Hono 4; keeps the workarounds and the unused routes |
| C. Strands only | Retire VoltAgent and keep Strands | Does not replace the HTTP shell or the storage interface; non-Bedrock models still go through the AI SDK via `VercelModel`; Strands adds framework features Station has already built its own versions of |
| **D. AI SDK only (proposed)** | Own the HTTP shell and storage interface, add an AI SDK engine, then retire both frameworks | One dependency stack and one engine; Station takes on AI SDK major upgrades directly |

### 5.1 Strands compared with the AI SDK

| | Strands (TypeScript) | AI SDK |
| --- | --- | --- |
| Layer | Agent framework: owns the loop, with hooks, conversation and session managers, multi-agent graph and swarm, A2A, a Cedar policy engine and OpenTelemetry | Model access, streaming and tool calling, with a basic tool loop |
| Loop primitives | Agent loop and hook events | `streamText` and `generateText` with `stopWhen` and `stepCountIs`, `prepareStep`, `onStepFinish`, `experimental_repairToolCall`, tool `needsApproval`, and `ToolLoopAgent` (all present in `ai@6.0.349` type definitions) |
| Providers | Native Anthropic, Bedrock, Google and OpenAI, plus the AI SDK bridge | Broad first-party providers and OpenAI-compatible endpoints |
| UI streaming | No standard protocol | UI message stream protocol |
| API stability | 1.x stable since 1.0.0 (2026-04-30) | Majors more often (6.0.0 on 2025-12-22, 7.0.0 on 2026-06-25) |

Strands' own TypeScript and Python parity work is ongoing: its
[tracking issue](https://github.com/strands-agents/harness-sdk/issues/2498)
showed 24 of 57 items done on 2026-12-17, and it now names TypeScript as the
reference SDK. TypeScript checkpointing is tracked separately in
[#3040](https://github.com/strands-agents/harness-sdk/issues/3040). For
Station, parity with VoltAgent matters more than parity with Python; the
historical [Strands migration](strands-migration.md) record covers that.

## 6. What moving to the AI SDK costs

| Obligation | Detail |
| --- | --- |
| Plugin SDK contract | `sendMessage` and streaming rely on `/agents/:id/text` and `/agents/:id/stream`. Reimplement those routes as Station routes, or move the SDK to Station's `/agents/:slug/invoke` and `/api/agents/:slug/chat` routes with a deprecation path. Needs a [documentation audit](../../.agents/skills/documentation-audit/SKILL.md). |
| Persisting messages mid-stream | VoltAgent's `Memory` does this today. The AI SDK engine must write messages as steps finish, or rely on the agent-runtime journal, which would need an AI SDK engine registration beside its VoltAgent and Strands ones. |
| Trace store | Replace VoltAgent's local trace store with the AI SDK's `experimental_telemetry` OpenTelemetry spans and a Station-owned store, or retire the observability routes that read it. |
| Loop behavior | Reproduce step limits, tool denial and approval, prepare-messages composition, usage and cost accounting, and structured output with tools. |
| Settings migration | Homes with `runtime: "voltagent"` or `runtime: "strands"` saved need a migration. Give `maxSteps`, `defaultMaxTurns`, `topP` handling and tool-filter matching a single definition. |
| Tests | 32 test and fixture files import VoltAgent; Strands tests cover its adapter separately. |
| Conduit | The Conduit adapter projects only `'strands' | 'voltagent'`; it needs an AI SDK host or a Station-owned one. |
| Upgrade ownership | Station absorbs AI SDK majors directly instead of waiting for a framework. |

What Station gives up from Strands: native Bedrock calls (already excluded
from durability), and Strands features Station does not use today
(multi-agent graph and swarm, A2A, Cedar policy).

## 7. Proposed slices

Each slice lands separately, and each can stop the plan.

1. **Own the HTTP shell.** Build Station's Hono app without
   `createVoltAgentApp` and replace the
   `HonoServerConfig['configureApp']` type derivation with a Station-owned
   app type. First confirm, with route-hit logging, which VoltAgent route
   groups receive traffic. Reimplement `/agents/:id/text` and `/stream` or
   start the plugin SDK deprecation, and drop unused groups and their
   pairing-scope rows. *Exit:* no `@voltagent/server-hono` import in
   production code; the route coverage assertion passes with the reduced
   table.
2. **Own the storage interface.** Move the `StorageAdapter`,
   `Conversation`, `WorkflowStateEntry` and related types into Station's
   contracts, with VoltAgent adapting to them for as long as it remains.
   *Exit:* `memory-adapter*.ts` imports no `@voltagent/*` type.
3. **Hono 5.** See [§8](#8-hono-5).
4. **AI SDK engine behind a Feature Preview.** Implement `IAgentFramework`
   on `streamText`/`ToolLoopAgent`, register it with the agent runtime's
   durable journal, add it to the `runtime` setting, and run the
   [runtime conformance](../conformance/station-runtime-conformance.md)
   suite against all three engines. *Exit:* conformance parity with the
   VoltAgent engine.
5. **AI SDK 7.** Upgrade once VoltAgent no longer pins AI SDK 6, or with the
   AI SDK engine as the only engine on the upgraded path.
6. **Retire VoltAgent, then decide on Strands.** Make the AI SDK engine the
   default, migrate saved `runtime` values, and remove `@voltagent/*`. Keep
   Strands only if a Bedrock-native need justifies a second engine.

## 8. Hono 5

`hono` 5.0.0 was published on 2026-12-08 (5.0.3 is current). Station is
well placed for it: Node 24 (`.nvmrc`), `"type": "module"`, no signed
cookies, none of the removed APIs (`app.mount`, `routePath`,
`matchedRoutes`), and `@hono/node-server` already accepts `hono ^4 || ^5`.
The breaking changes that need care, from the
[migration guide](https://hono.dev/docs/guides/migrating-to-v5):

- **Wildcard matching changed.** The route coverage assertion and the
  pairing-scope table classify `app.routes`, so test every wildcard route.
- **Non-Error throws reach `onError`.** `runtime-http.ts` already normalizes
  these (around line 372).
- **`c.json()` throws for values that are not JSON**, such as `undefined`.
- **`c.req.json()` returns `unknown`** and keyless `query()` may include
  `undefined`, which means type fixes.

The gains are modest (a smaller core and consistent routing), so Hono 5
follows slice 1 and is not a reason for the move on its own.

## 9. Open questions

- Do any external clients or plugins call VoltAgent's route groups beyond
  the plugin SDK? Slice 1's route-hit logging answers this.
- Should the AI SDK engine adopt `ToolLoopAgent`, or call `streamText`
  directly for finer control over the loop?
- Is there a Bedrock-native capability (for example, inference-profile or
  guardrail features) that justifies keeping Strands as a second engine?
- How should the observability routes behave once VoltAgent's trace store is
  gone?

## 10. Sources

- [Hono v5 migration guide](https://hono.dev/docs/guides/migrating-to-v5)
- [Strands Python and TypeScript parity tracking issue](https://github.com/strands-agents/harness-sdk/issues/2498)
- [Strands TypeScript checkpointing parity](https://github.com/strands-agents/harness-sdk/issues/3040)
- npm registry metadata for `ai`, `@voltagent/core`, `@voltagent/server-hono`,
  `@strands-agents/sdk`, `hono` and `@hono/node-server`, read on 2026-12-17
