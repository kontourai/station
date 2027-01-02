/**
 * @vitest-environment jsdom
 *
 * A subscription provider's page: accounts with both limit windows, one bar per
 * window and never a total; the one account switch Station can honour; and the
 * opt-in for switching when one runs out, off by default.
 */

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

type Usage =
  | {
      status: 'ok';
      planLabel?: string;
      windows: Array<{
        id: string;
        label: string;
        usedPercent: number;
        resetsAt?: string;
      }>;
    }
  | { status: 'unknown'; reason: string };

const state: {
  accounts: Array<{ ref: string | null; label: string; authState: string }>;
  usage: Record<string, Usage>;
  active: string | undefined;
  capability: string;
  pendingProfileRef?: string;
  automatic: boolean | undefined;
  accountsError: boolean;
  usageError: boolean;
} = {
  accounts: [],
  usage: {},
  active: undefined,
  capability: 'restart_resume',
  automatic: false,
  accountsError: false,
  usageError: false,
};

const device = vi.hoisted(() => ({
  presentation: undefined as
    | { deviceClass: 'host' | 'paired'; hostName: string }
    | undefined,
}));
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => device.presentation,
}));

const applyMutate = vi.fn();
const refetchAccounts = vi.fn();
let authorityKey = 'test';
const policyMutate = vi.fn();

vi.mock('@kontourai/station-sdk', () => ({
  useEngineConnectionsQuery: () => ({ data: [], isLoading: false }),
  useModelConnectionsQuery: () => ({ data: [] }),
  useCredentialRecoveryQuery: () => ({
    data: {
      application: {
        capability: state.capability,
        pendingProfileRef: state.pendingProfileRef,
        activeProfileRef: state.active,
      },
      policy: { automatic: state.automatic },
    },
    isError: false,
  }),
  useApplyCredentialProfileMutation: () => ({
    mutateAsync: applyMutate,
    variables: undefined,
  }),
  useSetCredentialRecoveryAutomaticPolicyMutation: () => ({
    mutate: policyMutate,
    isPending: false,
    error: null,
  }),
}));

vi.mock('@kontourai/station-sdk/engine-accounts', () => ({
  useEngineAccountsQuery: () => ({
    data: state.accountsError
      ? undefined
      : { accounts: state.accounts, activeProfileRef: state.active },
    isLoading: false,
    isError: state.accountsError,
    error: Object.assign(new Error('refused'), { status: 403 }),
    refetch: refetchAccounts,
  }),
  useEngineAccountUsageQuery: (_engine: string, ref: string | null) => ({
    data: state.usage[String(ref)],
    isLoading: false,
    isError: state.usageError,
  }),
}));

vi.mock('../views/providers/useSubscriptionProviders', () => ({
  useSubscriptionProviders: () => ({
    providers: [
      {
        id: 'claude',
        engine: 'claude',
        name: 'Claude subscription',
        through: 'Claude Code',
        usedBy: 'Claude Code',
      },
    ],
    pending: false,
  }),
}));

vi.mock('../contexts/ApiBaseContext', () => ({
  useHostRequestAuthorityScope: () => {
    const captured = authorityKey;
    return {
      apiBase: 'http://station.test',
      authorityKey: captured,
      isCurrent: () => authorityKey === captured,
    };
  },
}));

vi.mock('../contexts/NavigationContext', () => {
  const navigation = () => ({ navigate: vi.fn() });
  return {
    useNavigation: (
      selector?: (state: ReturnType<typeof navigation>) => unknown,
    ) => (selector ? selector(navigation()) : navigation()),
    useNavigationActions: navigation,
  };
});

import { SubscriptionPage } from '../views/providers/SubscriptionPage';

const window5h = { id: '5h', label: '5-hour limit', usedPercent: 62 };
const weekly = {
  id: 'week',
  label: 'Weekly limit',
  usedPercent: 38,
  resetsAt: new Date(Date.now() + 3 * 24 * 3600_000).toISOString(),
};

beforeEach(() => {
  device.presentation = { deviceClass: 'host', hostName: 'Studio Mac' };
  applyMutate.mockReset();
  refetchAccounts.mockReset();
  authorityKey = 'test';
  policyMutate.mockReset();
  state.accounts = [
    { ref: 'personal', label: 'Personal Max', authState: 'authenticated' },
    { ref: 'work', label: 'Work', authState: 'authenticated' },
  ];
  state.usage = {
    personal: {
      status: 'ok',
      planLabel: 'Max plan',
      windows: [window5h, weekly],
    },
    work: { status: 'ok', planLabel: 'Team plan', windows: [window5h, weekly] },
  };
  state.active = 'personal';
  state.capability = 'restart_resume';
  state.automatic = false;
  state.accountsError = false;
  state.pendingProfileRef = undefined;
  state.usageError = false;
});

