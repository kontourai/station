// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { consumePendingConnectionsModal } from '../../../lib/connectionModalEvents';

const state = vi.hoisted(() => ({
  requests: [] as unknown[],
  confirm: vi.fn(),
  deny: vi.fn(),
  confirmState: {
    isPending: false,
    isError: false,
    error: null as unknown,
    variables: undefined as unknown,
  },
}));

vi.mock('@kontourai/station-sdk', () => ({
  useConfirmDevicePairingRequestMutation: () => ({
    mutate: state.confirm,
    ...state.confirmState,
  }),
  useDenyDevicePairingRequestMutation: () => ({
    mutate: state.deny,
    isPending: false,
    isError: false,
    error: null,
  }),
  DevicePairingRequestActionError: class extends Error {
    constructor(
      readonly status: number,
      readonly code?: string,
    ) {
      super('action failed');
    }
  },
  StationStepUpRequiredError: class extends Error {},
}));
vi.mock('../useStationData', () => ({
  usePendingDeviceRequests: () => state.requests,
}));

import { PendingAccessRequests } from '../PendingAccessRequests';

function request(overrides: Record<string, unknown> = {}) {
  return {
    kind: 'device-pairing',
    deviceName: 'Phone · Safari',
    source: { requestId: 'req-1' },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  consumePendingConnectionsModal();
  state.requests = [request()];
  state.confirmState = {
    isPending: false,
    isError: false,
    error: null,
    variables: undefined,
  };
});

describe('a device asking for access, at the top of the page', () => {
  it('shows nothing when no device is asking', () => {
    state.requests = [];
    const { container } = render(<PendingAccessRequests />);
    expect(container.firstChild).toBeNull();
  });

  it('names the device and sends Approve and Deny to the existing request routes by request id', () => {
    render(<PendingAccessRequests />);
    expect(screen.getByText('Phone · Safari asks for access')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(state.confirm).toHaveBeenCalledWith('req-1');
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(state.deny).toHaveBeenCalledWith('req-1');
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
    expect(state.confirm).toHaveBeenCalledWith('req-2');
  });
});
