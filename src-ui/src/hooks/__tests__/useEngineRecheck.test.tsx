// @vitest-environment jsdom
/**
 * What the UI takes from the host's registry re-check: the engines its look
 * saw, and nothing else. A look that did not happen, did not finish, kept an
 * earlier answer, or came from a host that does not report it, is "not
 * observed": no engine is reported found or missing from it, and the status the
 * page already holds is left as it was. The re-check goes through the real SDK
 * and the status through the real query cache; only the host's transport is a
 * fixture.
 */
import { _setApiBase } from '@kontourai/station-sdk';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const API_BASE = 'https://engine-recheck.test';
vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({ apiBase: API_BASE }),
}));

const { useEngineRecheck } = await import('../useSystemStatus');

type Answer = { status: number; body: unknown };
let answer: Answer = { status: 200, body: {} };
let calls: string[] = [];

function codex(detected: boolean) {
  return {
    engineId: 'codex',
    name: 'Codex',
    detected,
    ready: false,
    source: null,
    reason: detected ? 'sign_in_required' : 'missing_prerequisites',
  };
}
const cachedStatus = { externalEngines: [codex(false)], other: 'kept' };

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(['system-status', API_BASE], cachedStatus);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const { result } = renderHook(() => useEngineRecheck(), { wrapper });
  return { client, recheck: result.current };
}

beforeEach(() => {
  calls = [];
  _setApiBase(API_BASE);
  setClientCredentialResolver(() => ({
    origin: API_BASE,
    transport: async (url, init) => {
      const target = new URL(String(url));
      calls.push(`${init?.method ?? 'GET'} ${target.pathname}${target.search}`);
      return new Response(JSON.stringify(answer.body), {
        status: answer.status,
        headers: { 'content-type': 'application/json' },
      });
    },
  }));
});
afterEach(() => {
  _setApiBase('');
  setClientCredentialResolver(undefined);
});

describe('a look the host made', () => {
  test('hands back the engines it saw and puts them in the status the page reads, leaving the rest of that status alone', async () => {
    answer = {
      status: 200,
      body: {
        success: true,
        data: [],
        detection: {
          status: 'observed',
          observedAt: '2026-12-03T10:00:00.000Z',
          engines: [codex(true)],
        },
      },
    };
    const { client, recheck } = setup();
    await expect(recheck()).resolves.toEqual({
      observed: true,
      engines: [codex(true)],
    });
    expect(client.getQueryData(['system-status', API_BASE])).toEqual({
      externalEngines: [codex(true)],
      other: 'kept',
    });
    // One request: the re-check. The status is not read again.
    expect(calls).toEqual(['POST /acp/registry/recheck']);
  });
});

describe('a look that was not made is not an observation', () => {
  test.each([
    [
      'the host answers 503',
      { status: 503, body: { success: false, error: 'unavailable' } },
    ],
    [
      'the host’s look ran out of time (its answer was kept from before)',
      {
        status: 200,
        body: {
          success: true,
          data: [],
          detection: { status: 'unobserved', reason: 'timed_out' },
        },
      },
    ],
    [
      'the host’s look began before the re-check asked (retained)',
      {
        status: 200,
        body: {
          success: true,
          data: [],
          detection: { status: 'unobserved', reason: 'earlier_scan' },
        },
      },
    ],
    [
      'an older host answers without any look',
      { status: 200, body: { success: true, data: [] } },
    ],
    [
      'the credential may not re-check',
      { status: 403, body: { error: { code: 'insufficient_scope' } } },
    ],
  ] as Array<[string, Answer]>)('%s', async (_name, next) => {
    answer = next;
    const { client, recheck } = setup();
    await expect(recheck()).resolves.toEqual({ observed: false });
    // What the page held is not replaced by anything the look did not see.
    expect(client.getQueryData(['system-status', API_BASE])).toEqual(
      cachedStatus,
    );
  });

  test('the host could not read its own settings: still not an observation, and it says why', async () => {
    answer = {
      status: 200,
      body: {
        success: true,
        data: [],
        detection: {
          status: 'unobserved',
          reason: 'failed',
          cause: 'settings_unreadable',
        },
      },
    };
    const { client, recheck } = setup();
    await expect(recheck()).resolves.toEqual({
      observed: false,
      settingsUnreadable: true,
    });
    expect(client.getQueryData(['system-status', API_BASE])).toEqual(
      cachedStatus,
    );
  });
});
