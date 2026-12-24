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
  usePluginManagementAuthorityRetry,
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
  await waitFor(() => expect(shell.result.current.isFetched).toBe(true));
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

test('a failed shell check offers a retry that re-runs it, instead of loading forever', async () => {
  authenticatedFetch.mockResolvedValue(new Response(null, { status: 500 }));
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  // The shell's own check, failed (it does not retry by itself).
  const shell = renderHook(() => useShellRecovery(scope), { wrapper });
  await waitFor(() => expect(shell.result.current.isError).toBe(true));
  const view = renderHook(
    () => ({
      canManage: usePluginManagementAuthority(),
      retry: usePluginManagementAuthorityRetry(),
    }),
    { wrapper },
  );
  expect(view.result.current.canManage).toBeUndefined();
  expect(view.result.current.retry).toBeTypeOf('function');

  authenticatedFetch.mockResolvedValue(
    Response.json({ bootRequested: false, canManage: true }),
  );
  await act(async () => view.result.current.retry!());
  await waitFor(() => expect(view.result.current.canManage).toBe(true));
  expect(view.result.current.retry).toBeUndefined();
  expect(authenticatedFetch).toHaveBeenCalledTimes(2);
});
