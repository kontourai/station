/**
 * @vitest-environment jsdom
 */

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

let activeConnection: {
  id: string;
  credentialState: 'required' | 'saved';
  lastSuccessAt?: number;
} | null;
const refreshAuthStatus = vi.fn();

vi.mock('@kontourai/station-connect', () => ({
  useConnections: () => ({ activeConnection }),
}));

vi.mock('@kontourai/station-sdk', () => ({
  useAuthStatusQuery: () => ({
    data: undefined,
    error: null,
    refetch: refreshAuthStatus,
  }),
  useRenewAuthMutation: () => ({ mutateAsync: vi.fn() }),
}));

import { AuthProvider, useAuth } from '../AuthContext';

function AuthStatusProbe() {
  const { status, checkAgain } = useAuth();
  return (
    <button type="button" onClick={checkAgain}>
      {status}
    </button>
  );
}

describe('AuthProvider', () => {
  beforeEach(() => {
    activeConnection = {
      id: 'remote-station',
      credentialState: 'required',
    };
    refreshAuthStatus.mockReset();
    refreshAuthStatus.mockResolvedValue({
      data: {
        status: 'valid',
        provider: 'fixture',
        expiresAt: null,
        user: { alias: 'casey' },
      },
    });
  });

  test('refreshes auth status immediately when pairing records credential evidence', async () => {
    const { rerender } = render(
      <AuthProvider>
        <AuthStatusProbe />
      </AuthProvider>,
    );

    await waitFor(() => expect(refreshAuthStatus).toHaveBeenCalledTimes(1));
    expect(screen.getByText('valid')).toBeTruthy();
    refreshAuthStatus.mockClear();

    activeConnection = {
      ...activeConnection!,
      credentialState: 'saved',
      lastSuccessAt: Date.now(),
    };
    rerender(
      <AuthProvider>
        <AuthStatusProbe />
      </AuthProvider>,
    );

    await waitFor(() => expect(refreshAuthStatus).toHaveBeenCalledTimes(1));
  });

  test('a silent App is looked at again by itself, and "Try again" says so for one try', async () => {
    vi.useFakeTimers();
    const answer = (status: string, mayAskAgain = true) =>
      refreshAuthStatus.mockResolvedValue({
        data: {
          status,
          provider: 'Acme',
          expiresAt: null,
          user: null,
          ...(mayAskAgain ? { mayAskAgain } : {}),
        },
      });
    const pass = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    try {
      answer('checking');
      render(
        <AuthProvider>
          <AuthStatusProbe />
        </AuthProvider>,
      );
      await pass(0);
      const probe = screen.getByRole('button');
      expect(probe.textContent).toBe('checking');
      answer('no-answer');
      await pass(2_000);
      expect(probe.textContent).toBe('no-answer');

      fireEvent.click(probe);
      await pass(0);
      expect(probe.textContent).toBe('checking');
      await pass(13_000);
      expect(probe.textContent).toBe('no-answer');

      // Somebody who can do nothing about it is not asked to.
      answer('no-answer', false);
      await pass(15_000);
      fireEvent.click(probe);
      await pass(0);
      expect(probe.textContent).toBe('no-answer');

      answer('valid', false);
      await pass(15_000);
      expect(probe.textContent).toBe('valid');
    } finally {
      vi.useRealTimers();
    }
  });

  test('a name that has not come yet is looked for sooner than each minute', async () => {
    vi.useFakeTimers();
    refreshAuthStatus.mockResolvedValue({
      data: { status: 'valid', provider: 'Acme', expiresAt: null, user: null },
    });
    try {
      render(
        <AuthProvider>
          <AuthStatusProbe />
        </AuthProvider>,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      const asked = refreshAuthStatus.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(refreshAuthStatus).toHaveBeenCalledTimes(asked + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  test('skips the minute status check while hidden and checks once when shown', async () => {
    vi.useFakeTimers();
    let hidden = false;
    const hiddenProperty = vi
      .spyOn(document, 'hidden', 'get')
      .mockImplementation(() => hidden);
    try {
      render(
        <AuthProvider>
          <AuthStatusProbe />
        </AuthProvider>,
      );
      await act(async () => {});
      const initial = refreshAuthStatus.mock.calls.length;
      expect(initial).toBeGreaterThan(0);

      hidden = true;
      act(() => document.dispatchEvent(new Event('visibilitychange')));
      await act(async () => {
        vi.advanceTimersByTime(3 * 60_000);
      });
      expect(refreshAuthStatus).toHaveBeenCalledTimes(initial);

      hidden = false;
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      expect(refreshAuthStatus).toHaveBeenCalledTimes(initial + 1);
      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });
      expect(refreshAuthStatus).toHaveBeenCalledTimes(initial + 2);
    } finally {
      hiddenProperty.mockRestore();
      vi.useRealTimers();
    }
  });

  test('propagates the not-configured status from the public auth contract', async () => {
    refreshAuthStatus.mockResolvedValue({
      data: {
        status: 'not-configured',
        provider: 'none',
        expiresAt: null,
        user: null,
      },
    });

    render(
      <AuthProvider>
        <AuthStatusProbe />
      </AuthProvider>,
    );

    expect(await screen.findByText('not-configured')).toBeTruthy();
  });
});
