/** @vitest-environment jsdom */
import type { AnswerShareSummary } from '@kontourai/station-contracts/answer-share';
import { setClientCredentialResolver } from '@kontourai/station-sdk/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The operator's shared-answer management list (archive#1423).
 *
 * Fixture completeness is deliberate here: every member of `AnswerShareState`
 * — `'active'`, `'revoked'`, `'expired'` — is rendered by a test below, so
 * the state copy table cannot gain a member whose sentence nobody ever
 * looked at (the #1184 discipline).
 */

const revokeMutate = vi.fn();
const sdkHooks = vi.hoisted(() => ({ list: vi.fn(), revoke: vi.fn() }));
const sharesQuery = {
  data: undefined as unknown,
  isLoading: false,
  isFetching: false,
  isError: false,
  error: null as unknown,
  refetch: vi.fn(),
};

vi.mock('@kontourai/station-sdk', () => ({
  useAnswerSharesQuery: sdkHooks.list,
  useRevokeAnswerShareMutation: sdkHooks.revoke,
}));

const { AnswerSharesSection } = await import(
  '../views/settings/AnswerSharesSection'
);

function share(
  overrides: Partial<AnswerShareSummary> = {},
): AnswerShareSummary {
  return {
    id: 'share-1',
    sessionId: 'thread-1',
    turnId: 'turn-1',
    createdAt: '2026-08-01T00:00:00.000Z',
    expiresAt: '2026-08-08T00:00:00.000Z',
    state: 'active',
    ...overrides,
  };
}

beforeEach(() => {
  sdkHooks.list.mockReset().mockImplementation(() => sharesQuery);
  sdkHooks.revoke.mockReset().mockImplementation(() => ({
    mutate: revokeMutate,
    isError: false,
    error: null,
  }));
  revokeMutate.mockClear();
  sharesQuery.data = undefined;
  sharesQuery.isLoading = false;
  sharesQuery.isFetching = false;
  sharesQuery.refetch.mockClear();
  sharesQuery.isError = false;
  sharesQuery.error = null;
});

afterEach(() => {
  setClientCredentialResolver();
  vi.unstubAllGlobals();
});

async function renderRealShares() {
  const sdk = await vi.importActual<typeof import('@kontourai/station-sdk')>(
    '@kontourai/station-sdk',
  );
  sdkHooks.list.mockImplementation(sdk.useAnswerSharesQuery);
  sdkHooks.revoke.mockImplementation(sdk.useRevokeAnswerShareMutation);
  const origin = 'http://station.test';
  sdk._setApiBase(origin);
  let current = true;
  setClientCredentialResolver(() => ({
    origin,
    credential: 'fixture-operator',
    transportBindingIsCurrent: () => current,
    mutationAllowed: () => current,
  }));
  let records = [share(), share({ id: 'share-2', turnId: 'turn-2' })];
  const pending = new Map<string, (response: Response) => void>();
  const requests: string[] = [];
  const response = (data: unknown) => Response.json({ success: true, data });
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const method =
        init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (
        url.origin === origin &&
        url.pathname === '/api/shares' &&
        method === 'GET'
      ) {
        return response(records);
      }
      const id = url.pathname.slice('/api/shares/'.length);
      if (
        url.origin === origin &&
        method === 'DELETE' &&
        records.some((record) => record.id === id)
      ) {
        requests.push(id);
        return new Promise<Response>((resolve) => pending.set(id, resolve));
      }
      throw new Error(
        `Unexpected share fixture request: ${method} ${url.href}`,
      );
    },
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <AnswerSharesSection />
    </QueryClientProvider>,
  );
  const finish = (id: string, status = 200) => {
    const resolve = pending.get(id);
    if (!resolve) throw new Error(`No pending revoke for ${id}`);
    pending.delete(id);
    if (status === 200) {
      records = records.map((record) =>
        record.id === id ? { ...record, state: 'revoked' } : record,
      );
      resolve(response(records.find((record) => record.id === id)));
    } else {
      resolve(
        Response.json(
          { success: false, error: 'Revoke unavailable' },
          { status },
        ),
      );
    }
  };
  return {
    pending,
    requests,
    finish,
    retire: () => {
      current = false;
    },
    dispose: () => {
      view.unmount();
      for (const resolve of pending.values())
        resolve(
          Response.json(
            { success: false, error: 'Fixture disposed' },
            { status: 503 },
          ),
        );
      pending.clear();
      client.clear();
      sdk._setApiBase('');
    },
  };
}