function account(name: string) {
  return screen.getByText(name).closest('li') as HTMLElement;
}

describe('a subscription provider’s page', () => {
  test('each account shows both windows, one bar each, never a total', () => {
    render(<SubscriptionPage engineId="claude" />);

    expect(screen.getAllByRole('meter')).toHaveLength(4);
    const personal = within(account('Personal Max'));
    expect(personal.getByText('5-hour limit')).toBeTruthy();
    expect(personal.getByText('Weekly limit')).toBeTruthy();
    expect(personal.getByText('38% left')).toBeTruthy();
    expect(personal.getByText('62% left')).toBeTruthy();
    expect(personal.getByText(/^Resets /)).toBeTruthy();
    expect(personal.getByText(/Max plan/)).toBeTruthy();
  });

  test('distinguishes an exhausted window, a fractional balance and missing or elapsed resets', () => {
    state.usage.personal = {
      status: 'ok',
      windows: [
        {
          id: 'session',
          label: 'Session',
          usedPercent: 100,
          resetsAt: '2020-01-01T00:00:00Z',
        },
        { id: 'week', label: 'Weekly', usedPercent: 99.75 },
        { id: 'low', label: 'Low', usedPercent: 99.999 },
        { id: 'high', label: 'High', usedPercent: 0.001 },
      ],
    };
    render(<SubscriptionPage engineId="claude" />);
    const personal = within(account('Personal Max'));
    expect(
      personal
        .getByRole('meter', { name: 'Session: 0% left' })
        .getAttribute('value'),
    ).toBe('0');
    expect(
      personal
        .getByRole('meter', { name: 'Weekly: 0.25% left' })
        .getAttribute('value'),
    ).toBe('0.25');
    expect(
      personal.getByRole('meter', { name: 'Low: <0.01% left' }),
    ).toBeTruthy();
    expect(
      personal.getByRole('meter', { name: 'High: >99.99% left' }),
    ).toBeTruthy();
    expect(personal.getByText('Reset time passed')).toBeTruthy();
    expect(personal.getAllByText('No reset time reported')).toHaveLength(3);
  });

  test.each(['signed out', 'failed refresh'])(
    'a %s account hides the cached plan and limits',
    (reason) => {
      const view = render(<SubscriptionPage engineId="claude" />);
      expect(
        within(account('Personal Max')).getByText(/Max plan/),
      ).toBeTruthy();
      if (reason === 'signed out')
        state.accounts[0].authState = 'unauthenticated';
      else state.usageError = true;
      view.rerender(<SubscriptionPage engineId="claude" />);
      const personal = within(account('Personal Max'));
      expect(personal.queryByText(/Max plan/)).toBeNull();
      expect(personal.queryByRole('meter')).toBeNull();
      expect(
        personal.getByText(
          reason === 'signed out'
            ? 'Signed out'
            : 'Limits could not be loaded.',
        ),
      ).toBeTruthy();
    },
  );

  test('missing active profile never marks the default account as in use or repeats its name', () => {
    state.active = undefined;
    state.accounts.unshift({
      ref: null,
      label: 'Default account',
      authState: 'authenticated',
    });
    render(<SubscriptionPage engineId="claude" />);
    expect(screen.getAllByText('Default account')).toHaveLength(1);
    expect(screen.queryByText('In use by Claude Code')).toBeNull();
  });

  test('every window an account reports is drawn, however many there are', () => {
    state.usage.personal = {
      status: 'ok',
      planLabel: 'Max plan',
      windows: [
        window5h,
        weekly,
        { id: 'opus', label: 'Opus weekly limit', usedPercent: 10 },
      ],
    };
    render(<SubscriptionPage engineId="claude" />);

    const personal = within(account('Personal Max'));
    expect(personal.getAllByRole('meter')).toHaveLength(3);
    expect(personal.getByText('5-hour limit')).toBeTruthy();
    expect(personal.getByText('Weekly limit')).toBeTruthy();
    expect(personal.getByText('Opus weekly limit')).toBeTruthy();
    expect(personal.getByText('90% left')).toBeTruthy();
    // The other account is read on its own and keeps its two.
    expect(within(account('Work')).getAllByRole('meter')).toHaveLength(2);
  });

  test("Details names the computer the sign-in is on, as the engine's page does", () => {
    render(<SubscriptionPage engineId="claude" />);
    expect(screen.getByText(/, on Studio Mac$/)).toBeTruthy();
  });

  test('without a name, a paired device does not call the host "this computer"', () => {
    device.presentation = { deviceClass: 'paired', hostName: '' };
    render(<SubscriptionPage engineId="claude" />);
    expect(screen.getByText(/, on the computer Station runs on$/)).toBeTruthy();
    expect(screen.queryByText(/on this computer/)).toBeNull();
  });

  test('Add account is a button in the header, like Retry check on a key provider', () => {
    render(<SubscriptionPage engineId="claude" />);
    expect(screen.getByRole('button', { name: 'Add account' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Add account' })).toBeNull();
  });

  test('the account in use is tagged, and another can be used after a confirmation', async () => {
    const view = render(<SubscriptionPage engineId="claude" />);

    expect(
      within(account('Personal Max')).getByText('In use by Claude Code'),
    ).toBeTruthy();
    expect(
      within(account('Personal Max')).queryByRole('button', { name: /Use/ }),
    ).toBeNull();

    fireEvent.click(
      within(account('Work')).getByRole('button', {
        name: 'Use Work for Claude Code',
      }),
    );
    // Nothing is applied until the person confirms the change to the shared default.
    expect(applyMutate).not.toHaveBeenCalled();
    expect(
      screen.getByText(/may be billed.*default for everyone on this Station/),
    ).toBeTruthy();
    let answer = (_: unknown) => {};
    applyMutate.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Check and switch' }));
    expect(applyMutate).toHaveBeenCalledExactlyOnceWith({
      id: 'claude',
      ref: 'work',
      confirmed: true,
    });
    expect(refetchAccounts).not.toHaveBeenCalled();
    refetchAccounts.mockImplementation(() => {
      state.active = 'work';
    });
    await act(async () => answer({}));
    expect(refetchAccounts).toHaveBeenCalledOnce();
    view.rerender(<SubscriptionPage engineId="claude" />);
    expect(
      within(account('Work')).getByText('In use by Claude Code'),
    ).toBeTruthy();
    expect(
      within(account('Personal Max')).queryByText('In use by Claude Code'),
    ).toBeNull();
  });

  test.each([
    'cancel',
    'change before click',
    'change before render',
    'another switch in progress',
    'sign out',
  ])('a pending account switch stops on %s', (change) => {
    const view = render(<SubscriptionPage engineId="claude" />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Use Work for Claude Code' }),
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('may be billed');
    if (change === 'cancel')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    else if (change === 'change before click') {
      authorityKey = 'second';
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Check and switch' }),
      );
    } else {
      if (change === 'sign out')
        state.accounts[1].authState = 'unauthenticated';
      else if (change === 'another switch in progress')
        state.pendingProfileRef = 'work';
      else authorityKey = 'second';
      view.rerender(<SubscriptionPage engineId="claude" />);
    }
    expect(screen.queryByRole('dialog')).toBeNull();
    authorityKey = 'test';
    state.pendingProfileRef = undefined;
    state.accounts[1].authState = 'authenticated';
    view.rerender(<SubscriptionPage engineId="claude" />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(applyMutate).not.toHaveBeenCalled();
    expect(refetchAccounts).not.toHaveBeenCalled();
  });

  test('an engine that cannot switch accounts offers no Use button', () => {
    state.capability = 'unsupported';
    render(<SubscriptionPage engineId="claude" />);

    expect(screen.queryByRole('button', { name: /^Use / })).toBeNull();
    expect((screen.getByRole('combobox') as HTMLSelectElement).disabled).toBe(
      true,
    );
  });

  test('switching when one runs out is off until it is turned on', () => {
    render(<SubscriptionPage engineId="claude" />);

    const select = screen.getByRole('combobox') as HTMLSelectElement;
    expect(select.value).toBe('ask');
    fireEvent.change(select, { target: { value: 'automatic' } });
    expect(policyMutate).toHaveBeenCalledWith({
      id: 'claude',
      automatic: true,
    });
  });

  test('a connection with no recorded policy reads as off', () => {
    state.automatic = undefined;
    render(<SubscriptionPage engineId="claude" />);
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe(
      'ask',
    );
  });

  test('an account whose limits Station cannot read says why and draws no bar', () => {
    state.usage.work = {
      status: 'unknown',
      reason: 'The provider did not answer.',
    };
    render(<SubscriptionPage engineId="claude" />);

    expect(
      within(account('Work')).getByText(
        'Not visible to Station. The provider did not answer.',
      ),
    ).toBeTruthy();
    expect(within(account('Work')).queryByRole('meter')).toBeNull();
  });

  test('a refused account read is a quiet note, not an alert', () => {
    state.accountsError = true;
    render(<SubscriptionPage engineId="claude" />);

    expect(
      screen.getByText(
        "You can't see these accounts. That needs permission to manage sign-ins.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('the footer identifies the source and explains the exception for pinned agents', () => {
    render(<SubscriptionPage engineId="claude" />);
    expect(
      screen.getByText(/Agents pinned to an account keep using it/),
    ).toBeTruthy();
    expect(screen.getByText(/Claude Code reports these limits/)).toBeTruthy();
  });
});
