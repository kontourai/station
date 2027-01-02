import { constants } from 'node:buffer';
import type { ProviderSendTurnInput } from '@kontourai/station-contracts/provider';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { APICallError } from 'ai';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  createAuthorizedTurnCorrelation,
  INTERNAL_TURN_CORRELATION_HEADER,
  readAuthorizedTurnCorrelationHandoff,
  readMcpPromptOriginRelay,
  readRelayAdmission,
  readSkillExperienceRelayContext,
  runWithAuthorizedTurnCorrelation,
} from '../../runtime/conversation/authorized-turn-correlation.js';
import { isOutwardSafeTurnFailureText } from '../../runtime/conversation/chat-error-marker.js';
import {
  outwardTurnFailureText,
  writeSSEError,
} from '../../runtime/conversation/stream-orchestrator.js';
import { rememberToolPurpose } from '../../runtime/frameworks/tool-purpose.js';
import { ApprovalRegistry } from '../../services/approvals/approval-registry.js';
import { EventBus } from '../../services/orchestration/event-bus.js';
import { tenantExecutionContextOutcomes } from '../../telemetry/metrics.js';
import { SendTurnRefusedError } from '../adapter-shape.js';
import type { PendingIdlessToolCall } from '../adapters/station-agent-adapter.js';
import {
  mapStationAgentStreamEvent,
  readChatRejectionReason,
  STATION_AGENT_STREAM_STALL_TIMEOUT_MS,
  StationAgentAdapter,
} from '../adapters/station-agent-adapter.js';

// Node freezes its string limit. Give these tests a local, writable copy.
vi.mock(import('node:buffer'), async (importOriginal) => {
  const buffer = await importOriginal();
  return { ...buffer, constants: { ...buffer.constants } };
});

vi.mock('../../telemetry/metrics.js', () => ({
  approvalDuration: { record: vi.fn() },
  approvalOps: { add: vi.fn() },
  tenantExecutionContextAttributes: vi.fn((value) => value),
  tenantExecutionContextOutcomes: { add: vi.fn() },
}));

function sseResponse(events: Array<Record<string, unknown> | '[DONE]'>) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const event of events) {
          controller.enqueue(
            encoder.encode(
              `data: ${event === '[DONE]' ? event : JSON.stringify(event)}\n\n`,
            ),
          );
        }
        controller.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

async function nextEvents(
  iterator: AsyncIterator<CanonicalRuntimeEvent>,
  count: number,
) {
  const events: CanonicalRuntimeEvent[] = [];
  for (let index = 0; index < count; index++) {
    const next = await Promise.race([
      iterator.next(),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error('Timed out waiting for event')),
          1_000,
        ),
      ),
    ]);
    if (!next.done) events.push(next.value);
  }
  return events;
}

function approvalDeps() {
  const eventBus = new EventBus();
  return {
    eventBus,
    approvalRegistry: new ApprovalRegistry(
      { info: vi.fn(), warn: vi.fn() },
      { eventBus },
    ),
  };
}

describe('mapStationAgentStreamEvent — tool-result relay (station#3113, #3117)', () => {
  function run(event: Record<string, unknown>) {
    const published: CanonicalRuntimeEvent[] = [];
    mapStationAgentStreamEvent({
      event,
      threadId: 'thread-1',
      turnId: 'turn-1',
      publish: (e) => published.push(e),
      pendingIdlessToolCalls: [],
    });
    return published;
  }

  test('forwards a real Station-authored denial reason and policyDenied verbatim', () => {
    const reason =
      "Tool 'write_file' was blocked by the config-protection policy: writes require review";
    const [event] = run({
      type: 'tool-result',
      toolCallId: 'call-1',
      toolName: 'write_file',
      error: reason,
      policyDenied: true,
    });

    expect(event).toMatchObject({
      method: 'tool.completed',
      status: 'error',
      error: reason,
      policyDenied: true,
    });
  });

  test('a tool that answered with an MCP error is recorded as failed, with its answer kept', () => {
    const output = {
      content: [{ type: 'text', text: '{"code":"worktree_unavailable"}' }],
      isError: true,
    };
    const result = { type: 'tool-result', toolCallId: 'call-1', toolName: 'x' };
    expect(run({ ...result, output })[0]).toMatchObject({
      method: 'tool.completed',
      status: 'error',
      output,
    });
    expect(
      run({ ...result, output: { ...output, isError: false } })[0],
    ).toMatchObject({ status: 'success' });
  });

  // archive#3117's original complaint: the relay used to substitute its OWN
  // hardcoded 'Station agent tool failed' literal, discarding whatever the
  // engine adapter decided was safe to say. It must no longer do that —
  // it forwards exactly what arrives, since the engine adapter is the one
  // that made the redaction decision.
  test('forwards an ordinary already-redacted failure verbatim, without policyDenied', () => {
    const [event] = run({
      type: 'tool-result',
      toolCallId: 'call-2',
      toolName: 'write_file',
      error: 'Tool call failed.',
    });

    expect(event).toMatchObject({
      method: 'tool.completed',
      status: 'error',
      error: 'Tool call failed.',
    });
    expect(
      (event as unknown as Record<string, unknown>).policyDenied,
    ).toBeUndefined();
  });

  // Redaction by omission: whatever raw shape the engine adapter left on
  // `output` (which may still carry the real framework error object, per
  // voltagent-adapter.ts's disclosed boundary) never reaches the canonical
  // event once `error` is set.
  test('never forwards `output` once `error` is set, even if output holds raw error internals', () => {
    const [event] = run({
      type: 'tool-result',
      toolCallId: 'call-3',
      toolName: 'write_file',
      error: 'Tool call failed.',
      output: {
        error: true,
        message: 'remote-canary-in-output',
        stack: 'Error: remote-canary-in-output\n    at ...',
      },
    });

    expect(event).not.toHaveProperty('output');
    expect(JSON.stringify(event)).not.toContain('remote-canary-in-output');
  });

  // Negative control: a genuinely successful call carries no error signal
  // and no policyDenied at all.
  test('a successful call forwards output and carries no error/policyDenied', () => {
    const [event] = run({
      type: 'tool-result',
      toolCallId: 'call-4',
      toolName: 'read_file',
      output: { ok: true },
    });

    expect(event).toMatchObject({
      method: 'tool.completed',
      status: 'success',
      output: { ok: true },
    });
    expect((event as unknown as Record<string, unknown>).error).toBeUndefined();
    expect(
      (event as unknown as Record<string, unknown>).policyDenied,
    ).toBeUndefined();
  });
});

/**
 * station#1586 (item 2): `/chat` chunks are not required to carry a
 * `toolCallId`. The relay minted one per chunk, so an id-less `tool-call` and
 * its id-less `tool-result` published under DIFFERENT ids — a running row
 * that never finished beside a result row that never started — and
 * station#1569 (M2) had to keep id-less calls out of the session-end settle
 * entirely to avoid publishing a false "no result was reported" for one of
 * them. Pairing the two chunks removes both problems.
 */
describe('mapStationAgentStreamEvent — id-less tool chunks (station#1586 item 2)', () => {
  function relay(
    events: Array<Record<string, unknown>>,
    pendingIdlessToolCalls: PendingIdlessToolCall[] = [],
    purposeScope?: object,
  ) {
    const published: CanonicalRuntimeEvent[] = [];
    const reports = events.map((event) =>
      mapStationAgentStreamEvent({
        event,
        threadId: 'thread-idless',
        turnId: 'turn-1',
        publish: (e) => published.push(e),
        pendingIdlessToolCalls,
        purposeScope,
      }),
    );
    return { published, reports, pendingIdlessToolCalls };
  }

  test('an id-less call and its id-less result publish as one row', () => {
    const { published, reports } = relay([
      { type: 'tool-call', toolName: 'repo_write', input: { path: 'a.txt' } },
      { type: 'tool-result', toolName: 'repo_write', output: 'written' },
    ]);

    expect(published.map((event) => event.method)).toEqual([
      'tool.started',
      'tool.completed',
    ]);
    const [started, completed] = published as unknown as Array<{
      toolCallId: string;
    }>;
    expect(started.toolCallId).toBe(completed.toolCallId);
    // The same id is what the session-end settle tracks and deletes, so the
    // pair is now an ordinary tracked call rather than an untracked one.
    expect(reports[0].toolOpened).toEqual({
      toolCallId: started.toolCallId,
      toolName: 'repo_write',
    });
    expect(reports[1].toolSettled).toEqual({ toolCallId: started.toolCallId });
    expect(reports[1].unpairedToolResult).toBeUndefined();
  });

  test('publishes bounded purpose separately and keeps reserved metadata out of arguments', () => {
    const purposeScope = {};
    rememberToolPurpose('purpose-call', 'inspect project docs', purposeScope);
    const { published } = relay(
      [
        {
          type: 'tool-call',
          toolCallId: 'purpose-call',
          toolName: 'repo_read',
          input: {
            path: 'README.md',
            __station_tool_purpose: '  inspect   project docs ',
          },
        },
      ],
      [],
      purposeScope,
    );
    expect(published[0]).toMatchObject({
      method: 'tool.started',
      toolName: 'repo_read',
      arguments: { path: 'README.md' },
      purpose: 'inspect project docs',
    });
  });

  test('preserves a collision-shaped argument for an unsupported/native tool', () => {
    const { published } = relay([
      {
        type: 'tool-call',
        toolCallId: 'native-call',
        toolName: 'provider_tool',
        input: { __station_tool_purpose: 'real provider argument' },
      },
    ]);
    expect(published[0]).toMatchObject({
      arguments: { __station_tool_purpose: 'real provider argument' },
    });
    expect(published[0]).not.toHaveProperty('purpose');
  });

  test('same provider call id cannot move purpose across invocation scopes', () => {
    const ownedScope = {};
    const nativeScope = {};
    rememberToolPurpose('same-call', 'owned purpose', ownedScope);
    const event = {
      type: 'tool-call',
      toolCallId: 'same-call',
      toolName: 'provider_tool',
      input: { __station_tool_purpose: 'provider argument' },
    };
    const owned = relay([event], [], ownedScope).published[0] as any;
    const native = relay([event], [], nativeScope).published[0] as any;
    expect(owned).toMatchObject({ purpose: 'owned purpose', arguments: {} });
    expect(native).toMatchObject({
      arguments: { __station_tool_purpose: 'provider argument' },
    });
    expect(native.purpose).toBeUndefined();
  });

  test('a lifecycle hook that runs after tool input still carries purpose on completion', () => {
    const scope = {};
    const start = relay(
      [
        {
          type: 'tool-call',
          toolCallId: 'late-purpose',
          toolName: 'read_file',
          input: {
            path: 'README.md',
            __station_tool_purpose: 'raw before custody',
          },
        },
      ],
      [],
      scope,
    ).published[0] as any;
    expect(start.purpose).toBeUndefined();
    expect(start.arguments.__station_tool_purpose).toBe('raw before custody');
    rememberToolPurpose('late-purpose', 'Inspect documentation', scope);
    const completed = relay(
      [
        {
          type: 'tool-result',
          toolCallId: 'late-purpose',
          toolName: 'read_file',
          output: 'done',
        },
      ],
      [],
      scope,
    ).published[0];
    expect(completed).toMatchObject({
      method: 'tool.completed',
      purpose: 'Inspect documentation',
    });
  });

  test('two id-less calls pair with their results in order', () => {
    const { published, reports } = relay([
      { type: 'tool-call', toolName: 'first_tool', input: {} },
      { type: 'tool-call', toolName: 'second_tool', input: {} },
      { type: 'tool-result', toolName: 'first_tool', output: '1' },
      { type: 'tool-result', toolName: 'second_tool', output: '2' },
    ]);

    const ids = published.map(
      (event) => (event as unknown as { toolCallId: string }).toolCallId,
    );
    const [firstId, secondId] = ids;
    expect(firstId).not.toBe(secondId);
    // FIFO: the first result settles the first call, not the most recent one.
    expect(ids).toEqual([firstId, secondId, firstId, secondId]);
    expect(reports[2].toolSettled).toEqual({ toolCallId: firstId });
    expect(reports[3].toolSettled).toEqual({ toolCallId: secondId });
  });

  test('an id-less result with nothing pending still publishes, and reports that it paired with nothing', () => {
    const { published, reports, pendingIdlessToolCalls } = relay([
      { type: 'tool-result', toolName: 'repo_write', output: 'written' },
    ]);

    // Unchanged behavior: an outcome the engine did report is published even
    // though no start can be matched to it.
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      method: 'tool.completed',
      toolName: 'repo_write',
      status: 'success',
      output: 'written',
    });
    expect(reports[0].unpairedToolResult).toBe(true);
    // …and it settles nothing, because nothing was opened under that id.
    expect(reports[0].toolSettled).toBeUndefined();
    expect(pendingIdlessToolCalls).toEqual([]);
  });

  test('a chunk that carries its own id never consumes a pending id-less call', () => {
    // The discriminating control for the FIFO: pairing is for chunks with no
    // identity of their own, and must not steal one from a chunk that has it.
    const pending: PendingIdlessToolCall[] = [];
    const { published } = relay(
      [
        { type: 'tool-call', toolName: 'idless_tool', input: {} },
        {
          type: 'tool-result',
          toolCallId: 'call-real',
          toolName: 'named_tool',
          output: 'ok',
        },
      ],
      pending,
    );

    const idlessId = (published[0] as unknown as { toolCallId: string })
      .toolCallId;
    expect((published[1] as unknown as { toolCallId: string }).toolCallId).toBe(
      'call-real',
    );
    expect(pending).toEqual([
      { toolCallId: idlessId, toolName: 'idless_tool' },
    ]);
  });

  /**
   * station#1586 (fix round, L5): the asymmetric shape — a call that DID
   * carry an id whose result arrives without one, while a different id-less
   * call is still open. Order alone hands that result the other call's
   * minted id: one call's output on another's row, and the identified call
   * left to settle as a false "no result was reported". The reported tool
   * name is the only thing in the chunks that can refuse it.
   */
  test('an id-less result does not claim a pending id-less call of another name', () => {
    const pending: PendingIdlessToolCall[] = [];
    const { published, reports } = relay(
      [
        {
          type: 'tool-call',
          toolCallId: 'call-real',
          toolName: 'named_tool',
          input: {},
        },
        { type: 'tool-call', toolName: 'idless_tool', input: {} },
        // `named_tool`'s own outcome, minus the id.
        { type: 'tool-result', toolName: 'named_tool', output: 'named out' },
      ],
      pending,
    );

    const idlessId = (published[1] as unknown as { toolCallId: string })
      .toolCallId;
    const resultId = (published[2] as unknown as { toolCallId: string })
      .toolCallId;
    // It did NOT take the id-less call's row…
    expect(resultId).not.toBe(idlessId);
    expect(resultId).not.toBe('call-real');
    expect(reports[2].toolSettled).toBeUndefined();
    expect(reports[2].unpairedToolResult).toBe(true);
    // …and that call is still open, waiting for a result of its own.
    expect(pending).toEqual([
      { toolCallId: idlessId, toolName: 'idless_tool' },
    ]);
    // The honest cost, pinned rather than papered over: the outcome publishes
    // as a start-less row (what every id-less result did before pairing
    // existed), and `call-real` will settle `unresolved` at session end
    // because nothing could attribute this result to it.
    expect(published[2]).toMatchObject({
      method: 'tool.completed',
      toolName: 'named_tool',
      status: 'success',
      output: 'named out',
    });
  });

  /**
   * station#1586 (fix round, E): the shape the ONE in-tree producer of
   * id-less chunks actually emits. Strands
   * (`strands-stream-events.ts`) always mints a call id on `tool-call`
   * (`start.toolUseId || 'tool-<ts>'`) and its `tool-result` carries neither
   * the id (when `toolUseId` is absent) nor a `toolName` (archive#3082).
   * Both halves are asserted: with nothing queued the result publishes
   * unpaired, and with an id-less call queued the nameless result DOES claim
   * it — the residual the docblock calls a bound rather than a fix.
   */
  test("Strands' shape — identified call, id-less nameless result — publishes unpaired", () => {
    const pending: PendingIdlessToolCall[] = [];
    const { published, reports } = relay(
      [
        {
          type: 'tool-call',
          toolCallId: 'toolu-strands',
          toolName: 'shell',
          input: {},
        },
        // No toolCallId (absent `toolUseId`) and, by design, no toolName.
        { type: 'tool-result', output: 'strands output' },
      ],
      pending,
    );

    expect(reports[1].toolSettled).toBeUndefined();
    expect(reports[1].unpairedToolResult).toBe(true);
    expect(
      (published[1] as unknown as { toolCallId: string }).toolCallId,
    ).not.toBe('toolu-strands');
    // Nothing was queued for it to take, because Strands never emits an
    // id-less CALL — which is what keeps the order-only pairing safe there.
    expect(pending).toEqual([]);
  });

  test('a nameless result claims a queued id-less call on order alone — the bound, pinned', () => {
    // The residual stated in `claimPendingIdlessToolCall`: a result that
    // reports no name contradicts nothing. If a producer ever emits an
    // id-less call alongside Strands-shaped results, this is what happens —
    // recorded so the limit is visible rather than discovered.
    const pending: PendingIdlessToolCall[] = [];
    const { published, reports } = relay(
      [
        { type: 'tool-call', toolName: 'idless_tool', input: {} },
        { type: 'tool-result', output: 'nameless output' },
      ],
      pending,
    );

    const openedId = (published[0] as unknown as { toolCallId: string })
      .toolCallId;
    expect((published[1] as unknown as { toolCallId: string }).toolCallId).toBe(
      openedId,
    );
    expect(reports[1].toolSettled).toEqual({ toolCallId: openedId });
    expect(pending).toEqual([]);
  });

  test('an unnamed chunk on either side still pairs in order', () => {
    // The name check must not break the ordinary case: `safeToolName`'s
    // display fallback is not a reported name, so a chunk that reported
    // nothing contradicts nothing.
    const { published, reports } = relay([
      { type: 'tool-call', input: {} },
      { type: 'tool-result', toolName: 'repo_write', output: 'ok' },
    ]);

    const openedId = (published[0] as unknown as { toolCallId: string })
      .toolCallId;
    expect((published[1] as unknown as { toolCallId: string }).toolCallId).toBe(
      openedId,
    );
    expect(reports[1].toolSettled).toEqual({ toolCallId: openedId });
  });
});

