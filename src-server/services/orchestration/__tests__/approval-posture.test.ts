/**
 * #2436 / #2409: the approval posture is a server-ordered session decision.
 * Every test drives the real `OrchestrationService` command path
 * (`dispatchWithReceipt`) and the real SQLite `EventStore`; only the engine
 * is a recording fake, so each assertion reads the exact `modelOptions` an
 * adapter would receive at a session start or turn start.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ClientOrigin } from '@kontourai/station-contracts/client-origin';
import type { AcpApprovalControl } from '@kontourai/station-contracts/engine-capability-matrix';
import type { SetApprovalModeResult } from '@kontourai/station-contracts/orchestration';
import {
  type ApprovalMode,
  PROVIDER_MUSE,
} from '@kontourai/station-contracts/provider';
import {
  type CanonicalRuntimeEvent,
  SERVER_EVENTS,
} from '@kontourai/station-contracts/runtime-events';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { confinementProvidersForTests } from '../../../__test-utils__/confinement-providers.js';
import { awaitSessionRecoveryCompleted } from '../../../__test-utils__/session-runtime-barriers.js';
import type {
  ProviderAdapterMetadata,
  ProviderAdapterShape,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionStartInput,
  ProviderTurnStartResult,
} from '../../../providers/adapter-shape.js';
import { ApprovalGovernanceRefusedError } from '../../../providers/adapter-shape.js';
import { codexSandboxConfinementProvider } from '../../../providers/adapters/codex-confinement.js';
import type { IProviderAdapterRegistry } from '../../../providers/provider-interfaces.js';
import { AsyncEventQueue } from '../../../providers/sessions/async-event-queue.js';
import { createChildDelegationContext } from '../../../runtime/agents/delegation.js';
import { fullAccessGrantForTesting } from '../../../security/coding-authority.js';
import {
  installManagedApprovalCeiling,
  ManagedApprovalCeilingRefusedError,
} from '../../../security/managed-approval-ceiling.js';
import { ApprovalPosture } from '../approval-posture.js';
import { EventBus } from '../event-bus.js';
import { EventStore } from '../event-store.js';
import { OrchestrationService } from '../orchestration-service.js';

class RecordingAdapter implements ProviderAdapterShape {
  readonly metadata: ProviderAdapterMetadata;
  readonly events = new AsyncEventQueue<CanonicalRuntimeEvent>();
  readonly sessions = new Map<string, ProviderSession>();
  readonly starts: ProviderSessionStartInput[] = [];
  readonly turns: ProviderSendTurnInput[] = [];
  /** Thrown by the next `sendTurn`, before it has any effect. */
  nextTurnError: Error | undefined;
  /**
   * A start the engine refuses before any effect. Like the ACP adapter, the
   * refusal is raised by the preflight AND by `startSession` itself, which
   * re-checks when no preflight ran.
   */
  startRefusal: Error | undefined;
  /** Set: sessions resume from this cursor, so an idle engine is parkable. */
  resumeCursor: unknown;

  async preflightStart(): Promise<void> {
    if (this.startRefusal) throw this.startRefusal;
  }
  private turnCount = 0;

  constructor(readonly provider: 'claude' | 'codex' | 'acp') {
    this.metadata = {
      displayName: provider,
      description: `${provider} posture test adapter`,
      capabilities: ['agent-runtime'],
    };
  }

  async startSession(
    input: ProviderSessionStartInput,
  ): Promise<ProviderSession> {
    if (this.startRefusal) throw this.startRefusal;
    this.starts.push(input);
    const now = new Date().toISOString();
    // Like every real adapter: the start's metadata (the Agent slug the
    // server reads for the Agent's default) rides `session.started`.
    this.events.push({
      eventId: `${input.threadId}:started:${this.starts.length}`,
      provider: this.provider,
      threadId: input.threadId,
      createdAt: now,
      method: 'session.started',
      sessionId: input.threadId,
      metadata: input.metadata,
    } as CanonicalRuntimeEvent);
    const session: ProviderSession = {
      provider: this.provider,
      threadId: input.threadId,
      status: 'ready',
      ...(this.resumeCursor === undefined || this.resumeCursor === null
        ? {}
        : { resumeCursor: this.resumeCursor }),
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(input.threadId, session);
    return session;
  }

  async sendTurn(
    input: ProviderSendTurnInput,
  ): Promise<ProviderTurnStartResult> {
    const refusal = this.nextTurnError;
    this.nextTurnError = undefined;
    if (refusal) throw refusal;
    this.turns.push(input);
    this.turnCount += 1;
    return { threadId: input.threadId, turnId: `turn-${this.turnCount}` };
  }

  async interruptTurn() {
    return { outcome: 'no-active-turn' } as const;
  }
  async respondToRequest(): Promise<void> {}
  readonly stops: string[] = [];
  async stopSession(threadId: string): Promise<void> {
    this.stops.push(threadId);
    this.sessions.delete(threadId);
    // Like every real adapter: stopping an engine publishes its exit (only
    // for the resumable sessions the park tests use).
    if (this.resumeCursor === undefined || this.resumeCursor === null) return;
    this.events.push({
      eventId: `${threadId}:exited:${this.stops.length}`,
      provider: this.provider,
      threadId,
      sessionId: threadId,
      createdAt: new Date().toISOString(),
      method: 'session.exited',
      reason: 'stopped',
    } as CanonicalRuntimeEvent);
  }
  async listSessions(): Promise<ProviderSession[]> {
    return [...this.sessions.values()];
  }
  async hasSession(threadId: string): Promise<boolean> {
    return this.sessions.has(threadId);
  }
  async stopAll(): Promise<void> {}
  streamEvents(options?: {
    signal?: AbortSignal;
  }): AsyncIterable<CanonicalRuntimeEvent> {
    return this.events.iterable(options);
  }

  /** The posture the engine was last asked to run a turn in. */
  lastTurnMode(): unknown {
    return this.turns.at(-1)?.modelOptions?.approvalMode;
  }
}

function registry(adapters: ProviderAdapterShape[]): IProviderAdapterRegistry {
  return {
    register() {},
    get: (provider) => adapters.find((a) => a.provider === provider),
    list: () => adapters,
  };
}

const phone: ClientOrigin = {
  version: 1,
  actor: { kind: 'device', deviceId: 'phone' },
  reported: { version: 1, surface: 'mobile', build: '1' },
};
const desktop: ClientOrigin = {
  version: 1,
  actor: { kind: 'device', deviceId: 'desktop' },
  reported: { version: 1, surface: 'desktop', build: '1' },
};

