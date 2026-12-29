// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setClientCredentialResolver } from '../client/http';
import { useAgentsQuery } from '../query-domains/agentAdmin';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  setClientCredentialResolver(undefined);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('looks again while an engine is being asked, and stops with the answer', async () => {
  const scope = { apiBase: 'https://station.test', authorityKey: 'owner' };
  setClientCredentialResolver(() => ({
    origin: scope.apiBase,
    credential: 'fixture-device',
    requestAuthority: { ...scope, isCurrent: () => true },
  }));
  const rows = [
    { slug: 'claude', name: 'Claude Code', readiness: 'checking' },
    { slug: 'claude', name: 'Claude Code', readiness: 'checking' },
    { slug: 'claude', name: 'Claude Code', readiness: 'no-answer' },
  ];
  let answered = 0;
  const fetch = vi.fn(async (): Promise<Response> => {
    const row = rows[Math.min(answered, rows.length - 1)];
    answered += 1;
    return new Response(JSON.stringify({ success: true, data: [row] }), {
      headers: { 'content-type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient();
  const { result } = renderHook(
    () =>
      useAgentsQuery({
        readTarget: {
          targetApiBase: scope.apiBase,
          requestScope: scope,
          runtimeKey: 'one',
        },
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  const wait = (ms: number) =>
    act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  // Reading an answer takes real time, which the pretended clock can't skip.
  const reads = (readiness: string) =>
    vi.waitFor(async () => {
      await wait(0);
      expect(result.current.error).toBeNull();
      expect(result.current.data?.[0]?.readiness).toBe(readiness);
      expect(
        client.getQueryData([
          'agents',
          scope.apiBase,
          scope.authorityKey,
          'one',
        ]),
      ).toMatchObject({ agents: [{ slug: 'claude', readiness }] });
    });

  await reads('checking');
  expect(fetch).toHaveBeenCalledTimes(1);
  await wait(5_100);
  expect(fetch).toHaveBeenCalledTimes(2);
  // The second answer has to be read before the next look is planned.
  await vi.waitFor(async () => {
    await wait(0);
    expect(client.isFetching()).toBe(0);
  });
  await wait(5_100);
  await reads('no-answer');
  // Station asks a silent engine again itself, and `agents:changed` says so.
  await wait(60_000);
  expect(fetch).toHaveBeenCalledTimes(3);
});
