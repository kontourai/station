// @vitest-environment jsdom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { consumePendingConnectionsModal } from '../../../lib/connectionModalEvents';

const state = vi.hoisted(() => ({
  requests: [] as unknown[],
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
    useConfirmDevicePairingRequestMutation: () => ({
      mutate: state.confirm,
      reset: state.confirmReset,
      ...state.confirmState,
    }),
    useDenyDevicePairingRequestMutation: () => ({
      mutate: state.deny,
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
  useApiBase: () => ({ apiBase: 'https://studio.example.test:3141' }),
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

  it('says what the device asks for before Approve, and sends Approve and Deny to the existing routes by request id', () => {
    render(<PendingAccessRequests />);
    expect(screen.getByText('Phone · Safari asks for access')).toBeTruthy();
    expect(screen.getByText(/Asks for Standard\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(state.confirm).toHaveBeenCalledWith('req-1', {
      onSuccess: expect.any(Function),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(state.deny).toHaveBeenCalledWith('req-1', {
      onSuccess: expect.any(Function),
    });
  });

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
    // Approve is still the same call: nothing about the scope is sent back.
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(state.confirm).toHaveBeenCalledWith('req-1', {
      onSuccess: expect.any(Function),
    });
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
    expect(state.deny).toHaveBeenCalledWith('req-1', {
      onSuccess: expect.any(Function),
    });
    expect(screen.getByText(/can’t grant that access/)).toBeTruthy();
  });

  it('hands a request that must be linked to an account to the full review, and approves nothing itself', () => {
    state.requests = [request({ requiresAccountBinding: true })];
    render(<PendingAccessRequests />);
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(state.confirm).not.toHaveBeenCalled();
    expect(consumePendingConnectionsModal()).toEqual({ mode: 'pair-host' });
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
    expect(screen.getAllByRole('button', { name: 'Approve' })).toHaveLength(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Approve' })[1]!);
    expect(state.confirm).toHaveBeenCalledWith('req-2', {
      onSuccess: expect.any(Function),
    });
  });

  it('puts a refusal on the request it concerns, not on every row', () => {
    state.requests = [
      request(),
      request({
        deviceName: 'Chrome on a laptop',
        source: { requestId: 'req-2' },
      }),
    ];
    state.confirmState = {
      isPending: false,
      isError: true,
      error: new DevicePairingRequestActionError(403),
      variables: 'req-2',
    };
    render(<PendingAccessRequests />);
    const rows = screen.getAllByRole('listitem');
    expect(within(rows[0]!).queryByRole('alert')).toBeNull();
    expect(within(rows[1]!).getByRole('alert').textContent).toContain(
      'can’t approve access requests',
    );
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

  describe('when the Station wants a passkey first (its answer is 202)', () => {
    const review = (reviewUrl: string) =>
      new StationStepUpRequiredError({
        id: 'tx-1',
        reviewUrl,
        expiresAt: Date.now() + 60_000,
      });

    it('offers “Confirm with passkey” for the Station’s own confirmation page, in the shared sheet', () => {
      state.confirmState = {
        isPending: false,
        isError: true,
        error: review('https://studio.example.test/review/tx-1'),
        variables: 'req-1',
      };
      const open = vi.spyOn(window, 'open').mockReturnValue(null);
      render(<PendingAccessRequests />);
      const dialog = screen.getByRole('dialog', { name: 'Confirm it’s you' });
      expect(
        within(dialog).getByText(/Studio Mac opens a page where you confirm/),
      ).toBeTruthy();
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Confirm with passkey' }),
      );
      expect(open).toHaveBeenCalledWith(
        'https://studio.example.test/review/tx-1',
        '_blank',
        'noopener',
      );
      // Not an error, and not a dead end: the row says nothing about it.
      expect(within(screen.getByRole('list')).queryByRole('alert')).toBeNull();
    });

    it('cancelling the sheet clears the pending confirmation and applies nothing', () => {
      state.confirmState = {
        isPending: false,
        isError: true,
        error: review('https://studio.example.test/review/tx-1'),
        variables: 'req-1',
      };
      render(<PendingAccessRequests />);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(state.confirmReset).toHaveBeenCalled();
      expect(state.confirm).not.toHaveBeenCalled();
    });

    it('refuses a confirmation address that is not on the Station’s own host and offers no link', () => {
      state.confirmState = {
        isPending: false,
        isError: true,
        error: review('https://evil.example.net/review/tx-1'),
        variables: 'req-1',
      };
      render(<PendingAccessRequests />);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByRole('alert').textContent).toContain(
        'invalid confirmation address',
      );
    });

    it('closes the sheet once the request is no longer waiting', () => {
      state.confirmState = {
        isPending: false,
        isError: true,
        error: review('https://studio.example.test/review/tx-1'),
        variables: 'req-gone',
      };
      render(<PendingAccessRequests />);
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });
});
