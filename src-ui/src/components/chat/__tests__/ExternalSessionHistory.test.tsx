/**
 * @vitest-environment jsdom
 */
import { StationHttpError } from '@kontourai/station-sdk/client';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({
  error: null as Error | null,
}));

vi.mock('@kontourai/station-sdk/external-session-history-query', () => ({
  cancelExternalSessionHistoryImport: vi.fn(),
  useExternalSessionHistoryQuery: () => ({
    data: state.error
      ? undefined
      : { sessions: [], nextOffset: null, partial: false },
    isLoading: false,
    isError: state.error !== null,
    error: state.error,
    refetch: vi.fn(),
  }),
  useExternalSessionTranscriptQuery: () => ({}),
  useImportExternalSessionHistory: () => ({ mutate: vi.fn() }),
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'owner',
  }),
}));

import { ExternalSessionHistory } from '../ExternalSessionHistory';

/** What a host with per-engine consent answers for an engine that is off. */
function consentRefusal(message: string) {
  return new StationHttpError(404, message, {
    code: 'feature_preview_disabled',
  });
}

describe('ExternalSessionHistory', () => {
  beforeEach(() => {
    state.error = null;
  });

  test('offers every engine; the host decides which ones it reads', () => {
    render(
      <ExternalSessionHistory onClose={() => {}} onOpenSaved={() => {}} />,
    );
    const picker = screen.getByLabelText('Engine');
    expect(
      within(picker)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual([
      'All engines',
      'Claude Code',
      'Codex',
      'Grok',
      'OpenCode',
      'Custom engine',
    ]);
  });

  test('an engine that is off says where to turn it on, not a connection error', () => {
    // The host's own wording is not shown: the client names the engine.
    state.error = consentRefusal('host wording');
    render(
      <ExternalSessionHistory onClose={() => {}} onOpenSaved={() => {}} />,
    );
    expect(
      screen.getByText(
        'Turn on an engine under Third-party history in Settings → Advanced → Host options.',
      ),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Engine'), {
      target: { value: 'codex' },
    });
    expect(
      screen.getByText(
        'Turn on Codex under Third-party history in Settings → Advanced → Host options.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('host wording')).toBeNull();
    expect(screen.queryByText("Couldn't load third-party history")).toBeNull();
  });

  test('any other failure still offers a retry', () => {
    state.error = new StationHttpError(503, 'Station unavailable');
    render(
      <ExternalSessionHistory onClose={() => {}} onOpenSaved={() => {}} />,
    );
    expect(screen.getByText("Couldn't load third-party history")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});
