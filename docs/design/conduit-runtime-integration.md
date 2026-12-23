# Conduit runtime integration

> **Reading status: current Station-engine hook projection.** The
> [Conduit adapter](../../src-server/runtime/frameworks/conduit-framework-adapter.ts),
> [VoltAgent caller](../../src-server/runtime/frameworks/voltagent-adapter.ts),
> [Strands caller](../../src-server/runtime/frameworks/strands-adapter.ts)
> and [AI SDK caller](../../src-server/runtime/frameworks/ai-sdk-adapter.ts)
> own this composition. This is separate from Codex, Claude Code, or other
> external engine policy delivery; see the [tool-policy matrix](../conformance/tool-policy-delivery.md).

Station projects its existing `IAgentHooks` lifecycle through Conduit's public
agent-host contract for each of Station's three engine implementations.
Conduit registers no hooks with any framework. `VoltAgentFramework` uses its
existing `createHooks` callbacks, `StrandsFramework` uses
`wireStrandsAgentHooks`, and `AiSdkFramework` calls the hooks from its own tool
wrapper and loop; each receives a thin Conduit-conformed view of the same
Station-owned hook object.

The projection is behavior-preserving:

- Station evaluates tool approval and policy before Conduit projects allow or
  deny onto the host capability.
- Station records tool results, usage, memory, orchestration state, canonical
  events, and telemetry through its existing services.
- Conduit owns only capability characterization and portable conformance
  evidence. It does not own Station policy or framework objects.
- When no `IAgentHooks` object is configured, the adapter receives `undefined`
  exactly as before; direct framework behavior is unchanged.

Station's hook seam is narrower than any framework's entire public API. It
does not expose session-start or before-model callbacks, framework asset
installation, or dynamic context injection. Those capabilities are declared
`unavailable`, even where a framework could support them through another API.
Influence is declared per phase: only before-tool decides (Station's gate
allows or denies the call), and after-tool and stop only observe.
Tool blocking and before-tool observation are native. After-tool observation
is native on every engine: VoltAgent calls Station's `afterToolCall`
from `onToolEnd` with the output and error; Strands forwards its after-tool
event; the AI SDK engine calls it from its tool wrapper as each call
finishes. Invocation completion is an approximated `stop` projection on every
engine. These are capability classifications for this hook seam, not proof
of every provider's execution or cancellation behavior.

Station builds this adapter with Conduit's `createInProcessHostAdapter`, which
applies Station's narrower capabilities after the framework adapter's own
projection. An unavailable phase projects to `observe`, and a `modelContext` is
dropped on every phase. Building it with a Conduit factory, not by hand, is what
lets Conduit's probe use its inert install path. That path records the
install receipt without registering anything. A hand-built adapter is refused
with `UnsafeConformanceProbeError` (`no-inert-install`).

The committed [JSON evidence](../conformance/station-runtime-conformance.json)
and [generated matrix](../conformance/station-runtime-conformance.md) are
labelled host-bound to exact framework versions in `pnpm-lock.yaml`. These
portable probes exercise the Station projection and record the lockfile's host
identities; they do not connect a model provider or execute an entire framework
invocation. The report uses Conduit's schema version 3: each entry carries
`installEvidence: "inert"` and the `probe.install-io=not-exercised` limitation,
because Station supplies no install I/O for the probe to run. The
[generator](../../scripts/generate-runtime-conformance.mjs) reads the root
importer's locked versions. Run
`npm run conduit:conformance:generate` after changing Conduit or a framework.
`npm run verify:static` fails when the evidence is stale.

## Durable Station turns

The optional durable preview wraps Station's hooks before Conduit projection.
Tool intent precedes the policy hook; body entry separately consumes a durable
grant. Completed or interrupted unsafe tool outcomes return through the native
loop. On a durable turn, `afterInvocation` is staged until identified memory
writes flush, and then runs before settlement. A conversation metadata receipt
prevents replay from charging its accumulated stats twice. Conduit's portable
hook evidence remains distinct from the native crash-point adapter suite in
`src-server/runtime/agents/__tests__/durable-agent-conformance.test.ts`.

## Telemetry

No new metric is introduced. This integration adds no runtime decision,
fallback, retry, or user-visible behavior; it projects existing hook calls
without changing Station's established lifecycle and policy instrumentation.
The conformance report is executable evidence for this compatibility seam.