describe('server-ordered approval posture (#2436)', () => {
  let tmp: string;
  let store: EventStore;
  let bus: EventBus;
  let claude: RecordingAdapter;
  let codex: RecordingAdapter;
  let acp: RecordingAdapter;
  let stationDefault: ApprovalMode | undefined;
  let agentDefaults: Record<string, ApprovalMode | undefined>;
  let acpControls: Record<string, AcpApprovalControl>;
  let service: OrchestrationService;

  function createService(): OrchestrationService {
    return new OrchestrationService({
      adapterRegistry: registry([claude, codex, acp]),
      eventBus: bus,
      eventStore: store,
      acpApprovalControl: (connectionId) => acpControls[connectionId],
      resolveStationDefaultApprovalMode: async () => stationDefault,
      // #2494: Seatbelt available on any host, so Claude resolves the same.
      confinementProviders: confinementProvidersForTests(),
      // The authored-Agent start gate (resolveSessionAgent) is satisfied the
      // way production resolves a defined Agent.
      resolveSessionAgent: async (input) => ({
        ...input,
        agent: { slug: String(input.metadata?.agentSlug ?? 'claude') },
      }),
      loadAgentExecutionConfig: async (slug) =>
        agentDefaults[slug] ? { approvalMode: agentDefaults[slug] } : undefined,
      logger: { debug: vi.fn(), warn: vi.fn() },
    });
  }

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'approval-posture-'));
    store = new EventStore(join(tmp, 'orchestration.sqlite'));
    bus = new EventBus();
    claude = new RecordingAdapter('claude');
    codex = new RecordingAdapter('codex');
    acp = new RecordingAdapter('acp');
    stationDefault = undefined;
    agentDefaults = {};
    acpControls = {};
    service = createService();
  });

  afterEach(async () => {
    await service.shutdown();
    store.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  /**
   * A session start. `operator` starts it as a caller that may grant full
   * access (the routes mint that grant from the request, #2493); without it
   * the start is an unattended one (a webhook, a monitor, an agent's tool).
   */
  async function start(
    threadId: string,
    provider: 'claude' | 'codex' | 'acp' = 'claude',
    approvalMode?: ApprovalMode,
    agentSlug?: string,
    options: { operator?: boolean } = {},
  ) {
    await service.dispatch(
      {
        type: 'startSession',
        input: {
          threadId,
          provider,
          ...(approvalMode ? { modelOptions: { approvalMode } } : {}),
          ...(agentSlug ? { metadata: { agentSlug } } : {}),
        },
      },
      options.operator
        ? { fullAccessGrant: fullAccessGrantForTesting() }
        : undefined,
    );
    const deadline = Date.now() + 2000;
    while (
      !store
        .listEvents(threadId)
        .some((row) => row.payload.method === 'session.started')
    ) {
      if (Date.now() > deadline) throw new Error('session.started not seen');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  /** The latest decision recorded on `threadId`: what an up-to-date client folded. */
  function latestDecisionSequence(threadId: string): number | null {
    const sequences = store
      .listEvents(threadId)
      .filter((row) => row.payload.method === 'session.approval-mode-set')
      .map((row) => row.globalSequence);
    return sequences.length > 0 ? Math.max(...sequences) : null;
  }

  /** A pick; without an explicit basis, made having seen every decision. */
  async function decide(
    threadId: string,
    approvalMode: ApprovalMode,
    clientOrigin?: ClientOrigin,
    basedOnSequence: number | null = latestDecisionSequence(threadId),
  ): Promise<SetApprovalModeResult> {
    return (await service.dispatch(
      {
        type: 'setApprovalMode',
        threadId,
        approvalMode,
        basedOnSequence,
      },
      clientOrigin ? { clientOrigin } : undefined,
    )) as SetApprovalModeResult;
  }

  /** A turn with no posture on it: every #2418 surface sends exactly this. */
  async function turn(
    threadId: string,
    extra: Partial<ProviderSendTurnInput> = {},
  ) {
    await service.dispatch({
      type: 'sendTurn',
      input: { threadId, input: 'go', ...extra },
    });
  }

  test('acpApprovalControlOf returns the connection control the service was given', () => {
    acpControls = { 'kiro-a': 'station', 'kiro-b': 'requests' };
    const fresh = createService();
    expect(fresh.acpApprovalControlOf('kiro-a')).toBe('station');
    expect(fresh.acpApprovalControlOf('kiro-b')).toBe('requests');
    expect(fresh.acpApprovalControlOf('unknown')).toBeUndefined();
  });

  test('a decision is recorded as a session event at its server sequence, and published', async () => {
    await start('t-record');
    const published: CanonicalRuntimeEvent[] = [];
    bus.subscribe((frame) => {
      if (frame.event === SERVER_EVENTS.ORCHESTRATION_EVENT)
        published.push((frame.data as { event: CanonicalRuntimeEvent }).event);
    });

    const recorded = await decide('t-record', 'ask', phone);

    const persisted = store
      .listEvents('t-record')
      .find((row) => row.payload.method === 'session.approval-mode-set');
    expect(persisted?.payload).toMatchObject({
      method: 'session.approval-mode-set',
      approvalMode: 'ask',
      clientOrigin: phone,
    });
    expect(recorded).toEqual({
      threadId: 't-record',
      recorded: true,
      approvalMode: 'ask',
      sequence: persisted?.globalSequence,
    });
    expect(
      published.some((event) => event.method === 'session.approval-mode-set'),
    ).toBe(true);
  });

  test('#2418: a turn that carries no posture runs at the recorded one', async () => {
    await start('t-2418');
    await decide('t-2418', 'ask');
    await turn('t-2418');
    expect(claude.lastTurnMode()).toBe('ask');
  });

  test('the recorded posture replaces a posture the turn carried on the default channel', async () => {
    await start('t-replace');
    await decide('t-replace', 'ask');
    await turn('t-replace', { modelOptions: { approvalMode: 'never' } });
    expect(claude.lastTurnMode()).toBe('ask');
  });

  test('with nothing recorded, the default channel passes through unchanged', async () => {
    await start('t-default-channel');
    await turn('t-default-channel', { modelOptions: { approvalMode: 'auto' } });
    expect(claude.lastTurnMode()).toBe('auto');
    await turn('t-default-channel');
    expect(claude.turns.at(-1)?.modelOptions).toBeUndefined();
  });

  test('the latest decision by server order wins, whichever device made it', async () => {
    await start('t-order');
    const first = await decide('t-order', 'never', desktop);
    const second = await decide('t-order', 'ask', phone);
    expect(second.sequence).toBeGreaterThan(first.sequence);
    await turn('t-order');
    expect(claude.lastTurnMode()).toBe('ask');
    await decide('t-order', 'never', desktop);
    await turn('t-order');
    expect(claude.lastTurnMode()).toBe('never');
  });

  test('a re-pick of the same posture is recorded again and ordered after the decision it follows', async () => {
    await start('t-repick');
    const desktopAsk = await decide('t-repick', 'ask', desktop);
    const phoneNever = await decide('t-repick', 'never', phone);
    // The desktop re-picks Ask. Nothing changes on the chip it already
    // shows, but it is a decision and must outrank the phone's.
    const desktopAgain = await decide('t-repick', 'ask', desktop);
    expect(desktopAgain.sequence).toBeGreaterThan(phoneNever.sequence);
    expect(
      store
        .listEvents('t-repick')
        .filter((row) => row.payload.method === 'session.approval-mode-set')
        .map((row) => row.globalSequence),
    ).toEqual([
      desktopAsk.sequence,
      phoneNever.sequence,
      desktopAgain.sequence,
    ]);
    await turn('t-repick');
    expect(claude.lastTurnMode()).toBe('ask');
  });

  describe('compare-and-set (#2436 MEDIUM-1)', () => {
    test('G-off: an offline pick made before a decision it never saw is dropped; the newer decision stands', async () => {
      await start('t-goff');
      const seen = await decide('t-goff', 'auto', desktop);
      // The desktop goes offline having seen `auto`, and picks never.
      // Meanwhile the phone tightens to Ask.
      const phoneAsk = await decide('t-goff', 'ask', phone);
      // The desktop reconnects: its pick names the decision it had seen.
      const late = await decide('t-goff', 'never', desktop, seen.sequence);
      expect(late).toEqual({
        threadId: 't-goff',
        recorded: false,
        approvalMode: 'ask',
        sequence: phoneAsk.sequence,
      });
      await turn('t-goff');
      expect(claude.lastTurnMode()).toBe('ask');
      expect(
        store
          .listEvents('t-goff')
          .filter((row) => row.payload.method === 'session.approval-mode-set'),
      ).toHaveLength(2);
    });

    test('a pick made on the latest decision is recorded', async () => {
      await start('t-cas-ok');
      const seen = await decide('t-cas-ok', 'ask', phone);
      const pick = await decide('t-cas-ok', 'never', desktop, seen.sequence);
      expect(pick.recorded).toBe(true);
      await turn('t-cas-ok');
      expect(claude.lastTurnMode()).toBe('never');
    });

    test('a pick made having seen no decision loses to one that exists', async () => {
      await start('t-cas-null');
      await decide('t-cas-null', 'ask', phone);
      const pick = await decide('t-cas-null', 'never', desktop, null);
      expect(pick).toMatchObject({ recorded: false, approvalMode: 'ask' });
      // With none recorded, the same pick is recorded.
      await start('t-cas-null-empty');
      expect(
        (await decide('t-cas-null-empty', 'never', desktop, null)).recorded,
      ).toBe(true);
    });

    test('the duplicate-carry race: the same pick sent twice on one basis leaves the posture unchanged', async () => {
      await start('t-dup');
      const seen = await decide('t-dup', 'auto', desktop);
      // The command and a send carrying the same queued pick both arrive.
      const first = await decide('t-dup', 'ask', desktop, seen.sequence);
      const second = await decide('t-dup', 'ask', desktop, seen.sequence);
      expect(first.recorded).toBe(true);
      // As strict as the decision that stands, so it is recorded again; the
      // posture does not move.
      expect(second).toMatchObject({ recorded: true, approvalMode: 'ask' });
      expect(second.sequence).toBeGreaterThan(first.sequence);
      await turn('t-dup');
      expect(claude.lastTurnMode()).toBe('ask');
    });

    test("a fresh device's stricter pick is recorded, whatever it has seen", async () => {
      await start('t-fresh');
      await decide('t-fresh', 'never', desktop);
      // A phone that has seen no decision tightens: never refused.
      const phoneAuto = await decide('t-fresh', 'auto', phone, null);
      expect(phoneAuto).toMatchObject({ recorded: true, approvalMode: 'auto' });
      const phoneAsk = await decide('t-fresh', 'ask', phone, null);
      expect(phoneAsk).toMatchObject({ recorded: true, approvalMode: 'ask' });
      // Loosening on the same stale basis is still held to it.
      const phoneNever = await decide('t-fresh', 'never', phone, null);
      expect(phoneNever).toMatchObject({
        recorded: false,
        approvalMode: 'ask',
        sequence: phoneAsk.sequence,
      });
      await turn('t-fresh');
      expect(claude.lastTurnMode()).toBe('ask');
    });

    test('a Default pick is always held to its basis: a stale one is refused even if it resolves stricter now', async () => {
      // The reviewer's sequence: the phone decides Ask; the desktop, having
      // seen only its own Auto, picks Default while the Agent default is
      // Ask; the operator later raises the Agent default to full access.
      agentDefaults.builder = 'ask';
      await start('t-default-stale', 'claude', undefined, 'builder');
      const seen = await decide('t-default-stale', 'auto', desktop);
      const phoneAsk = await decide('t-default-stale', 'ask', phone);
      const stale = await decide(
        't-default-stale',
        'connection-default',
        desktop,
        seen.sequence,
      );
      expect(stale).toEqual({
        threadId: 't-default-stale',
        recorded: false,
        approvalMode: 'ask',
        sequence: phoneAsk.sequence,
      });
      agentDefaults.builder = 'never';
      await turn('t-default-stale');
      expect(claude.lastTurnMode()).toBe('ask');
      // A Default made on the latest decision is recorded as ever.
      expect(
        await decide(
          't-default-stale',
          'connection-default',
          desktop,
          phoneAsk.sequence,
        ),
      ).toMatchObject({ recorded: true });
    });

    test('a fresh device with no basis cannot pick Default over any decision', async () => {
      await start('t-default-fresh');
      await decide('t-default-fresh', 'never', desktop);
      expect(
        await decide('t-default-fresh', 'connection-default', phone, null),
      ).toMatchObject({ recorded: false, approvalMode: 'never' });
    });

    test("a fresh device's Ask is recorded over a standing Default; its Auto is held", async () => {
      // A standing Default is ranked by nothing: what it resolves to can
      // change. Ask is at least as strict as any posture, so it is recorded
      // all the same.
      await start('t-default-standing');
      await decide('t-default-standing', 'connection-default', desktop);
      expect(
        await decide('t-default-standing', 'ask', phone, null),
      ).toMatchObject({ recorded: true, approvalMode: 'ask' });
      // A looser Auto on the same stale basis is still held to it.
      expect(
        await decide('t-default-standing', 'auto', phone, null),
      ).toMatchObject({ recorded: false, approvalMode: 'ask' });
    });

    test('Auto is held over a standing Default even while that Default resolves to full access', async () => {
      stationDefault = 'never';
      await start('t-default-auto');
      await decide('t-default-auto', 'connection-default', desktop);
      // Auto is stricter than what the Default resolves to NOW, but the
      // Default could be lowered later; a stale Auto stays held.
      expect(await decide('t-default-auto', 'auto', phone, null)).toMatchObject(
        { recorded: false, approvalMode: 'connection-default' },
      );
    });

    test('the spawn window: a pick recorded before its session exists is the posture the session spawns in', async () => {
      const recorded = await service.recordApprovalModeDecision({
        threadId: 't-spawn-window',
        provider: 'claude',
        approvalMode: 'never',
        basedOnSequence: null,
      });
      expect(recorded.recorded).toBe(true);
      await start('t-spawn-window');
      expect(claude.starts.at(-1)?.modelOptions?.approvalMode).toBe('never');
    });
  });

  test('M1: a device that missed a tightening cannot resend a looser posture, because it sends none', async () => {
    await start('t-m1');
    await decide('t-m1', 'auto', desktop);
    await turn('t-m1');
    expect(claude.lastTurnMode()).toBe('auto');
    // The desktop is disconnected; the phone tightens.
    await decide('t-m1', 'ask', phone);
    // The desktop comes back and sends; a client no longer carries a
    // confirmed posture on its turns, so there is nothing to resend.
    await turn('t-m1');
    expect(claude.lastTurnMode()).toBe('ask');
  });

  test('a restored dormant session respawns in its recorded posture', async () => {
    store.upsertSession({
      provider: 'claude',
      threadId: 't-dormant',
      status: 'ready',
      resumeCursor: { cursor: 'resume-dormant' },
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:05.000Z',
    });
    store.appendEvent({
      eventId: 'posture-before-restart',
      provider: 'claude',
      threadId: 't-dormant',
      createdAt: '2026-09-01T00:00:01.000Z',
      method: 'session.approval-mode-set',
      sessionId: 't-dormant',
      approvalMode: 'never',
    });
    service.initialize();
    await awaitSessionRecoveryCompleted(service);
    await turn('t-dormant');
    expect(claude.starts.at(-1)?.threadId).toBe('t-dormant');
    expect(claude.starts.at(-1)?.modelOptions?.approvalMode).toBe('never');
  });

  describe('full access picked mid-chat on an engine spawned without its grant', () => {
    // Like Claude started with no Station mode: the live engine takes full
    // access only once a start at `never` spawned it with the grant.
    /** A turn the engine then finishes, as a real one does. */
    async function finishedTurn(threadId: string) {
      await turn(threadId);
      const turnId = `turn-${claude.turns.length}`;
      const invocationId = claude.turns.at(-1)?.invocationId;
      const identity = {
        provider: 'claude' as const,
        threadId,
        turnId,
        ...(invocationId ? { invocationId } : {}),
      };
      claude.events.push({
        ...identity,
        eventId: `${threadId}:${turnId}:started`,
        createdAt: new Date().toISOString(),
        method: 'turn.started',
        prompt: 'go',
      } as CanonicalRuntimeEvent);
      claude.events.push({
        ...identity,
        eventId: `${threadId}:${turnId}:completed`,
        createdAt: new Date().toISOString(),
        method: 'turn.completed',
        finishReason: 'stop',
      } as CanonicalRuntimeEvent);
      await vi.waitFor(() =>
        expect(
          store
            .listEvents(threadId)
            .some(
              (row) =>
                row.payload.method === 'turn.completed' &&
                row.payload.turnId === turnId,
            ),
        ).toBe(true),
      );
    }

    function grantOnlyAtSpawn(
      adapter: RecordingAdapter,
      resumeCursor: unknown = { cursor: 'resume-native' },
    ) {
      adapter.resumeCursor = resumeCursor;
      const granted = new Set<string>();
      const startSession = adapter.startSession.bind(adapter);
      adapter.startSession = async (input) => {
        if (input.modelOptions?.approvalMode === 'never')
          granted.add(input.threadId);
        else granted.delete(input.threadId);
        return startSession(input);
      };
      Object.assign(adapter, {
        turnNeedsEngineRelaunch: (
          threadId: string,
          modelOptions: Record<string, unknown> | undefined,
        ) => modelOptions?.approvalMode === 'never' && !granted.has(threadId),
      });
    }

    test('the next turn relaunches the idle engine in place at the recorded full access', async () => {
      grantOnlyAtSpawn(claude);
      await start('t-relaunch', 'claude', undefined, undefined, {
        operator: true,
      });
      await finishedTurn('t-relaunch');
      expect(claude.starts).toHaveLength(1);
      expect(claude.starts[0]?.modelOptions?.approvalMode).toBeUndefined();

      await decide('t-relaunch', 'never', phone);
      await finishedTurn('t-relaunch');

      expect(claude.stops).toEqual(['t-relaunch']);
      expect(claude.starts).toHaveLength(2);
      expect(claude.starts[1]).toMatchObject({
        threadId: 't-relaunch',
        modelOptions: { approvalMode: 'never' },
        resumeCursor: { cursor: 'resume-native' },
      });
      expect(claude.turns.map((t) => t.threadId)).toEqual([
        't-relaunch',
        't-relaunch',
      ]);
      expect(claude.lastTurnMode()).toBe('never');
      // The relaunch is a park, not an ending.
      expect(
        store
          .listEvents('t-relaunch')
          .some((row) => row.payload.method === 'session.exited'),
      ).toBe(false);

      // Granted now: the following turn reuses the relaunched engine.
      await turn('t-relaunch');
      expect(claude.starts).toHaveLength(2);
      expect(claude.stops).toHaveLength(1);
    });

    test('an engine that cannot resume keeps running, and the turn goes to it unchanged', async () => {
      // No resume cursor: a relaunch would lose the conversation.
      grantOnlyAtSpawn(claude, null);
      await start('t-relaunch-unresumable', 'claude', undefined, undefined, {
        operator: true,
      });
      await finishedTurn('t-relaunch-unresumable');
      await decide('t-relaunch-unresumable', 'never', phone);
      await finishedTurn('t-relaunch-unresumable');

      expect(claude.stops).toEqual([]);
      expect(claude.starts).toHaveLength(1);
      expect(claude.lastTurnMode()).toBe('never');
    });
  });

  test('Codex takes the recorded posture on every turn start', async () => {
    await start('t-codex', 'codex');
    await decide('t-codex', 'auto');
    await turn('t-codex');
    expect(codex.lastTurnMode()).toBe('auto');
  });

  test('an engine with no approval control refuses the command and its turns carry no posture', async () => {
    await start('t-acp', 'acp');
    await expect(decide('t-acp', 'ask')).rejects.toThrow(
      'This engine has no approval control.',
    );
    await turn('t-acp');
    expect(acp.turns.at(-1)?.modelOptions).toBeUndefined();
  });

  describe("#3290: an ACP thread's approval control is its connection's", () => {
    async function startOn(
      threadId: string,
      connectionId: string,
      modelOptions?: Record<string, unknown>,
    ) {
      await service.dispatch({
        type: 'startSession',
        input: {
          threadId,
          provider: 'acp',
          metadata: { connectionId },
          ...(modelOptions ? { modelOptions } : {}),
        },
      });
      const deadline = Date.now() + 2000;
      while (
        !store
          .listEvents(threadId)
          .some((row) => row.payload.method === 'session.started')
      ) {
        if (Date.now() > deadline) throw new Error('session.started not seen');
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }

    beforeEach(() => {
      acpControls = { opencode: 'station', kiro: 'engine' };
    });

    test('a Station-governed engine starts in the default and takes each recorded change on its next turn', async () => {
      stationDefault = 'auto';
      await startOn('t-opencode', 'opencode');
      expect(acp.starts.at(-1)?.modelOptions?.approvalMode).toBe('auto');

      await expect(decide('t-opencode', 'ask')).resolves.toMatchObject({
        recorded: true,
        approvalMode: 'ask',
      });
      await turn('t-opencode');
      expect(acp.lastTurnMode()).toBe('ask');

      await decide('t-opencode', 'auto');
      await turn('t-opencode');
      expect(acp.lastTurnMode()).toBe('auto');
      // Recorded exactly like any engine's decision.
      expect(
        store
          .listEvents('t-opencode')
          .filter((row) => row.payload.method === 'session.approval-mode-set')
          .map(
            (row) => (row.payload as { approvalMode?: string }).approvalMode,
          ),
      ).toEqual(['ask', 'auto']);
    });

    test("Default follows the engine's own configuration until Station takes over, then means Ask", async () => {
      await startOn('t-opencode-native', 'opencode');
      // Nothing configured: no mode, so OpenCode runs on its own rules.
      expect(acp.starts.at(-1)?.modelOptions).toBeUndefined();
      await turn('t-opencode-native');
      expect(acp.lastTurnMode()).toBeUndefined();

      await decide('t-opencode-native', 'auto');
      await turn('t-opencode-native');
      expect(acp.lastTurnMode()).toBe('auto');

      await decide('t-opencode-native', 'connection-default');
      await turn('t-opencode-native');
      expect(acp.lastTurnMode()).toBe('ask');
    });

    test('a takeover survives the engine exiting: Default after it still means Ask (finding 4)', async () => {
      await startOn('t-opencode-respawn', 'opencode');
      await decide('t-opencode-respawn', 'ask');
      await turn('t-opencode-respawn');
      expect(acp.lastTurnMode()).toBe('ask');
      // What the OpenCode adapter reports once it runs a Station mode.
      const now = new Date().toISOString();
      acp.events.push({
        eventId: 't-opencode-respawn:turn-report',
        provider: 'acp',
        threadId: 't-opencode-respawn',
        createdAt: now,
        method: 'turn.started',
        turnId: 'reported-turn',
        prompt: 'go',
        metadata: { approvalMode: 'ask' },
      } as CanonicalRuntimeEvent);
      // The engine exits (an idle park or a crash): Station's in-memory
      // record of what it applied is cleared.
      acp.events.push({
        eventId: 't-opencode-respawn:exited',
        provider: 'acp',
        threadId: 't-opencode-respawn',
        createdAt: now,
        method: 'session.exited',
        sessionId: 't-opencode-respawn',
        reason: 'parked',
      } as CanonicalRuntimeEvent);
      const deadline = Date.now() + 2000;
      while (
        !store
          .listEvents('t-opencode-respawn')
          .some((row) => row.payload.method === 'session.exited')
      ) {
        if (Date.now() > deadline) throw new Error('session.exited not seen');
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await decide('t-opencode-respawn', 'connection-default');
      await turn('t-opencode-respawn');
      expect(acp.lastTurnMode()).toBe('ask');
    });

    test('Claude keeps its existing Default after an exit: the engine configuration', async () => {
      await start('t-claude-respawn', 'claude');
      await decide('t-claude-respawn', 'auto');
      await turn('t-claude-respawn');
      claude.events.push({
        eventId: 't-claude-respawn:exited',
        provider: 'claude',
        threadId: 't-claude-respawn',
        createdAt: new Date().toISOString(),
        method: 'session.exited',
        sessionId: 't-claude-respawn',
        reason: 'parked',
      } as CanonicalRuntimeEvent);
      const deadline = Date.now() + 2000;
      while (
        !store
          .listEvents('t-claude-respawn')
          .some((row) => row.payload.method === 'session.exited')
      ) {
        if (Date.now() > deadline) throw new Error('session.exited not seen');
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await decide('t-claude-respawn', 'connection-default');
      await turn('t-claude-respawn');
      expect(claude.lastTurnMode()).toBeUndefined();
    });

    test('a governance refusal keeps its code through the command seam, so clients withhold Retry', async () => {
      await startOn('t-opencode-refused', 'opencode');
      acp.nextTurnError = new ApprovalGovernanceRefusedError(
        "Couldn't switch OpenCode to Station's approval rules; it's still using its own settings, so this message was not sent: your OpenCode configuration overrides Station's approval rules for bash in the build agent (it would run without asking).",
      );
      await expect(turn('t-opencode-refused')).rejects.toMatchObject({
        code: 'acp_approval_governance_refused',
      });
    });

    test('a governance refusal at start keeps its code, and is not reported as a start that may have happened', async () => {
      acp.startRefusal = new ApprovalGovernanceRefusedError(
        "Station can't apply its approval mode to OpenCode, so the chat was not started: your OpenCode configuration overrides Station's approval rules for bash in the build agent (it would run without asking).",
      );
      try {
        const startsBefore = acp.starts.length;
        await expect(
          service.dispatch({
            type: 'startSession',
            input: {
              threadId: 't-opencode-start-refused',
              provider: 'acp',
              metadata: { connectionId: 'opencode' },
              modelOptions: { approvalMode: 'ask' },
            },
          }),
        ).rejects.toMatchObject({ code: 'acp_approval_governance_refused' });
        expect(acp.starts).toHaveLength(startsBefore);
      } finally {
        acp.startRefusal = undefined;
      }
    });

    describe('a governance refusal says truthfully what Default would do', () => {
      const refusal = () =>
        new ApprovalGovernanceRefusedError(
          "Couldn't switch OpenCode to Station's approval rules; it's still using its own settings, so this message was not sent: your OpenCode configuration overrides Station's approval rules for bash in the build agent (it would run without asking).",
        );
      const KEEP_OWN = /Pick Default to keep using OpenCode's own settings\.$/;

      test('with nothing configured and no takeover, Default keeps OpenCode on its own settings, and does', async () => {
        await startOn('t-default-native', 'opencode');
        await decide('t-default-native', 'ask');
        acp.nextTurnError = refusal();
        await expect(turn('t-default-native')).rejects.toMatchObject({
          code: 'acp_approval_governance_refused',
          message: expect.stringMatching(KEEP_OWN),
        });
        // The refused Ask never applied, so Default asks for nothing.
        await decide('t-default-native', 'connection-default');
        await turn('t-default-native');
        expect(acp.turns.at(-1)?.modelOptions?.approvalMode).toBeUndefined();
      });

      test('with a Station default, the refusal says Default applies it too', async () => {
        stationDefault = 'auto';
        acp.startRefusal = refusal();
        try {
          await expect(
            startOn('t-default-configured', 'opencode'),
          ).rejects.toMatchObject({
            code: 'acp_approval_governance_refused',
            message: expect.stringMatching(
              /Picking Default won't avoid this: it applies the approval mode set as this Agent's or this Station's default\.$/,
            ),
          });
        } finally {
          acp.startRefusal = undefined;
        }
      });

      test('after Station took the chat over, the refusal says Default keeps Ask', async () => {
        await startOn('t-default-takeover', 'opencode', {
          approvalMode: 'ask',
        });
        await turn('t-default-takeover');
        await decide('t-default-takeover', 'auto');
        acp.nextTurnError = refusal();
        await expect(turn('t-default-takeover')).rejects.toMatchObject({
          message: expect.stringMatching(
            /Picking Default won't avoid this: Station already applied its approval rules in this chat, so Default keeps them at Ask\.$/,
          ),
        });
        await decide('t-default-takeover', 'connection-default');
        await turn('t-default-takeover');
        expect(acp.lastTurnMode()).toBe('ask');
      });

      test("a start refusal with nothing configured says Default starts on OpenCode's own settings", async () => {
        acp.startRefusal = refusal();
        try {
          await expect(
            startOn('t-default-start-native', 'opencode', {
              approvalMode: 'ask',
            }),
          ).rejects.toMatchObject({ message: expect.stringMatching(KEEP_OWN) });
        } finally {
          acp.startRefusal = undefined;
        }
      });
    });

    test('full access on a confined Station-governed engine applies Auto', async () => {
      await startOn('t-opencode-confined', 'opencode', {
        approvalMode: 'never',
      });
      expect(acp.starts.at(-1)?.modelOptions?.approvalMode).toBe('auto');
    });

    test('an engine that decides for itself takes no posture, and a carried one is refused', async () => {
      stationDefault = 'auto';
      await startOn('t-kiro', 'kiro');
      expect(acp.starts.at(-1)?.modelOptions).toBeUndefined();
      await expect(decide('t-kiro', 'ask')).rejects.toThrow(
        'This engine has no approval control.',
      );
      await turn('t-kiro');
      expect(acp.turns.at(-1)?.modelOptions).toBeUndefined();
      await expect(
        startOn('t-kiro-carried', 'kiro', { approvalMode: 'ask' }),
      ).rejects.toThrow("Unsupported option 'approvalMode'");
    });

    test('a connection this Station does not know has no approval control', async () => {
      await startOn('t-unknown-acp', 'gone');
      await expect(decide('t-unknown-acp', 'ask')).rejects.toThrow(
        'This engine has no approval control.',
      );
    });
  });

  test('an unknown session refuses the command', async () => {
    await expect(decide('t-missing', 'ask')).rejects.toThrow(
      'Session not found',
    );
  });

  describe("an Agent's default posture (#2436 owner request)", () => {
    test("a session of an Agent whose default is never starts at never, and a member's turn runs at it", async () => {
      agentDefaults.builder = 'never';
      await start('t-agent', 'claude', undefined, 'builder', {
        operator: true,
      });
      expect(claude.starts.at(-1)?.modelOptions?.approvalMode).toBe('never');
    });

    test('a member can tighten below it, and a Default pick returns to it', async () => {
      agentDefaults.builder = 'never';
      await start('t-agent-member', 'claude', undefined, 'builder', {
        operator: true,
      });
      await decide('t-agent-member', 'ask', phone);
      await turn('t-agent-member');
      expect(claude.lastTurnMode()).toBe('ask');
      await decide('t-agent-member', 'connection-default', phone);
      await turn('t-agent-member');
      expect(claude.lastTurnMode()).toBe('never');
    });

    test("the Agent's default outranks the Station default, and a recorded decision outranks both", async () => {
      agentDefaults.builder = 'auto';
      stationDefault = 'never';
      await start('t-agent-precedence', 'claude', undefined, 'builder', {
        operator: true,
      });
      expect(claude.starts.at(-1)?.modelOptions?.approvalMode).toBe('auto');
      await start('t-no-agent-default', 'claude', undefined, 'other', {
        operator: true,
      });
      expect(claude.starts.at(-1)?.modelOptions?.approvalMode).toBe('never');
    });

    test('a live session is not reconfigured by a default: a turn with nothing recorded sends no posture', async () => {
      agentDefaults.builder = 'never';
      await start('t-agent-turn', 'claude', undefined, 'builder');
      await turn('t-agent-turn');
      expect(claude.turns.at(-1)?.modelOptions).toBeUndefined();
    });
  });

  test('HIGH-2: a credential-profile recovery replay runs at the recorded posture, not the source turn', async () => {
    await start('t-recovery', 'claude', 'never');
    // The source turn ran at full access and failed on credentials. The
    // user then tightens.
    await decide('t-recovery', 'ask', phone);
    claude.starts.length = 0;
    await service['credentialProfileRecovery'].restartRecoverySession({
      threadId: 't-recovery',
      input: 'retry',
      modelOptions: { approvalMode: 'never' },
      recoveryCorrelationId: 'posture-recovery',
      signal: new AbortController().signal,
      credentialProfileRef: 'backup',
    });
    expect(claude.starts.at(-1)?.modelOptions?.approvalMode).toBe('ask');
    expect(claude.lastTurnMode()).toBe('ask');
  });

  describe('#2493: confinement is a server-derived axis beside the approval mode', () => {
    /** The confinement stamp on the thread's latest stored `session.started`. */
    function startStamp(threadId: string): unknown {
      const started = store
        .listEvents(threadId)
        .filter((row) => row.payload.method === 'session.started')
        .at(-1)?.payload as { metadata?: Record<string, unknown> } | undefined;
      return started?.metadata?.stationConfinement;
    }

    function restartForCredentialProfile(threadId: string) {
      return service['credentialProfileRecovery'].restartRecoverySession({
        threadId,
        input: 'retry',
        // The source turn's own posture: exactly what a confined caller
        // controls, so it must not decide confinement.
        modelOptions: { approvalMode: 'never' },
        recoveryCorrelationId: `recovery-${threadId}`,
        signal: new AbortController().signal,
        credentialProfileRef: 'backup',
      });
    }

    /** A session this process restored at boot without an engine. */
    function dormant(
      threadId: string,
      provider: 'claude' | 'codex',
      stamp: string | undefined,
      recordedNever = false,
    ) {
      store.upsertSession({
        provider,
        threadId,
        status: 'ready',
        resumeCursor: { cursor: `resume-${threadId}` },
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T00:00:05.000Z',
      });
      store.appendEvent({
        eventId: `${threadId}-started-before-restart`,
        provider,
        threadId,
        createdAt: '2026-09-01T00:00:01.000Z',
        method: 'session.started',
        sessionId: threadId,
        metadata: stamp === undefined ? {} : { stationConfinement: stamp },
      } as CanonicalRuntimeEvent);
      if (recordedNever)
        store.appendEvent({
          eventId: `${threadId}-never-before-restart`,
          provider,
          threadId,
          createdAt: '2026-09-01T00:00:02.000Z',
          method: 'session.approval-mode-set',
          sessionId: threadId,
          approvalMode: 'never',
        } as CanonicalRuntimeEvent);
    }

    test('an unattended start that reaches never through a default is confined: Codex keeps never sandboxed, Claude keeps never under its Seatbelt plan', async () => {
      stationDefault = 'never';
      await start('c-codex-station', 'codex');
      expect(codex.starts.at(-1)).toMatchObject({
        confinement: 'workspace',
        modelOptions: { approvalMode: 'never' },
      });
      await start('c-claude-station', 'claude');
      // #2494: the adapter applies it as Auto unless it observes the profile.
      expect(claude.starts.at(-1)).toMatchObject({
        confinement: 'workspace',
        modelOptions: { approvalMode: 'never' },
        confinementPlan: { mechanism: 'seatbelt', requiredLevel: 'os-profile' },
      });

      stationDefault = undefined;
      agentDefaults.builder = 'never';
      await start('c-claude-agent', 'claude', undefined, 'builder');
      expect(claude.starts.at(-1)).toMatchObject({
        confinement: 'workspace',
        modelOptions: { approvalMode: 'never' },
        confinementPlan: { mechanism: 'seatbelt' },
      });
      expect(startStamp('c-claude-agent')).toBe('workspace');
    });

    test('the operator starting at never, picked or by default, is host on both engines', async () => {
      stationDefault = 'never';
      await start('c-op-codex', 'codex', undefined, undefined, {
        operator: true,
      });
      expect(codex.starts.at(-1)).toMatchObject({
        confinement: 'host',
        modelOptions: { approvalMode: 'never' },
      });
      await start('c-op-claude', 'claude', 'never', undefined, {
        operator: true,
      });
      expect(claude.starts.at(-1)).toMatchObject({
        confinement: 'host',
        modelOptions: { approvalMode: 'never' },
      });
      expect(startStamp('c-op-claude')).toBe('host');
    });

    test('#2569: an engine with no approval knob still gets its confinement, so an ACP full-access mode can be withheld', async () => {
      await start('c-acp-unattended', 'acp');
      expect(acp.starts.at(-1)?.confinement).toBe('workspace');
      await turn('c-acp-unattended', { modelOptions: { mode: 'yolo' } });
      expect(acp.turns.at(-1)?.confinement).toBe('workspace');
      await start('c-acp-operator', 'acp', undefined, undefined, {
        operator: true,
      });
      expect(acp.starts.at(-1)?.confinement).toBe('host');
    });

    test('a caller-supplied confinement, stamp or grant look-alike is ignored', async () => {
      stationDefault = 'never';
      await service.dispatch(
        {
          type: 'startSession',
          input: {
            threadId: 'c-forged',
            provider: 'claude',
            confinement: 'host',
            metadata: { stationConfinement: 'host' },
          } as never,
        },
        // What a JSON body could carry: never the minted proof.
        { fullAccessGrant: {} as never },
      );
      expect(claude.starts.at(-1)).toMatchObject({
        confinement: 'workspace',
        // #2494: full access only under the Seatbelt plan.
        modelOptions: { approvalMode: 'never' },
        confinementPlan: { mechanism: 'seatbelt' },
        metadata: { stationConfinement: 'workspace' },
      });
      expect(startStamp('c-forged')).toBe('workspace');

      // On the options bag it is not an option any engine takes.
      const before = claude.starts.length;
      await expect(
        service.dispatch({
          type: 'startSession',
          input: {
            threadId: 'c-forged-options',
            provider: 'claude',
            modelOptions: { approvalMode: 'never', confinement: 'host' },
          },
        }),
      ).rejects.toThrow();
      expect(claude.starts).toHaveLength(before);
    });

    test('a confined session applies a carried never as auto on every turn; a host one keeps it', async () => {
      await start('c-turn-confined', 'claude', 'never');
      await turn('c-turn-confined', {
        modelOptions: { approvalMode: 'never' },
      });
      expect(claude.turns.at(-1)).toMatchObject({
        confinement: 'workspace',
        modelOptions: { approvalMode: 'auto' },
      });

      await start('c-turn-host', 'claude', 'never', undefined, {
        operator: true,
      });
      await turn('c-turn-host', { modelOptions: { approvalMode: 'never' } });
      expect(claude.turns.at(-1)).toMatchObject({
        confinement: 'host',
        modelOptions: { approvalMode: 'never' },
      });
    });

    test('the operator recording never on a confined conversation makes its turns and respawns host', async () => {
      stationDefault = 'never';
      await start('c-elevate', 'claude');
      expect(claude.starts.at(-1)?.confinement).toBe('workspace');

      await decide('c-elevate', 'never');
      await turn('c-elevate');
      expect(claude.turns.at(-1)).toMatchObject({
        confinement: 'host',
        modelOptions: { approvalMode: 'never' },
      });
      await restartForCredentialProfile('c-elevate');
      expect(claude.starts.at(-1)).toMatchObject({
        threadId: 'c-elevate',
        confinement: 'host',
        modelOptions: { approvalMode: 'never' },
      });
    });

    test('a credential-profile restart keeps the confinement its session started with', async () => {
      stationDefault = 'never';
      await start('c-cred-confined', 'claude');
      await restartForCredentialProfile('c-cred-confined');
      expect(claude.starts.at(-1)).toMatchObject({
        threadId: 'c-cred-confined',
        confinement: 'workspace',
        // #2494: the restart re-resolves the Seatbelt plan for its process.
        modelOptions: { approvalMode: 'never' },
        confinementPlan: { mechanism: 'seatbelt' },
      });
      expect(claude.lastTurnMode()).toBe('auto');
      // #2493 Q1: the replay goes straight to the adapter; it must carry the
      // session's confinement exactly like an ordinary turn.
      expect(claude.turns.at(-1)?.confinement).toBe('workspace');
      expect(startStamp('c-cred-confined')).toBe('workspace');

      await start('c-cred-host', 'claude', undefined, undefined, {
        operator: true,
      });
      await restartForCredentialProfile('c-cred-host');
      expect(claude.starts.at(-1)).toMatchObject({
        threadId: 'c-cred-host',
        confinement: 'host',
        modelOptions: { approvalMode: 'never' },
      });
      expect(claude.lastTurnMode()).toBe('never');
      expect(claude.turns.at(-1)?.confinement).toBe('host');
      expect(startStamp('c-cred-host')).toBe('host');
    });

    test.each([
      ['host', { operator: true }],
      ['workspace', {}],
    ] as const)(
      '#2493 Q1: a Codex credential-profile replay reaches the adapter as %s',
      async (expected, options) => {
        stationDefault = 'never';
        await start(
          `c-cred-codex-${expected}`,
          'codex',
          undefined,
          undefined,
          options,
        );
        await restartForCredentialProfile(`c-cred-codex-${expected}`);
        expect(codex.turns.at(-1)).toMatchObject({
          threadId: `c-cred-codex-${expected}`,
          confinement: expected,
          modelOptions: { approvalMode: 'never' },
        });
      },
    );

    test.each([
      {
        label: 'a workspace stamp',
        stamp: 'workspace',
        recordedNever: false,
        expected: 'workspace',
      },
      {
        label: 'a host stamp',
        stamp: 'host',
        recordedNever: false,
        expected: 'host',
      },
      {
        label: 'no stamp (a session from before #2493)',
        stamp: undefined,
        recordedNever: false,
        expected: 'workspace',
      },
      {
        label: 'no stamp but a recorded never',
        stamp: undefined,
        recordedNever: true,
        expected: 'host',
      },
    ] as const)(
      'a dormant respawn with $label runs $expected',
      async ({ stamp, recordedNever, expected }) => {
        stationDefault = 'never';
        dormant('c-dormant', 'codex', stamp, recordedNever);
        service.initialize();
        await awaitSessionRecoveryCompleted(service);
        await turn('c-dormant');
        expect(codex.starts.at(-1)).toMatchObject({
          threadId: 'c-dormant',
          confinement: expected,
        });
        // The respawn's own start event carries the stamp forward, so the
        // next respawn reads the same answer rather than "legacy".
        expect(startStamp('c-dormant')).toBe(
          stamp === 'host' ? 'host' : 'workspace',
        );
      },
    );
  });

  describe("a delegated Session starts at its delegating chat's level (owner decision 2026-11-28)", () => {
    afterEach(() => installManagedApprovalCeiling(null));

    async function awaitStarted(threadId: string) {
      const deadline = Date.now() + 2000;
      while (
        !store
          .listEvents(threadId)
          .some((row) => row.payload.method === 'session.started')
      ) {
        if (Date.now() > deadline) throw new Error('session.started not seen');
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    }

    /** The stored metadata of the thread's latest `session.started`. */
    function startedMetadata(threadId: string): Record<string, unknown> {
      const started = store
        .listEvents(threadId)
        .filter((row) => row.payload.method === 'session.started')
        .at(-1)?.payload as { metadata?: Record<string, unknown> } | undefined;
      return started?.metadata ?? {};
    }

    function recordsNoDecision(threadId: string): boolean {
      return !store
        .listEvents(threadId)
        .some((row) => row.payload.method === 'session.approval-mode-set');
    }

    /**
     * A `delegate_task` start as `delegateTask` makes it: the context the
     * route derived from the calling Session, its provenance, and no grant
     * (an agent never holds one).
     */
    async function delegate(
      threadId: string,
      parentSessionId: string,
      options: {
        provider?: 'claude' | 'codex';
        provenance?: 'caller-derived' | 'runtime-attested' | 'direct-claim';
        /** The start's `metadata.delegation`, when not the derived context. */
        claimed?: unknown;
      } = {},
    ) {
      const context = createChildDelegationContext({
        agentSlug: 'parent-agent',
        conversationId: parentSessionId,
        sessionId: parentSessionId,
      });
      const outcome = await service.startSessionInternal(
        {
          type: 'start-session',
          input: {
            threadId,
            provider: options.provider ?? 'claude',
            metadata: {
              agentSlug: 'target-agent',
              delegation: options.claimed ?? context,
            },
          },
        },
        {},
        {
          resourceAdmissionIntent: 'delegated_background',
          conversationIdentity: {
            conversationId: threadId,
            environmentId: 'station',
          },
          delegationProvenance: {
            context,
            provenance: options.provenance ?? 'caller-derived',
          },
        },
      );
      expect(outcome.status, JSON.stringify(outcome)).toBe('accepted');
      await awaitStarted(threadId);
      const adapter = options.provider === 'codex' ? codex : claude;
      return adapter.starts.at(-1);
    }

    test('an Ask parent starts its delegate at Ask, an Auto parent at Auto, above the target Agent default', async () => {
      agentDefaults['target-agent'] = 'auto';
      await start('d-parent-ask', 'claude', undefined, 'parent-agent');
      await decide('d-parent-ask', 'ask');
      expect(
        (await delegate('d-child-ask', 'd-parent-ask'))?.modelOptions,
      ).toEqual({ approvalMode: 'ask' });

      agentDefaults['target-agent'] = 'ask';
      await start('d-parent-auto', 'claude', undefined, 'parent-agent');
      await decide('d-parent-auto', 'auto');
      expect(
        (await delegate('d-child-auto', 'd-parent-auto'))?.modelOptions,
      ).toEqual({ approvalMode: 'auto' });
      expect(startedMetadata('d-child-auto')).toMatchObject({
        stationDelegationApprovalDefault: 'auto',
      });
      // A default, not a decision: nothing is recorded on the delegate.
      expect(recordsNoDecision('d-child-auto')).toBe(true);
    });

    test('with nothing recorded, the parent level is the mode Station started the parent in', async () => {
      agentDefaults['parent-agent'] = 'auto';
      agentDefaults['target-agent'] = 'ask';
      await start('d-parent-default', 'claude', undefined, 'parent-agent');
      expect(
        (await delegate('d-child-default', 'd-parent-default'))?.modelOptions,
      ).toEqual({ approvalMode: 'auto' });
    });

    test('a full-access parent gives a sandboxed full access: no grant, no host stamp, no decision', async () => {
      agentDefaults['target-agent'] = 'ask';
      await start('d-parent-full', 'codex', undefined, 'parent-agent', {
        operator: true,
      });
      await decide('d-parent-full', 'never');
      expect(codex.starts.at(-1)?.confinement).toBe('host');

      expect(
        await delegate('d-child-codex', 'd-parent-full', { provider: 'codex' }),
      ).toMatchObject({
        confinement: 'workspace',
        modelOptions: { approvalMode: 'never' },
      });
      expect(startedMetadata('d-child-codex')).toMatchObject({
        stationConfinement: 'workspace',
        stationDelegationApprovalDefault: 'never',
      });
      expect(startedMetadata('d-child-codex')).not.toHaveProperty(
        'stationConfinementGrantor',
      );
      expect(recordsNoDecision('d-child-codex')).toBe(true);
      // Claude runs it only inside its observed OS sandbox (#2494).
      expect(await delegate('d-child-claude', 'd-parent-full')).toMatchObject({
        confinement: 'workspace',
        modelOptions: { approvalMode: 'never' },
        confinementPlan: { requiredLevel: 'os-profile' },
      });
    });

    test('where no sandbox can run the engine, an inherited full access starts at Auto instead of refusing', async () => {
      // Only Codex's own sandbox: Claude has no OS sandbox on this host.
      await service.shutdown();
      service = new OrchestrationService({
        adapterRegistry: registry([claude, codex, acp]),
        eventBus: bus,
        eventStore: store,
        acpApprovalControl: (connectionId) => acpControls[connectionId],
        resolveStationDefaultApprovalMode: async () => stationDefault,
        confinementProviders: [codexSandboxConfinementProvider],
        resolveSessionAgent: async (input) => ({
          ...input,
          agent: { slug: String(input.metadata?.agentSlug ?? 'claude') },
        }),
        loadAgentExecutionConfig: async (slug) =>
          agentDefaults[slug]
            ? { approvalMode: agentDefaults[slug] }
            : undefined,
        logger: { debug: vi.fn(), warn: vi.fn() },
      });
      agentDefaults['target-agent'] = 'ask';
      await start('d-parent-nosandbox', 'codex', undefined, 'parent-agent', {
        operator: true,
      });
      await decide('d-parent-nosandbox', 'never');

      const started = await delegate('d-child-nosandbox', 'd-parent-nosandbox');
      expect(started).toMatchObject({
        confinement: 'workspace',
        modelOptions: { approvalMode: 'auto' },
      });
      expect(started).not.toHaveProperty('confinementPlan');
      // The lowered level is what a respawn starts from.
      expect(startedMetadata('d-child-nosandbox')).toMatchObject({
        stationDelegationApprovalDefault: 'auto',
      });
      expect(recordsNoDecision('d-child-nosandbox')).toBe(true);
      // Codex keeps full access in its own sandbox on the same host.
      expect(
        await delegate('d-child-nosandbox-codex', 'd-parent-nosandbox', {
          provider: 'codex',
        }),
      ).toMatchObject({ modelOptions: { approvalMode: 'never' } });
    });

    test('the managed ceiling lowers the inherited level', async () => {
      await start('d-parent-ceiling', 'codex', undefined, 'parent-agent', {
        operator: true,
      });
      await decide('d-parent-ceiling', 'never');
      installManagedApprovalCeiling({
        summary: {
          organization: 'Acme',
          supportUrl: null,
          lockedSettings: [],
          limits: { maxApprovalMode: 'auto' },
        },
      });
      expect(
        (
          await delegate('d-child-ceiling', 'd-parent-ceiling', {
            provider: 'codex',
          })
        )?.modelOptions,
      ).toEqual({ approvalMode: 'auto' });
    });

    test('only a context Station derived names a parent: a claim, or a start carrying another context, inherits nothing', async () => {
      agentDefaults['target-agent'] = 'ask';
      await start('d-parent-claim', 'claude', undefined, 'parent-agent');
      await decide('d-parent-claim', 'auto');
      expect(
        (
          await delegate('d-child-claim', 'd-parent-claim', {
            provenance: 'direct-claim',
          })
        )?.modelOptions,
      ).toEqual({ approvalMode: 'ask' });
      expect(startedMetadata('d-child-claim')).not.toHaveProperty(
        'stationDelegationApprovalDefault',
      );
      expect(
        (
          await delegate('d-child-other', 'unrelated-parent', {
            claimed: createChildDelegationContext({
              agentSlug: 'parent-agent',
              conversationId: 'd-parent-claim',
              sessionId: 'd-parent-claim',
            }),
          })
        )?.modelOptions,
      ).toEqual({ approvalMode: 'ask' });
      // A caller-supplied stamp is stripped like every reserved key.
      await service.dispatch({
        type: 'startSession',
        input: {
          threadId: 'd-forged-stamp',
          provider: 'claude',
          metadata: {
            agentSlug: 'target-agent',
            stationDelegationApprovalDefault: 'never',
          },
        },
      });
      await awaitStarted('d-forged-stamp');
      expect(claude.starts.at(-1)?.modelOptions).toEqual({
        approvalMode: 'ask',
      });
      expect(startedMetadata('d-forged-stamp')).not.toHaveProperty(
        'stationDelegationApprovalDefault',
      );
    });

    test("a later change in the parent does not reach the running delegate's turns", async () => {
      agentDefaults['target-agent'] = 'ask';
      await start('d-parent-later', 'claude', undefined, 'parent-agent');
      await decide('d-parent-later', 'auto');
      await delegate('d-child-later', 'd-parent-later');
      await decide('d-parent-later', 'ask');
      await turn('d-child-later');
      expect(claude.turns.at(-1)?.threadId).toBe('d-child-later');
      expect(claude.lastTurnMode()).toBeUndefined();
    });

    test('a dormant delegate respawns from the level its start was stamped with, not its Agent default', async () => {
      agentDefaults['target-agent'] = 'ask';
      store.upsertSession({
        provider: 'claude',
        threadId: 'd-dormant-child',
        status: 'ready',
        resumeCursor: { cursor: 'resume-d-dormant-child' },
        createdAt: '2026-09-01T00:00:00.000Z',
        updatedAt: '2026-09-01T00:00:05.000Z',
      });
      store.appendEvent({
        eventId: 'd-dormant-child-started',
        provider: 'claude',
        threadId: 'd-dormant-child',
        createdAt: '2026-09-01T00:00:01.000Z',
        method: 'session.started',
        sessionId: 'd-dormant-child',
        metadata: {
          agentSlug: 'target-agent',
          delegation: createChildDelegationContext({
            agentSlug: 'parent-agent',
            conversationId: 'd-parent-later',
            sessionId: 'd-parent-later',
          }),
          stationConfinement: 'workspace',
          stationDelegationApprovalDefault: 'auto',
        },
      } as CanonicalRuntimeEvent);
      service.initialize();
      await awaitSessionRecoveryCompleted(service);
      await turn('d-dormant-child');
      expect(claude.starts.at(-1)).toMatchObject({
        threadId: 'd-dormant-child',
        modelOptions: { approvalMode: 'auto' },
      });
      // The respawn carries the stamp forward for the next one.
      expect(startedMetadata('d-dormant-child')).toMatchObject({
        stationDelegationApprovalDefault: 'auto',
      });
      // A decision on the delegate's own conversation still outranks it.
      await decide('d-dormant-child', 'ask');
      await turn('d-dormant-child');
      expect(claude.lastTurnMode()).toBe('ask');
    });
  });

  describe('a Default pick (#2409)', () => {
    test('leaves full access Station applied: it resolves to Ask when no default is configured', async () => {
      await start('t-2409', 'claude', 'never');
      await decide('t-2409', 'never');
      await turn('t-2409');
      expect(claude.lastTurnMode()).toBe('never');

      await decide('t-2409', 'connection-default');
      await turn('t-2409');
      expect(claude.lastTurnMode()).toBe('ask');
    });

    test('resolves to the Station default when one is configured', async () => {
      stationDefault = 'auto';
      await start('t-2409-station', 'codex');
      await decide('t-2409-station', 'never');
      await turn('t-2409-station');
      await decide('t-2409-station', 'connection-default');
      await turn('t-2409-station');
      expect(codex.lastTurnMode()).toBe('auto');
    });

    test('also moves a posture Station applied at spawn from the default channel', async () => {
      // e.g. `station chat --approval-mode never`: nothing recorded.
      await start('t-2409-spawn', 'claude', 'never', undefined, {
        operator: true,
      });
      // #2493: the operator's start really spawns at full access.
      expect(claude.starts.at(-1)?.modelOptions?.approvalMode).toBe('never');
      await decide('t-2409-spawn', 'connection-default');
      await turn('t-2409-spawn');
      expect(claude.lastTurnMode()).toBe('ask');
    });

    test('sends nothing on a session Station never set a posture on: the engine config is the default', async () => {
      await start('t-2409-untouched');
      await decide('t-2409-untouched', 'connection-default');
      await turn('t-2409-untouched');
      expect(claude.turns.at(-1)?.modelOptions).toBeUndefined();
    });
  });
});

/**
 * #2898 review LOW-7: the confinement-change exception on Muse, the other
 * engine with an approval knob and no native sandbox. Its start `never`
 * under `host` is re-sent under `workspace` as `auto`, as on Claude; an
 * ordinary turn while the confinement still holds sends nothing.
 */
describe('#2898: a confinement change re-applies the engine mode on Muse', () => {
  test('never started host is re-sent as auto once the session applies as workspace', async () => {
    const posture = new ApprovalPosture({
      resolveAgentDefault: async () => 'never',
    });
    const resolve = (
      phase: 'start' | 'turn',
      confinement: 'host' | 'workspace',
    ) =>
      posture.resolve({
        threadId: 'muse-thread',
        provider: PROVIDER_MUSE,
        phase,
        agentSlug: 'muse-agent',
        confinement,
      });
    expect(await resolve('start', 'host')).toEqual({ approvalMode: 'never' });
    expect(await resolve('turn', 'host')).toBeUndefined();
    expect(await resolve('turn', 'workspace')).toEqual({
      approvalMode: 'auto',
    });
    expect(await resolve('turn', 'workspace')).toEqual({
      approvalMode: 'auto',
    });
  });
});

/**
 * #4518: `ApprovalPosture` under the machine's managed approval ceiling, at
 * the class itself: the store's decision and the defaults are its inputs.
 */
describe('#4518: ApprovalPosture under a managed approval ceiling of Auto', () => {
  beforeEach(() =>
    installManagedApprovalCeiling({
      summary: {
        organization: 'Acme',
        supportUrl: null,
        lockedSettings: [],
        limits: { maxApprovalMode: 'auto' },
      },
    }),
  );
  afterEach(() => installManagedApprovalCeiling(null));

  const posture = (
    decision: ApprovalMode | undefined,
    defaults: { station?: ApprovalMode; agent?: ApprovalMode } = {},
  ) =>
    new ApprovalPosture({
      store: {
        latestApprovalModeDecision: () =>
          decision
            ? { threadId: 'thread', approvalMode: decision, globalSequence: 1 }
            : undefined,
        conversationForSession: () => undefined,
        conversationSessions: () => [],
      },
      resolveStationDefault: async () => defaults.station,
      resolveAgentDefault: async () => defaults.agent,
    });
  const resolve = (
    p: ApprovalPosture,
    phase: 'start' | 'turn',
    agentSlug?: string,
  ) =>
    p.resolve({
      threadId: 'thread',
      provider: 'codex',
      phase,
      confinement: 'workspace',
      ...(agentSlug ? { agentSlug } : {}),
    });

  test('a recorded pick above the ceiling refuses the turn and a restart', async () => {
    const p = posture('never');
    await expect(resolve(p, 'turn')).rejects.toBeInstanceOf(
      ManagedApprovalCeilingRefusedError,
    );
    await expect(resolve(p, 'start')).rejects.toBeInstanceOf(
      ManagedApprovalCeilingRefusedError,
    );
  });

  test('a recorded Default resolves to its default, lowered to the ceiling', async () => {
    expect(
      await resolve(
        posture('connection-default', { station: 'never' }),
        'turn',
      ),
    ).toEqual({ approvalMode: 'auto' });
  });

  test("a delegated Session's inherited full access starts at the ceiling, and outranks its Agent default", async () => {
    const p = posture(undefined, { agent: 'ask' });
    expect(
      await p.resolve({
        threadId: 'thread',
        provider: 'codex',
        phase: 'start',
        confinement: 'workspace',
        agentSlug: 'agent',
        inherited: 'never',
      }),
    ).toEqual({ approvalMode: 'auto' });
    // A turn never reads it: the engine keeps what its start applied.
    expect(
      await p.resolve({
        threadId: 'thread',
        provider: 'codex',
        phase: 'turn',
        confinement: 'workspace',
        inherited: 'never',
      }),
    ).toBeUndefined();
  });

  test("an Agent's full-access default starts at the ceiling", async () => {
    expect(
      await resolve(posture(undefined, { agent: 'never' }), 'start', 'agent'),
    ).toEqual({ approvalMode: 'auto' });
  });

  test('a Default pick on a host-stamped session no longer reaches full access', async () => {
    const reaches = (p: ApprovalPosture) =>
      p.pickReachesFullAccess({
        threadId: 'thread',
        pick: 'connection-default',
        startOf: () => ({ stamp: 'host' }),
      });
    expect(await reaches(posture(undefined, { station: 'never' }))).toBe(false);
    installManagedApprovalCeiling(null);
    // Control: the same pick without the ceiling does.
    expect(await reaches(posture(undefined, { station: 'never' }))).toBe(true);
  });

  test('a turn on an engine this process applied nothing to sends Ask once; a start always does', async () => {
    const p = posture(undefined);
    expect(await resolve(p, 'turn')).toEqual({ approvalMode: 'ask' });
    // The engine now runs what Station applied: nothing more is sent.
    expect(await resolve(p, 'turn')).toBeUndefined();
    expect(await resolve(p, 'start')).toEqual({ approvalMode: 'ask' });
  });

  test('no session is host under the ceiling, even with a grant or a host stamp', () => {
    const p = posture(undefined);
    expect(p.startConfinement('thread', fullAccessGrantForTesting())).toBe(
      'workspace',
    );
    expect(p.standingConfinement('thread', 'host')).toBe('workspace');
  });
});

/**
 * #5869: the one point every start and turn passes with the values its
 * engine is about to run under, at the class itself.
 */
describe('#5869: what each start and turn is about to run under', () => {
  const observedPosture = (refuse?: (mode: unknown) => boolean) => {
    const seen: unknown[] = [];
    const posture = new ApprovalPosture({
      resolveStationDefault: async () => 'ask',
      admitEffective: (effective) => {
        seen.push(effective);
        if (refuse?.(effective.approvalMode)) throw new Error('refused');
      },
    });
    const resolve = (
      phase: 'start' | 'turn',
      modelOptions?: Record<string, unknown>,
    ) =>
      posture.resolve({
        threadId: 'thread',
        provider: 'claude',
        phase,
        confinement: 'workspace',
        ...(modelOptions ? { modelOptions } : {}),
      });
    return { posture, resolve, seen };
  };
  const base = { threadId: 'thread', confinement: 'workspace' };

  test('a turn that passes no mode keeps the last one passed; with no start resolved here it is not established', async () => {
    const { posture, resolve, seen } = observedPosture();
    // An engine this process resolved no start for: nothing is known.
    expect(await resolve('turn')).toBeUndefined();
    expect(seen.at(-1)).toEqual({ ...base, phase: 'turn', established: false });
    // The start resolves the Station default and passes it.
    expect(await resolve('start')).toEqual({ approvalMode: 'ask' });
    expect(seen.at(-1)).toEqual({
      ...base,
      phase: 'start',
      approvalMode: 'ask',
      established: true,
    });
    // An ordinary turn passes nothing: the engine keeps Ask.
    expect(await resolve('turn')).toBeUndefined();
    expect(seen.at(-1)).toEqual({
      ...base,
      phase: 'turn',
      approvalMode: 'ask',
      established: true,
    });
    // A turn that carries a mode is observed with it, and so are the turns
    // after it.
    expect(await resolve('turn', { approvalMode: 'auto' })).toEqual({
      approvalMode: 'auto',
    });
    expect(seen.at(-1)).toMatchObject({ phase: 'turn', approvalMode: 'auto' });
    await resolve('turn');
    expect(seen.at(-1)).toEqual({
      ...base,
      phase: 'turn',
      approvalMode: 'auto',
      established: true,
    });
    // The engine is gone (parked or exited): nothing is known again.
    posture.forgetThread('thread');
    await resolve('turn');
    expect(seen.at(-1)).toEqual({ ...base, phase: 'turn', established: false });
  });

  test('a refusal stops the start before anything is recorded as applied', async () => {
    const { posture, resolve, seen } = observedPosture(
      (mode) => mode === 'auto',
    );
    await expect(resolve('start', { approvalMode: 'auto' })).rejects.toThrow(
      'refused',
    );
    expect(posture.appliedOf('thread')).toBeUndefined();
    // The refused start left nothing behind: the next turn is still unknown.
    await resolve('turn');
    expect(seen.at(-1)).toEqual({ ...base, phase: 'turn', established: false });
  });
});
