// @vitest-environment jsdom

import { StationHttpError } from '@kontourai/station-sdk/client';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AccountIdentityConflict,
  isAccountIdentityConflict,
} from '../AccountIdentityConflict';
import { AfterRefusal } from '../AccountInTheWay';

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  useConnections: () => ({ apiBase: 'https://station.example.test' }),
}));

const HELPS = { accountSignOutHelps: true };
const BUTTON = { name: 'Sign out on this device' };
const CHECKING = "Checking this browser's Station access…";
const go = vi.fn();
const reload = vi.fn();
let signOuts = 0;

/** Station as this browser reaches it; `lost` sign-outs never answer. */
function station(name: string | undefined, lost = 0) {
  signOuts = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL | Request) => {
      const path = new URL(url instanceof Request ? url.url : url).pathname;
      if (path.endsWith('/sign-out')) {
        signOuts += 1;
        if (signOuts <= lost) throw new TypeError('Failed to fetch');
        return Response.json({ data: {} });
      }
      if (name === undefined)
        return Response.json({ error: { code: 'x' } }, { status: 401 });
      return Response.json({
        data: {
          principal: {
            id: `human:deployment:${'a'.repeat(64)}`,
            kind: 'human',
            display: name,
          },
          issuer: 'https://station.example.test',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          contacts: [],
        },
      });
    }),
  );
}

beforeEach(() => {
  vi.stubGlobal('location', { ...window.location, reload, assign: go });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  go.mockReset();
  reload.mockReset();
});

const press = async () =>
  fireEvent.click(await screen.findByRole('button', BUTTON));

/** Time goes on, and the page shows what came of it. */
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('inside a page that stays open', () => {
  const show = (cause: unknown) => {
    const recovered = vi.fn();
    render(
      <AccountIdentityConflict
        apiBase="https://station.example.test"
        cause={cause}
        onRecovered={recovered}
      />,
    );
    return recovered;
  };
  const ownerOnly = (details?: object) =>
    new StationHttpError(403, "This is for this Station's owner.", {
      code: 'station_owner_only',
      ...(details ? { details } : {}),
    });

  it('says whose account it is and signs it out', async () => {
    station('Casey');
    expect(isAccountIdentityConflict(ownerOnly(HELPS))).toBe(true);
    const recovered = show(ownerOnly(HELPS));
    // The page itself works for this account; only this is the owner's.
    expect(
      await screen.findByText('Only this Station’s owner can do this'),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'You’re signed in as Casey. If this is your own Station, sign out here to use it as its owner.',
      ),
    ).toBeTruthy();
    await press();
    await waitFor(() => expect(recovered).toHaveBeenCalledOnce());
  });

  it('names nobody when Station doesn’t say who it is', async () => {
    station(undefined);
    show(ownerOnly(HELPS));
    expect(
      await screen.findByText(/^An account is signed in here\. If this is/),
    ).toBeTruthy();
  });

  it('offers no sign-out where signing out would not help', () => {
    expect(isAccountIdentityConflict(ownerOnly())).toBe(false);
  });
});