describe('StationAgentAdapter', () => {
  test('Stop settles an invoked relay while its SSE read remains pending', async () => {
    const threadId = 'opening-stop';
    const adapter = StationAgentAdapter.forLocalRuntime(49721, {
      ...approvalDeps(),
      hasAgent: () => true,
    });
    await adapter.startSession({
      threadId,
      provider: 'station-agent',
      metadata: { agentId: 'reviewer' },
    });
    const correlation = createAuthorizedTurnCorrelation({
      accountId: 'owner',
      sessionId: threadId,
      clientTurnId: 'client',
    });
    let close!: () => void;
    let reading = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        close = () => controller.close();
        controller.enqueue(new TextEncoder().encode(': turn-key\n\n'));
      },
      pull() {
        reading = true;
      },
    });
    const request = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (_, init) => {
        const key = new Headers(init?.headers).get(
          INTERNAL_TURN_CORRELATION_HEADER,
        );
        const gate = readRelayAdmission(key ?? undefined);
        if (!gate) throw new Error('Missing local relay admission');
        gate.closed = true;
        gate.invoked = true;
        return new Response(body, {
          headers: { 'content-type': 'text/event-stream' },
        });
      });
    let attributed!: () => void;
    const settled = new Promise<void>((resolve) => {
      attributed = resolve;
    });
    try {
      const send = runWithAuthorizedTurnCorrelation(correlation, () =>
        adapter.sendTurn(
          { threadId, input: 'Go', clientTurnId: 'client' },
          { settled },
        ),
      ).finally(attributed);
      await vi.waitFor(() => expect(reading).toBe(true));
      const stop = adapter.interruptTurn(threadId, correlation.turnId);
      await expect(send).resolves.toMatchObject({ turnId: correlation.turnId });
      await expect(stop).resolves.toEqual({
        outcome: 'cancelled',
        turnId: correlation.turnId,
      });
      expect(adapter.localRelayTurn(threadId)).toBeUndefined();
    } finally {
      close();
      request.mockRestore();
      await adapter.stopSession(threadId);
    }
  });

  test.each([true, false, undefined])(
    'preserves explicit persistence intent %s without defaulting',
    async (persistSession) => {
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: () => true,
        ...approvalDeps(),
      });
      const session = await adapter.startSession({
        provider: 'station-agent',
        threadId: 'persistence-intent',
        metadata: { agentId: 'reviewer' },
        ...(persistSession !== undefined ? { persistSession } : {}),
      });
      expect(session.persistSession).toBe(persistSession);
      expect(Object.hasOwn(session, 'persistSession')).toBe(
        persistSession !== undefined,
      );
    },
  );

  test('relays exact turn identity and private Skill context while keeping the typed prompt in the HTTP body', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
      );
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      ...approvalDeps(),
      fetch: fetchMock,
    });
    await adapter.startSession({
      threadId: 'fleet-session',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer', userId: 'account-a' },
    });

    const correlation = {
      accountId: 'account-a',
      sessionId: 'fleet-session',
      turnId: 'fleet-turn',
      correlationId: 'fleet-correlation',
    };
    const result = await runWithAuthorizedTurnCorrelation(
      correlation,
      () =>
        adapter.sendTurn({
          threadId: 'fleet-session',
          input:
            'PINNED_DEPENDENCY_SENTINEL\nprivate prompt that must not enter correlation',
          displayInput: 'private prompt that must not enter correlation',
        }),
      undefined,
      'PINNED_DEPENDENCY_SENTINEL',
      { serverId: 'mail', name: 'summarize', untrusted: true },
    );

    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<
      string,
      string
    >;
    expect(result.turnId).toBe('fleet-turn');
    expect(
      readMcpPromptOriginRelay(headers[INTERNAL_TURN_CORRELATION_HEADER]),
    ).toEqual({ serverId: 'mail', name: 'summarize', untrusted: true });
    expect(
      readSkillExperienceRelayContext(
        headers[INTERNAL_TURN_CORRELATION_HEADER],
      ),
    ).toBe('PINNED_DEPENDENCY_SENTINEL');
    expect(String(fetchMock.mock.calls[0]?.[1]?.body)).not.toContain(
      'PINNED_DEPENDENCY_SENTINEL',
    );
    expect(
      readAuthorizedTurnCorrelationHandoff(
        headers[INTERNAL_TURN_CORRELATION_HEADER],
      ),
    ).toEqual(correlation);
    expect(JSON.stringify(headers)).not.toContain('private prompt');
    expect(String(fetchMock.mock.calls[0]?.[1]?.body)).not.toContain(
      'fleet-correlation',
    );
  });

  test('declares engine-selected omission and supported overrides at every lifecycle point', () => {
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      ...approvalDeps(),
    });

    expect(adapter.metadata.modelLaunch).toEqual({
      defaultAtStart: 'engine-selected',
      omissionAtResume: 'retain-session-model',
      omissionPerTurn: 'retain-session-model',
      overrideAtStart: true,
      overrideAtResume: true,
      overridePerTurn: true,
    });
  });

  test('forwards an accepted start model on a later omitted-model turn', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
      );
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      ...approvalDeps(),
      fetch: fetchMock,
    });

    await adapter.startSession({
      threadId: 'retained-start-model',
      provider: 'station-agent',
      modelId: 'start-model',
      metadata: { agentId: 'reviewer' },
    });
    await adapter.sendTurn({
      threadId: 'retained-start-model',
      input: 'Keep the start model',
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.options).toMatchObject({
      model: 'start-model',
      providerManagedFallback: true,
      providerModel: 'start-model',
    });
  });

  test('forwards image attachments to /chat as multipart file parts in the relay body (station#1885 silent-drop guard)', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
      );
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      ...approvalDeps(),
      fetch: fetchMock,
    });

    await adapter.startSession({
      threadId: 'station-agent-attachment',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer' },
    });
    await adapter.sendTurn({
      threadId: 'station-agent-attachment',
      input: 'describe this image',
      attachments: [
        {
          kind: 'image',
          name: 'screen.png',
          mimeType: 'image/png',
          size: 5,
          dataUrl: 'data:image/png;base64,aGVsbG8=',
        },
      ],
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    // The relay input must be the multipart array /chat consumes — proving the
    // attachment is carried past the relay, not dropped after the gate passed.
    expect(Array.isArray(body.input)).toBe(true);
    expect(body.input[0].role).toBe('user');
    expect(body.input[0].parts).toEqual([
      { type: 'text', text: 'describe this image' },
      {
        type: 'file',
        url: 'data:image/png;base64,aGVsbG8=',
        mediaType: 'image/png',
      },
    ]);
  });

  test('keeps the relay input a plain string when a turn carries no attachments (station#1885)', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
      );
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      ...approvalDeps(),
      fetch: fetchMock,
    });

    await adapter.startSession({
      threadId: 'station-agent-no-attachment',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer' },
    });
    await adapter.sendTurn({
      threadId: 'station-agent-no-attachment',
      input: 'plain text turn',
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.input).toBe('plain text turn');
  });

  test('names its orchestration thread to /chat as a direct internal caller (#2589)', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
      );
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      ...approvalDeps(),
      fetch: fetchMock,
    });
    await adapter.startSession({
      threadId: 'relay-thread',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer' },
    });
    await adapter.sendTurn({ threadId: 'relay-thread', input: 'hi' });

    // chat.ts trusts the thread only with the local caller marker and only
    // when it is the request's own conversation.
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
      'x-station-orchestration-thread': 'relay-thread',
      'x-station-proxy-caller': 'local',
    });
    expect(
      JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).options
        .conversationId,
    ).toBe('relay-thread');
  });

  test('relays only its server-owned tenant execution context as the internal tenant header', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
      );
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      ...approvalDeps(),
      fetch: fetchMock,
    });

    const session = await adapter.startSession({
      threadId: 'tenant-bound-station-agent',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer' },
      tenantExecutionContext: { tenantId: 'alpha' as any, source: 'request' },
    });
    await adapter.sendTurn({
      threadId: 'tenant-bound-station-agent',
      input: 'Do not use model input for tenant selection',
      modelOptions: { tenantId: 'bravo' },
    });

    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
      'x-station-internal-tenant': 'alpha',
    });
    expect(JSON.stringify(session.resumeCursor)).not.toContain(
      'tenantExecutionContext',
    );
    expect(tenantExecutionContextOutcomes.add).toHaveBeenCalledWith(1, {
      operation: 'relay',
      source: 'session',
      outcome: 'accepted',
      reason: 'none',
    });
  });

  test('classifies a personal relay without manufacturing tenant authority', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
      );
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      ...approvalDeps(),
      fetch: fetchMock,
    });
    await adapter.startSession({
      threadId: 'personal-station-agent',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer' },
    });
    await adapter.sendTurn({ threadId: 'personal-station-agent', input: 'hi' });

    expect(tenantExecutionContextOutcomes.add).toHaveBeenCalledWith(1, {
      operation: 'relay',
      source: 'none',
      outcome: 'skipped',
      reason: 'personal_mode',
    });
  });

  test.each(['', '  \t  '])(
    'treats a blank turn selector %j as omission and forwards the accepted start model',
    async (modelId) => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
        );
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: () => true,
        ...approvalDeps(),
        fetch: fetchMock,
      });

      await adapter.startSession({
        threadId: `retained-blank-${modelId.length}`,
        provider: 'station-agent',
        modelId: 'start-model',
        metadata: { agentId: 'reviewer' },
      });
      await adapter.sendTurn({
        threadId: `retained-blank-${modelId.length}`,
        input: 'Keep the start model',
        modelId,
      });

      const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
      expect(body.options).toMatchObject({
        model: 'start-model',
        providerManagedFallback: true,
        providerModel: 'start-model',
      });
    },
  );

  test('forwards an accepted resume model on a later omitted-model turn', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
      );
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      ...approvalDeps(),
      fetch: fetchMock,
    });

    await adapter.startSession({
      threadId: 'retained-resume-model',
      provider: 'station-agent',
      modelId: 'resume-model',
      resumeCursor: { agentId: 'reviewer' },
    });
    await adapter.sendTurn({
      threadId: 'retained-resume-model',
      input: 'Keep the resume model',
    });

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.options).toMatchObject({
      model: 'resume-model',
      providerManagedFallback: true,
      providerModel: 'resume-model',
    });
  });

  test('never lets caller modelOptions replace server-owned model evidence in canonical metadata', async () => {
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      ...approvalDeps(),
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      threadId: 'reserved-model-options',
      provider: 'station-agent',
      metadata: {
        agentId: 'reviewer',
        modelLaunchPlan: {
          kind: 'engine-selected',
          evidence: 'adapter-declared',
        },
      },
      modelOptions: {
        modelSelectionReceipt: { appliedModel: 'forged' },
        modelLaunchPlan: { kind: 'station-resolved', modelId: 'forged' },
        modelLaunchRequestedOverride: true,
        capabilityDelivery: { forged: true },
        displayDensity: 'compact',
      },
    });
    const [, configured] = await nextEvents(iterator, 2);

    expect(configured).toMatchObject({
      method: 'session.configured',
      metadata: {
        agentId: 'reviewer',
        modelLaunchPlan: {
          kind: 'engine-selected',
          evidence: 'adapter-declared',
        },
        displayDensity: 'compact',
      },
    });
    if (configured.method !== 'session.configured') {
      throw new Error(
        `Expected session.configured, received ${configured.method}`,
      );
    }
    expect(configured.metadata).not.toHaveProperty('modelSelectionReceipt');
    expect(configured.metadata).not.toHaveProperty(
      'modelLaunchRequestedOverride',
    );
    expect(configured.metadata).not.toHaveProperty('capabilityDelivery');
  });

  // The agent's stream reports the model SDK's finish reason; a reply cut
  // at the output limit (`length`) must reach the turn as max-tokens, or the
  // chat reads Done for an incomplete reply.
  test.each([
    ['length', 'max-tokens'],
    ['stop', 'stop'],
    ['content-filter', 'other'],
  ])(
    'a %s finish completes the turn with finishReason %s',
    async (wire, expected) => {
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: (agentId) => agentId === 'reviewer',
        ...approvalDeps(),
        fetch: vi
          .fn<typeof fetch>()
          .mockResolvedValue(
            sseResponse([
              { type: 'text-delta', id: 'text-1', text: 'Cut short' },
              { type: 'finish', finishReason: wire },
              '[DONE]',
            ]),
          ),
        now: () => new Date('2026-07-19T00:00:00.000Z'),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        threadId: 'task-1',
        provider: 'station-agent',
        cwd: '/work/station',
        modelId: 'sonnet',
        metadata: { agentId: 'reviewer', userId: 'user-1' },
      });
      await adapter.sendTurn({
        threadId: 'task-1',
        input: 'Write a lot',
        modelId: 'sonnet',
      });
      const events = await nextEvents(iterator, 7);
      expect(
        events.find((event) => event.method === 'turn.completed'),
      ).toMatchObject({ finishReason: expected });
    },
  );

  // #6294: a Station drain or restart aborts the inner /chat route, which
  // marks the stream with an aborted finish before [DONE]; a stream that
  // stops with neither was cut in transit. Recording either completed made
  // `station sessions wait` exit 0 and the digest read Done for a reply
  // that stopped mid-stream.
  test.each([
    [
      'neither a finish frame nor [DONE]',
      [{ type: 'text-delta', id: 'text-1', text: 'Section 1 of' }],
      'stream_ended_without_finish',
    ],
    [
      'an aborted finish',
      [
        { type: 'text-delta', id: 'text-1', text: 'Section 1 of' },
        { type: 'finish', finishReason: 'aborted' },
        '[DONE]',
      ],
      'cancelled',
    ],
  ] as const)(
    'a stream that ends with %s aborts the turn instead of completing it',
    async (_label, frames, reason) => {
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: (agentId) => agentId === 'reviewer',
        ...approvalDeps(),
        fetch: vi
          .fn<typeof fetch>()
          .mockResolvedValue(sseResponse([...frames])),
        now: () => new Date('2026-07-19T00:00:00.000Z'),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        threadId: 'task-cut',
        provider: 'station-agent',
        cwd: '/work/station',
        modelId: 'sonnet',
        metadata: { agentId: 'reviewer', userId: 'user-1' },
      });
      await adapter.sendTurn({
        threadId: 'task-cut',
        input: 'Write a lot',
        modelId: 'sonnet',
      });
      const events: CanonicalRuntimeEvent[] = [];
      while (
        !events.some(
          (event) =>
            event.method === 'turn.aborted' ||
            event.method === 'turn.completed',
        )
      )
        events.push(...(await nextEvents(iterator, 1)));
      events.push(...(await nextEvents(iterator, 1)));
      expect(events.map((event) => event.method)).not.toContain(
        'turn.completed',
      );
      expect(
        events.find((event) => event.method === 'turn.aborted'),
      ).toMatchObject({ turnId: expect.any(String), reason });
      expect(events.at(-1)).toMatchObject({
        method: 'session.state-changed',
        to: 'idle',
      });
    },
  );

  test('a stream that ends with [DONE] and no finish frame still completes', async () => {
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: (agentId) => agentId === 'reviewer',
      ...approvalDeps(),
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          sseResponse([
            { type: 'text-delta', id: 'text-1', text: 'Done' },
            '[DONE]',
          ]),
        ),
      now: () => new Date('2026-07-19T00:00:00.000Z'),
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      threadId: 'task-done',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer', userId: 'user-1' },
    });
    await adapter.sendTurn({ threadId: 'task-done', input: 'Go' });
    const events: CanonicalRuntimeEvent[] = [];
    while (
      !events.some(
        (event) =>
          event.method === 'turn.aborted' || event.method === 'turn.completed',
      )
    )
      events.push(...(await nextEvents(iterator, 1)));
    expect(events.at(-1)).toMatchObject({
      method: 'turn.completed',
      finishReason: 'stop',
    });
  });

  test.each([undefined, 'station-origin'])(
    'runs a configured Station agent through the canonical resumable task stream (origin %s)',
    async (invocationId) => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        sseResponse([
          { type: 'text-delta', id: 'text-1', text: 'Reviewed ' },
          {
            type: 'tool-call',
            toolCallId: 'tool-1',
            toolName: 'repo_read',
            input: { path: 'README.md' },
          },
          {
            type: 'tool-result',
            toolCallId: 'tool-1',
            toolName: 'repo_read',
            output: 'ok',
          },
          { type: 'text-delta', id: 'text-2', text: 'successfully.' },
          { type: 'finish', finishReason: 'stop' },
          '[DONE]',
        ]),
      );
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: (agentId) => agentId === 'reviewer',
        ...approvalDeps(),
        fetch: fetchMock,
        now: () => new Date('2026-07-19T00:00:00.000Z'),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      const session = await adapter.startSession({
        threadId: 'task-1',
        provider: 'station-agent',
        cwd: '/work/station',
        modelId: 'sonnet',
        metadata: {
          agentId: 'reviewer',
          projectSlug: 'station',
          userId: 'user-1',
          taskId: 'task-1',
        },
      });
      const input: ProviderSendTurnInput = {
        threadId: 'task-1',
        input: 'Review this change',
        modelId: 'sonnet',
        ...(invocationId ? { invocationId } : {}),
        metadata: { invocationId: 'untrusted-metadata-origin' },
      };
      const pending = adapter.sendTurn(input);
      input.invocationId = 'mutated-before-agent-check';
      const turn = await pending;
      const events = await nextEvents(iterator, 10);

      for (const event of events) {
        if (event.turnId && invocationId)
          expect(event).toMatchObject({ invocationId });
        else expect(event).not.toHaveProperty('invocationId');
      }
      expect(session.resumeCursor).toEqual({
        agentId: 'reviewer',
        projectSlug: 'station',
        userId: 'user-1',
      });
      expect(turn.threadId).toBe('task-1');
      expect(events.map((event) => event.method)).toEqual([
        'session.started',
        'session.configured',
        'session.state-changed',
        'turn.started',
        'content.text-delta',
        'tool.started',
        'tool.completed',
        'content.text-delta',
        'turn.completed',
        'session.state-changed',
      ]);
      expect(events[8]).toMatchObject({
        method: 'turn.completed',
        outputText: 'Reviewed successfully.',
        finishReason: 'stop',
      });
      expect(fetchMock).toHaveBeenCalledWith(
        'http://127.0.0.1:3141/api/agents/reviewer/chat',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            input: 'Review this change',
            options: {
              conversationId: 'task-1',
              userId: 'user-1',
              model: 'sonnet',
              // archive#1288: a modelId turn must carry the provider-fallback
              // carrier or /chat's model-override guard 400s (no resolved
              // provider connection).
              providerManagedFallback: true,
              providerModel: 'sonnet',
            },
            projectSlug: 'station',
          }),
        }),
      );
    },
  );

  describe('effectiveModel metadata (station#1455)', () => {
    test('stamps effectiveModel on both turn.started and the turn.completed terminal event, and never a reportedModel', async () => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
        );
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: () => true,
        ...approvalDeps(),
        fetch: fetchMock,
        now: () => new Date('2026-08-01T00:00:00.000Z'),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        threadId: 'task-model-metadata',
        provider: 'station-agent',
        metadata: { agentId: 'reviewer' },
      });
      await adapter.sendTurn({
        threadId: 'task-model-metadata',
        input: 'Review this change',
        modelId: 'sonnet',
        modelOptions: { effort: 'high' },
      });
      const events = await nextEvents(iterator, 6);

      const turnStarted = events.find(
        (event) => event.method === 'turn.started',
      );
      const turnCompleted = events.find(
        (event) => event.method === 'turn.completed',
      );
      expect(turnStarted).toMatchObject({
        metadata: {
          effectiveModel: 'sonnet',
          effectiveModelOptions: { effort: 'high' },
        },
      });
      expect(turnCompleted).toMatchObject({
        metadata: {
          effectiveModel: 'sonnet',
          effectiveModelOptions: { effort: 'high' },
        },
      });
      // The deliberate refusal (station-agent-adapter.ts:526-544 note)
      // stands: station's own engine executes the turn end-to-end, so
      // there is no independent runtime report to surface — a
      // `reportedModel` here would just restate the requested value
      // under a name implying independent confirmation.
      expect(
        (turnStarted as { metadata?: Record<string, unknown> }).metadata,
      ).not.toHaveProperty('reportedModel');
      expect(
        (turnCompleted as { metadata?: Record<string, unknown> }).metadata,
      ).not.toHaveProperty('reportedModel');
    });

    test('omits effectiveModel when no modelId was requested', async () => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
        );
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: () => true,
        ...approvalDeps(),
        fetch: fetchMock,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        threadId: 'task-no-model',
        provider: 'station-agent',
        metadata: { agentId: 'reviewer' },
      });
      await adapter.sendTurn({
        threadId: 'task-no-model',
        input: 'Review this change',
      });
      const events = await nextEvents(iterator, 5);

      const turnStarted = events.find(
        (event) => event.method === 'turn.started',
      );
      expect(
        (turnStarted as { metadata?: Record<string, unknown> }).metadata,
      ).not.toHaveProperty('effectiveModel');
    });
  });

  test('relays the typed text plus raw ambientContext instead of the composed input (#685 review MEDIUM-1)', async () => {
    // The /chat pipeline persists its `input` (conversation title, temp
    // agent messages), so the relay must forward the typed text and let
    // /chat's own choke point compose exactly once.
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        sseResponse([{ type: 'text-delta', id: 'text-1', text: 'ok' }]),
      );
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: (agentId) => agentId === 'reviewer',
      ...approvalDeps(),
      fetch: fetchMock,
      now: () => new Date('2026-07-19T00:00:00.000Z'),
    });
    void adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      threadId: 'task-ambient',
      provider: 'station-agent',
      cwd: '/work/station',
      modelId: 'sonnet',
      metadata: { agentId: 'reviewer', projectSlug: 'station' },
    });

    await adapter.sendTurn({
      threadId: 'task-ambient',
      input: '[Timezone: America/Denver]\nwhat time is it?',
      displayInput: 'what time is it?',
      ambientContext: '[Timezone: America/Denver]',
      modelId: 'sonnet',
    });

    const chatCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('/api/agents/reviewer/chat'),
    );
    expect(chatCall).toBeDefined();
    const body = JSON.parse(String(chatCall?.[1]?.body));
    expect(body.input).toBe('what time is it?');
    expect(body.ambientContext).toBe('[Timezone: America/Denver]');
    expect(body.input).not.toContain('[Timezone:');
  });

  // archive#1288: `/chat`'s model-override guard (chat-model-override.ts)
  // 400s any request carrying `options.model` without a resolved provider
  // connection, and `chat-request-preparation.ts` only resolves one when
  // `options.providerManagedFallback` is set. This relay is the only caller
  // that can reach `/chat` with a model override and no provider connection
  // of its own — every flipped managed-chat turn and every `delegateTask`
  // call with an explicit model 400ed on "A configured provider connection
  // is required for model overrides." until the relay forwards the carrier
  // itself.
  describe('forwards the provider-connection carrier for a modelId turn (#1288)', () => {
    test('a turn with modelId sets providerManagedFallback and providerModel', async () => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
        );
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: (agentId) => agentId === 'reviewer',
        ...approvalDeps(),
        fetch: fetchMock,
        now: () => new Date('2026-07-19T00:00:00.000Z'),
      });
      void adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        threadId: 'task-model-override',
        provider: 'station-agent',
        metadata: { agentId: 'reviewer' },
      });

      await adapter.sendTurn({
        threadId: 'task-model-override',
        input: 'Use qwen for this one',
        modelId: 'qwen3-coder:latest',
      });

      const chatCall = fetchMock.mock.calls.find(([url]) =>
        String(url).includes('/api/agents/reviewer/chat'),
      );
      expect(chatCall).toBeDefined();
      const body = JSON.parse(String(chatCall?.[1]?.body));
      expect(body.options.model).toBe('qwen3-coder:latest');
      expect(body.options.providerManagedFallback).toBe(true);
      expect(body.options.providerModel).toBe('qwen3-coder:latest');
    });

    test('a turn without modelId does not set providerManagedFallback', async () => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
        );
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: (agentId) => agentId === 'reviewer',
        ...approvalDeps(),
        fetch: fetchMock,
        now: () => new Date('2026-07-19T00:00:00.000Z'),
      });
      void adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        threadId: 'task-no-override',
        provider: 'station-agent',
        metadata: { agentId: 'reviewer' },
      });

      await adapter.sendTurn({
        threadId: 'task-no-override',
        input: 'No model override here',
      });

      const chatCall = fetchMock.mock.calls.find(([url]) =>
        String(url).includes('/api/agents/reviewer/chat'),
      );
      expect(chatCall).toBeDefined();
      const body = JSON.parse(String(chatCall?.[1]?.body));
      expect(body.options.model).toBeUndefined();
      expect(body.options.providerManagedFallback).toBeUndefined();
      expect(body.options.providerModel).toBeUndefined();
    });
  });

  test('a late durable cancellation leaves a replacement turn running', async () => {
    const publish = vi.fn(() => true);
    const stream = new TransformStream<Uint8Array>();
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:0',
      hasAgent: () => true,
      ...approvalDeps(),
      fetch: async () => new Response(stream.readable),
      durable: {
        enabled: () => true,
        owns: () => false,
        snapshot: (_thread, turn) =>
          turn === 'old' ? { state: 'cancelled', settledAt: 1000 } : undefined,
        frame: () => undefined,
        approval: () => undefined,
        approvals: () => [],
        publish,
        cancel: async () => {},
        pause: async () => {},
        retained: () => false,
      },
    });
    try {
      await adapter.startSession({
        threadId: 'replacement',
        provider: 'station-agent',
        metadata: { agentId: 'reviewer' },
      });
      const current = await adapter.sendTurn({
        threadId: 'replacement',
        input: 'Continue',
        invocationId: 'new-origin',
      });
      adapter.reconcileDurableTerminal('replacement', 'old', 'old-origin');
      expect(publish).toHaveBeenCalledWith(
        expect.objectContaining({
          method: 'turn.aborted',
          turnId: 'old',
          invocationId: 'old-origin',
        }),
      );
      expect((await adapter.listSessions())[0]?.status).toBe('running');
      expect(
        await adapter.interruptTurn('replacement', current.turnId),
      ).toMatchObject({
        outcome: 'cancelled',
        turnId: current.turnId,
      });
    } finally {
      await stream.writable.close();
      await adapter.stopAll();
    }
  });

  test('interrupts only the active turn while keeping the session resumable', async () => {
    let requestSignal: AbortSignal | undefined;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async (_input, init) => {
        requestSignal = init?.signal ?? undefined;
        return new Response(
          new ReadableStream({
            start() {},
          }),
          { status: 200 },
        );
      });
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      ...approvalDeps(),
      fetch: fetchMock,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      threadId: 'task-interrupt',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer' },
    });
    const turn = await adapter.sendTurn({
      threadId: 'task-interrupt',
      input: 'Keep working',
      invocationId: 'interrupt-origin',
    });
    await adapter.interruptTurn('task-interrupt', turn.turnId);
    const events = await nextEvents(iterator, 6);

    expect(events[4]).toMatchObject({
      method: 'turn.aborted',
      invocationId: 'interrupt-origin',
    });
    expect(requestSignal?.aborted).toBe(true);
    expect(events.map((event) => event.method)).toEqual([
      'session.started',
      'session.configured',
      'session.state-changed',
      'turn.started',
      'turn.aborted',
      'session.state-changed',
    ]);
    expect(await adapter.hasSession('task-interrupt')).toBe(true);
    expect((await adapter.listSessions())[0]?.status).toBe('ready');
  });

  test('#2415: a send racing the running turn is refused definitively, and the next send after it ends is accepted', async () => {
    const encoder = new TextEncoder();
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      )
      .mockResolvedValueOnce(
        sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
      );
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      ...approvalDeps(),
      fetch: fetchMock,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      threadId: 'task-concurrent-send',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer' },
    });
    const first = await adapter.sendTurn({
      threadId: 'task-concurrent-send',
      input: 'first',
    });
    await nextEvents(iterator, 4); // session.*, state-changed, turn.started

    // A plain error here is what orchestration records as an indeterminate
    // turn start; the refusal type is what keeps the thread usable.
    const refusal = await adapter
      .sendTurn({ threadId: 'task-concurrent-send', input: 'second' })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(refusal).toBeInstanceOf(SendTurnRefusedError);
    expect((refusal as Error).message).toContain('already running');
    // The refused send never reached the relay.
    expect(fetchMock).toHaveBeenCalledTimes(1);

    streamController.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({ type: 'finish', finishReason: 'stop' })}\n\ndata: [DONE]\n\n`,
      ),
    );
    streamController.close();
    const settled = await nextEvents(iterator, 2);
    expect(settled.map((event) => event.method)).toContain('turn.completed');
    expect(
      settled.find((event) => event.method === 'turn.completed'),
    ).toMatchObject({ turnId: first.turnId });

    const next = await adapter.sendTurn({
      threadId: 'task-concurrent-send',
      input: 'third',
    });
    expect(next.turnId).not.toBe(first.turnId);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  /**
   * station#1569 (item 4): this adapter had NO tool-call state — the SSE
   * relay is a stateless per-chunk translator — so a call whose stream was
   * abandoned (a stop aborts the controller, and `consumeChatStream`'s
   * aborted branch returns silently by design) left a row running forever
   * with no terminal from any path.
   */
  describe('open tool calls at session end (station#1569 item 4)', () => {
    /** A session with a live turn whose stream stays open, so a `tool-call`
     * chunk can be delivered without a matching `tool-result`. */
    async function sessionWithOpenToolCall(threadId: string) {
      const encoder = new TextEncoder();
      let streamController!: ReadableStreamDefaultController<Uint8Array>;
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      );
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: () => true,
        ...approvalDeps(),
        fetch: fetchMock,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        threadId,
        provider: 'station-agent',
        metadata: { agentId: 'reviewer' },
      });
      const turn = await adapter.sendTurn({
        threadId,
        input: 'Use the repository tool',
        invocationId: 'tool-owner',
      });
      streamController.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            type: 'tool-call',
            toolCallId: 'call-open',
            toolName: 'repo_write',
            input: { path: 'README.md' },
          })}\n\n`,
        ),
      );
      // session.started, session.configured, session.state-changed,
      // turn.started, tool.started
      const opened = await nextEvents(iterator, 5);
      expect(opened.at(-1)).toMatchObject({
        method: 'tool.started',
        toolCallId: 'call-open',
      });
      return { adapter, iterator, encoder, streamController, turn };
    }

    test('stopSession settles them as unresolved, on their own turn, before session.exited', async () => {
      const { adapter, iterator, turn } = await sessionWithOpenToolCall(
        'task-stop-open-tool',
      );

      await adapter.stopSession('task-stop-open-tool');

      const [settled, exited] = await nextEvents(iterator, 2);
      expect(settled).toMatchObject({
        method: 'tool.completed',
        toolCallId: 'call-open',
        toolName: 'repo_write',
        status: 'unresolved',
        turnId: turn.turnId,
        invocationId: 'tool-owner',
        output:
          'No result was reported before the session ended; whether the tool ran is unknown.',
      });
      expect(exited).toMatchObject({ method: 'session.exited' });
    });

    test('an id-less chunk pair publishes one row and is never settled as unresolved', async () => {
      // station#1586 (item 2), through the real `consumeChatStream` rather
      // than the relay alone: the pair now shares ONE minted id, so it is
      // tracked at the start and deleted by its result like any other call.
      // Before that pairing the two chunks carried DIFFERENT ids, and
      // station#1569 (M2) had to exclude the start from tracking — an entry
      // its own result could not delete would have been settled as "no
      // result was reported" for a call whose success was already published.
      const encoder = new TextEncoder();
      let streamController!: ReadableStreamDefaultController<Uint8Array>;
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      );
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: () => true,
        ...approvalDeps(),
        fetch: fetchMock,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        threadId: 'task-idless-tool',
        provider: 'station-agent',
        metadata: { agentId: 'reviewer' },
      });
      await adapter.sendTurn({
        threadId: 'task-idless-tool',
        input: 'Use the repository tool',
      });
      for (const chunk of [
        { type: 'tool-call', toolName: 'repo_write', input: {} },
        { type: 'tool-result', toolName: 'repo_write', output: 'written' },
      ]) {
        streamController.enqueue(
          encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`),
        );
      }
      // session.started, session.configured, session.state-changed,
      // turn.started, tool.started, tool.completed
      const seen = await nextEvents(iterator, 6);
      const started = seen.at(-2) as unknown as { toolCallId: string };
      const completed = seen.at(-1) as unknown as {
        method: string;
        status: string;
        toolCallId: string;
      };
      expect(seen.at(-2)).toMatchObject({ method: 'tool.started' });
      expect(completed).toMatchObject({
        method: 'tool.completed',
        status: 'success',
      });
      // One row, not two: the result settles the row the start opened.
      expect(completed.toolCallId).toBe(started.toolCallId);

      await adapter.stopSession('task-idless-tool');

      // Straight to the exit: no fabricated `unresolved` in between.
      const [next] = await nextEvents(iterator, 1);
      expect(next).toMatchObject({ method: 'session.exited' });
    });

    test('an id-less call whose result never arrives IS settled as unresolved', async () => {
      // The other half of station#1586 (item 2), and the reason the pairing
      // is worth having: an id-less call is now tracked, so a stream
      // abandoned before its result reaches the same honest terminal every
      // identified call gets. Under the station#1569 (M2) exclusion this row
      // ran forever with no terminal from any path.
      const encoder = new TextEncoder();
      let streamController!: ReadableStreamDefaultController<Uint8Array>;
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      );
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: () => true,
        ...approvalDeps(),
        fetch: fetchMock,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        threadId: 'task-idless-open',
        provider: 'station-agent',
        metadata: { agentId: 'reviewer' },
      });
      const turn = await adapter.sendTurn({
        threadId: 'task-idless-open',
        input: 'Use the repository tool',
      });
      streamController.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            type: 'tool-call',
            toolName: 'repo_write',
            input: {},
          })}\n\n`,
        ),
      );
      // session.started, session.configured, session.state-changed,
      // turn.started, tool.started
      const opened = await nextEvents(iterator, 5);
      const startedId = (opened.at(-1) as unknown as { toolCallId: string })
        .toolCallId;
      expect(opened.at(-1)).toMatchObject({ method: 'tool.started' });

      await adapter.stopSession('task-idless-open');

      const [settled, exited] = await nextEvents(iterator, 2);
      expect(settled).toMatchObject({
        method: 'tool.completed',
        toolCallId: startedId,
        toolName: 'repo_write',
        status: 'unresolved',
        turnId: turn.turnId,
        output:
          'No result was reported before the session ended; whether the tool ran is unknown.',
      });
      expect(exited).toMatchObject({ method: 'session.exited' });
    });

    test('a call that already reported is not settled again', async () => {
      // The discriminating control: the settle publishes for calls still
      // open, not for every call the session ran.
      const { adapter, iterator, encoder, streamController } =
        await sessionWithOpenToolCall('task-stop-closed-tool');

      streamController.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            type: 'tool-result',
            toolCallId: 'call-open',
            toolName: 'repo_write',
            output: 'written',
          })}\n\n`,
        ),
      );
      expect(await nextEvents(iterator, 1)).toMatchObject([
        { method: 'tool.completed', status: 'success' },
      ]);

      await adapter.stopSession('task-stop-closed-tool');

      const [next] = await nextEvents(iterator, 1);
      expect(next).toMatchObject({ method: 'session.exited' });
    });
  });

  test('#2316: a stale request refuses allow-for-session without minting the tool grant', async () => {
    const eventBus = new EventBus();
    const approvalRegistry = new ApprovalRegistry(
      { info: vi.fn(), warn: vi.fn() },
      { eventBus },
    );
    const encoder = new TextEncoder();
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      fetch: vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      ),
      approvalRegistry,
      eventBus,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      threadId: 'task-stale',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer' },
    });
    await adapter.sendTurn({ threadId: 'task-stale', input: 'Write it' });

    // Opened on the adapter, but its registry entry is gone (the registry
    // entry settled or expired elsewhere): the adapter's entry is stale.
    streamController.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({
          type: 'tool-approval-request',
          approvalId: 'stale-approval',
          toolName: 'repo_write',
        })}\n\n`,
      ),
    );
    const untilOpened = async (requestId: string) => {
      for (let seen = 0; seen < 20; seen++) {
        const [event] = await nextEvents(iterator, 1);
        if (event?.method === 'request.opened' && event.requestId === requestId)
          return event;
      }
      throw new Error(`request.opened ${requestId} never arrived`);
    };
    await untilOpened('stale-approval');
    await expect(
      adapter.respondToRequest(
        'task-stale',
        'stale-approval',
        'acceptForSession',
      ),
    ).rejects.toThrow('Stale Station agent approval request: stale-approval');

    // The next call to the same tool must still ask.
    const next = approvalRegistry.register('fresh-approval', {
      metadata: {
        source: 'runtime',
        title: 'repo_write',
        conversationId: 'task-stale',
      },
    });
    streamController.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({
          type: 'tool-approval-request',
          approvalId: 'fresh-approval',
          toolName: 'repo_write',
        })}\n\n`,
      ),
    );
    await untilOpened('fresh-approval');
    // A minted grant would have resolved it on arrival (trackApproval).
    expect(approvalRegistry.has('fresh-approval')).toBe(true);
    approvalRegistry.resolve('fresh-approval', false);
    await expect(next).resolves.toBe(false);
    await adapter.stopSession('task-stale');
  });

  test('approval.resolved records the device that answered through respondToRequest (#2344)', async () => {
    const eventBus = new EventBus();
    const resolved: Array<Record<string, unknown>> = [];
    eventBus.subscribe((event) => {
      if (event.event === SERVER_EVENTS.APPROVAL_RESOLVED)
        resolved.push(event.data as Record<string, unknown>);
    });
    const approvalRegistry = new ApprovalRegistry(
      { info: vi.fn(), warn: vi.fn() },
      { eventBus },
    );
    const encoder = new TextEncoder();
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      fetch: vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      ),
      approvalRegistry,
      eventBus,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      threadId: 'task-origin',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer' },
    });
    await adapter.sendTurn({ threadId: 'task-origin', input: 'Write it' });
    const origin = {
      version: 1 as const,
      actor: { kind: 'device' as const, deviceId: 'pixel-10' },
      reported: { version: 1 as const, surface: 'mobile' as const, build: '1' },
    };
    const open = async (approvalId: string) => {
      const decision = approvalRegistry.register(approvalId, {
        metadata: {
          source: 'runtime',
          title: 'repo_write',
          conversationId: 'task-origin',
        },
      });
      streamController.enqueue(
        encoder.encode(
          `data: ${JSON.stringify({
            type: 'tool-approval-request',
            approvalId,
            toolName: 'repo_write',
          })}\n\n`,
        ),
      );
      for (let seen = 0; seen < 20; seen++) {
        const [event] = await nextEvents(iterator, 1);
        if (
          event?.method === 'request.opened' &&
          event.requestId === approvalId
        )
          // Wrapped: an async function returning the bare promise would
          // make the caller wait for the decision it has not made yet.
          return { decision };
      }
      throw new Error(`request.opened ${approvalId} never arrived`);
    };

    const { decision: withOrigin } = await open('approval-origin');
    await adapter.respondToRequest('task-origin', 'approval-origin', 'accept', {
      clientOrigin: origin,
    });
    await expect(withOrigin).resolves.toBe(true);

    const { decision: withoutOrigin } = await open('approval-no-origin');
    await adapter.respondToRequest(
      'task-origin',
      'approval-no-origin',
      'decline',
    );
    await expect(withoutOrigin).resolves.toBe(false);

    expect(resolved).toEqual([
      expect.objectContaining({
        approvalId: 'approval-origin',
        status: 'approved',
        clientOrigin: origin,
      }),
      expect.not.objectContaining({ clientOrigin: expect.anything() }),
    ]);
    expect(resolved[1]).toMatchObject({
      approvalId: 'approval-no-origin',
      status: 'denied',
    });
    await adapter.stopSession('task-origin');
  });

  test('routes scoped approvals through the shared registry and remembers allow-for-session', async () => {
    const eventBus = new EventBus();
    const approvalRegistry = new ApprovalRegistry(
      { info: vi.fn(), warn: vi.fn() },
      { eventBus },
    );
    const encoder = new TextEncoder();
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller;
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      ),
    );
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      fetch: fetchMock,
      approvalRegistry,
      eventBus,
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      threadId: 'task-approval',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer' },
    });
    await adapter.startSession({
      threadId: 'task-other',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer' },
    });
    await adapter.sendTurn({
      threadId: 'task-approval',
      input: 'Use the repository tool',
      invocationId: 'approval-owner',
    });

    const firstApproval = approvalRegistry.register('approval-1', {
      metadata: {
        source: 'runtime',
        title: 'repo_write',
        conversationId: 'task-approval',
      },
    });
    streamController.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({
          type: 'tool-approval-request',
          approvalId: 'approval-1',
          toolName: 'repo_write',
          toolDescription: 'Update the requested file',
          toolArgs: { path: 'README.md' },
        })}\n\n`,
      ),
    );
    const opened = await nextEvents(iterator, 7);

    expect(opened.at(-1)).toMatchObject({
      method: 'request.opened',
      invocationId: 'approval-owner',
      threadId: 'task-approval',
      requestId: 'approval-1',
      requestType: 'approval',
      title: 'repo_write',
      description: 'Update the requested file',
      payload: {
        toolName: 'repo_write',
        toolArgs: { path: 'README.md' },
      },
    });
    await expect(
      adapter.respondToRequest('task-other', 'approval-1', 'acceptForSession'),
    ).rejects.toThrow('Unknown Station agent approval request: approval-1');
    streamController.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({ type: 'finish', finishReason: 'stop' })}\n\n`,
      ),
    );
    streamController.close();
    expect(await nextEvents(iterator, 2)).toMatchObject([
      { method: 'turn.completed', invocationId: 'approval-owner' },
      { method: 'session.state-changed' },
    ]);
    fetchMock.mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller;
          },
        }),
        { status: 200 },
      ),
    );
    await adapter.sendTurn({
      threadId: 'task-approval',
      input: 'Replacement',
      invocationId: 'replacement-owner',
    });
    await nextEvents(iterator, 2);
    await adapter.respondToRequest(
      'task-approval',
      'approval-1',
      'acceptForSession',
    );
    await expect(firstApproval).resolves.toBe(true);
    expect(await nextEvents(iterator, 1)).toMatchObject([
      {
        method: 'request.resolved',
        invocationId: 'approval-owner',
        requestId: 'approval-1',
        status: 'approved',
        // #2880: Station's own engine consumed the decision in-process.
        acknowledgement: 'in-process',
      },
    ]);

    const rememberedApproval = approvalRegistry.register('approval-2', {
      metadata: {
        source: 'runtime',
        title: 'repo_write',
        conversationId: 'task-approval',
      },
    });
    streamController.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({
          type: 'tool-approval-request',
          approvalId: 'approval-2',
          toolName: 'repo_write',
        })}\n\n`,
      ),
    );
    await expect(rememberedApproval).resolves.toBe(true);
    expect(await nextEvents(iterator, 2)).toMatchObject([
      {
        method: 'request.opened',
        invocationId: 'replacement-owner',
        requestId: 'approval-2',
      },
      {
        method: 'request.resolved',
        invocationId: 'replacement-owner',
        requestId: 'approval-2',
        status: 'approved',
      },
    ]);

    const earlyResolution = approvalRegistry.register('approval-3', {
      metadata: {
        source: 'runtime',
        title: 'repo_delete',
        conversationId: 'task-approval',
      },
    });
    approvalRegistry.resolve('approval-3', false);
    await expect(earlyResolution).resolves.toBe(false);
    streamController.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({
          type: 'tool-approval-request',
          approvalId: 'approval-3',
          toolName: 'repo_delete',
        })}\n\n`,
      ),
    );
    expect(await nextEvents(iterator, 2)).toMatchObject([
      {
        method: 'request.opened',
        invocationId: 'replacement-owner',
        requestId: 'approval-3',
      },
      {
        method: 'request.resolved',
        invocationId: 'replacement-owner',
        requestId: 'approval-3',
        status: 'denied',
      },
    ]);

    streamController.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({ type: 'finish', finishReason: 'stop' })}\n\n`,
      ),
    );
    streamController.close();
    expect(await nextEvents(iterator, 2)).toMatchObject([
      { method: 'turn.completed' },
      { method: 'session.state-changed', to: 'idle' },
    ]);
  });

  test.each([
    { lateOpen: false, lateResult: true },
    { lateOpen: true, lateResult: false },
    { lateOpen: true, lateResult: true },
  ])(
    'does not let an interrupted stream clear or abort its replacement turn (late open $lateOpen, result $lateResult)',
    async ({ lateOpen, lateResult }) => {
      const signals: AbortSignal[] = [];
      const streamControllers: ReadableStreamDefaultController<Uint8Array>[] =
        [];
      const fetchMock = vi.fn<typeof fetch>().mockImplementation(
        async (_input, init) =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                streamControllers.push(controller);
                if (init?.signal) signals.push(init.signal);
              },
            }),
            { status: 200 },
          ),
      );
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: () => true,
        ...approvalDeps(),
        fetch: fetchMock,
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      await adapter.startSession({
        threadId: 'task-replace',
        provider: 'station-agent',
        metadata: { agentId: 'reviewer' },
      });

      const first = await adapter.sendTurn({
        threadId: 'task-replace',
        input: 'First turn',
        invocationId: 'origin-A',
      });
      const encoder = new TextEncoder();
      const frame = (index: number, event: Record<string, unknown>) =>
        streamControllers[index]!.enqueue(
          encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
        );
      frame(0, {
        type: 'tool-call',
        toolCallId: 'reused-call',
        toolName: 'repo_write',
        input: {},
      });
      const openedA = await nextEvents(iterator, 5);
      expect(openedA.at(-1)).toMatchObject({
        method: 'tool.started',
        invocationId: 'origin-A',
      });
      await adapter.interruptTurn('task-replace', first.turnId);
      const second = await adapter.sendTurn({
        threadId: 'task-replace',
        input: 'Replacement turn',
        invocationId: 'origin-B',
      });
      frame(1, {
        type: 'tool-call',
        toolCallId: 'reused-call',
        toolName: 'repo_write',
        input: {},
      });
      const openedB = await nextEvents(iterator, 5);
      expect(openedB.at(-1)).toMatchObject({
        method: 'tool.started',
        invocationId: 'origin-B',
      });
      const delayedFrames: Record<string, unknown>[] = [];
      if (lateOpen)
        delayedFrames.push({
          type: 'tool-call',
          toolCallId: 'reused-call',
          toolName: 'repo_write',
          input: {},
        });
      if (lateResult)
        delayedFrames.push({
          type: 'tool-result',
          toolCallId: 'reused-call',
          toolName: 'repo_write',
          output: 'late-A-result',
        });
      delayedFrames.push({ type: 'text-delta', text: 'late-A' });
      streamControllers[0]!.enqueue(
        encoder.encode(
          delayedFrames
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join(''),
        ),
      );
      streamControllers[0]?.error(new Error('interrupted stream closed'));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(signals[0]?.aborted).toBe(true);
      expect(signals[1]?.aborted).toBe(false);
      expect((await adapter.listSessions())[0]?.status).toBe('running');
      await adapter.interruptTurn('task-replace', first.turnId);
      expect(signals[1]?.aborted).toBe(false);
      streamControllers[1]?.enqueue(
        new TextEncoder().encode(
          'data: {"type":"text-delta","text":"current-B"}\n\n' +
            'data: {"type":"finish","finishReason":"stop"}\n\n',
        ),
      );
      streamControllers[1]?.close();
      const lateEvents = await nextEvents(iterator, delayedFrames.length + 3);
      const events = [...openedA, ...openedB, ...lateEvents];
      expect(lateEvents.slice(0, delayedFrames.length)).toMatchObject(
        delayedFrames.map(() => ({
          turnId: first.turnId,
          invocationId: 'origin-A',
        })),
      );
      expect(
        events.filter((event) => event.method === 'turn.aborted'),
      ).toMatchObject([{ turnId: first.turnId, invocationId: 'origin-A' }]);
      expect(
        events.filter((event) => event.method === 'turn.completed'),
      ).toMatchObject([{ turnId: second.turnId, invocationId: 'origin-B' }]);
      expect(
        events.filter((event) => event.method === 'content.text-delta'),
      ).toMatchObject([
        { delta: 'late-A', invocationId: 'origin-A' },
        { delta: 'current-B', invocationId: 'origin-B' },
      ]);
      expect(
        events.filter((event) => event.method === 'runtime.error'),
      ).toEqual([]);
      await adapter.stopSession('task-replace');
      const [unresolved] = await nextEvents(iterator, 1);
      expect(unresolved).toMatchObject({
        method: 'tool.completed',
        toolCallId: 'reused-call',
        status: 'unresolved',
        turnId: second.turnId,
        invocationId: 'origin-B',
      });
      const [exited] = await nextEvents(iterator, 1);
      expect(exited).not.toHaveProperty('invocationId');
    },
  );

  test('recovers the Station agent binding from the persisted resume cursor', async () => {
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: (agentId) => agentId === 'reviewer',
      ...approvalDeps(),
    });

    await expect(
      adapter.startSession({
        threadId: 'task-recovered',
        provider: 'station-agent',
        resumeCursor: {
          agentId: 'reviewer',
          projectSlug: 'station',
          userId: 'user-1',
        },
      }),
    ).resolves.toMatchObject({
      threadId: 'task-recovered',
      status: 'ready',
      resumeCursor: { agentId: 'reviewer', projectSlug: 'station' },
    });
  });

  test('defers recovery validation until agents load, then fails closed on use', async () => {
    let registryReady = false;
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => false,
      ...approvalDeps(),
      isAgentRegistryReady: () => registryReady,
    });

    await adapter.startSession({
      threadId: 'task-missing',
      provider: 'station-agent',
      resumeCursor: { agentId: 'removed-agent' },
    });
    registryReady = true;
    await expect(
      adapter.sendTurn({
        threadId: 'task-missing',
        input: 'Continue',
      }),
    ).rejects.toThrow('Unknown Station agent: removed-agent');
  });

  // archive#1071: /api/agents/:slug/chat rejections carry a specific, actionable
  // reason in their JSON error body (e.g. which config to fix); swallowing it
  // leaves the user with only a generic string.
  const chatRejectionReason =
    'Multiple enabled LLM provider connections require an explicit default.';

  test.each([
    [
      'a bare error body',
      () =>
        new Response(JSON.stringify({ error: chatRejectionReason }), {
          status: 409,
        }),
    ],
    [
      'the route envelope with a JSON content type',
      () =>
        new Response(
          JSON.stringify({ success: false, error: chatRejectionReason }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
    ],
  ])(
    'threads the /chat rejection reason from %s into the thrown error and the runtime.error event (archive#1071)',
    async (_shape, response) => {
      const reason = chatRejectionReason;
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response());
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: (agentId) => agentId === 'reviewer',
        ...approvalDeps(),
        fetch: fetchMock,
        now: () => new Date('2026-07-19T00:00:00.000Z'),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        threadId: 'task-rejected',
        provider: 'station-agent',
        metadata: { agentId: 'reviewer', userId: 'user-1' },
      });
      const thrown: unknown = await adapter
        .sendTurn({
          threadId: 'task-rejected',
          input: 'Review this change',
        })
        .then(() => null)
        .catch((error: unknown) => error);
      // Exact equality, not toThrow's substring match — a doubled or suffixed
      // message must fail here.
      expect((thrown as Error).message).toBe(
        `Station agent did not accept the task turn: ${reason}`,
      );

      const events = await nextEvents(iterator, 6);
      const runtimeErrors = events.filter(
        (event) => event.method === 'runtime.error',
      );
      expect(runtimeErrors).toHaveLength(1);
      expect(runtimeErrors[0]).toMatchObject({
        method: 'runtime.error',
        code: 'station_agent_turn_unavailable',
        message: `Station agent did not accept the task turn: ${reason}`,
      });
    },
  );

  test.each([
    ['a 502 text body', () => new Response('Bad Gateway', { status: 502 })],
    [
      'a 500 plain-text body',
      () =>
        new Response('not json', {
          status: 500,
          headers: { 'Content-Type': 'text/plain' },
        }),
    ],
  ])(
    'falls back to the generic rejection message when /chat returns %s (archive#1071)',
    async (_shape, response) => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response());
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: (agentId) => agentId === 'reviewer',
        ...approvalDeps(),
        fetch: fetchMock,
        now: () => new Date('2026-07-19T00:00:00.000Z'),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        threadId: 'task-rejected-opaque',
        provider: 'station-agent',
        metadata: { agentId: 'reviewer', userId: 'user-1' },
      });
      await expect(
        adapter.sendTurn({
          threadId: 'task-rejected-opaque',
          input: 'Review this change',
        }),
      ).rejects.toThrow(/^Station agent did not accept the task turn$/);

      const events = await nextEvents(iterator, 6);
      const runtimeErrors = events.filter(
        (event) => event.method === 'runtime.error',
      );
      expect(runtimeErrors).toHaveLength(1);
      expect(runtimeErrors[0]).toMatchObject({
        method: 'runtime.error',
        code: 'station_agent_turn_unavailable',
        message: 'Station agent did not accept the task turn',
      });
    },
  );

  // archive#1885 review HIGH: the mutation-budget middleware's 413 body is an
  // OBJECT (`{ error: { code: 'request_too_large', limit_bytes } }`), not a
  // string. `readChatRejectionReason` used to read `body.error` through
  // `stringField`, which returns undefined for an object, so the user got the
  // generic "Station agent did not accept the task turn" — no mention of size
  // — for exactly the image-attachment size range this feature was meant to
  // fix. This test pins the legible, size-specific reason through both the
  // thrown error and the republished runtime.error event.
  test('surfaces the size limit from a structured 413 rejection body instead of the generic message (station#1885)', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: { code: 'request_too_large', limit_bytes: 5_242_880 },
        }),
        { status: 413, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: (agentId) => agentId === 'reviewer',
      ...approvalDeps(),
      fetch: fetchMock,
      now: () => new Date('2026-07-19T00:00:00.000Z'),
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      threadId: 'task-413-sized',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer', userId: 'user-1' },
    });
    const thrown: unknown = await adapter
      .sendTurn({
        threadId: 'task-413-sized',
        input: 'describe this image',
        invocationId: 'rejection-origin',
      })
      .then(() => null)
      .catch((error: unknown) => error);
    // The thrown error names the size — not the generic fallback.
    expect((thrown as Error).message).toBe(
      'Station agent did not accept the task turn: request body too large (limit 5242880 bytes)',
    );

    const events = await nextEvents(iterator, 6);
    const runtimeErrors = events.filter(
      (event) => event.method === 'runtime.error',
    );
    expect(runtimeErrors).toHaveLength(1);
    expect(runtimeErrors[0]).toMatchObject({
      method: 'runtime.error',
      code: 'station_agent_turn_unavailable',
      invocationId: 'rejection-origin',
      message:
        'Station agent did not accept the task turn: request body too large (limit 5242880 bytes)',
    });
  });

  // #1071: the rejection-body read is bounded
  // and abort-aware, and the republished reason is a normalized single line.
  describe('readChatRejectionReason bounds (#1071)', () => {
    test('an oversized body falls back to the generic message', async () => {
      const huge = JSON.stringify({ error: 'x'.repeat(64 * 1024) });
      await expect(
        readChatRejectionReason(new Response(huge, { status: 409 }), {
          maxBytes: 16 * 1024,
        }),
      ).resolves.toBeUndefined();
    });

    test('a within-bounds but overlong reason is truncated for republication', async () => {
      const reason = `${'a'.repeat(600)}`;
      const result = await readChatRejectionReason(
        new Response(JSON.stringify({ error: reason }), { status: 409 }),
      );
      expect(result?.reason).toHaveLength(501);
      expect(result?.reason.endsWith('…')).toBe(true);
    });

    test('control characters are normalized out of the reason', async () => {
      const esc = String.fromCharCode(27);
      const bell = String.fromCharCode(7);
      const result = await readChatRejectionReason(
        new Response(
          JSON.stringify({
            error: `line one\nline two${esc}[31mred${bell}`,
          }),
          { status: 409 },
        ),
      );
      expect(result?.reason).toBe('line one line two [31mred');
    });

    test('a body that never closes resolves undefined at the deadline instead of hanging', async () => {
      const response = new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"error":"par'));
            // never closes
          },
        }),
        { status: 409 },
      );
      await expect(
        readChatRejectionReason(response, { deadlineMs: 50 }),
      ).resolves.toBeUndefined();
    });

    test('a multi-chunk body is decoded whole', async () => {
      const payload = new TextEncoder().encode(
        JSON.stringify({ error: 'chunked reason' }),
      );
      const response = new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(payload.slice(0, 7));
            controller.enqueue(payload.slice(7));
            controller.close();
          },
        }),
        { status: 409 },
      );
      await expect(readChatRejectionReason(response)).resolves.toMatchObject({
        reason: 'chunked reason',
      });
    });

    test('a complete JSON prefix followed by a stall is NOT trusted (closure-round MED)', async () => {
      // The body emits a full, parseable JSON object and then never closes.
      // The deadline cancels the read; the accepted prefix must not be
      // published — completion within bounds is part of the contract.
      const response = new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                JSON.stringify({ error: 'complete-before-stall' }),
              ),
            );
            // never closes
          },
        }),
        { status: 409 },
      );
      await expect(
        readChatRejectionReason(response, { deadlineMs: 50 }),
      ).resolves.toBeUndefined();
    });

    test('an abort mid-read cancels the loop and yields undefined', async () => {
      const controller = new AbortController();
      const response = new Response(
        new ReadableStream({
          start(streamController) {
            streamController.enqueue(new TextEncoder().encode('{"error":"par'));
            // never closes; the abort must unblock the pending read
          },
        }),
        { status: 409 },
      );
      const pending = readChatRejectionReason(response, {
        signal: controller.signal,
        deadlineMs: 5_000,
      });
      setTimeout(() => controller.abort(), 20);
      await expect(pending).resolves.toBeUndefined();
    });

    test('an aborted signal skips the body read entirely', async () => {
      const controller = new AbortController();
      controller.abort();
      await expect(
        readChatRejectionReason(
          new Response(JSON.stringify({ error: 'reason' }), { status: 409 }),
          { signal: controller.signal },
        ),
      ).resolves.toBeUndefined();
    });

    // archive#1885: the mutation-budget middleware (and the security
    // middleware) emit STRUCTURED error bodies — `{ error: { code, ... } }` —
    // not string errors. `stringField` silently dropped objects, so a 413
    // surfaced as the generic fallback. These pin the object-shape read.
    test('reads the size limit from a structured request_too_large body (station#1885)', async () => {
      await expect(
        readChatRejectionReason(
          new Response(
            JSON.stringify({
              error: { code: 'request_too_large', limit_bytes: 5_242_880 },
            }),
            { status: 413 },
          ),
        ),
      ).resolves.toMatchObject({
        reason: 'request body too large (limit 5242880 bytes)',
      });
    });

    test('reads a structured code with no limit_bytes', async () => {
      await expect(
        readChatRejectionReason(
          new Response(JSON.stringify({ error: { code: 'rate_limited' } }), {
            status: 429,
          }),
        ),
      ).resolves.toMatchObject({ reason: 'rate_limited' });
    });

    test('still reads a plain string error alongside the structured shape', async () => {
      // The route's own 409s carry `{ error: "specific reason" }` — the
      // object-body fix must not regress the original archive#1071 string path.
      await expect(
        readChatRejectionReason(
          new Response(
            JSON.stringify({ error: 'Agent is not currently launchable.' }),
            { status: 409 },
          ),
        ),
      ).resolves.toMatchObject({
        reason: 'Agent is not currently launchable.',
      });
    });
  });

  // archive#796: the UI starts a Station agent session without a model — the model
  // is resolved only when a turn is sent. Only `session.configured` carries a
  // model into the read model and the persisted session row, so a settled
  // model that is never republished lives in adapter memory alone and a
  // resumed session shows 'Model not reported'.
  test('republishes session.configured when a turn settles a model the session did not have (#796)', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
      );
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: (agentId) => agentId === 'reviewer',
      ...approvalDeps(),
      fetch: fetchMock,
      now: () => new Date('2026-07-19T00:00:00.000Z'),
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      threadId: 'task-no-model',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer', userId: 'user-1' },
    });
    await adapter.sendTurn({
      threadId: 'task-no-model',
      input: 'Review this change',
      modelId: 'qwen3:1.7b',
    });
    const events = await nextEvents(iterator, 4);

    // The start-time configured event honestly carries no model; the
    // turn-time one carries the model that actually ran.
    const configured = events.filter(
      (event) => event.method === 'session.configured',
    );
    expect(configured).toHaveLength(2);
    expect((configured[0] as { model?: string }).model).toBeUndefined();
    expect((configured[1] as { model?: string }).model).toBe('qwen3:1.7b');
    expect(events.map((event) => event.method)).toEqual([
      'session.started',
      'session.configured',
      'session.configured',
      'session.state-changed',
    ]);
  });

  test('does not republish session.configured when the turn repeats the session model (#796)', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        sseResponse([{ type: 'finish', finishReason: 'stop' }, '[DONE]']),
      );
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: (agentId) => agentId === 'reviewer',
      ...approvalDeps(),
      fetch: fetchMock,
      now: () => new Date('2026-07-19T00:00:00.000Z'),
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

    await adapter.startSession({
      threadId: 'task-same-model',
      provider: 'station-agent',
      modelId: 'sonnet',
      metadata: { agentId: 'reviewer', userId: 'user-1' },
    });
    await adapter.sendTurn({
      threadId: 'task-same-model',
      input: 'Review this change',
      modelId: 'sonnet',
    });
    const events = await nextEvents(iterator, 3);

    expect(events.map((event) => event.method)).toEqual([
      'session.started',
      'session.configured',
      'session.state-changed',
    ]);
  });

  const prefix = 'data: {"type":"text-delta","text":"';
  const suffix = '"}\n\ndata: [DONE]\n\n';
  test.each([
    { name: 'exact limit', chunks: ['🙂', suffix], terminal: 'turn.completed' },
    {
      name: 'overflow on the terminating read',
      chunks: ['🙂x', suffix],
      terminal: 'runtime.error',
    },
    {
      name: 'unterminated overflow',
      chunks: ['x'.repeat(suffix.length + 3)],
      terminal: 'runtime.error',
    },
  ])(
    'checks the full decoded read before relay dispatch: $name',
    async ({ chunks, terminal }) => {
      const original = constants.MAX_STRING_LENGTH;
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:0',
        hasAgent: () => true,
        ...approvalDeps(),
        fetch: async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                for (const chunk of [`: ping\n${prefix}`, ...chunks]) {
                  controller.enqueue(Buffer.from(chunk));
                }
                controller.close();
              },
            }),
          ),
      });
      const threadId = 'relay-limit';
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
      try {
        constants.MAX_STRING_LENGTH =
          prefix.length + '🙂'.length + suffix.length;
        await adapter.startSession({
          threadId,
          provider: 'station-agent',
          metadata: { agentId: 'reviewer' },
        });
        await adapter.sendTurn({ threadId, input: 'go' });
        const events = await nextEvents(iterator, 6);
        if (terminal === 'turn.completed') {
          expect(events[5]).toMatchObject({
            method: terminal,
            outputText: '🙂',
          });
        } else {
          expect(events[4]).toMatchObject({
            method: terminal,
            code: 'station_agent_turn_unavailable',
          });
        }
      } finally {
        constants.MAX_STRING_LENGTH = original;
        await adapter.stopAll();
      }
    },
  );

  // archive#1207 — the production trigger is managed chat, which runs
  // through orchestration: before this fix, a silent stall on
  // the inner /chat bridge stream (server crash, dropped connection, no
  // error event) meant `reader.read()` inside `consumeChatStream` never
  // resolved, no terminal event was ever published, and the client's own
  // timeout-free `/api/orchestration/events` stream waited forever with no
  // signal to surface an error.
  describe('chat bridge stall watchdog (station#1207 review HIGH 2)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    test('a silently stalled inner /chat stream publishes runtime.error instead of hanging the turn forever', async () => {
      vi.useFakeTimers();

      // The POST itself succeeds (200, stream opens) — the server accepted
      // the turn and then went completely silent: no more bytes, ever, and
      // the response body never closes. This is the exact shape a crashed
      // downstream process or a dropped connection produces.
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            start() {
              // deliberately never enqueue or close
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      );
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: (agentId) => agentId === 'reviewer',
        ...approvalDeps(),
        fetch: fetchMock,
        now: () => new Date('2026-07-19T00:00:00.000Z'),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        threadId: 'task-stalled-bridge',
        provider: 'station-agent',
        metadata: { agentId: 'reviewer', userId: 'user-1' },
      });

      // sendTurn's own await only covers the initial POST + response.ok
      // check (which resolves immediately here) — `consumeChatStream` keeps
      // running in the background exactly as it does in production.
      const turn = await adapter.sendTurn({
        threadId: 'task-stalled-bridge',
        input: 'Review this change',
      });
      expect(turn.threadId).toBe('task-stalled-bridge');

      // Let the background consumeChatStream reach its first read() and
      // arm the watchdog timer before advancing the clock.
      await vi.advanceTimersByTimeAsync(0);

      await vi.advanceTimersByTimeAsync(STATION_AGENT_STREAM_STALL_TIMEOUT_MS);

      const events = await nextEvents(iterator, 6);
      const failure = events.find((event) => event.method === 'runtime.error');
      expect(failure).toBeDefined();
      expect((failure as { message?: string; code?: string }).code).toBe(
        'station_agent_turn_unavailable',
      );
      // The stall reason is threaded through, not swallowed into the
      // generic "did not accept the task turn" text.
      expect((failure as { message?: string }).message).toMatch(
        /stalled — no response for \d+s/,
      );
    });

    // archive#1207: the sibling case to the stall
    // test above — a HEALTHY long-running tool call (delegateTask sub-agent
    // or a slow MCP/shell tool) that legitimately produces zero `data:`
    // frames for well over the stall timeout, with only server-emitted
    // `:ping` keepalive comments in between, must NOT be false-tripped.
    // Mirrors the client-side SDK test's shape (`chatRuntimeStream.test.ts`)
    // at this adapter layer.
    test('keepalive-only silence past the timeout does NOT trip the bridge watchdog — a long tool call still completes normally', async () => {
      vi.useFakeTimers();

      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const encoder = new TextEncoder();
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              controller = c;
            },
          }),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
      );
      const adapter = new StationAgentAdapter({
        apiBase: 'http://127.0.0.1:3141',
        hasAgent: (agentId) => agentId === 'reviewer',
        ...approvalDeps(),
        fetch: fetchMock,
        now: () => new Date('2026-07-19T00:00:00.000Z'),
      });
      const iterator = adapter.streamEvents()[Symbol.asyncIterator]();

      await adapter.startSession({
        threadId: 'task-alive-bridge',
        provider: 'station-agent',
        metadata: { agentId: 'reviewer', userId: 'user-1' },
      });
      const turn = await adapter.sendTurn({
        threadId: 'task-alive-bridge',
        input: 'Review this change',
      });
      expect(turn.threadId).toBe('task-alive-bridge');

      await vi.advanceTimersByTimeAsync(0);

      controller.enqueue(
        encoder.encode(
          'data: {"type":"tool-call","toolCallId":"tool-1","toolName":"repo_read","input":{"path":"README.md"}}\n\n',
        ),
      );
      await vi.advanceTimersByTimeAsync(0);

      // Three rounds, each just under the stall timeout, each followed by
      // ONLY a keepalive comment — never a `data:` line. Total elapsed
      // silence across the three rounds is 3x the timeout, but no single
      // gap between received bytes ever reaches it.
      for (let i = 0; i < 3; i++) {
        await vi.advanceTimersByTimeAsync(
          STATION_AGENT_STREAM_STALL_TIMEOUT_MS - 1,
        );
        controller.enqueue(encoder.encode(':ping\n\n'));
        await vi.advanceTimersByTimeAsync(0);
      }

      // The long tool call finally finishes — real content resumes.
      controller.enqueue(
        encoder.encode(
          'data: {"type":"tool-result","toolCallId":"tool-1","toolName":"repo_read","output":"ok"}\n\n',
        ),
      );
      controller.enqueue(
        encoder.encode('data: {"type":"finish","finishReason":"stop"}\n\n'),
      );
      controller.close();
      await vi.advanceTimersByTimeAsync(0);

      const events = await nextEvents(iterator, 8);
      expect(events.map((event) => event.method)).toEqual([
        'session.started',
        'session.configured',
        'session.state-changed',
        'turn.started',
        'tool.started',
        'tool.completed',
        'turn.completed',
        'session.state-changed',
      ]);
      expect(events.some((event) => event.method === 'runtime.error')).toBe(
        false,
      );
      const completed = events.find(
        (event) => event.method === 'turn.completed',
      );
      expect(completed).toMatchObject({
        method: 'turn.completed',
        finishReason: 'stop',
      });
    });
  });
});

