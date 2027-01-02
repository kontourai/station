import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ModelProviderAnswer } from '../connection-service.js';
import { ProviderReadiness } from '../provider-readiness.js';

interface Saved {
  id: string;
  name?: string;
  enabled?: boolean;
  settings?: string;
  /** Absent: it never answers. */
  answer?: ModelProviderAnswer;
}

let saved: Saved[];
let asked: string[];
let changed: ReturnType<typeof vi.fn<() => void>>;
let providers: ProviderReadiness;

beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  changed = vi.fn<() => void>();
  providers = new ProviderReadiness(
    {
      savedModelProviders: () =>
        saved.map(({ id, settings = 'as saved' }) => ({ id, settings })),
      askModelProvider: async (id) => {
        asked.push(id);
        const { answer } = saved.find((provider) => provider.id === id)!;
        return answer ?? new Promise<never>(() => undefined);
      },
      describeModelProvider: (id, answer) => {
        const provider = saved.find((candidate) => candidate.id === id)!;
        const enabled = provider.enabled ?? true;
        return {
          id,
          name: provider.name ?? id,
          enabled,
          status: enabled ? 'ready' : 'disabled',
          config: answer ? { modelOptions: answer.modelOptions } : {},
        } as unknown as ConnectionConfig;
      },
    },
    changed,
  );
});
afterEach(() => {
  providers.dispose();
  vi.useRealTimers();
});

const states = async () =>
  (await providers.list()).connections.map(
    ({ name, readiness, status }) => `${name} ${readiness ?? status}`,
  );
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const answers = { modelOptions: [{ id: 'm', name: 'M' }] };

test('one that never answers holds up only itself, in its saved place', async () => {
  saved = [{ id: 'silent' }, { id: 'zai', answer: answers }];
  expect((await providers.list()).connections).toMatchObject([
    { id: 'silent', status: 'degraded', readiness: 'checking' },
    { id: 'zai', status: 'degraded', readiness: 'checking', config: {} },
  ]);
  await pass(300);
  expect(changed).toHaveBeenCalledTimes(1);
  expect((await providers.list()).connections[1]).toMatchObject({
    status: 'ready',
    config: answers,
  });
  await pass(12_000);
  expect(await states()).toEqual(['silent no-answer', 'zai ready']);
});

test('one that is turned off is never "checking"', async () => {
  saved = [{ id: 'off', enabled: false }];
  expect(await states()).toEqual(['off disabled']);
  await pass(12_300);
  expect(await states()).toEqual(['off disabled']);
});

test('one that cannot be read is named and costs only itself', async () => {
  const failure = { connectionId: 'broken', name: 'Broken', reason: 'why' };
  saved = [
    { id: 'broken', answer: { failure } },
    { id: 'zai', answer: answers },
  ];
  await providers.list();
  await pass(300);
  expect((await providers.list()).failures).toEqual([failure]);
  expect(await states()).toEqual(['zai ready']);
});

test('a new name shows at once; new settings are checked first', async () => {
  saved = [{ id: 'zai', answer: answers }];
  await states();
  await pass(300);
  saved[0]!.name = 'Z.AI';
  expect(await states()).toEqual(['Z.AI ready']);
  saved[0]!.settings = 'another key';
  expect(await states()).toEqual(['Z.AI checking']);
});

test('"Test connection" asks that one again', async () => {
  saved = [
    { id: 'zai', answer: answers },
    { id: 'other', answer: answers },
  ];
  await states();
  await pass(300);
  await providers.askAgain('zai');
  expect(await states()).toEqual(['zai checking', 'other ready']);
  await pass(300);
  expect(await states()).toEqual(['zai ready', 'other ready']);
  expect(asked).toEqual(['zai', 'other', 'zai']);
});
