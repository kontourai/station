import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { forgetCliProbes } from '../../../providers/auth/shared-cli-probe.js';
import { EngineReadiness } from '../engine-readiness.js';

type Options = Parameters<
  ConstructorParameters<typeof EngineReadiness>[0]['listRuntimeConnections']
>[0];

/** What is saved about each engine, and what it answers when asked. */
let engines: Array<{
  saved: { id: string } & Record<string, unknown>;
  answer?: Record<string, unknown>;
}>;
let asked: string[];
let changed: ReturnType<typeof vi.fn<() => void>>;
let readiness: EngineReadiness;

const row = (facts: { id: string } & Record<string, unknown>) =>
  ({
    kind: 'agent',
    type: facts.id,
    name: facts.id,
    enabled: true,
    // Reads as ready because nobody was asked; it must never be shown.
    status: 'ready',
    config: {},
    ...facts,
  }) as unknown as AgentConnectionView;

const listRuntimeConnections = async (options: Options = {}) => {
  if (options.includePrerequisites === false)
    return engines.map(({ saved }) => row(saved));
  const engine = engines.find(({ saved }) => saved.id === options.only)!;
  asked.push(engine.saved.id);
  if (!engine.answer)
    return new Promise<never>((_, stopped) =>
      options.signal!.addEventListener('abort', () => stopped(new Error())),
    );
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
  readiness = new EngineReadiness({ listRuntimeConnections }, changed);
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
    expect(asked).toEqual([]);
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

  test('after a sign-in or "Check again" every engine is asked anew', async () => {
    engines = [
      { saved: { id: 'codex' }, answer: { status: 'missing_prerequisites' } },
    ];
    await states();
    await pass(300);
    engines[0]!.answer = { status: 'ready' };
    expect(await states()).toEqual(['codex missing_prerequisites']);
    forgetCliProbes();
    await pass(0);
    await pass(300);
    expect(await states()).toEqual(['codex ready']);

    readiness.dispose();
    forgetCliProbes();
    await pass(1_000);
    expect(asked).toEqual(['codex', 'codex']);
  });
});
