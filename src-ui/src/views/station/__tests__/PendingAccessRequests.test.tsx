// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  approvalCard,
  missingLoginAnswer,
} from '../../../../../tests/helpers/pairing-replies';
import { consumePendingConnectionsModal } from '../../../lib/connectionModalEvents';

const state = vi.hoisted(() => ({
  requests: [] as unknown[],
  apiBase: 'https://studio.example.test:3141',
  confirm: vi.fn(),
  confirmReset: vi.fn(),
  deny: vi.fn(),
  denyReset: vi.fn(),
  confirmState: {
    isPending: false,
    isError: false,
    error: null as unknown,
    variables: undefined as unknown,
  },
  denyState: {
    isPending: false,
    isError: false,
    error: null as unknown,
    variables: undefined as unknown,
  },
}));

vi.mock('@kontourai/station-sdk', () => {
  class StationStepUpRequiredError extends Error {
    constructor(
      readonly transaction: {
        id: string;
        reviewUrl: string;
        expiresAt: number;
      },
    ) {
      super('step up');
    }
  }
  return {
    useAttentionQuery: () => ({ isSuccess: true }),
    useConfirmDevicePairingRequestMutation: () => ({
      mutate: state.confirm,
      mutateAsync: async (...args: unknown[]) => state.confirm(...args),
      reset: state.confirmReset,
      ...state.confirmState,
    }),
    useDenyDevicePairingRequestMutation: () => ({
      mutateAsync: async (...args: unknown[]) => state.deny(...args),
      reset: state.denyReset,
      ...state.denyState,
    }),
    DevicePairingRequestActionError: class extends Error {
      constructor(
        readonly status: number,
        readonly code?: string,
      ) {
        super('action failed');
      }
    },
    StationStepUpRequiredError,
  };
});
vi.mock('../useStationData', () => ({
  usePendingDeviceRequests: () => state.requests,
}));
vi.mock('../../../contexts/ApiBaseContext', () => ({
  useApiBase: () => ({ apiBase: state.apiBase }),
  useHostRequestAuthorityScope: () => undefined,
}));
vi.mock('../../../hooks/useActiveStationName', () => ({
  useThisStationName: () => 'Studio Mac',
}));

import {
  DevicePairingRequestActionError,
  StationStepUpRequiredError,
} from '@kontourai/station-sdk';
import { PendingAccessRequests } from '../PendingAccessRequests';

function request(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'device-pairing',
    deviceName: 'Phone · Safari',
    requestedScope: 'orchestration:read orchestration:operate terminal:operate',
    viewerCanDecide: true,
    source: { requestId: 'req-1' },
    ...overrides,
  };
}

const idle = {
  isPending: false,
  isError: false,
  error: null,
  variables: undefined,
};

beforeEach(() => {
  vi.clearAllMocks();
  consumePendingConnectionsModal();
  state.requests = [request()];
  state.apiBase = 'https://studio.example.test:3141';
  state.confirmState = { ...idle };
  state.denyState = { ...idle };
});