// The inner /chat error frame is `writeSSEError`'s `{ errorText, statusCode }`.
// The relay composes its runtime.error message from the numeric status alone;
// the frame's text (and any stray provider field) never reaches an event.
describe('StationAgentAdapter — inner /chat error frame becomes a classified reason', () => {
  const SECRET =
    'sk-live-SECRET-9f8e7d provider said https://api.example.test/v1?key=abc';

  async function runFailedTurn(frame: Record<string, unknown>) {
    const adapter = new StationAgentAdapter({
      apiBase: 'http://127.0.0.1:3141',
      hasAgent: () => true,
      ...approvalDeps(),
      fetch: vi
        .fn<typeof fetch>()
        .mockResolvedValue(sseResponse([frame, '[DONE]'])),
    });
    const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
    await adapter.startSession({
      threadId: 'failing-turn',
      provider: 'station-agent',
      metadata: { agentId: 'reviewer' },
    });
    await adapter.sendTurn({ threadId: 'failing-turn', input: 'go' });
    const events: CanonicalRuntimeEvent[] = [];
    while (!events.some((event) => event.method === 'runtime.error')) {
      events.push(...(await nextEvents(iterator, 1)));
    }
    // Drain whatever the failed turn publishes after its error, so the leak
    // assertion covers every event the turn produced, not just the first.
    for (;;) {
      const next = await Promise.race([
        iterator.next(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 100)),
      ]);
      if (!next || next.done) break;
      events.push(next.value);
    }
    const error = events.find((event) => event.method === 'runtime.error');
    return { error, events };
  }

  test.each([
    [401, 'The model provider rejected the credentials (HTTP 401).'],
    [403, 'The model provider rejected the credentials (HTTP 403).'],
    [404, 'The model provider could not find the model (HTTP 404).'],
    [408, 'The model provider timed out (HTTP 408).'],
    [504, 'The model provider timed out (HTTP 504).'],
    [429, 'The model provider rate-limited the request (HTTP 429).'],
    [500, 'The model provider returned an error (HTTP 500).'],
    [503, 'The model provider returned an error (HTTP 503).'],
    [400, 'The model provider refused the request (HTTP 400).'],
  ])(
    'HTTP %i publishes %j without any provider text',
    async (statusCode, message) => {
      const { error, events } = await runFailedTurn({
        type: 'error',
        errorText: `The response stream failed. ${SECRET}`,
        error: SECRET,
        statusCode,
      });

      expect(error).toMatchObject({
        method: 'runtime.error',
        message,
        code: 'station_agent_turn_failed',
        retriable: true,
        details: { httpStatus: statusCode },
      });
      if (statusCode === 401 || statusCode === 403) {
        expect(error).toMatchObject({
          kind: 'auth',
          retryable: false,
          failurePhase: 'failed',
        });
      }
      const serialized = JSON.stringify(events);
      expect(serialized).not.toContain('sk-live-SECRET');
      expect(serialized).not.toContain('api.example.test');
      expect(serialized).not.toContain('The response stream failed.');
    },
  );

  test.each([
    ['code', 'insufficient_quota', 'quota_exhausted', false],
    ['type', 'insufficient_quota', 'quota_exhausted', false],
    ['code', 'rate_limit_exceeded', 'rate_limited', true],
    ['message', 'insufficient_quota', 'rate_limited', true],
  ] as const)(
    'upstream 429 %s=%s survives the production SSE writer and relay',
    async (field, value, kind, retryable) => {
      const upstream = new APICallError({
        message: SECRET,
        url: 'https://api.example.test/v1/responses',
        requestBodyValues: {},
        statusCode: 429,
        responseBody: JSON.stringify({
          error: { message: SECRET, [field]: value },
        }),
      });
      let wire = '';
      await writeSSEError(
        {
          write: async (text: string) => {
            wire += text;
          },
        },
        upstream,
      );
      expect(wire).not.toContain(SECRET);
      const frame: Record<string, unknown> = JSON.parse(
        wire.slice('data: '.length).trim(),
      );
      const { error, events } = await runFailedTurn(frame);
      expect(error).toMatchObject({
        kind,
        retryable,
        failurePhase: 'failed',
        details: { httpStatus: 429 },
      });
      expect(error?.message).toBe(outwardTurnFailureText(upstream));
      expect(JSON.stringify(events)).not.toContain(SECRET);
    },
  );

  test.each([
    ['in the middle of its answer', 200, 'UND_ERR_SOCKET'],
    ['before it answered', undefined, 'ECONNREFUSED'],
  ])(
    'a provider that went away %s is named as the reason, live and after a reload',
    async (_when, statusCode, code) => {
      const upstream = new APICallError({
        message: SECRET,
        url: 'http://127.0.0.1:11434/v1/chat/completions',
        requestBodyValues: {},
        statusCode,
        cause: new TypeError('terminated', {
          cause: Object.assign(new Error(SECRET), { code }),
        }),
      });
      let wire = '';
      await writeSSEError(
        {
          write: async (text: string) => {
            wire += text;
          },
        },
        upstream,
      );
      const { error, events } = await runFailedTurn(
        JSON.parse(wire.slice('data: '.length).trim()),
      );
      expect(error).toMatchObject({
        message: 'The model provider stopped answering.',
        code: 'station_agent_turn_failed',
        retriable: true,
      });
      expect(error?.message).toBe(outwardTurnFailureText(upstream));
      expect(isOutwardSafeTurnFailureText(error!.message)).toBe(true);
      expect(JSON.stringify(events)).not.toContain(SECRET);
    },
  );

  test.each([
    ['no status', {}],
    ['a status outside 4xx/5xx', { statusCode: 302 }],
    ['a non-integer status', { statusCode: 500.5 }],
    ['a string status', { statusCode: '500' }],
  ])(
    '%s keeps the fixed generic message and adds no details',
    async (_label, extra) => {
      const { error, events } = await runFailedTurn({
        type: 'error',
        errorText: SECRET,
        ...extra,
      });

      // The exact text the route persists as its failed-turn marker for a
      // statusless failure, so the two de-duplicate to one card on reload.
      const { outwardTurnFailureText } = await import(
        '../../runtime/conversation/stream-orchestrator.js'
      );
      expect(outwardTurnFailureText(new Error('no status'))).toBe(
        'The response stream failed.',
      );
      expect(error).toMatchObject({
        method: 'runtime.error',
        message: 'The response stream failed.',
        code: 'station_agent_turn_failed',
        retriable: true,
      });
      expect(error).not.toHaveProperty('details');
      expect(JSON.stringify(events)).not.toContain('sk-live-SECRET');
    },
  );

  test('an inferred credential 401 is worded without a status and records none', async () => {
    const { writeSSEError } = await import(
      '../../runtime/conversation/stream-orchestrator.js'
    );
    const writes: string[] = [];
    await writeSSEError(
      { write: async (value: string) => writes.push(value) },
      new Error(`missing credential ${SECRET}`),
    );
    const frame = JSON.parse(writes[0].replace(/^data: /, '').trim()) as Record<
      string,
      unknown
    >;

    const { error, events } = await runFailedTurn(frame);

    expect(error).toMatchObject({
      message: 'The model provider rejected the credentials.',
      code: 'station_agent_turn_failed',
      retriable: true,
    });
    expect(error).not.toHaveProperty('details');
    expect(JSON.stringify(events)).not.toContain('HTTP 401');
    expect(JSON.stringify(events)).not.toContain('sk-live-SECRET');
  });

  test('the real writeSSEError frame for an ai-sdk APICallError reaches the relay as its status', async () => {
    const { APICallError } = await import('@ai-sdk/provider');
    const { writeSSEError } = await import(
      '../../runtime/conversation/stream-orchestrator.js'
    );
    const writes: string[] = [];
    await writeSSEError(
      { write: async (value: string) => writes.push(value) },
      new APICallError({
        message: `upstream exploded ${SECRET}`,
        url: 'https://api.example.test/v1/chat/completions',
        requestBodyValues: { prompt: SECRET },
        statusCode: 500,
        responseBody: SECRET,
      }),
    );
    const frame = JSON.parse(writes[0].replace(/^data: /, '').trim()) as Record<
      string,
      unknown
    >;

    const { error, events } = await runFailedTurn(frame);

    expect(error).toMatchObject({
      message: 'The model provider returned an error (HTTP 500).',
      details: { httpStatus: 500 },
    });
    expect(JSON.stringify(events)).not.toContain('sk-live-SECRET');
  });
});