async function confirmRevoke(id: string) {
  fireEvent.click(
    await screen.findByRole('button', {
      name: `Revoke Link ${id}`,
    }),
  );
  fireEvent.click(
    screen.getByRole('button', { name: `Revoke Link ${id} now` }),
  );
}

describe('AnswerSharesSection', () => {
  it('keeps concurrent SDK revokes pending independently and retries only the failed share', async () => {
    const fixture = await renderRealShares();
    try {
      await confirmRevoke('share-1');
      await waitFor(() => expect(fixture.pending.has('share-1')).toBe(true));
      await confirmRevoke('share-2');
      await waitFor(() => expect(fixture.pending.has('share-2')).toBe(true));
      expect(
        screen
          .getByRole('button', { name: 'Revoke Link share-1' })
          .hasAttribute('disabled'),
      ).toBe(true);
      expect(
        screen
          .getByRole('button', { name: 'Revoke Link share-2' })
          .hasAttribute('disabled'),
      ).toBe(true);
      fixture.finish('share-1', 503);
      await waitFor(() =>
        expect(
          screen
            .getByRole('button', { name: 'Revoke Link share-1' })
            .hasAttribute('disabled'),
        ).toBe(false),
      );
      expect(
        screen
          .getByRole('button', { name: 'Revoke Link share-2' })
          .hasAttribute('disabled'),
      ).toBe(true);
      await confirmRevoke('share-1');
      await waitFor(() =>
        expect(fixture.requests).toEqual(['share-1', 'share-2', 'share-1']),
      );
      fixture.finish('share-2');
      fixture.finish('share-1');
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: /Revoke Link/ }),
        ).toBeNull(),
      );
      expect(screen.queryByText('This share could not be revoked')).toBeNull();
    } finally {
      fixture.dispose();
    }
  });

  it('rejects a delayed SDK revoke response after transport authority retires without affecting another share', async () => {
    const fixture = await renderRealShares();
    try {
      await confirmRevoke('share-1');
      await waitFor(() => expect(fixture.pending.has('share-1')).toBe(true));
      fixture.retire();
      fixture.finish('share-1');
      expect(await screen.findByText(/Try again in a moment/)).toBeTruthy();
      expect(
        screen
          .getByRole('button', { name: 'Revoke Link share-2' })
          .hasAttribute('disabled'),
      ).toBe(false);
      expect(screen.getAllByText('Live')).toHaveLength(2);
      expect(fixture.requests).toEqual(['share-1']);
    } finally {
      fixture.dispose();
    }
  });

  it('identifies live links and explains the reader scope once', () => {
    sharesQuery.data = [share({ state: 'active' })];
    const { container } = render(<AnswerSharesSection />);
    expect(screen.getByRole('status').textContent).toBe('Live');
    expect(container.textContent).toContain(
      'Anyone with a live link can read the answer.',
    );
  });

  it('keeps the revoked record without a revoke action', () => {
    sharesQuery.data = [
      share({ state: 'revoked', revokedAt: '2026-08-02T00:00:00.000Z' }),
    ];
    const { container } = render(<AnswerSharesSection />);
    expect(screen.getByRole('status').textContent).toBe('Revoked');
    // A revoked share keeps its row rather than vanishing, so the operator
    // can see what they turned off and when.
    expect(container.textContent).toContain('Original expiry');
    expect(container.textContent).not.toContain('Anyone with a live link');
    expect(screen.queryByRole('button', { name: /Revoke/ })).toBeNull();
  });

  it('describes an expired share as expired', () => {
    sharesQuery.data = [share({ state: 'expired' })];
    render(<AnswerSharesSection />);
    expect(screen.getByRole('status').textContent).toBe('Expired');
    expect(screen.queryByRole('button', { name: /Revoke/ })).toBeNull();
  });

  it('revokes only the chosen link when two share a turn and timestamp', () => {
    sharesQuery.data = [
      share({ id: 'one-abcd1234' }),
      share({ id: 'two-9876abcd' }),
    ];
    render(<AnswerSharesSection />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Revoke Link abcd1234' }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Revoke Link 9876abcd' }),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Revoke Link 9876abcd now',
        description: 'Revoking this link won’t erase existing copies.',
      }),
    );
    expect(revokeMutate.mock.calls).toEqual([['two-9876abcd']]);
    expect(
      screen.getByRole('button', { name: 'Revoke Link abcd1234 now' })
        .textContent,
    ).toBe('Revoke link');
  });

  it('takes two deliberate clicks to revoke', () => {
    sharesQuery.data = [share()];
    render(<AnswerSharesSection />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Revoke Link share-1' }),
    );
    expect(revokeMutate).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole('button', { name: 'Revoke Link share-1 now' }),
    );
    expect(revokeMutate).toHaveBeenCalledWith('share-1');
  });

  it('abandons a revoke on cancel', () => {
    sharesQuery.data = [share()];
    render(<AnswerSharesSection />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Revoke Link share-1' }),
    );
    expect(document.activeElement).toBe(
      screen.getByRole('button', {
        name: 'Cancel revoking Link share-1',
        description: 'Revoking this link won’t erase existing copies.',
      }),
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel revoking Link share-1' }),
    );
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: /Revoke Link/ }),
    );
    expect(revokeMutate).not.toHaveBeenCalled();
    expect(screen.queryByText(/erase existing copies/)).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Revoke Link share-1' }),
    ).toBeTruthy();
  });

  it('names an unparseable timestamp instead of printing an epoch date', () => {
    sharesQuery.data = [share({ createdAt: 'nonsense' })];
    const { container } = render(<AnswerSharesSection />);
    expect(container.textContent).toContain('date not recorded');
    expect(container.textContent).not.toContain('1970');
  });

  it('says nothing has been shared rather than rendering an empty list', () => {
    sharesQuery.data = [];
    const { container } = render(<AnswerSharesSection />);
    expect(container.textContent).toContain('Nothing shared yet');
    // "Share answer" lives in the Provenance dialog that TurnActionsMenu's
    // "Answer details" item opens, not beneath the answer (#4406: the copy
    // named a "Turn provenance" item that does not exist).
    expect(container.textContent).toContain('choose Answer details');
    expect(container.textContent).not.toContain('Turn provenance');
  });

  it('offers one retry for a failed read and restores the link on recovery', () => {
    sharesQuery.data = [share()];
    sharesQuery.isError = true;
    sharesQuery.error = new Error('boom');
    const { rerender } = render(<AnswerSharesSection />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Nothing shared yet')).toBeNull();
    expect(screen.queryByRole('button', { name: /Revoke/ })).toBeNull();
    const retry = () => screen.getByRole('button', { name: 'Retry' });
    fireEvent.click(retry());
    sharesQuery.isFetching = true;
    rerender(<AnswerSharesSection />);
    expect(retry().hasAttribute('disabled')).toBe(true);
    fireEvent.click(retry());
    expect(sharesQuery.refetch).toHaveBeenCalledTimes(1);
    sharesQuery.isError = false;
    sharesQuery.isFetching = false;
    rerender(<AnswerSharesSection />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Revoke Link share-1' }),
    ).toBeTruthy();
  });
});
