/** @vitest-environment jsdom */

import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createPinnedSocket } from '../../../platform/native/pinnedSocket';
import { useTerminalSessionStore } from '../terminalSessionStore';

const created: Array<Record<string, unknown>> = [];
vi.mock('@kontourai/station-sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-sdk')>()),
  TerminalSessionStore: class {
    constructor(options: Record<string, unknown>) {
      created.push(options);
    }
    dispose() {}
  },
}));

let connection: { id: string; credentialRef: { id: string } };
vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({ activeConnection: connection }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({
    apiBase: 'https://127.0.0.1:4100',
    connectionId: connection.id,
  }),
}));

describe('the terminal store for the selected Station', () => {
  afterEach(() => {
    created.length = 0;
  });

  test('a Station on the pinned listener gets sockets from the native shell; another keeps its own', () => {
    connection = {
      id: 'station-profile:this-computer',
      credentialRef: { id: 'host-enrolled:one' },
    };
    const pinned = renderHook(() => useTerminalSessionStore());
    expect(created.at(-1)).toEqual({
      apiBase: 'https://127.0.0.1:4100',
      createSocket: createPinnedSocket,
    });
    pinned.unmount();

    connection = {
      id: 'station-profile:studio',
      credentialRef: { id: 'paired:two' },
    };
    renderHook(() => useTerminalSessionStore()).unmount();
    expect(created.at(-1)).toEqual({ apiBase: 'https://127.0.0.1:4100' });
  });
});
