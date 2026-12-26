/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

/**
 * The Apps controls follow the server's answer (`canManage` on
 * `GET /api/plugins/safe-mode`), read from the check the shell already ran.
 * This drives the shell's own query, so the cache key the hook reads cannot
 * drift from the one the shell writes.
 */
const scope = {
  apiBase: 'http://station.test',
  authorityKey: 'k',
  isCurrent: () => true,
};
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => scope,
}));
const authenticatedFetch = vi.hoisted(() => vi.fn());
vi.mock('@kontourai/station-sdk/client', () => ({ authenticatedFetch }));

import { useShellRecovery } from '../../../app-shell/useShellRecovery';
import {
  usePluginManagementAuthority,
  usePluginManagementAuthorityTryNow,
} from '../usePluginManagementAuthority';

const consoleError = vi.spyOn(console, 'error');
afterEach(() => {
  authenticatedFetch.mockReset();
  // Reading the cached answer must not log: a queryFn-less observer did,
  // on every render, in development.
  expect(consoleError).not.toHaveBeenCalled();
  consoleError.mockClear();
});

async function afterShellCheck(response: Response) {
  authenticatedFetch.mockResolvedValue(response);
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const shell = renderHook(() => useShellRecovery(scope), { wrapper });
  await waitFor(() => expect(shell.result.current.isPending).toBe(false));
  return renderHook(() => usePluginManagementAuthority(), { wrapper }).result
    .current;
}

test('follows the server: the operator manages, anyone else does not', async () => {
  expect(
    await afterShellCheck(
      Response.json({ bootRequested: false, canManage: true }),
    ),
  ).toBe(true);
  expect(
    await afterShellCheck(
      Response.json({ bootRequested: false, canManage: false }),
    ),
  ).toBe(false);
});

test('keeps the controls on a host that predates the signal', async () => {
  expect(await afterShellCheck(new Response(null, { status: 404 }))).toBe(true);
});

test('an answer the shell has not read yet is unknown, not "not the operator"', () => {
  const client = new QueryClient();
  const { result } = renderHook(() => usePluginManagementAuthority(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  expect(result.current).toBeUndefined();
  expect(authenticatedFetch).not.toHaveBeenCalled();
});

test('a check that goes on without an answer offers to ask now, instead of loading in silence', async () => {
  vi.useFakeTimers();
  try {
    authenticatedFetch.mockImplementation(
      async () => new Response(null, { status: 500 }),
    );
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    // The shell's own check, asking again by itself.
    const shell = renderHook(() => useShellRecovery(scope), { wrapper });
    const view = renderHook(
      () => ({
        canManage: usePluginManagementAuthority(),
        tryNow: usePluginManagementAuthorityTryNow(),
      }),
      { wrapper },
    );
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    expect(view.result.current.tryNow).toBeUndefined();
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    // Told together with the shell, by the same count.
    expect(shell.result.current.unanswered).toBe(true);
    expect(view.result.current.canManage).toBeUndefined();
    expect(view.result.current.tryNow).toBeTypeOf('function');

    const asked = authenticatedFetch.mock.calls.length;
    authenticatedFetch.mockImplementation(async () =>
      Response.json({ bootRequested: false, canManage: true }),
    );
    // Well within the current pause of 8 s.
    await act(async () => {
      view.result.current.tryNow!();
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(view.result.current.canManage).toBe(true);
    expect(view.result.current.tryNow).toBeUndefined();
    expect(authenticatedFetch).toHaveBeenCalledTimes(asked + 1);
  } finally {
    vi.useRealTimers();
  }
});