test('a retained legacy approval ID cannot resolve or cancel another Session registry wait', async () => {
  const { eventBus, approvalRegistry } = approvalDeps();
  const request = {
    type: 'tool-approval-request',
    approvalId: 'legacy-approval',
    toolName: 'repo_write',
    toolArgs: { path: 'README.md' },
  };
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockImplementation(async () => sseResponse([request]));
  const approval = {
    version: 1 as const,
    id: 'legacy-approval',
    toolId: 'tool:call',
    input: 'input',
    inputDigest: 'digest',
    deadline: 9_999_999_999_999,
    revision: '0' as const,
    state: 'pending' as const,
    decisionAt: null,
  };
  const adapter = new StationAgentAdapter({
    apiBase: 'http://127.0.0.1:0',
    hasAgent: () => true,
    fetch: fetchMock,
    approvalRegistry,
    eventBus,
    durable: {
      enabled: () => true,
      owns: () => true,
      snapshot: () => ({ state: 'running', settledAt: null }),
      frame: () => undefined,
      approval: (_thread, _turn, id) =>
        id === approval.id ? approval : undefined,
      approvals: () => [approval],
      publish: () => true,
      cancel: async () => {},
      pause: async () => {},
      retained: () => false,
    },
  });
  const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
  await adapter.startSession({
    threadId: 'A',
    provider: 'station-agent',
    metadata: { agentId: 'reviewer' },
  });
  await adapter.startSession({
    threadId: 'B',
    provider: 'station-agent',
    metadata: { agentId: 'reviewer' },
  });
  const answer = approvalRegistry.register(approval.id, {
    metadata: { conversationId: 'A', source: 'runtime', title: 'repo_write' },
  });
  try {
    await adapter.sendTurn({
      threadId: 'B',
      input: 'legacy B',
      invocationId: 'B-turn',
    });
    expect((await nextEvents(iterator, 7)).at(-1)).toMatchObject({
      method: 'request.opened',
      threadId: 'B',
      requestId: approval.id,
    });
    await expect(
      adapter.respondToRequest('B', approval.id, 'accept'),
    ).rejects.toThrow('not waiting for this Session');
    expect(approvalRegistry.has(approval.id)).toBe(true);
    await adapter.stopSession('B');
    expect(approvalRegistry.has(approval.id)).toBe(true);
    await nextEvents(iterator, 1);
    await adapter.sendTurn({
      threadId: 'A',
      input: 'legacy A',
      invocationId: 'A-turn',
    });
    expect((await nextEvents(iterator, 3)).at(-1)).toMatchObject({
      method: 'request.opened',
      threadId: 'A',
      requestId: approval.id,
    });
    await adapter.respondToRequest('A', approval.id, 'accept');
    expect(await answer).toBe(true);
  } finally {
    approvalRegistry.cancelAll();
    await adapter.stopAll();
  }
});

