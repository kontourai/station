import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { forgetCliProbes } from '../../../providers/auth/shared-cli-probe.js';
import { engineAccountChanged } from '../../acp/engine-auth-status.js';
import { EngineReadiness } from '../engine-readiness.js';

type Options = Parameters<
  ConstructorParameters<typeof EngineReadiness>[0]['listRuntimeConnections']
>[0];

/** What is saved about each engine, and what it answers when asked. */
let engines: Array<{
  saved: { id: string } & Record<string, unknown>;
  answer?: Record<string, unknown>;
  answerDelayMs?: number;
  /** What it answers when it is asked for its models, too. */
  offer?: Record<string, unknown>;
}>;
let asked: string[];
let changed: ReturnType<typeof vi.fn<() => void>>;
let readiness: EngineReadiness;
let accounts: Map<string, string>;
let providersChanged: () => void;

const row = (facts: { id: string } & Record<string, unknown>) =>
  ({
    kind: 'agent',
    type: facts.id,
    name: facts.id,
    enabled: true,
    // Reads as ready because nobody was asked; it must never be shown.
    status: 'ready',
    config: {},
    prerequisites: [],
    setup: { state: 'ready', detected: true, configured: true },
    ...facts,
  }) as unknown as AgentConnectionView;

const listRuntimeConnections = async (options: Options = {}) => {
  if (options.includePrerequisites === false)
    return engines.map(({ saved }) => row(saved));
  const engine = engines.find(({ saved }) => saved.id === options.only)!;
  if (options.includeModelCatalog && engine.saved.enabled !== false) {
    if (engine.offer)
      return [row({ ...engine.saved, ...engine.answer, ...engine.offer })];
    return new Promise<never>(() => undefined);
  }
  asked.push(engine.saved.id);
  // Only Station's own engine depends on what a provider says.
  expect(options.includeModelConnections).toBe(engine.saved.id === 'own');
  if (!engine.answer)
    return new Promise<never>((_, stopped) =>
      options.signal!.addEventListener('abort', () => stopped(new Error())),
    );
  if (engine.answerDelayMs)
    await new Promise((resolve) => setTimeout(resolve, engine.answerDelayMs));
  return [row({ ...engine.saved, ...engine.answer })];
};
const states = async () =>
  (await readiness.read()).map(
    (engine) => `${engine.id} ${engine.readiness ?? engine.status}`,
  );
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  changed = vi.fn<() => void>();
  accounts = new Map();
  readiness = new EngineReadiness(
    { listRuntimeConnections, accountsInUse: async () => accounts },
    changed,
    (listener) => {
      providersChanged = listener;
      return () => undefined;
    },
  );
});
afterEach(() => {
  readiness.dispose();
  vi.useRealTimers();
});