describe('a device asking for access, at the top of the page', () => {
  it.each([undefined, 'owner@example.test'])(
    'explains owner access only without a verified login (login %s)',
    (requesterLogin) => {
      state.requests = [request({ deviceOwner: 'operator', requesterLogin })];
      render(<PendingAccessRequests focusRequest="req-1" />);
      const dialog = within(screen.getByRole('dialog'));
      expect(dialog.getByRole('button', { name: 'Approve' })).toBeTruthy();
      const notice = dialog.queryByText(
        'This device will be yours. It acts as you, the Station owner, with the access you approve here.',
      );
      expect(Boolean(notice)).toBe(!requesterLogin);
    },
  );

  it.each([false, true])(
    'requires a login answer and sends it with the number (bind = %s)',
    (bindVerifiedIdentity) => {
      const login = `app-${bindVerifiedIdentity}@example.test`;
      state.requests = [approvalCard(login)];
      render(<PendingAccessRequests focusRequest="req-1" />);
      const dialog = within(screen.getByRole('dialog'));
      expect(dialog.getByText(`Asking as ${login}`)).toBeTruthy();
      expect(dialog.getByText('Whose device is this?')).toBeTruthy();
      const warning = `Choose “This is my device” only if ${login} is your own. Everything under it will act as you, the Station owner, and can run commands on Station’s computer.`;
      expect(dialog.queryByText(warning)).toBeNull();
      expect(
        dialog.getByText('Choose whose device this is first.'),
      ).toBeTruthy();
      expect(document.activeElement).toBe(
        dialog.getByRole('radio', { name: 'This is my device' }),
      );
      const approve = dialog.getByRole<HTMLButtonElement>('button', {
        name: 'Approve',
      });
      fireEvent.change(dialog.getByRole('textbox'), {
        target: { value: '482913' },
      });
      expect(approve.disabled).toBe(true);
      fireEvent.click(
        dialog.getByRole('radio', {
          name: bindVerifiedIdentity
            ? 'Somebody else’s device'
            : 'This is my device',
        }),
      );
      expect(Boolean(dialog.queryByText(warning))).toBe(!bindVerifiedIdentity);
      expect(
        dialog.queryByText('Choose whose device this is first.'),
      ).toBeNull();
      fireEvent.click(approve);
      expect(state.confirm.mock.calls[0]?.[0]).toMatchObject({
        matchNumber: '482913',
        bindVerifiedIdentity,
      });
      act(() =>
        state.confirm.mock.calls[0]?.[1].onError(
          new DevicePairingRequestActionError(
            missingLoginAnswer.status,
            missingLoginAnswer.body.error,
          ),
        ),
      );
      expect(
        dialog.getByText(
          /Reload this page, or approve it on the computer Station runs on/,
        ),
      ).toBeTruthy();
    },
  );

  it('warns about the computer’s sign-in only when giving that device to somebody else', () => {
    state.requests = [
      request({
        requesterLogin: 'app-true@example.test',
        deviceOwner: 'ask',
        viewerCanApprove: true,
        numberEntry: 'here',
        ownerHostLogin: true,
      }),
    ];
    render(<PendingAccessRequests focusRequest="req-1" />);
    const card = within(screen.getByRole('dialog'));
    const warning = /is the sign-in of Station’s computer/;
    expect(card.queryByText(warning)).toBeNull();
    fireEvent.click(
      card.getByRole('radio', { name: /Somebody else’s device/ }),
    );
    expect(card.getByText(warning)).toBeTruthy();
    fireEvent.click(card.getByRole('radio', { name: 'This is my device' }));
    expect(card.queryByText(warning)).toBeNull();
  });

  it('directs an unanswered phone to the computer instead of suggesting a smaller grant', () => {
    render(<PendingAccessRequests focusRequest="req-1" />);
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    act(() =>
      state.confirm.mock.calls[0]?.[1].onError(
        new DevicePairingRequestActionError(403, 'owner_login_unconfirmed'),
      ),
    );
    expect(
      screen.getByText(/Answer that under Needs you on Station’s computer/),
    ).toBeTruthy();
  });

  it('points a passkey viewer to the owner surfaces in the list and the open card', () => {
    state.requests = [
      request({
        requesterLogin: 'someone@example.test',
        deviceOwner: 'operator-required',
        viewerCanApprove: false,
        viewerCanDeny: true,
      }),
    ];
    render(<PendingAccessRequests focusRequest="req-1" />);
    const direction =
      /Only the Station owner can answer this: on Station’s computer, or on a phone of theirs with full access/;
    expect(
      within(screen.getByRole('dialog')).getByText(direction),
    ).toBeTruthy();
    expect(screen.getAllByText(direction)).toHaveLength(2);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('shows nothing when no device is asking', () => {
    state.requests = [];
    const { container } = render(<PendingAccessRequests />);
    expect(container.firstChild).toBeNull();
  });

  it('shows nothing to a viewer the Station says cannot decide it', () => {
    state.requests = [request({ viewerCanDecide: false })];
    const { container } = render(<PendingAccessRequests />);
    expect(container.firstChild).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it.each([
    ['kept', true],
    ['unticked', false],
  ])(
    'a connecting Station is offered this machine’s load, on to start with: %s',
    (_choice, keep) => {
      state.requests = [
        request({
          deviceName: 'Studio',
          requestKind: 'delegation',
          requestedScope: undefined,
          delegationScope: 'orchestration:read orchestration:operate',
          offersLoadSharing: true,
        }),
      ];
      render(<PendingAccessRequests />);
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
      const dialog = within(screen.getByRole('dialog'));
      const share = dialog.getByRole('checkbox', {
        name: /Share machine load.*CPU, memory and disk space/,
      }) as HTMLInputElement;
      expect(share.checked).toBe(true);
      if (!keep) fireEvent.click(share);
      fireEvent.change(dialog.getByRole('textbox'), {
        target: { value: '482913' },
      });
      fireEvent.click(dialog.getByRole('button', { name: 'Approve' }));
      expect(state.confirm.mock.calls[0]?.[0]).toEqual({
        requestId: 'req-1',
        scope: undefined,
        matchNumber: '482913',
        ...(keep ? { shareMachineLoad: true } : {}),
      });
    },
  );

  it('an older Station is never sent the load choice it would refuse', () => {
    state.requests = [
      request({ requestKind: 'delegation', requestedScope: undefined }),
    ];
    render(<PendingAccessRequests />);
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('has no Approve in the row; Review opens the shared dialog', () => {
    render(<PendingAccessRequests />);
    expect(screen.getByText('Phone · Safari asks for access')).toBeTruthy();
    expect(screen.getByText(/Asks for Standard/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    const dialog = screen.getByRole('dialog');
    const field = within(dialog).getByRole('textbox', {
      name: 'Number shown on the device',
    });
    const approve = within(dialog).getByRole('button', { name: 'Approve' });
    expect(document.activeElement).toBe(field);
    fireEvent.click(approve);
    fireEvent.change(field, { target: { value: '4829' } });
    fireEvent.click(approve);
    expect(state.confirm).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Type all six digits.');
    fireEvent.change(field, { target: { value: '482913' } });
    fireEvent.paste(field, { clipboardData: { getData: () => '4829137' } });
    fireEvent.click(approve);
    expect(state.confirm).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe(
      'That’s more than six digits.',
    );
    fireEvent.change(field, { target: { value: '482913' } });
    fireEvent.click(approve);
    expect(state.confirm).toHaveBeenCalledWith(
      { requestId: 'req-1', scope: undefined, matchNumber: '482913' },
      expect.objectContaining({ onError: expect.any(Function) }),
    );
  });

  it('opens the linked request once and leaves the field blank after closing it', () => {
    render(<PendingAccessRequests focusRequest="req-1" />);
    const field = screen.getByRole<HTMLInputElement>('textbox');
    fireEvent.change(field, { target: { value: '123456' } });
    fireEvent.click(
      screen.getByRole('button', { name: 'Close access request' }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('');
  });

  it('clears the typed entry when the request disappears or the Station changes', () => {
    const { rerender } = render(<PendingAccessRequests />);
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '482913' },
    });

    state.requests = [];
    rerender(<PendingAccessRequests />);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByRole('heading', { name: /already been decided/ })).toBe(
      document.activeElement,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    state.requests = [request({ source: { requestId: 'req-2' } })];
    rerender(<PendingAccessRequests />);
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('');
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '123456' },
    });

    state.apiBase = 'https://another.example.test:3141';
    rerender(<PendingAccessRequests />);
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('');
    expect(state.confirm).not.toHaveBeenCalled();
  });

  it('restages the exact request without the typed number when consent entry is required', () => {
    render(<PendingAccessRequests />);
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '482913' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    act(() =>
      state.confirm.mock.lastCall?.[1].onError(
        new DevicePairingRequestActionError(
          400,
          'match_number_on_passkey_page',
        ),
      ),
    );

    expect(state.confirm).toHaveBeenCalledTimes(2);
    expect(state.confirm).toHaveBeenLastCalledWith(
      { requestId: 'req-1', scope: undefined, stage: true },
      expect.anything(),
    );
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeTruthy();
  });

  it('says a stale link was already decided', () => {
    render(<PendingAccessRequests focusRequest="req-gone" />);
    expect(screen.getByRole('status').textContent).toMatch(
      /already been decided/,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    [409, 'match_number_mismatch', 'Number didn’t match'],
    [
      410,
      'offer_unavailable',
      'That request has already been decided or has expired. Nothing was changed.',
    ],
  ] as const)(
    'focuses the result of an approval refused with %s %s',
    (status, code, message) => {
      render(<PendingAccessRequests />);
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
      fireEvent.change(screen.getByRole('textbox'), {
        target: { value: '482913' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
      act(() =>
        state.confirm.mock.lastCall?.[1].onError(
          new DevicePairingRequestActionError(status, code),
        ),
      );
      const result = screen.getByRole('heading', { name: message });
      if (code === 'match_number_mismatch') {
        expect(document.activeElement).toBe(screen.getByRole('dialog'));
        expect(screen.getByRole('alert').textContent).toContain(
          'The request from Phone · Safari was turned down. If it’s your device, ask for access again on it. It will show a new number.',
        );
      } else {
        expect(document.activeElement).toBe(result);
      }
      expect(screen.queryByRole('textbox')).toBeNull();
    },
  );

  it('names what a request asks for before Approve, even when it is not a preset: read-only plus running commands, never “Custom access”', () => {
    state.requests = [
      request({ requestedScope: 'orchestration:read coding:exec' }),
    ];
    render(<PendingAccessRequests />);
    expect(
      screen.getByText(/Asks for Read-only plus command execution\./),
    ).toBeTruthy();
    expect(screen.queryByText(/Custom access/)).toBeNull();
  });

  it('offers no action to a browser the Station says can neither approve nor deny a delegation, and says why', () => {
    state.requests = [
      request({
        deviceName: 'Peer: box-b',
        requestKind: 'delegation',
        requestedScope: undefined,
        delegationScope: 'orchestration:read orchestration:operate',
        viewerCanApprove: false,
        viewerCanDeny: false,
      }),
    ];
    render(<PendingAccessRequests />);
    expect(screen.getByText('Peer: box-b asks to send work here')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(
      screen.getByText(/This browser can’t approve another Station/),
    ).toBeTruthy();
    expect(screen.queryByText(/Approve it only if you started/)).toBeNull();
  });

  it('says what a delegation could do, not that it asks for “Delegation”', () => {
    state.requests = [
      request({
        deviceName: 'Peer: box-b',
        requestKind: 'delegation',
        requestedScope: undefined,
        delegationScope: 'orchestration:read orchestration:operate',
        viewerCanApprove: true,
        viewerCanDeny: true,
      }),
    ];
    render(<PendingAccessRequests />);
    expect(screen.getByText(/start, continue and steer/)).toBeTruthy();
    expect(
      screen.getByText(
        /It could view this Station and start, continue and steer its chats and Agent work\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Asks for Delegation/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(screen.queryByText('Limit access')).toBeNull();
  });

  it('offers only Deny where the viewer may refuse a request but not grant what it asks for', () => {
    state.requests = [
      request({
        requestedScope: 'orchestration:read coding:exec',
        viewerCanApprove: false,
        viewerCanDeny: true,
      }),
    ];
    render(<PendingAccessRequests />);
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(state.deny).toHaveBeenCalledWith('req-1');
    expect(screen.getByText(/can’t grant that access/)).toBeTruthy();
  });

  it('hands only the account request named in a tray link to Connections', () => {
    state.requests = [
      request({ requiresAccountBinding: true }),
      request({
        deviceName: 'Another browser',
        source: { requestId: 'req-2' },
        requiresAccountBinding: true,
      }),
    ];
    render(<PendingAccessRequests focusRequest="req-2" />);
    expect(state.confirm).not.toHaveBeenCalled();
    expect(consumePendingConnectionsModal()).toEqual({
      mode: 'pair-host',
      focusRequestId: 'req-2',
    });
  });

  it('opens the exact account request selected from the Devices rows', () => {
    state.requests = [
      request({ requiresAccountBinding: true }),
      request({
        deviceName: 'Another browser',
        source: { requestId: 'req-2' },
        requiresAccountBinding: true,
      }),
    ];
    render(<PendingAccessRequests />);
    const row = screen
      .getAllByRole('listitem')
      .find((item) => within(item).queryByText(/Another browser/));
    expect(row).toBeDefined();
    fireEvent.click(within(row!).getByRole('button', { name: 'Review' }));
    expect(consumePendingConnectionsModal()).toEqual({
      mode: 'pair-host',
      focusRequestId: 'req-2',
    });
    expect(state.confirm).not.toHaveBeenCalled();
  });

  it('lists every device that is asking, each with its own decision', () => {
    state.requests = [
      request(),
      request({
        deviceName: 'Chrome on a laptop',
        source: { requestId: 'req-2' },
      }),
    ];
    render(<PendingAccessRequests />);
    const rows = screen.getAllByRole('listitem');
    fireEvent.click(within(rows[1]!).getByRole('button', { name: 'Review' }));
    expect(
      screen.getByRole('textbox', {
        name: 'Number shown on the device',
        description: /Chrome on a laptop/,
      }),
    ).toBeTruthy();
  });

  it('puts a failed Deny on its own request too', () => {
    state.requests = [
      request(),
      request({ deviceName: 'Other', source: { requestId: 'req-2' } }),
    ];
    state.denyState = {
      isPending: false,
      isError: true,
      error: new DevicePairingRequestActionError(404),
      variables: 'req-1',
    };
    render(<PendingAccessRequests />);
    const rows = screen.getAllByRole('listitem');
    expect(within(rows[0]!).getByRole('alert').textContent).toContain(
      'already expired',
    );
    expect(within(rows[1]!).queryByRole('alert')).toBeNull();
  });

  describe('when the Station wants a passkey first', () => {
    beforeEach(() => {
      state.requests = [request({ numberEntry: 'passkey-page' })];
    });

    it('shows no field, says Continue, and stages with no number', () => {
      render(<PendingAccessRequests />);
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
      expect(screen.queryByRole('textbox')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      expect(state.confirm).toHaveBeenCalledWith(
        { requestId: 'req-1', scope: undefined, stage: true },
        expect.anything(),
      );
    });

    it('opens the Station’s confirmation page and says where to type the number', () => {
      const reviewUrl = 'https://studio.example.test/review/tx-1';
      state.confirmState = {
        ...idle,
        error: new StationStepUpRequiredError({
          id: 'tx-1',
          reviewUrl,
          expiresAt: Date.now() + 60_000,
        }),
      };
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      render(<PendingAccessRequests />);
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
      const dialog = screen.getByRole('dialog', { name: 'Confirm it’s you' });
      expect(
        within(dialog).getByText(/Type the number shown on Phone · Safari/),
      ).toBeTruthy();
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Confirm with passkey' }),
      );
      expect(open).toHaveBeenCalledWith(reviewUrl, '_blank', 'noopener');
      open.mockRestore();
    });

    it('switches to here mode when the Station asks for the number', () => {
      render(<PendingAccessRequests />);
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      act(() =>
        state.confirm.mock.lastCall?.[1].onError(
          new DevicePairingRequestActionError(400, 'match_number_required'),
        ),
      );
      expect(document.activeElement).toBe(screen.getByRole('textbox'));
      expect(screen.getByRole('alert').textContent).toBe(
        'Type all six digits.',
      );
    });
  });
});
