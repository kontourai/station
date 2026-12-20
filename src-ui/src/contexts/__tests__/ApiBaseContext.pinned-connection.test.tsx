// @vitest-environment jsdom

import { renderHook } from '@testing-library/react';
import { describe, expect, test, vi } from 'vitest';

let activeConnection: {
  id: string;
  credentialRef: { id: string } | null;
} | null = null;
vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({
    apiBase: 'https://127.0.0.1:4100',
    activeConnection,
  }),
}));

describe('the API base for a Station on the pinned local listener (#6019)', () => {
  test('is pinned while, and only while, the selected Station holds a host-enrolled credential', async () => {
    const { useApiBase } = await import('../ApiBaseContext');
    activeConnection = {
      id: 'station-profile:studio',
      credentialRef: { id: 'paired:two' },
    };
    const { result, rerender } = renderHook(() => useApiBase());
    expect(result.current.apiBase).toBe('https://127.0.0.1:4100');
    expect(result.current.pinnedConnection).toBe(false);

    activeConnection = {
      id: 'station-profile:this-computer',
      credentialRef: { id: 'host-enrolled:one' },
    };
    rerender();
    expect(result.current.connectionId).toBe('station-profile:this-computer');
    expect(result.current.pinnedConnection).toBe(true);

    activeConnection = null;
    rerender();
    expect(result.current.pinnedConnection).toBe(false);
  });
});