test('#6079: a session grant answers a durable request for the same tool; another tool still asks', async () => {
  const { eventBus, approvalRegistry } = approvalDeps();
  const encoder = new TextEncoder();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller;
        },
      }),
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    ),
  );
  const durableApproval = (id: string) => ({
    version: 1 as const,
    id,
    toolId: `tool:${id}`,
    input: 'input',
    inputDigest: 'digest',
    deadline: 9_999_999_999_999,
    revision: '0' as const,
    state: 'pending' as const,
    decisionAt: null,
  });
  const ids = new Set(['durable-1', 'durable-2', 'durable-3']);
  const adapter = new StationAgentAdapter({
    apiBase: 'http://127.0.0.1:0',
    hasAgent: () => true,
    fetch: fetchMock,
    approvalRegistry,
    eventBus,
    durable: {
      enabled: () => true,
      owns: () => true,
      snapshot: () => ({ state: 'running', settledAt: null }),
      frame: () => undefined,
      approval: (_thread, _turn, id) =>
        ids.has(id) ? durableApproval(id) : undefined,
      approvals: () => [...ids].map(durableApproval),
      publish: () => true,
      cancel: async () => {},
      pause: async () => {},
      retained: () => false,
    },
  });
  const iterator = adapter.streamEvents()[Symbol.asyncIterator]();
  const ask = async (id: string, toolName: string) => {
    const answer = approvalRegistry.register(id, {
      metadata: { conversationId: 'A', source: 'runtime', title: toolName },
    });
    stream.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({
          type: 'tool-approval-request',
          approvalId: id,
          toolName,
          toolArgs: { path: 'README.md' },
        })}\n\n`,
      ),
    );
    for (;;) {
      const [event] = await nextEvents(iterator, 1);
      if (
        event?.method === 'request.opened' &&
        (event as { requestId?: string }).requestId === id
      )
        // Boxed: an async function returning the promise would wait on it.
        return { answer };
    }
  };
  const within = <T>(promise: Promise<T>) =>
    Promise.race([
      promise,
      new Promise<'still waiting'>((resolve) =>
        setTimeout(() => resolve('still waiting'), 200),
      ),
    ]);
  await adapter.startSession({
    threadId: 'A',
    provider: 'station-agent',
    metadata: { agentId: 'reviewer' },
  });
  try {
    await adapter.sendTurn({
      threadId: 'A',
      input: 'Use the repository tools',
      invocationId: 'A-turn',
    });
    const { answer: first } = await ask('durable-1', 'repo_write');
    await adapter.respondToRequest('A', 'durable-1', 'acceptForSession');
    expect(await first).toBe(true);
    // The same tool on the same Session: the grant answers the durable wait.
    const { answer: covered } = await ask('durable-2', 'repo_write');
    expect(await within(covered)).toBe(true);
    expect(approvalRegistry.has('durable-2')).toBe(false);
    // Control: a tool outside the grant still waits for a person.
    const { answer: other } = await ask('durable-3', 'repo_delete');
    expect(await within(other)).toBe('still waiting');
    expect(approvalRegistry.has('durable-3')).toBe(true);
  } finally {
    approvalRegistry.cancelAll();
    // The fake relay ignores the abort signal; end its stream so the
    // session's reader settles.
    try {
      stream.close();
    } catch {
      // Already closed by the reader.
    }
    await adapter.stopAll();
  }
});