describe('how the engines stand, without waiting for any', () => {
  test('one that never answers holds up only itself', async () => {
    engines = [
      { saved: { id: 'codex' }, answer: { status: 'ready' } },
      { saved: { id: 'silent' } },
      {
        saved: { id: 'claude' },
        answer: { status: 'missing_prerequisites' },
      },
    ];
    expect(await states()).toEqual([
      'codex checking',
      'silent checking',
      'claude checking',
    ]);
    await pass(300);
    expect(await states()).toEqual([
      'codex ready',
      'silent checking',
      'claude missing_prerequisites',
    ]);
    expect(changed).toHaveBeenCalledTimes(1);
    await pass(12_000);
    expect((await states())[1]).toBe('silent no-answer');
  });

  test('an engine that is off or refused the sign-in is never "checking"', async () => {
    engines = [
      { saved: { id: 'off', enabled: false, status: 'disabled' } },
      {
        saved: {
          id: 'refused',
          status: 'missing_prerequisites',
          config: { signInRefused: true },
        },
      },
    ];
    expect(await states()).toEqual([
      'off disabled',
      'refused missing_prerequisites',
    ]);
    await pass(300);
    expect(await states()).toEqual([
      'off disabled',
      'refused missing_prerequisites',
    ]);
  });

  test('a check that could not be finished is no answer', async () => {
    engines = [
      {
        saved: { id: 'codex' },
        answer: { status: 'degraded', config: { inspectionPartial: true } },
      },
    ];
    await states();
    await pass(300);
    expect(await states()).toEqual(['codex no-answer']);
  });

  test('a connected command is asked once its handshake has ended', async () => {
    const kiro = {
      saved: { id: 'kiro', type: 'acp', config: { acpProbeStatus: 'probing' } },
      answer: { status: 'ready' },
    };
    engines = [kiro];
    expect(await states()).toEqual(['kiro checking']);
    await pass(5_000);
    expect(asked).toEqual([]);
    kiro.saved.config.acpProbeStatus = 'available';
    await pass(600);
    expect(await states()).toEqual(['kiro ready']);
    expect(asked).toEqual(['kiro']);
  });

  test.each([
    ['a sign-out', () => engineAccountChanged('codex')],
    ['a sign-in', () => forgetCliProbes()],
    ['a switch to another account', () => accounts.set('codex', 'work')],
    ['turning it off', () => (engines[0]!.saved.enabled = false)],
    ['removing it', () => engines.splice(0, 1)],
  ])(
    'after %s nobody sees the old "Ready", not even once',
    async (_, change) => {
      engines = [
        { saved: { id: 'codex' }, answer: { status: 'ready' } },
        { saved: { id: 'claude' }, answer: { status: 'ready' } },
      ];
      await states();
      await pass(300);
      expect(await states()).toEqual(['codex ready', 'claude ready']);
      change();
      expect(
        (await readiness.read()).filter(
          ({ id, enabled, readiness: open }) =>
            id === 'codex' && enabled && !open,
        ),
      ).toEqual([]);
    },
  );

  test("a changed provider concerns Station's own engine only", async () => {
    engines = [
      {
        saved: { id: 'own', config: { provider: 'station-agent' } },
        answer: { status: 'ready' },
      },
      { saved: { id: 'codex' }, answer: { status: 'ready' } },
    ];
    await states();
    await pass(300);
    providersChanged();
    expect(await states()).toEqual(['own checking', 'codex ready']);
  });

  test('the list says an engine is ready before its models are there', async () => {
    const models = { source: 'live', models: [{ id: 'm', name: 'M' }] };
    engines = [
      { saved: { id: 'slow' }, answer: { status: 'ready' } },
      {
        saved: { id: 'codex' },
        answer: { status: 'ready' },
        offer: { runtimeCatalog: models },
      },
    ];
    await readiness.list();
    await pass(300);
    const [slow, codex] = await readiness.list();
    expect(slow).toMatchObject({ id: 'slow', status: 'ready' });
    expect(slow).not.toHaveProperty('readiness');
    // Not an empty list: nobody has said yet that there are none.
    expect(slow).not.toHaveProperty('runtimeCatalog');
    expect(codex).toMatchObject({ status: 'ready', runtimeCatalog: models });
  });

  test('the list claims nothing about an engine that has not answered', async () => {
    const unasked = {
      runtimeCatalog: { source: 'none', models: [] },
      readinessEvidence: { summary: 'Prerequisites are satisfied.' },
      config: { readinessReason: 'Ready.', readinessState: 'ready' },
    };
    engines = [
      { saved: { id: 'codex', ...unasked } },
      {
        saved: { id: 'off', enabled: false, status: 'disabled', ...unasked },
        answer: { status: 'disabled' },
      },
    ];
    const [codex, off] = await readiness.list();
    for (const [engine, state] of [
      [codex, { status: 'degraded', readiness: 'checking' }],
      [off, { status: 'disabled' }],
    ]) {
      expect(engine).toMatchObject({
        ...state,
        config: {},
        prerequisites: [],
        setup: { state: 'configured', detected: false, configured: true },
      });
      expect(engine).not.toHaveProperty('runtimeCatalog');
      expect(engine).not.toHaveProperty('readinessEvidence');
    }
    expect(off).not.toHaveProperty('readiness');
    await pass(300);
    // Whether one that is off is on this computer is found all the same.
    expect((await readiness.list())[1]!.setup.detected).toBe(true);
  });

  test('"Check again" on one engine leaves the others as they are', async () => {
    engines = [
      {
        saved: { id: 'codex' },
        answer: { status: 'ready' },
        answerDelayMs: 50,
      },
      { saved: { id: 'claude' }, answer: { status: 'ready' } },
    ];
    await states();
    await pass(300);
    expect(await states()).toEqual(['codex ready', 'claude ready']);
    engines[0]!.answer = { status: 'missing_prerequisites' };
    await readiness.askAgain('codex');
    expect(await states()).toEqual(['codex checking', 'claude ready']);
    await pass(50);
    expect(await states()).toEqual([
      'codex missing_prerequisites',
      'claude ready',
    ]);
    expect(asked).toEqual(['codex', 'claude', 'codex']);
  });

  test('a message sent to try an engine renews its answer without unsaying it', async () => {
    const codex = {
      saved: { id: 'codex' } as { id: string } & Record<string, unknown>,
      answer: { status: 'ready' },
    };
    engines = [codex];
    await states();
    await pass(300);
    codex.saved.readinessEvidence = { smoke: { testedAt: 'just now' } };
    expect(await states()).toEqual(['codex ready']);
    await pass(300);
    expect((await readiness.read())[0]!.readinessEvidence).toEqual(
      codex.saved.readinessEvidence,
    );
    expect(asked).toEqual(['codex', 'codex']);
  });

  test('once ended, it asks nobody any more', async () => {
    engines = [{ saved: { id: 'codex' }, answer: { status: 'ready' } }];
    readiness.dispose();
    await states();
    forgetCliProbes();
    await pass(1_000);
    expect(asked).toEqual([]);
    expect(changed).not.toHaveBeenCalled();
  });
});
