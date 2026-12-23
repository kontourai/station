# Design: Consolidate Station's engine on the AI SDK

> **Status: direction accepted 2026-12-17 (option D, AI SDK only).** Tracking
> issue: #6634. Slice 1 (#6654, #6645: Station-owned HTTP app and server,
> SDK repointed, VoltAgent's routes removed with `@voltagent/server-hono`)
> and the engine-seam half of slice 2 (#6653) land together in #6668; the
> remaining slices have not started. §2 and §6 describe Station before
> slice 1. The [configuration reference](../reference/config.md)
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
proposes, and on 2026-12-17 the maintainer accepted, that Station:

1. Own the HTTP application and the storage interface that VoltAgent provides
   today. This is worthwhile whatever engine Station keeps.
2. Keep `IAgentFramework` as a typed, Station-owned seam, with one parity
   suite that every engine must pass, so the AI SDK is an adapter behind
   Station's contract rather than the contract itself ([§5.2](#52-keep-a-station-owned-seam)).
3. Add a third engine that drives the agent loop with the AI SDK directly,
   behind a Feature Preview, and prove it against the behavioral and durable
   conformance suites and the Conduit host conformance matrix.
4. Retire VoltAgent, and then Strands, once the AI SDK engine matches them,
   leaving one engine.
5. Take the Hono 5 upgrade after step 1, as a separate change.

The alternatives are in [§5](#5-options).

## 2. How Station uses VoltAgent today

69 files import `@voltagent/*` (62 static `from` imports plus 7 test files
using dynamic `import()`): 30 production files (including one benchmark script)
and 39 tests or fixtures, plus `scripts/__tests__/dependency-availability.test.ts`
via `require.resolve`. The root `package.json` declares four `@voltagent/*`
packages (`@voltagent/core`, `@voltagent/server-hono`, `@voltagent/logger`,
which no production source imports, and devDependency `@voltagent/cli`), and `pnpm-workspace.yaml` maintains three
VoltAgent patches (`patches/voltagent-core-2.10.0.patch`,
`patches/voltagent-core-2.11.0.patch`, `patches/voltagent-server-hono-2.0.14.patch`)
and fifteen VoltAgent-scoped dependency overrides. Usage falls into five areas.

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
`runtime/frameworks/voltagent-hono-runtime.ts` (replaced in slice 1 by
[station-http-server.ts](../../src-server/runtime/bootstrap/station-http-server.ts),
which needs no such ordering) must import `@modelcontextprotocol/server` first because VoltAgent's Hono
surface changes Zod's object helpers when it loads its vendored OpenAPI
adapter. Station does not use that adapter: its OpenAPI document is built from
Station's own route schemas in [openapi/spec.ts](../../src-server/openapi/spec.ts)
and generated into the [OpenAPI reference](../reference/openapi.json).

### 2.2 HTTP application shell (high coupling)

`stationHonoServer` already replaces VoltAgent's server provider so it can
bind through the supervisor's listener link. It still calls
`createVoltAgentApp` (`voltagent-hono-runtime.ts`, line 66 at the snapshot)
to build the Hono app that every Station route mounts onto through
`configureFullApp` in
[runtime-initialize.ts](../../src-server/runtime/bootstrap/runtime-initialize.ts),
and `new VoltAgent({ ..., server: trackedServerFactory })` owns starting and
stopping that server.
Route files derive their app type from VoltAgent's config type, as in
`Parameters<NonNullable<HonoServerConfig['configureApp']>>[0]`. That pattern
appears in [runtime-http.ts](../../src-server/runtime/bootstrap/runtime-http.ts),
[runtime-routes.ts](../../src-server/runtime/routes/runtime-routes.ts),
[openapi/runtime.ts](../../src-server/openapi/runtime.ts),
[pairing-endpoint-check-route.ts](../../src-server/runtime/routes/pairing-endpoint-check-route.ts),
[station-runtime.ts](../../src-server/runtime/bootstrap/station-runtime.ts) and
[station-reachability-routes.ts](../../src-server/runtime/routes/station-reachability-routes.ts)
(with `configureFullApp` in `runtime-initialize.ts`).

`@voltagent/server-hono` 2.0.14 lists `hono ^4.7.7` as a direct dependency,
so this coupling is what blocks Hono 5 ([§8](#8-hono-5)).

### 2.3 Framework routes (mounted, mostly unused)

`configureFullApp` mounts VoltAgent's `middlewares.landingPage()` (`GET /`) and
ten VoltAgent route groups after Station's own: `agents`, `workflows`, `tools`,
`logs`, `updates`, `observability` (including `/setup-observability`), `memory`,
`triggers`, `mcp` (`/mcp/servers/*`, separate from Station's own `/mcp`) and
`a2a`. (`/doc` and `/ui` are Station's own OpenAPI routes in
[openapi/runtime.ts](../../src-server/openapi/runtime.ts), mounted by
`registerApiDocs` rather than VoltAgent.) Each mounted path must be classified
in [pairing-route-scopes.ts](../../src-server/security/pairing-route-scopes.ts)
before startup succeeds.

A search across `src-ui`, `src-desktop`, `src-server`, `packages/*` and `docs`
found four touchpoints for VoltAgent's framework routes:

- The plugin SDK's `sendMessage` and `streamMessage` post to VoltAgent's
  `/agents/:id/text` and `/agents/:id/stream`
  ([api-agent-runtime.ts:223](../../packages/sdk/src/api-agent-runtime.ts),
  [SDK reference](../reference/sdk.md)). This is a public contract.
- `POST /agents/:slug/chat` (VoltAgent's `/agents/:id/chat`) is documented as a
  framework compatibility route in the [API reference](../reference/api.md),
  wrapped with 5xx redaction middleware in
  [runtime-http.ts](../../src-server/runtime/bootstrap/runtime-http.ts) and
  exercised in `runtime-auth-boundary.test.ts`.
- `GET /` (`middlewares.landingPage()`) is classified as the navigation-reached
  landing page in [API reference](../reference/api.md) and the
  [remote-access threat model](../security/remote-access-threat-model.md).
- The CLI's UI dev proxy forwards `/tools` and `/observability` for live-mount
  parity ([ui-proxy-prefixes.ts](../../packages/cli/src/commands/ui-proxy-prefixes.ts),
  which notes that no `src-ui` caller hits either path yet).

Nothing found calls `workflows`, `logs`, `memory`, `triggers`, `a2a`, `mcp`
(`/mcp/servers/*`) or `updates`.
**Limit:** static search misses URLs assembled at runtime or external clients.
Slice 1 must confirm this with request logging or route-hit telemetry before
removing any group.

### 2.4 Storage interface and runtime types (medium coupling)

[FileMemoryAdapter](../../src-server/adapters/file/memory-adapter.ts) and its
siblings (2,232 lines across the `memory-adapter*.ts` files) implement
VoltAgent's `StorageAdapter`, using its `Conversation`,
`ConversationQueryOptions`, `WorkflowStateEntry`, `WorkingMemoryScope` and
`GetMessagesOptions` types. The storage code is Station's; only the interface
shape is VoltAgent's. VoltAgent's `Memory` class persists messages while a
stream is in flight (patched in `patches/voltagent-core-2.11.0.patch` so input
persistence finishes before a fast response can overtake it). Separately,
`@voltagent/core`'s `Agent`, `Tool` and `Memory` types are imported across
several non-adapter runtime files (`runtime/types.ts`, `mcp-manager.ts`,
`runtime-agent-builder.ts`, `runtime-agent-lifecycle.ts`,
`runtime-agent-registry.ts`, `runtime-voice-agent.ts`, `runtime-routes.ts`,
`station-runtime.ts` and `inbox-model-step.ts`).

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

- 24 production files in `src-server` import `ai` directly — 21 of them outside
  the VoltAgent and Strands framework adapters (`voltagent-adapter.ts`,
  `strands-adapter.ts`, `strands-message-sync.ts`). For example,
  [ai-sdk-llm-provider.ts](../../src-server/providers/llm/ai-sdk-llm-provider.ts)
  calls `streamText`.
- Both engines build their models from AI SDK providers in
  [framework-model-factory.ts](../../src-server/runtime/frameworks/framework-model-factory.ts).
  Strands uses its native `BedrockModel` only when there is no provider
  connection or the connection is Bedrock. Every other Strands model is an
  AI SDK `LanguageModelV3` wrapped in Strands' `VercelModel`.
- The [agent runtime](../../packages/agent-runtime/README.md) has two
  durability layers. Its legacy model-only bindings (`/ai-sdk`
  `bindDurableAiSdkModel`, `/voltagent`, `/strands`) bind at the AI SDK
  `LanguageModelV3` interface, pin `ai` 6.0.300, `@ai-sdk/provider` 3.0.18,
  `@ai-sdk/provider-utils` 4.0.57, VoltAgent 2.10.0 and Strands 1.19.0 as
  exact optional peers, and refuse native Strands Bedrock. Separately,
  Station's agent-turn journal (`durableLanguageModel` in
  `@kontourai/agent-runtime`, plus
  [strands-durable-model.ts](../../src-server/runtime/frameworks/strands-durable-model.ts))
  wraps both AI SDK models and Strands `BedrockModel`/`VercelModel` at
  `Model.stream`, and registers each framework's stream entry points.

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
| `@voltagent/server-hono` | 2.0.14 (2026-05-31; last publish `3.0.0-next.0` on 2026-07-09) | depends on `hono ^4.7.7` |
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
| Loop primitives | Agent loop and hook events | `streamText` and `generateText` with `stopWhen` and `stepCountIs`, `prepareStep`, `onStepFinish`, `experimental_repairToolCall`, tool `needsApproval`, and `ToolLoopAgent` (all present in Station's installed `ai@6.0.346` type definitions) |
| Providers | Native Anthropic, Bedrock, Google and OpenAI, plus the AI SDK bridge | Broad first-party providers and OpenAI-compatible endpoints |
| UI streaming | No standard protocol | UI message stream protocol |
| API stability | 1.x stable since 1.0.0 (2026-04-30) | Majors more often (6.0.0 on 2025-12-22, 7.0.0 on 2026-06-25) |

Strands' own cross-SDK parity work (Python, TypeScript and Rust) is ongoing:
its [P1 parity issue](https://github.com/strands-agents/harness-sdk/issues/2498)
showed 24 of 57 active sub-issues done on 2026-12-17 (earlier closed items were
archived under `#7112`), and it now names TypeScript as the reference SDK.
TypeScript checkpointing parity
([#3040](https://github.com/strands-agents/harness-sdk/issues/3040)) closed on
2026-07-10. For Station, parity with VoltAgent matters more than parity with
Python; the historical [Strands migration](strands-migration.md) record covers
that.

### 5.2 Keep a Station-owned seam

Moving to one engine does not mean coding against the AI SDK throughout
Station. The runtime, routes and durable journal keep calling
`IAgentFramework`, and the AI SDK engine is one adapter behind it. A later
move, whether to a new AI SDK major, a different loop library or back to a
framework, is then a new adapter that passes the same tests.

The seam exists today but leaks:

- `IStreamChunk` is `{ type: string; [key: string]: any }`, and its comment
  says it "intentionally mirrors" the AI SDK's `TextStreamPart`. A seam shaped
  like one vendor's type does not absorb that vendor's changes. It should
  become a discriminated union of the events Station's stream handlers and SSE
  output consume.
- `IAgentFramework` takes `opts: any`, `createModel` returns `Promise<any>`,
  `createTempAgent` takes `model: any` and a VoltAgent `StorageAdapter`, and
  `AgentBundle.memoryAdapter` is `any`. `IMemory` passes messages as `any`.
- [runtime types](../../src-server/runtime/types.ts) itself imports
  `StorageAdapter` and `Tool` from `@voltagent/core`.

The model layer is the exception. Station keeps the AI SDK provider
specification (`LanguageModelV3` today, its successor under AI SDK 7) as its
model contract: it is widely implemented, Strands adapts to it through
`VercelModel`, and the durable journal already binds there. Wrapping it in a
Station type would add a translation layer without adding portability.

Parity tests must target the seam so they outlive the migration.
[durable-agent-conformance.test.ts](../../src-server/runtime/agents/__tests__/durable-agent-conformance.test.ts)
already runs each case once per engine (`for (const framework of ['voltagent',
'strands'])`) against a scripted `LanguageModelV3`, through the real tool
loop. Its fixture still builds tools with VoltAgent's `createTool` and
`ToolDeniedError` and wraps models with Strands' `VercelModel` and
`durableStrandsModel`, so engine specifics live in the test. The suite should
instead:

- obtain engines from one registry of engine factories;
- define tools and denials through `ITool` and the seam's types;
- assert only on what the seam exposes: stream events, persisted messages,
  journal records and hook calls.

Adding the AI SDK engine is then one registry entry, and retiring VoltAgent
removes one entry without rewriting a test. Framework-neutral cases in the
per-engine suites (`voltagent-*.test.ts` and `strands-*.test.ts` under
`runtime/frameworks/__tests__`) move into the same matrix. Per-adapter tests
stay only for adapter internals.

## 6. What moving to the AI SDK costs

| Obligation | Detail |
| --- | --- |
| Framework HTTP contracts | Plugin SDK `sendMessage` and `streamMessage` rely on `/agents/:id/text` and `/agents/:id/stream`, `docs/reference/api.md` documents `POST /agents/:slug/chat` as a compatibility route, and `GET /` serves the landing page. No compatibility routes are kept ([§9](#9-open-questions)): repoint the SDK at Station's own routes (`/agents/:slug/invoke`, `/api/agents/:slug/chat`), remove the VoltAgent paths, and serve `GET /` from Station. Needs a [documentation audit](../../.agents/skills/documentation-audit/SKILL.md). |
| Persisting messages mid-stream | VoltAgent's `Memory` does this today. The AI SDK engine must write messages as steps finish, or rely on the agent-runtime journal, which would need an AI SDK engine registration beside its VoltAgent and Strands ones. |
| Trace store | Replace VoltAgent's local trace store with the AI SDK's `experimental_telemetry` OpenTelemetry spans and a Station-owned store, or retire the observability routes that read it. |
| Loop behavior | Reproduce step limits, tool denial and approval, prepare-messages composition, usage and cost accounting, and structured output with tools. |
| Runtime and workspace cleanup | Replace `@voltagent/core`'s `Agent`, `Tool` and `Memory` types in non-adapter runtime modules, update `packages/agent-runtime`'s exact peers, and remove `@voltagent/logger`, `@voltagent/cli`, the three pnpm patches and `pnpm-workspace.yaml` overrides. |
| Settings migration | Homes with `runtime: "voltagent"` or `runtime: "strands"` saved need a migration. Give `maxSteps`, `defaultMaxTurns`, `topP` handling and tool-filter matching a single definition. |
| Tests | 39 test and fixture files import `@voltagent/*` (plus `scripts/__tests__/dependency-availability.test.ts` via `require.resolve`); Strands tests cover its adapter separately. Framework-neutral cases move into the seam-level parity matrix ([§5.2](#52-keep-a-station-owned-seam)) before VoltAgent is removed, so the same tests prove parity before and after. |
| Conduit | The Conduit adapter projects only `'strands' | 'voltagent'`. The AI SDK engine needs an AI SDK host profile, recommended to live in `@kontourai/conduit` itself ([§9](#9-open-questions)). |
| Upgrade ownership | Station absorbs AI SDK majors directly instead of waiting for a framework. |

What Station gives up from Strands: native `BedrockModel` calls (Station's
agent-turn journal wraps them via `durableStrandsModel`, though
`@kontourai/agent-runtime`'s model-only binding excludes them; Station already
reaches Bedrock through `@ai-sdk/amazon-bedrock`), and Strands features Station
does not use today (multi-agent graph and swarm, A2A, Cedar policy).

## 7. Proposed slices

Each slice lands separately, and each can stop the plan.

1. **Own the HTTP shell.** Build Station's Hono app without
   `createVoltAgentApp`, decouple HTTP server startup/shutdown from
   `new VoltAgent(...)`, and replace the `HonoServerConfig['configureApp']`
   type derivation with a Station-owned app type. First confirm, with route-hit
   logging, which VoltAgent route groups receive traffic. Repoint the plugin
   SDK's `sendMessage` and `streamMessage` at Station-owned routes, remove
   `/agents/:id/text`, `/agents/:id/stream` and `POST /agents/:slug/chat`
   without compatibility routes, serve `GET /` from Station, decide the fate of `/observability/*` (removing
   `@voltagent/server-hono` removes VoltAgent's observability routes here), and
   drop unused groups and their pairing-scope rows. *Exit:* no
   `@voltagent/server-hono` import in production code; the route coverage
   assertion passes with the reduced table.
2. **Own the storage interface and the engine seam.** Move the
   `StorageAdapter`, `Conversation`, `WorkflowStateEntry` and related types
   into Station's contracts, with VoltAgent adapting to them for as long as it
   remains. Replace the `any` and VoltAgent types in `IAgentFramework`,
   `AgentBundle` and `IMemory` with Station types, make `IStreamChunk` a
   discriminated union, and move the conformance suite onto an engine registry
   with seam-only assertions ([§5.2](#52-keep-a-station-owned-seam)).
   *Exit:* `memory-adapter*.ts` and `runtime/types.ts` import no
   `@voltagent/*` type, and conformance tests reach engines only through the
   registry.
3. **Hono 5.** See [§8](#8-hono-5).
4. **AI SDK engine as an opt-in runtime.** (Proposed behind a Feature
   Preview; on 2026-12-21 that became the internal `runtime` setting's
   `ai-sdk` value, with no preview. See the
   [slice 4 record](ai-sdk-engine.md#0-implementation-record).) Implement `IAgentFramework`
   on `streamText` (the [slice 4 design](ai-sdk-engine.md) explains why not
   `ToolLoopAgent`), register it with the agent runtime's
   durable journal, add it to the `runtime` setting and the engine registry,
   and run both the seam-level parity suite (`durable-agent-conformance.test.ts`
   and the cases moved into it in slice 2) and the Conduit
   [host conformance matrix](../conformance/station-runtime-conformance.md)
   against all three engines. *Exit:* conformance parity with the VoltAgent
   engine.
5. **Retire VoltAgent, then decide on Strands.** Make the AI SDK engine the
   default, migrate saved `runtime` values, and remove `@voltagent/*`
   (including `@voltagent/logger`, `@voltagent/cli`, patches and overrides).
   Keep Strands only if a Bedrock-native need justifies a second engine.
6. **AI SDK 7.** Upgrade after slice 5: `pnpm-workspace.yaml` enforces
   `strictPeerDependencies: true`, so `@voltagent/core` (peers `ai ^6`),
   Strands `VercelModel` (peers `@ai-sdk/provider ^3`) and
   `packages/agent-runtime`'s exact peer pins (`ai 6.0.300`,
   `@ai-sdk/provider 3.0.18`) must be removed or updated before taking `ai@7`
   and `@ai-sdk/provider` 4.x.

## 8. Hono 5

`hono` 5.0.0 was published on 2026-12-08 (5.0.3 is current). Station is
well placed for it: Node 24 (`.nvmrc`), `"type": "module"`, no signed
cookies, none of the removed APIs (`app.mount`, `app.fire`, `routePath`,
`matchedRoutes`, `hono/<runtime>` adapters), and `@hono/node-server` (2.1.11
installed, 2.1.13 latest) already accepts `hono ^4 || ^5.0.0-0`.
The breaking changes that need care, from the
[migration guide](https://hono.dev/docs/guides/migrating-to-v5):

- **Wildcard matching changed.** The route coverage assertion and the
  pairing-scope table classify `app.routes`, so test every wildcard route.
- **Non-Error throws reach `onError`.** Hono 5 wraps non-Error throws in an
  `Error` (with the thrown value on `err.cause`). Today `runtime-http.ts`
  catches non-Error throws in an outer `app.use('*')` middleware (lines
  371–380) specifically before Hono can coerce them (`runtime-http.test.ts`).
  Verify that containment invariant still holds under Hono 5.
- **`c.json()` throws for values that are not JSON**, such as `undefined`.
- **`c.req.json()` returns `unknown`** (called in 58 `src-server` files) and
  keyless `c.req.query()` / `c.req.queries()` include `undefined` (11 files),
  which means type fixes.

The gains are modest (a smaller core and consistent routing), so Hono 5
follows slice 1 and is not a reason for the move on its own.

## 9. Open questions

- Do any external clients or plugins call VoltAgent's route groups beyond
  the plugin SDK and `POST /agents/:slug/chat`? Slice 1's route-hit logging
  answers this.
- How do the plugin SDK's `/agents/:id/text` and `/agents/:id/stream`, and
  `POST /agents/:slug/chat`, survive slice 1? *Decided 2026-12-17:* they
  don't. A search of Station and of every other `kontourai` repository found
  no caller outside the SDK itself (only the archive), and legacy plugin
  support is not a goal. Slice 1 repoints `sendMessage` and `streamMessage`
  at Station-owned routes in a breaking SDK release (the SDK is 0.x) and
  removes the three paths with `@voltagent/server-hono`.
- Where does the AI SDK engine's Conduit host profile live? *Decided and
  shipped:* Conduit 0.9.0 (2026-12-17) exports it. The
  [slice 4 design](ai-sdk-engine.md#5-hooks-and-conduit) records how Station
  uses it. The original recommendation: in `@kontourai/conduit`, as `aiSdkCapabilities` and
  `createAiSdkAdapter` beside `createStrandsAdapter` and
  `createVoltAgentAdapter`, ideally with an optional `@kontourai/conduit/ai-sdk`
  binding (like `/pi`) that maps lifecycle phases onto the AI SDK loop:
  `prepareStep` for before-model and context injection, a tool wrapper or
  `needsApproval` for before-tool and blocking, `onStepFinish` for after-tool,
  and `stopWhen` for stop. Conduit is a reusable primitive that Station
  dogfoods, and the AI SDK is a common substrate for future projects, so the
  profile belongs there. Station keeps wrapping it with its narrower
  capabilities through `createInProcessHostAdapter`, as it does for Strands
  and VoltAgent today. The Conduit release must ship before slice 4.
- Should the seam's stream events follow the AI SDK UI message stream
  protocol on the wire, while staying a Station-owned type inside the runtime?
- Should the AI SDK engine adopt `ToolLoopAgent`, or call `streamText`
  directly for finer control over the loop?
- Is there a Bedrock-native capability (for example, inference-profile or
  guardrail features) that justifies keeping Strands as a second engine?
- Should `/observability/*` be retired in slice 1 when `@voltagent/server-hono`
  is removed, or reimplemented on a Station-owned trace store?

## 10. Sources

- [Hono v5 migration guide](https://hono.dev/docs/guides/migrating-to-v5)
- [Strands Python, TypeScript and Rust parity tracking issue](https://github.com/strands-agents/harness-sdk/issues/2498)
- [Strands TypeScript checkpointing parity](https://github.com/strands-agents/harness-sdk/issues/3040)
- npm registry metadata for `ai`, `@voltagent/core`, `@voltagent/server-hono`,
  `@strands-agents/sdk`, `hono` and `@hono/node-server`, read on 2026-12-17