describe('after Station refused this browser', () => {
  const refusal = (status: number, code: string, details?: object) =>
    Response.json(
      { error: { code }, ...(details ? { details } : {}) },
      { status },
    );
  const connect = <p>Connect to your Station</p>;
  const show = (answer: Response, onAskAgain = vi.fn()) => {
    const page = (next: Response) => (
      <AfterRefusal refusal={next} onAskAgain={onAskAgain} connect={connect} />
    );
    const { rerender } = render(page(answer));
    return { onAskAgain, answer: (next: Response) => rerender(page(next)) };
  };

  it('an account in the way is no reason to connect again', async () => {
    station('Casey');
    show(refusal(401, 'account_identity_conflict', HELPS));
    expect(
      await screen.findByRole('heading', { name: 'You’re signed in as Casey' }),
    ).toBeTruthy();
    expect(screen.queryByText('Connect to your Station')).toBeNull();
    await press();
    // The same address again, as whoever this browser belongs to.
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(go).not.toHaveBeenCalled();
  });

  it('a sign-in that no longer works goes the same way, without a name', async () => {
    station('Casey');
    show(refusal(401, 'account_authentication_invalid', HELPS));
    expect(
      await screen.findByText('This sign-in no longer works'),
    ).toBeTruthy();
    expect(screen.queryByText(/Casey/)).toBeNull();
  });

  it('at a browser connected for someone else it says so without their name, and leads to the sign-in', async () => {
    station('Robin');
    show(
      refusal(401, 'account_identity_conflict', {
        connectedForSomeoneElse: true,
      }),
    );
    expect(
      await screen.findByText('This browser is connected for someone else'),
    ).toBeTruthy();
    expect(screen.getByText(/^Use another browser\./)).toBeTruthy();
    await press();
    await waitFor(() => expect(go).toHaveBeenCalledWith('/account'));
    expect(reload).not.toHaveBeenCalled();
  });

  it('signs out once more when the answer never came, and says so only when that fails too', async () => {
    station('Casey', 1);
    const cause = () => refusal(401, 'account_identity_conflict', HELPS);
    show(cause());
    await press();
    await waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(signOuts).toBe(2);

    cleanup();
    reload.mockReset();
    station('Casey', 2);
    const page = show(cause());
    await press();
    const retry = {
      ...BUTTON,
      description:
        'Could not reach Station. Check the connection, then try again.',
    };
    await screen.findByRole('button', retry);
    page.answer(refusal(401, 'account_authentication_invalid', HELPS));
    await screen.findByText('This sign-in no longer works');
    expect(screen.getByRole('button', retry)).toBeTruthy();
    expect(signOuts).toBe(2);
    expect(reload).not.toHaveBeenCalled();
  });

  it.each([
    ['no word on what helps', () => refusal(401, 'account_identity_conflict')],
    ['no access', () => refusal(401, 'authentication_required')],
    ['no JSON', () => new Response('Unauthorized', { status: 401 })],
  ])('with %s it is the connect screen', async (_what, answer) => {
    const { onAskAgain } = show(answer());
    expect(await screen.findByText('Connect to your Station')).toBeTruthy();
    expect(onAskAgain).not.toHaveBeenCalled();
  });

  it('a refusal that breaks off while it is read is asked for again, three times at most', async () => {
    vi.useFakeTimers();
    const brokenOff = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"error":{"co'));
            controller.error(new TypeError('network connection was lost'));
          },
        }),
        { status: 401 },
      );
    const { onAskAgain, answer } = show(brokenOff());
    for (const times of [1, 2, 3]) {
      await pass(1_100);
      expect(onAskAgain).toHaveBeenCalledTimes(times);
      expect(screen.queryByText('Connect to your Station')).toBeNull();
      answer(brokenOff());
    }
    await pass(1_100);
    expect(onAskAgain).toHaveBeenCalledTimes(3);
    expect(screen.getByText('Connect to your Station')).toBeTruthy();
  });

  it('a refusal whose text never ends leaves nobody at an empty page', async () => {
    vi.useFakeTimers();
    // One that is read sets back the count of what was lost before.
    show(refusal(401, 'authentication_required'));
    await pass(100);
    expect(screen.getByText('Connect to your Station')).toBeTruthy();
    cleanup();

    const stalled = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"error":{"co'));
          },
        }),
        { status: 401 },
      );
    const { onAskAgain, answer } = show(stalled());
    await pass(2_900);
    expect(onAskAgain).not.toHaveBeenCalled();
    expect(screen.getByText(CHECKING)).toBeTruthy();
    await pass(1_200);
    expect(onAskAgain).toHaveBeenCalledTimes(1);
    answer(stalled());
    await pass(2_000);
    expect(screen.getByText(CHECKING)).toBeTruthy();
    await pass(1_100);
    expect(screen.queryByText(CHECKING)).toBeNull();
    expect(onAskAgain).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Connect to your Station')).toBeTruthy();
  });
});
