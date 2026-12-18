/**
 * @vitest-environment jsdom
 */
import type { ExternalSessionHistorySettings } from '@kontourai/station-contracts/orchestration';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  consent: undefined as ExternalSessionHistorySettings | undefined,
  consentLoading: false,
  consentQueried: [] as boolean[],
}));

vi.mock('@kontourai/station-sdk/external-session-history-query', () => ({
  cancelExternalSessionHistoryImport: vi.fn(),
  useExternalSessionHistoryQuery: () => ({
    data: { sessions: [], nextOffset: null, partial: false },
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
  useExternalSessionTranscriptQuery: () => ({}),
  useImportExternalSessionHistory: () => ({ mutate: vi.fn() }),
  useExternalSessionHistorySettingsQuery: (
    _scope: unknown,
    { enabled }: { enabled: boolean },
  ) => {
    state.consentQueried.push(enabled);
    return enabled
      ? { data: state.consent, isLoading: state.consentLoading }
      : { data: undefined, isLoading: false };
  },
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'owner',
  }),
}));

import { ExternalSessionHistory } from '../ExternalSessionHistory';

const providers = {
  claude: false,
  codex: false,
  opencode: false,
  grok: false,
  acp: false,
};

function engines() {
  const picker = screen.getByLabelText('Engine');
  return within(picker)
    .getAllByRole('option')
    .map((option) => option.textContent);
}

describe('ExternalSessionHistory engine picker', () => {
  beforeEach(() => {
    state.consent = undefined;
    state.consentLoading = false;
    state.consentQueried = [];
  });

  test('offers only the engines turned on in Settings', () => {
    state.consent = {
      enabled: true,
      providers: { ...providers, claude: true, grok: true },
      acpListing: false,
    };
    render(
      <ExternalSessionHistory
        settingServed
        onClose={() => {}}
        onOpenSaved={() => {}}
      />,
    );
    expect(engines()).toEqual(['All engines', 'Claude Code', 'Grok']);
  });

  test('with no engine turned on, it points to Settings instead of a picker', () => {
    state.consent = { enabled: true, providers, acpListing: false };
    render(
      <ExternalSessionHistory
        settingServed
        onClose={() => {}}
        onOpenSaved={() => {}}
      />,
    );
    expect(screen.queryByLabelText('Engine')).toBeNull();
    expect(
      screen.getByText(
        'Turn on an engine under Third-party history in Settings → Host options',
      ),
    ).toBeTruthy();
  });

  test('an older host without the setting keeps every engine and is not asked for it', () => {
    render(
      <ExternalSessionHistory onClose={() => {}} onOpenSaved={() => {}} />,
    );
    expect(engines()).toEqual([
      'All engines',
      'Claude Code',
      'Codex',
      'Grok',
      'OpenCode',
      'Custom engine',
    ]);
    expect(state.consentQueried.every((enabled) => !enabled)).toBe(true);
  });
});
