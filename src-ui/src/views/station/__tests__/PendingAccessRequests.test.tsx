// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
    expect(
      screen.getByText(
        /^If you approve, it can chat, start work, and open a terminal\. It can’t skip approvals\./,
      ),
    ).toBeTruthy();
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

  it('says what Approve would allow and what else was asked for, never “Custom access”', () => {
    state.requests = [
      request({ requestedScope: 'orchestration:read coding:exec' }),
    ];
    render(<PendingAccessRequests />);
    expect(
      screen.getByText(
        /^If you approve, it can see chats, files and activity\. It can’t change anything\. It also asks to run commands directly, which stays off unless you allow it\./,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Custom access/)).toBeNull();
  });

  it('says a device could add or remove others only when the Station says so', () => {
    state.requests = [request({ managesDevices: true })];
    const { unmount } = render(<PendingAccessRequests />);
    expect(screen.getByText(/and add or remove devices\./)).toBeTruthy();
    unmount();
    state.requests = [
      request({
        managesDevices: true,
        requestedScope: 'orchestration:read',
      }),
    ];
    render(<PendingAccessRequests />);
    expect(screen.getByText(/It can’t change anything\./)).toBeTruthy();
    expect(screen.queryByText(/add or remove devices/)).toBeNull();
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
    expect(screen.queryByText('Change')).toBeNull();
  });

  it('offers only Not mine where the viewer may refuse a request but not grant what it asks for', () => {
    state.requests = [
      request({
        requestedScope: 'orchestration:read coding:exec',
        viewerCanApprove: false,
        viewerCanDeny: true,
      }),
    ];
    render(<PendingAccessRequests />);
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Not mine' }));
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
