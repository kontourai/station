/**
 * The resolver and orchestration service record the adapter handoff and
 * expose the first turn's guidance through the durable provenance fold.
 */
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { engineId } from '@kontourai/station-contracts/agent-identity';
import {
  ACP_SESSION_STARTED_FRESH_CODE,
  SESSION_CAPABILITY_DELIVERY_METADATA_KEY,
  type SessionCapabilityDeliveryMetadata,
} from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import type { ToolDef } from '@kontourai/station-contracts/tool';
import { assembleTurnProvenanceEnvelopes } from '@kontourai/station-shared/turn-provenance-fold';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { awaitSessionRecoveryCompleted } from '../../../__test-utils__/session-runtime-barriers.js';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { FakeAcpProcess } from '../../../providers/__tests__/fake-acp-process.js';
import type {
  ProviderAdapterMetadata,
  ProviderAdapterShape,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionStartInput,
  ProviderTurnStartResult,
} from '../../../providers/adapter-shape.js';
import { AcpAdapter } from '../../../providers/adapters/acp-adapter.js';
import type { IProviderAdapterRegistry } from '../../../providers/provider-interfaces.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { createRuntimeSelfIntegration } from '../../../runtime/agents/runtime-default-agent.js';
import { builtinStationControlServerPath } from '../../../runtime/bootstrap/station-control-runtime-env.js';
import type { ACPProcess } from '../../acp/acp-process.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';
import { createSessionAgentResolver } from '../session-agent-resolution.js';

const AUTHORED_PROMPT = 'You are the authored test agent.';

class GuidingAdapter implements ProviderAdapterShape {
  constructor(readonly provider: 'claude' | 'codex' = 'codex') {}

  systemPromptAppend?: string;
  get metadata(): ProviderAdapterMetadata {
    return {
      displayName: 'Guiding test engine',
      description: 'test',
      capabilities: ['agent-runtime'],
      engineId: engineId(this.provider),
      builtin: true,
    };
  }
  readonly sessions = new Map<string, ProviderSession>();
  readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  /** What the adapter's channel stage reports for toolServers, if anything. */
  toolServersReport: SessionCapabilityDeliveryMetadata['toolServers'];
  readonly sendTurn = vi.fn(
    async (input: ProviderSendTurnInput): Promise<ProviderTurnStartResult> => {
      const turnId = `${input.threadId}-turn-${this.sendTurn.mock.calls.length}`;
      this.publish({
        method: 'turn.started',
        threadId: input.threadId,
        turnId,
        invocationId: input.invocationId,
        prompt: input.displayInput ?? input.input,
      });
      this.publish({
        method: 'turn.completed',
        threadId: input.threadId,
        turnId,
        invocationId: input.invocationId,
      });
      return { threadId: input.threadId, turnId };
    },
  );

  publish(event: Record<string, unknown>) {
    this.events.push({
      eventId: randomUUID(),
      provider: this.provider,
      createdAt: new Date().toISOString(),
      ...event,
    } as unknown as CanonicalRuntimeEvent);
  }

