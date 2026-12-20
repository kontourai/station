// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { type ComponentProps, useRef } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { ComposerModeSheet } from '../components/badges/ComposerModeSheet';
import { DialogHistoryHostBoundary } from '../components/DialogHistoryHost';
import { AccountPreferencesContext } from '../contexts/AccountPreferencesContext';
import { toastStore } from '../contexts/ToastContext';

const onSelect = vi.fn();
const isCurrent = vi.fn(() => true);
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  vi.clearAllMocks();
});

const account: ComponentProps<
  typeof AccountPreferencesContext.Provider
>['value'] = {
  status: 'account',
  requestScope: {
    apiBase: 'https://station.test',
    authorityKey: 'test',
    isCurrent,
  },
  saving: false,
  retrying: false,
  waitingForConnection: false,
  error: false,
  conflict: false,
  save: vi.fn(),
  retry() {},
};

function Host({ engineConnectionId }: { engineConnectionId: string | null }) {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={trigger} type="button">
        Approval
      </button>
      <ComposerModeSheet
        triggerRef={trigger}
        effectiveMode="ask"
        engineConnectionId={engineConnectionId}
        onClose={() => {}}
        onSelect={onSelect}
        sourceNote="Only this chat"
        isNewSession
      />
    </>
  );
}

function renderSheet(engineConnectionId: string | null) {
  render(
    <DialogHistoryHostBoundary>
      <AccountPreferencesContext.Provider value={account}>
        <Host engineConnectionId={engineConnectionId} />
      </AccountPreferencesContext.Provider>
    </DialogHistoryHostBoundary>,
  );
}

test.each([
  [true, true],
  [false, true],
  [true, false],
])(
  'confirms saving the current mode only on success at the same Station (saved %s, current %s)',
  (saved, current) => {
    const show = vi.spyOn(toastStore, 'show');
    renderSheet('codex');
    fireEvent.click(
      screen.getByRole('checkbox', { name: 'Save as my Codex default' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Save Ask first as my default' }),
    );
    expect(account.save).toHaveBeenCalledWith(
      {
        interactiveApprovalModes: { codex: 'ask' },
      },
      false,
      expect.any(Function),
    );
    expect(onSelect).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalled();
    isCurrent.mockReturnValueOnce(current);
    vi.mocked(account.save).mock.calls[0][2]?.(saved);
    expect(show).toHaveBeenCalledTimes(saved && current ? 1 : 0);
    isCurrent.mockReset();
  },
);

test.each([
  ['opencode', 'OpenCode'],
  ['acp', 'Custom engine'],
])('asks before saving Full access as the %s override', (id, name) => {
  renderSheet(id);
  fireEvent.click(
    screen.getByRole('checkbox', { name: `Save as my ${name} default` }),
  );
  fireEvent.click(screen.getByRole('radio', { name: /^Full access/ }));
  expect(account.save).not.toHaveBeenCalled();
  expect(
    screen.getByText('This also changes your default for new chats.'),
  ).toBeTruthy();
  expect(screen.queryByRole('checkbox')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Enable full access' }));
  expect(account.save).toHaveBeenCalledWith(
    {
      interactiveApprovalModes: { [id]: 'never' },
    },
    false,
    expect.any(Function),
  );
});

test('shows the mode guidance and cautions before selecting Full access', () => {
  renderSheet('codex');
  expect(screen.getByText('Applies when the chat starts')).toBeTruthy();
  expect(
    screen.getByRole('radio', { name: /^Full access Caution/ }),
  ).toBeTruthy();
  expect(
    screen.getByText('Compare other Codex modes').closest('details')?.open,
  ).toBe(false);
  expect(
    screen.getByRole('button', { name: 'Settings › Permissions and safety' }),
  ).toBeTruthy();
});
