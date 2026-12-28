// @vitest-environment jsdom
import type {
  AccountPreferences,
  AccountPreferencesView,
} from '@kontourai/station-contracts/account-preferences';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { settleAccountPreference } from '../../lib/confirmed-writes/settle-account-preference';
import { watchForRestart } from '../../lib/confirmed-writes/station-evidence';
import { StationEvidenceSource } from '../StationEvidenceSource';

/** A Station whose store survives a restart, as the real one's file does. */
const station = vi.hoisted(() => ({ bootId: 'first', down: false }));
vi.mock('../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: 'https://station.test' }),
}));
vi.mock('@kontourai/station-sdk', async (original) => ({
  ...(await original<typeof import('@kontourai/station-sdk')>()),
  requestSystemIdentity: async () => {
    if (station.down) throw new TypeError('Failed to fetch');
    return { bootId: station.bootId };
  },
}));

function show() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <StationEvidenceSource />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  station.bootId = 'first';
  station.down = false;
});

describe('StationEvidenceSource', () => {
  it('lets a write learn that Station was started again since', async () => {
    show();
    const restarted = watchForRestart();
    expect(await restarted()).toBe(false);
    station.bootId = 'second';
    expect(await restarted()).toBe(true);
  });

  it('proves nothing once its screen is gone', async () => {
    const view = show();
    const restarted = watchForRestart();
    expect(await restarted()).toBe(false);
    view.unmount();
    station.bootId = 'second';
    expect(await restarted()).toBe(false);
  });

  it.each([
    { stored: true, sends: 1, name: 'after it was stored' },
    { stored: false, sends: 2, name: 'before it was stored' },
  ])(
    'a preference whose answer got lost $name, with a restart in between, takes effect once',
    async ({ stored, sends }) => {
      show();
      let values: AccountPreferences = { theme: 'dark' };
      const view = (): AccountPreferencesView => ({ schemaVersion: 1, values });
      const changes: unknown[] = [];
      const store = () => {
        if (values.theme !== 'light') changes.push('light');
        values = { ...values, theme: 'light' };
      };
      const send = vi.fn(async () => {
        if (station.down) throw new TypeError('Failed to fetch');
        if (send.mock.calls.length > 1) {
          store();
          return view();
        }
        if (stored) store();
        station.down = true;
        setTimeout(() => {
          station.bootId = 'second';
          station.down = false;
        }, 30);
        throw new TypeError('Failed to fetch');
      });
      const saved = await settleAccountPreference({
        send,
        read: async () => {
          if (station.down) throw new TypeError('Failed to fetch');
          return view();
        },
        patch: { theme: 'light' },
        onlyMissing: false,
        before: { theme: 'dark' },
        isCurrent: () => true,
        onSlow: () => {},
        settle: { pausesMs: [10] },
      });
      expect(saved.values.theme).toBe('light');
      expect(changes).toEqual(['light']);
      expect(send).toHaveBeenCalledTimes(sends);
    },
  );
});
