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

let api: { connectionId: string; pinnedConnection: boolean };
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://127.0.0.1:4100', ...api }),
}));

describe('the terminal store for the selected Station', () => {
  afterEach(() => {
    created.length = 0;
  });

  test('a Station on the pinned listener gets sockets from the native shell; another keeps its own', () => {
    api = {
      connectionId: 'station-profile:this-computer',
      pinnedConnection: true,
    };
    const pinned = renderHook(() => useTerminalSessionStore());
    expect(created.at(-1)).toEqual({
      apiBase: 'https://127.0.0.1:4100',
      createSocket: createPinnedSocket,
    });
    pinned.unmount();

    api = { connectionId: 'station-profile:studio', pinnedConnection: false };
    renderHook(() => useTerminalSessionStore()).unmount();
    expect(created.at(-1)).toEqual({ apiBase: 'https://127.0.0.1:4100' });
  });

  test('the same Station switching off the pinned listener gets a fresh store', () => {
    api = {
      connectionId: 'station-profile:this-computer',
      pinnedConnection: true,
    };
    const first = renderHook(() => useTerminalSessionStore());
    const pinnedStore = first.result.current;
    api = {
      connectionId: 'station-profile:this-computer',
      pinnedConnection: false,
    };
    first.rerender();
    expect(first.result.current).not.toBe(pinnedStore);
    expect(created.at(-1)).toEqual({ apiBase: 'https://127.0.0.1:4100' });
    first.unmount();
  });
});
