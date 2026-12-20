/**
 * @vitest-environment jsdom
 */
import type { ExternalSessionHistorySettings as Settings } from '@kontourai/station-contracts/orchestration';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  data: undefined as Settings | undefined,
  error: undefined as Error | undefined,
  loading: false,
  pending: false,
  refetch: vi.fn(),
  mutate: vi.fn(),
}));

vi.mock(
  '@kontourai/station-sdk/external-session-history-settings-query',
  () => ({
    useExternalSessionHistorySettingsQuery: () => ({
      data: state.data,
      error: state.error,
      isLoading: state.loading,
      refetch: state.refetch,
    }),
    useUpdateExternalSessionHistorySettings: () => ({
      mutate: state.mutate,
      isPending: state.pending,
      error: null,
    }),
  }),
);
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'owner',
  }),
}));

import { ExternalSessionHistorySettings } from '../ExternalSessionHistorySettings';

function settings(overrides: Partial<Settings> = {}): Settings {
  return {
    enabled: false,
    providers: {
      claude: false,
      codex: false,
      opencode: false,
      grok: false,
      acp: false,
    },
    acpListing: false,
    ...overrides,
  };
}

const engineSwitch = (name: string) => screen.getByRole('switch', { name });

describe('ExternalSessionHistorySettings', () => {
  beforeEach(() => {
    state.data = settings();
    state.error = undefined;
    state.loading = false;
    state.pending = false;
    state.mutate.mockReset();
    state.refetch.mockReset();
  });

  test('everything starts off, and engines wait for the main switch', () => {
    render(<ExternalSessionHistorySettings />);
    const main = screen.getByRole('switch', {
      name: 'Browse other tools’ history',
    });
    expect(main.getAttribute('aria-checked')).toBe('false');
    expect(
      screen.getByText(
        'Station reads an engine’s local history only when you turn that engine on.',
      ),
    ).toBeTruthy();
    for (const name of [
      'Claude Code',
      'Codex',
      'OpenCode',
      'Grok',
      'Custom engines',
    ]) {
      expect(engineSwitch(name).getAttribute('aria-checked')).toBe('false');
      expect((engineSwitch(name) as HTMLButtonElement).disabled).toBe(true);
    }
    fireEvent.click(main);
    expect(state.mutate).toHaveBeenCalledWith({ enabled: true });
  });

  test('each engine is turned on or off on its own', () => {
    state.data = settings({
      enabled: true,
      providers: { ...settings().providers, claude: true },
    });
    render(<ExternalSessionHistorySettings />);
    expect(engineSwitch('Claude Code').getAttribute('aria-checked')).toBe(
      'true',
    );
    fireEvent.click(engineSwitch('Codex'));
    expect(state.mutate).toHaveBeenLastCalledWith({
      providers: { codex: true },
    });
    fireEvent.click(engineSwitch('Claude Code'));
    expect(state.mutate).toHaveBeenLastCalledWith({
      providers: { claude: false },
    });
  });

  test('custom engines say they also need the environment opt-in until it is set', () => {
    state.data = settings({ enabled: true });
    const { unmount } = render(<ExternalSessionHistorySettings />);
    expect(
      screen.getByText(
        'Also needs STATION_EXTERNAL_ACP_SESSIONS=1 when Station starts.',
      ),
    ).toBeTruthy();
    unmount();
    state.data = settings({ enabled: true, acpListing: true });
    render(<ExternalSessionHistorySettings />);
    expect(
      screen.queryByText(
        'Also needs STATION_EXTERNAL_ACP_SESSIONS=1 when Station starts.',
      ),
    ).toBeNull();
  });

  test('a failed read offers a retry and no switches', () => {
    state.data = undefined;
    state.error = new Error('offline');
    render(<ExternalSessionHistorySettings />);
    expect(screen.queryByRole('switch')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(state.refetch).toHaveBeenCalled();
  });

  test('loading shows a placeholder, not switches', () => {
    state.data = undefined;
    state.loading = true;
    render(<ExternalSessionHistorySettings />);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(
      screen.getByLabelText('Reading third-party history settings'),
    ).toBeTruthy();
  });
});
