// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { _setApiBase } from '../api-core';
import { useModelCapabilitiesEnvelopeQuery, useModelsQuery } from '../queries';
import { useTestModelConnectionMutation } from '../query-domains/workspaceConnections';

/**
 * `/api/boot` brought these lists at every opening until it stopped asking
 * AWS. The page has to notice by itself now what happened outside it.
 */
const MODEL = { modelId: 'a.model' };
let models: unknown[];
let asked: string[];
let client: QueryClient;

beforeEach(() => {
  vi.useFakeTimers();
  _setApiBase('http://station.test');
  models = [];
  asked = [];
  // The app's defaults: a list that is there is not read again on mount.
  client = new QueryClient({
    defaultOptions: { queries: { refetchOnMount: false, retry: false } },
  });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const path = new URL(String(input)).pathname;
    asked.push(path);
    return Response.json(
      path.endsWith('/test')
        ? { success: true, data: { healthy: true } }
        : { success: true, data: models, complete: models.length > 0 },
    );
  });
});
afterEach(() => {
  client.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const both = () =>
  renderHook(
    () => ({
      models: useModelsQuery().data,
      complete: useModelCapabilitiesEnvelopeQuery().data?.complete,
      check: useTestModelConnectionMutation(),
    }),
    { wrapper },
  );

test('a list kept from an earlier opening is shown and read again', async () => {
  client.setQueryData(['model-catalog'], [{ modelId: 'old' }], {
    updatedAt: Date.now() - 6 * 60_000,
  });
  models = [MODEL];
  const { result } = both();
  expect(result.current.models).toEqual([{ modelId: 'old' }]);
  await pass(10);
  expect(result.current.models).toEqual([MODEL]);
});

test('an open page finds a sign-in made outside Station, then stops asking', async () => {
  const { result } = both();
  await pass(10);
  expect(result.current).toMatchObject({ models: [], complete: false });

  models = [MODEL];
  await pass(5 * 60_000);
  expect(result.current).toMatchObject({ models: [MODEL], complete: true });

  asked.length = 0;
  await pass(30 * 60_000);
  expect(asked).toEqual([]);
});

test('a check of a provider reads both lists again at once', async () => {
  const { result } = both();
  await pass(10);
  models = [MODEL];
  act(() => result.current.check.mutate('aws'));
  await pass(10);
  expect(result.current).toMatchObject({ models: [MODEL], complete: true });
});