  async startSession(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSession> {
    const now = new Date().toISOString();
    const session: ProviderSession = {
      provider: this.provider,
      threadId: input.threadId,
      status: 'ready',
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(input.threadId, session);
    // A delivering adapter spreads the resolved metadata into its
    // session.started publish; this is the receipt's only path to the log.
    const delivery = input.metadata?.[
      SESSION_CAPABILITY_DELIVERY_METADATA_KEY
    ] as SessionCapabilityDeliveryMetadata | undefined;
    this.systemPromptAppend = input.agent?.stationInstructions;
    const instructions = delivery?.stationInstructions;
    this.publish({
      method: 'session.started',
      threadId: input.threadId,
      metadata: {
        ...input.metadata,
        ...(input.resumeCursor !== undefined
          ? { nativeSessionResumed: true }
          : {}),
        ...(delivery
          ? {
              [SESSION_CAPABILITY_DELIVERY_METADATA_KEY]: {
                ...delivery,
                ...(instructions?.channel === 'system-prompt-append'
                  ? {
                      stationInstructions: {
                        ...instructions,
                        delivered: this.systemPromptAppend !== undefined,
                      },
                    }
                  : {}),
                ...(this.toolServersReport
                  ? { toolServers: this.toolServersReport }
                  : {}),
              },
            }
          : {}),
      },
    });
    return session;
  }
  async interruptTurn() {
    return { outcome: 'no-active-turn' } as const;
  }
  async respondToRequest(): Promise<void> {}
  async stopSession(threadId: string): Promise<void> {
    this.sessions.delete(threadId);
  }
  async stopAll(): Promise<void> {
    this.sessions.clear();
  }
  async listSessions(): Promise<ProviderSession[]> {
    return [...this.sessions.values()];
  }
  async hasSession(threadId: string): Promise<boolean> {
    return this.sessions.has(threadId);
  }
  streamEvents(options?: {
    signal?: AbortSignal;
  }): AsyncIterable<CanonicalRuntimeEvent> {
    return this.events.iterable(options);
  }
  async getPrerequisites() {
    return [];
  }
}

function registry(adapter: ProviderAdapterShape): IProviderAdapterRegistry {
  return {
    register() {},
    get: (provider) => (provider === adapter.provider ? adapter : undefined),
    list: () => [adapter],
  };
}

async function waitFor(check: () => boolean) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('condition not reached');
}

const makeTempDir = trackTempDirs();
/** The person at their own Station: a coding engine starts for its owner. */
const OWNER = { userId: LOCAL_OPERATOR_PRINCIPAL_ID };

describe('Station orchestration instructions on the first turn', () => {
  let tmp: string;
  let eventStore: EventStore;
  let services: OrchestrationService[];
  let stationInstructions: boolean | undefined;
  let available: string[] | undefined;

  beforeEach(() => {
    tmp = makeTempDir('station-instructions-first-turn-');
    eventStore = new EventStore(join(tmp, 'orchestration.sqlite'));
    services = [];
    stationInstructions = undefined;
    available = undefined;
  });
  afterEach(async () => {
    for (const service of services.reverse()) await service.shutdown();
    vi.unstubAllEnvs();
    eventStore.close();
  });

  function start(adapter: ProviderAdapterShape) {
    const { selfIntegration } = createRuntimeSelfIntegration();
    const service = new OrchestrationService({
      adapterRegistry: registry(adapter),
      eventBus: new EventBus(),
      eventStore,
      noProjectChatStationHome: tmp,
      logger: { debug: vi.fn(), warn: vi.fn() },
      resolveSessionAgent: createSessionAgentResolver({
        loadAgentSpec: async () => ({
          name: 'Station',
          prompt: AUTHORED_PROMPT,
          tools: {
            mcpServers: ['station-control'],
            stationInstructions,
            ...(available ? { available } : {}),
          },
        }),
        resolveToolServer: async (id) =>
          id === 'station-control'
            ? ({
                ...selfIntegration,
                command: 'node',
                args: [builtinStationControlServerPath()],
                env: { STATION_PORT: '7777' },
              } as ToolDef)
            : null,
        resolveSkillDir: async () => null,
      }),
    });
    services.push(service);
    return service;
  }

  async function startSession(
    orchestration: OrchestrationService,
    threadId: string,
    resumeCursor?: unknown,
    provider: 'claude' | 'codex' = 'codex',
  ) {
    await orchestration.dispatch(
      {
        type: 'startSession',
        input: {
          threadId,
          provider,
          metadata: { agentSlug: 'station', ...OWNER },
          ...(resumeCursor !== undefined ? { resumeCursor } : {}),
        },
      },
      OWNER,
    );
    await waitFor(() =>
      eventStore
        .listEvents(threadId)
        .some((event) => event.method === 'session.started'),
    );
  }

  async function send(
    orchestration: OrchestrationService,
    adapter: GuidingAdapter,
    threadId: string,
    input: string,
  ) {
    const calls = adapter.sendTurn.mock.calls.length;
    await orchestration.dispatch(
      {
        type: 'sendTurn',
        input: { threadId, input },
      },
      OWNER,
    );
    await waitFor(() =>
      eventStore
        .listEvents(threadId)
        .some(
          (event) =>
            event.method === 'turn.completed' &&
            event.turnId === `${threadId}-turn-${calls + 1}`,
        ),
    );
    return adapter.sendTurn.mock.calls.at(-1)?.[0];
  }

  /** The capability-delivery report off the durable session.started event. */
  function deliveryOf(threadId: string) {
    const started = eventStore
      .listEvents(threadId)
      .find((event) => event.method === 'session.started');
    const metadata = (
      started?.payload as { metadata?: Record<string, unknown> } | undefined
    )?.metadata;
    return metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY] as
      | SessionCapabilityDeliveryMetadata
      | undefined;
  }

  /** The text the receipt carries. */
  function receiptText(threadId: string): string {
    const delivery = deliveryOf(threadId);
    const text = delivery?.stationInstructions?.firstTurnText;
    expect(text).toEqual(expect.any(String));
    expect(text?.length).toBeGreaterThan(0);
    return text as string;
  }

  function turnReceipts(threadId: string) {
    return assembleTurnProvenanceEnvelopes(
      eventStore
        .listEvents(threadId)
        .map((row) => row.payload as CanonicalRuntimeEvent),
    ).map(({ contextInjection }) =>
      contextInjection?.state === 'observed'
        ? contextInjection.value.stationInstructions
        : undefined,
    );
  }

  test('composed into the first turn after the authored prompt, and not on the second turn', async () => {
    const adapter = new GuidingAdapter();
    adapter.toolServersReport = {
      source: 'agent',
      requested: ['station-control'],
      delivered: ['station-control'],
      undelivered: [],
    };
    const orchestration = start(adapter);
    await startSession(orchestration, 'thread-guide');
    const text = receiptText('thread-guide');

    const first = await send(orchestration, adapter, 'thread-guide', 'Hello');
    expect(first?.input).toContain(AUTHORED_PROMPT);
    expect(first?.input).toContain(text);
    expect(first?.input).toContain(
      'call `list_engine_setup`; reuse its id/setupPath and saved connection',
    );
    expect(first?.input).toContain(
      'Use `open_engine_setup` for that id; check navigation or give setupPath',
    );
    expect(first?.input).toContain(
      'The person installs/signs in on the Station host',
    );
    expect(first?.input).toContain(
      'Never request OAuth codes/tokens in chat, edit Station home config, or bypass with shell login',
    );
    expect(first?.input).toContain(
      'Handshake, sign-in, chat and Station-tool delivery are separate facts',
    );
    expect(first?.input).toContain('chooses Add knowledge and docs if needed');
    expect(first?.input).toContain(
      'Read `list_agents` after setup; use its actual Agent id.',
    );
    expect(first?.input.indexOf(AUTHORED_PROMPT)).toBeLessThan(
      first?.input.indexOf(text) as number,
    );
    expect(first?.input.endsWith('\nHello')).toBe(true);
    expect(first?.displayInput).toBe('Hello');

    const second = await send(orchestration, adapter, 'thread-guide', 'Again');
    expect(second?.input).toBe('Again');
    const sentText = first?.input.match(
      /<station_instructions>[\s\S]*?<\/station_instructions>/,
    )?.[0];
    expect(sentText).toBeDefined();
    expect(turnReceipts('thread-guide')).toEqual([
      expect.objectContaining({
        channel: 'first-turn',
        delivered: true,
        digest: createHash('sha256')
          .update(sentText!)
          .digest('hex')
          .slice(0, 16),
        bytes: Buffer.byteLength(sentText!),
        text: sentText,
      }),
      undefined,
    ]);
  });

  test('Claude reports its system-prompt append on the first turn', async () => {
    const adapter = new GuidingAdapter('claude');
    const orchestration = start(adapter);
    await startSession(orchestration, 'thread-claude', undefined, 'claude');
    await send(orchestration, adapter, 'thread-claude', 'Hello');
    expect(adapter.systemPromptAppend).toContain(
      "This is Station's guidance. If the person's explicit instruction conflicts with it, follow the person.",
    );
    expect(turnReceipts('thread-claude')).toEqual([
      expect.objectContaining({
        channel: 'system-prompt-append',
        delivered: true,
        bytes: Buffer.byteLength(adapter.systemPromptAppend!),
        text: adapter.systemPromptAppend,
      }),
    ]);
  });

  test.each(['claude', 'codex'] as const)(
    '%s composes and delivers no guidance when the Agent switch is off',
    async (provider) => {
      stationInstructions = false;
      const adapter = new GuidingAdapter(provider);
      const orchestration = start(adapter);
      const threadId = 'thread-off';
      await startSession(orchestration, threadId, undefined, provider);
      expect(deliveryOf(threadId)?.stationInstructions).toEqual({
        version: 1,
        sections: [],
        bytes: 0,
        channel: 'none',
        delivered: false,
        reason: 'agent-disabled',
      });
      const first = await send(orchestration, adapter, threadId, 'Hello');
      expect(first?.input).not.toContain('<station_instructions>');
      expect(adapter.systemPromptAppend).toBeUndefined();
      expect(turnReceipts(threadId)).toEqual([
        { version: 1, channel: 'none', reason: 'agent-disabled' },
      ]);
    },
  );

  test('withheld when the latest toolServers report lists station-control undelivered', async () => {
    const adapter = new GuidingAdapter();
    adapter.toolServersReport = {
      source: 'agent',
      requested: ['station-control'],
      delivered: [],
      undelivered: [
        {
          capability: 'toolServers',
          id: 'station-control',
          reason: 'unsupported-transport',
        },
      ],
    };
    const orchestration = start(adapter);
    await startSession(orchestration, 'thread-undelivered');
    const text = receiptText('thread-undelivered');
    const first = await send(
      orchestration,
      adapter,
      'thread-undelivered',
      'Hello',
    );
    expect(first?.input).toContain(AUTHORED_PROMPT);
    expect(first?.input).not.toContain(text);
  });

  test('withheld when a present delivered list omits station-control, delivered when it lists it', async () => {
    const omitted = new GuidingAdapter();
    omitted.toolServersReport = {
      source: 'agent',
      requested: ['station-control', 'other'],
      delivered: ['other'],
      undelivered: [],
    };
    const first = start(omitted);
    await startSession(first, 'thread-omitted');
    const omittedText = receiptText('thread-omitted');
    expect(
      (await send(first, omitted, 'thread-omitted', 'Hello'))?.input,
    ).not.toContain(omittedText);
    await first.shutdown();

    const listed = new GuidingAdapter();
    listed.toolServersReport = {
      source: 'agent',
      requested: ['station-control'],
      delivered: ['station-control'],
      undelivered: [],
    };
    const second = start(listed);
    await startSession(second, 'thread-listed');
    const listedText = receiptText('thread-listed');
    expect(
      (await send(second, listed, 'thread-listed', 'Hello'))?.input,
    ).toContain(listedText);
  });

  test('withheld when engine recovery before the first turn reports station-control undelivered', async () => {
    const adapter = new GuidingAdapter();
    const orchestration = start(adapter);
    await startSession(orchestration, 'thread-recovered');
    const text = receiptText('thread-recovered');
    // The engine is lost before any turn; the recovered start reports
    // station-control undelivered, so the first turn must not name its tools.
    adapter.sessions.delete('thread-recovered');
    adapter.toolServersReport = {
      source: 'agent',
      requested: ['station-control'],
      delivered: [],
      undelivered: [
        {
          capability: 'toolServers',
          id: 'station-control',
          reason: 'unsupported-transport',
        },
      ],
    };
    const startsBefore = eventStore
      .listEvents('thread-recovered')
      .filter((event) => event.method === 'session.started').length;
    const first = await send(
      orchestration,
      adapter,
      'thread-recovered',
      'Hello',
    );
    // Non-vacuous: recovery really restarted the engine and logged its report.
    expect(
      eventStore
        .listEvents('thread-recovered')
        .filter((event) => event.method === 'session.started').length,
    ).toBeGreaterThan(startsBefore);
    expect(first?.input).toContain(AUTHORED_PROMPT);
    expect(first?.input).not.toContain(text);
    expect(first?.input).not.toContain('<station_instructions>');
  });

  function startAcp(refuseLoad = false) {
    const processes: FakeAcpProcess[] = [];
    const adapter = new AcpAdapter({
      getConnections: async () => [
        {
          id: 'gemini',
          name: 'Gemini CLI',
          command: process.execPath,
          args: [],
          enabled: true,
        },
      ],
      mintStationControlMcpAuth: () => ({
        url: 'http://127.0.0.1:7777/mcp/station-control',
        token: 'test-token',
      }),
      processFactory: (options) => {
        const process = new FakeAcpProcess(options);
        process.initResult!.agentInfo = { name: 'gemini-cli' };
        process.initResult!.agentCapabilities.loadSession = true;
        process.initResult!.agentCapabilities.mcpCapabilities = { http: true };
        if (refuseLoad) process.loadSessionError = RequestError.authRequired();
        processes.push(process);
        return process as unknown as ACPProcess;
      },
    });
    return { orchestration: start(adapter), processes };
  }

  async function sendAcp(
    orchestration: OrchestrationService,
    processes: FakeAcpProcess[],
    threadId: string,
    input: string,
  ) {
    const completed = () =>
      eventStore
        .listEvents(threadId)
        .filter((event) => event.method === 'turn.completed').length;
    const previous = completed();
    await orchestration.dispatch(
      {
        type: 'sendTurn',
        input: { threadId, input },
      },
      OWNER,
    );
    await waitFor(() => (processes[0]?.promptContents.length ?? 0) > 0);
    const child = processes[0]!;
    const text = child.promptContents[0]!.map((block) =>
      block.type === 'text' ? block.text : '',
    ).join('');
    child.resolvePrompt('end_turn');
    await waitFor(() => completed() > previous);
    return text;
  }

  async function startAcpSession(
    orchestration: OrchestrationService,
    threadId: string,
  ) {
    await orchestration.dispatch(
      {
        type: 'startSession',
        input: {
          threadId,
          provider: 'acp',
          cwd: tmp,
          persistSession: true,
          metadata: { agentSlug: 'station', connectionId: 'gemini', ...OWNER },
        },
      },
      OWNER,
    );
    await waitFor(() =>
      eventStore
        .listEvents(threadId)
        .some((event) => event.method === 'session.configured'),
    );
  }

  test('an opted-out ACP Session delivers the authored prompt without Station guidance', async () => {
    stationInstructions = false;
    const { orchestration, processes } = startAcp();
    const threadId = 'thread-acp-off';
    await startAcpSession(orchestration, threadId);
    expect(processes[0]?.newSessionMcpServers).toContainEqual(
      expect.objectContaining({ name: 'station-control' }),
    );
    const text = await sendAcp(orchestration, processes, threadId, 'Hello');
    expect(text).toContain(AUTHORED_PROMPT);
    expect(text).not.toContain('<station_instructions>');
    expect(turnReceipts(threadId)).toEqual([
      { version: 1, channel: 'none', reason: 'agent-disabled' },
    ]);
  });

  test.each([
    { refuseLoad: true, optOut: false, guidanceDue: true },
    { refuseLoad: true, optOut: true, guidanceDue: false },
    { refuseLoad: false, optOut: false, guidanceDue: false },
  ])(
    'ACP recovery honors guidance delivery (load refused: $refuseLoad, Agent opted out: $optOut)',
    async ({ refuseLoad, optOut, guidanceDue }) => {
      vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key');
      const threadId = 'thread-acp-recovery';
      const initial = startAcp();
      await startAcpSession(initial.orchestration, threadId);
      const originalText = receiptText(threadId);
      const first = await sendAcp(
        initial.orchestration,
        initial.processes,
        threadId,
        'Hello',
      );
      expect(first).toContain(originalText);
      expect(turnReceipts(threadId)[0]).toMatchObject({
        delivered: true,
        text: originalText,
      });
      const nativeId = initial.processes[0]?.sessionId;
      expect(nativeId).toEqual(expect.any(String));
      expect(
        eventStore.readSessionByThread(threadId)?.resumeCursor,
      ).toMatchObject({
        acpSessionId: nativeId,
      });

      if (optOut) stationInstructions = false;
      const recovered = startAcp(refuseLoad);
      recovered.orchestration.initialize();
      await awaitSessionRecoveryCompleted(recovered.orchestration);
      const next = await sendAcp(
        recovered.orchestration,
        recovered.processes,
        threadId,
        'After recovery',
      );
      const child = recovered.processes[0]!;
      expect(child.loadSessionCalls).toBe(1);
      expect(child.loadSessionArgs).toMatchObject({ sessionId: nativeId });
      expect(child.newSessionCalls).toBe(refuseLoad ? 1 : 0);
      expect(
        eventStore
          .listEvents(threadId)
          .some(
            ({ payload }) =>
              payload.method === 'runtime.warning' &&
              payload.code === ACP_SESSION_STARTED_FRESH_CODE,
          ),
      ).toBe(refuseLoad);
      if (!refuseLoad) {
        const configured = eventStore.latestEventByMethod(
          threadId,
          'session.configured',
        )?.payload;
        expect(configured?.method).toBe('session.configured');
        expect(
          configured?.method === 'session.configured' &&
            configured.metadata?.[SESSION_CAPABILITY_DELIVERY_METADATA_KEY],
        ).not.toHaveProperty('stationInstructions');
      }
      const receipts = turnReceipts(threadId);
      expect(receipts).toHaveLength(2);
      const receipt = receipts[1];
      if (guidanceDue) {
        expect(next).toContain(originalText);
        expect(receipt).toMatchObject({
          text: originalText,
          digest: createHash('sha256')
            .update(originalText)
            .digest('hex')
            .slice(0, 16),
          bytes: Buffer.byteLength(originalText),
          delivered: true,
        });
      } else {
        expect(next).not.toContain('<station_instructions>');
        expect(receipt).toEqual(
          optOut
            ? { version: 1, channel: 'none', reason: 'agent-disabled' }
            : undefined,
        );
      }
    },
  );

  test('a successor resuming the native transcript is not re-told; a fresh one is', async () => {
    const adapter = new GuidingAdapter();
    const orchestration = start(adapter);
    const conversationId = 'thread-lineage';
    await startSession(orchestration, conversationId);
    const text = receiptText(conversationId);
    const first = await send(orchestration, adapter, conversationId, 'Hello');
    expect(first?.input).toContain(text);

    async function successor(resumeCursor?: unknown) {
      const id = `${conversationId}:session:${randomUUID()}`;
      eventStore.reserveNextConversationSession({
        conversationId,
        predecessorSessionId: conversationId,
        proposedSessionId: id,
        createdAt: new Date().toISOString(),
      });
      await startSession(orchestration, id, resumeCursor);
      return id;
    }

    // The continuation path's shape: the predecessor's cursor, so the engine
    // resumes the transcript that already holds the first turn's text.
    const resumed = await successor({ nativeSession: 'native-1' });
    expect(
      eventStore
        .listEvents(resumed)
        .find((event) => event.method === 'session.started')?.payload,
    ).toMatchObject({ metadata: { nativeSessionResumed: true } });
    const again = await send(orchestration, adapter, resumed, 'Continue');
    expect(again?.input).toBe('Continue');

    // Instructions that changed since (here, delegate_task withdrawn) still
    // do not reach the resumed transcript: delivery is once per native
    // transcript. A fresh native transcript gets the current version.
    available = ['station-control_wait_session'];
    const changed = await successor({ nativeSession: 'native-1' });
    expect(deliveryOf(changed)?.stationInstructions).toBeUndefined();
    expect((await send(orchestration, adapter, changed, 'More'))?.input).toBe(
      'More',
    );
    const fresh = await successor();
    const freshText = receiptText(fresh);
    expect(freshText).not.toBe(text);
    const told = await send(orchestration, adapter, fresh, 'Restart');
    expect(told?.input).toContain(AUTHORED_PROMPT);
    expect(told?.input).toContain(freshText);
    expect(told?.input.endsWith('\nRestart')).toBe(true);
  });
});
