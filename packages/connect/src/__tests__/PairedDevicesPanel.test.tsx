// @vitest-environment jsdom
import type { PairedDevice } from '@kontourai/station-contracts';
import { PAIRING_LABELS } from '@kontourai/station-contracts/pairing-copy';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { PairedDevicesPanel } from '../react/connection-manager-modal/PairedDevicesPanel';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Ages are expressed against the real clock rather than a frozen one: the
 * panel stamps its own `now` on every refresh, and the labels under test are
 * far enough from a unit boundary that a few milliseconds of drift cannot
 * change them.
 */
function device(overrides: Partial<PairedDevice> = {}): PairedDevice {
  return {
    id: 'device-1',
    name: 'Pixel 9',
    scope: 'station:interactive',
    kind: 'device',
    createdAt: Date.now() - DAY,
    activityTracking: 'tracked-since-issued',
    lastSeenFrom: null,
    usageCount: 0,
    lastActiveDay: null,
    revokedAt: null,
    revocation: { state: 'not-revoked' },
    ...overrides,
  };
}

interface RecordedCall {
  url: string;
  method: string;
  auth: string | null;
}

/** Serves the device list and records what the panel asked the host to do. */
function stubHost(options: {
  devices: PairedDevice[];
  revokeStatus?: number;
  scopeStatus?: number;
  revokeBody?: unknown;
  ownerStatus?: number;
}) {
  const calls: RecordedCall[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    async (input: URL | RequestInfo, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({
        url: String(input),
        method,
        auth: new Headers(init?.headers).get('Authorization'),
      });
      if (method === 'POST' && String(input).endsWith('/scope')) {
        return new Response(null, { status: options.scopeStatus ?? 204 });
      }
      if (method === 'POST' && String(input).endsWith('/owner'))
        return Response.json({}, { status: options.ownerStatus ?? 200 });
      if (method === 'DELETE') {
        return options.revokeBody === undefined
          ? new Response(null, { status: options.revokeStatus ?? 204 })
          : new Response(JSON.stringify(options.revokeBody), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
      }
      return new Response(JSON.stringify({ devices: options.devices }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    },
  );
  return { calls };
}

function renderPanel(
  overrides: Partial<Parameters<typeof PairedDevicesPanel>[0]> = {},
) {
  return render(
    <PairedDevicesPanel
      apiBase="https://station.example.ts.net"
      getCredential={() => 'secret-credential'}
      onPairDevice={() => {}}
      onBack={() => {}}
      {...overrides}
    />,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('PairedDevicesPanel', () => {
  test('a Station without Tailscale has no sign-in to check', async () => {
    // The inventory omits stationLogin when learning it would settle nothing.
    renderPanel({
      request: vi.fn(async () =>
        Response.json({ devices: [], loginAnswers: [] }),
      ),
    });
    await screen.findByText('No devices are paired with this Station yet.');
    expect(
      screen.queryByRole('region', { name: 'Tailscale sign-ins' }),
    ).toBeNull();
  });

  test('shows the result at Check again when Tailscale still has no answer', async () => {
    const request = vi.fn(async () =>
      Response.json({
        devices: [],
        stationLogin: null,
        loginAnswers: [
          {
            login: 'sam@example.test',
            decision: 'open',
            preparedDeviceIds: [],
          },
        ],
      }),
    );
    renderPanel({ request });
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
    expect(
      await screen.findByRole('button', {
        name: 'Check again',
        description:
          'Tailscale hasn’t answered yet. Check that it’s running and signed in on Station’s computer, then try again in a few seconds.',
      }),
    ).toBeTruthy();
    expect(request).toHaveBeenCalledWith(
      new URL(
        'https://station.example.ts.net/api/pairing/devices?checkOwnLogin=1',
      ),
      expect.anything(),
    );
  });

  test('an answered sign-in says what still uses it, and only an unused one can be removed', async () => {
    const answers = (['keep', 'mine'] as const).flatMap((decision) => [
      {
        login: `used-${decision}@example.test`,
        decision,
        preparedDeviceIds: [],
        usedBy: { chats: 2, automations: 0, tokens: 1 },
      },
      {
        login: `free-${decision}@example.test`,
        decision,
        preparedDeviceIds: [],
        usedBy: {},
      },
    ]);
    let refused = false;
    const sent: unknown[] = [];
    renderPanel({
      request: async (input, init) => {
        if (init?.method === 'POST') {
          sent.push([
            new URL(String(input)).pathname,
            JSON.parse(String(init.body)),
          ]);
          return Response.json(
            { removed: true },
            { status: refused ? 500 : 200 },
          );
        }
        return Response.json({
          devices: [],
          loginAnswers: [
            ...answers,
            {
              login: 'asked@example.test',
              decision: 'open',
              preparedDeviceIds: [],
            },
          ],
        });
      },
    });
    const section = within(
      await screen.findByRole('region', { name: 'Tailscale sign-ins' }),
    );
    expect(
      section.getAllByText('Still used by 2 chats and an access token.'),
    ).toHaveLength(2);
    expect(
      section.getAllByRole('button', { name: /^Remove the name/ }),
    ).toHaveLength(2);
    const name = { name: 'Remove the name free-keep@example.test' };
    fireEvent.click(section.getByRole('button', name));
    expect(
      section.getByText(
        'The name goes. Station still knows that somebody else was here.',
      ),
    ).toBeTruthy();
    expect(sent).toEqual([]);
    fireEvent.click(section.getByRole('button', name));
    await waitFor(() =>
      expect(sent).toEqual([
        ['/api/pairing/logins/remove', { login: 'free-keep@example.test' }],
      ]),
    );
    fireEvent.click(
      section.getByRole('button', {
        name: 'Remove the name free-mine@example.test',
      }),
    );
    expect(section.getByText('The name goes.')).toBeTruthy();
    refused = true;
    const mine = { name: 'Remove the name free-mine@example.test' };
    fireEvent.click(section.getByRole('button', mine));
    expect(
      await section.findByRole('button', {
        ...mine,
        description:
          'Your answer wasn’t saved. Try again, or answer on the computer Station runs on.',
      }),
    ).toBeTruthy();
  });

  test('removing a device under a sign-in needs confirmation and Cancel leaves it connected', async () => {
    const phone = device({});
    const removed: string[] = [];
    renderPanel({
      request: async (input, init) => {
        if (init?.method === 'DELETE') {
          removed.push(String(input));
          return Response.json({});
        }
        return Response.json({
          devices: [phone],
          loginAnswers: [
            {
              login: 'sam@example.test',
              decision: 'keep',
              preparedDeviceIds: [phone.id],
            },
          ],
        });
      },
    });
    const section = within(
      await screen.findByRole('region', { name: 'Tailscale sign-ins' }),
    );
    const remove = () =>
      fireEvent.click(
        section.getByRole('button', { name: PAIRING_LABELS.removeDevice }),
      );
    remove();
    expect(removed).toEqual([]);
    expect(section.getByText('Remove Pixel 9?')).toBeTruthy();
    expect(
      section.getByText(
        'Pixel 9 loses access to this Station immediately. It can connect again later.',
      ),
    ).toBeTruthy();
    fireEvent.click(section.getByRole('button', { name: 'Cancel' }));
    expect(removed).toEqual([]);
    remove();
    remove();
    await waitFor(() =>
      expect(removed).toEqual([
        'https://station.example.ts.net/api/pairing/devices/device-1',
      ]),
    );
  });

  test('the paired device panel keeps a sign-in after its device is gone and reports a refusal there', async () => {
    const login = 'sam@example.test';
    const request = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === 'POST'
          ? new Response(null, { status: 403 })
          : Response.json({
              devices: [],
              loginAnswers: [
                {
                  login,
                  decision: 'keep',
                  ownLogin: true,
                  preparedDeviceIds: [],
                },
              ],
            }),
    );
    renderPanel({ request });
    const section = await screen.findByRole('region', {
      name: 'Tailscale sign-ins',
    });
    fireEvent.click(screen.getByRole('button', { name: 'It’s me' }));
    expect(
      await within(section).findByRole('button', {
        name: 'It’s me',
        description:
          'Your answer wasn’t saved. Try again, or answer on the computer Station runs on.',
      }),
    ).toBeTruthy();
    expect(request).toHaveBeenCalledWith(
      new URL('https://station.example.ts.net/api/pairing/logins/owner'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ login, decision: 'mine' }),
      }),
    );
  });

  test('a device the managed policy suspends says so instead of "Has access", and can still be revoked (#4519)', async () => {
    stubHost({
      devices: [
        device({
          suspended: { by: 'managed-policy', organization: 'Acme' },
        }),
        device({ id: 'device-2', name: 'Desk Mac' }),
      ],
    });
    renderPanel();
    expect(await screen.findByText('Suspended by Acme’s policy')).toBeTruthy();
    // Only the unsuspended device claims access.
    expect(screen.getAllByText('Has access')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /Remove/ })).toHaveLength(2);
  });

  test.each(['operator_session_required', 'insufficient_scope'])(
    'offers operator sign-in after a 403 %s inventory refusal',
    async (code) => {
      renderPanel({
        request: vi.fn(async () =>
          Response.json(
            {
              error: { code },
              signInUrl: 'https://station.example.ts.net:8443/operator/sign-in',
            },
            { status: 403 },
          ),
        ),
      });
      expect(
        await screen.findByText('Sign in as operator to view paired devices.'),
      ).toBeTruthy();
      expect(
        screen
          .getByRole('link', { name: 'Sign in as operator' })
          .getAttribute('href'),
      ).toBe('https://station.example.ts.net:8443/operator/sign-in');
      expect(screen.queryByText(/Reconnect it/)).toBeNull();
    },
  );

  test('a 401 operator-session refusal asks to reconnect the device', async () => {
    renderPanel({
      request: vi.fn(async () =>
        Response.json(
          {
            error: { code: 'operator_session_required' },
            signInUrl: 'https://station.example.ts.net:8443/operator/sign-in',
          },
          { status: 401 },
        ),
      ),
    });
    expect(
      await screen.findByText(/Reconnect it, then try again/),
    ).toBeTruthy();
    expect(
      screen.queryByRole('link', { name: 'Sign in as operator' }),
    ).toBeNull();
  });

  test('initial load is user activity and automatic refreshes carry the background marker', async () => {
    vi.useFakeTimers();
    const request = vi.fn(
      async (_url: URL | RequestInfo, _init?: RequestInit) =>
        new Response(JSON.stringify({ devices: [] }), { status: 200 }),
    );
    await act(async () => {
      renderPanel({ request });
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(
      new Headers(request.mock.calls[0]?.[1]?.headers).has(
        'X-Station-Background-Refresh',
      ),
    ).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(request).toHaveBeenCalledTimes(2);
    expect(
      new Headers(request.mock.calls[1]?.[1]?.headers).get(
        'X-Station-Background-Refresh',
      ),
    ).toBe('1');
  });

  test('shows when each device was paired and last used', async () => {
    stubHost({
      devices: [
        device({ name: 'Pixel 9', lastUsedAt: Date.now() - 8 * MINUTE }),
      ],
    });
    renderPanel();

    expect(await screen.findByText('Pixel 9')).toBeTruthy();
    expect(screen.getByText(/Connected 1 day ago/)).toBeTruthy();
    expect(screen.getByText('Last used 8 minutes ago')).toBeTruthy();
  });

  test('marks a device with recent request activity as active', async () => {
    stubHost({
      devices: [device({ name: 'MacBook', lastUsedAt: Date.now() - 20_000 })],
    });
    renderPanel();

    expect(await screen.findByText('MacBook')).toBeTruthy();
    expect(screen.getByText('Active recently')).toBeTruthy();
    expect(screen.getByText('Recent request activity')).toBeTruthy();
  });

  test('keeps connected, recent, access, and revoked states distinct', async () => {
    stubHost({
      devices: [
        device({
          id: 'connected',
          name: 'Connected',
          connectedClients: {
            deviceId: 'connected',
            sessionCount: 2,
            connectedAt: Date.now() - MINUTE,
            lastSeenAt: Date.now(),
            transports: ['events-sse'],
          },
          lastUsedAt: Date.now(),
        }),
        device({
          id: 'recent',
          name: 'Recent',
          lastUsedAt: Date.now() - MINUTE,
        }),
        device({ id: 'access', name: 'Access' }),
        device({
          id: 'revoked',
          name: 'Removed',
          revokedAt: Date.now() - MINUTE,
        }),
      ],
    });
    renderPanel();
    expect(await screen.findByText('Connected')).toBeTruthy();
    expect(screen.getAllByText(/^Connected now/)).toEqual([
      screen.getByText('Connected now · 2 sessions'),
    ]);
    expect(screen.getByText('Active recently')).toBeTruthy();
    expect(screen.getAllByText('Has access')).toHaveLength(2);
    expect(screen.getByText('Removed 1 minute ago')).toBeTruthy();
  });

  test.each([true, false])(
    'a device the owner hasn’t answered for never says that it has access (may answer: %s)',
    async (viewerCanAnswerOwner) => {
      stubHost({
        devices: [
          device({ id: 'known', name: 'Work laptop' }),
          device({
            id: 'waits',
            name: 'Phone from the van',
            ownerConfirmation: 'unconfirmed',
            viewerCanAnswerOwner,
          }),
        ],
      });
      renderPanel();
      const list = within(
        await screen.findByRole('region', { name: 'Devices with access' }),
      );
      expect(list.getAllByText('Has access')).toHaveLength(1);
      expect(screen.getAllByText('Phone from the van')).toHaveLength(1);
      if (viewerCanAnswerOwner) {
        // Its question is all there is of it, with both answers.
        const question = within(
          screen.getByRole('region', { name: 'Whose is Phone from the van?' }),
        );
        for (const name of ['This is my device', 'Not mine'])
          expect(question.getByRole('button', { name })).toBeTruthy();
        expect(list.queryByText('Phone from the van')).toBeNull();
        return;
      }
      expect(list.getByText('Waiting for the owner’s answer')).toBeTruthy();
      expect(
        list.getByRole('button', { name: 'Remove Phone from the van' }),
      ).toBeTruthy();
    },
  );

  test('separates revoked devices from devices that still have access', async () => {
    stubHost({
      devices: [
        device({ id: 'live', name: 'Still allowed' }),
        device({
          id: 'dead',
          name: 'Turned off',
          revokedAt: Date.now() - HOUR,
        }),
      ],
    });
    renderPanel();

    await screen.findByText('Still allowed');
    const withAccess = screen.getByRole('region', {
      name: 'Devices with access',
    });
    const revoked = screen.getByRole('region', { name: 'Removed devices' });

    expect(withAccess.textContent).toContain('Still allowed');
    expect(withAccess.textContent).not.toContain('Turned off');
    expect(revoked.textContent).toContain('Turned off');
    expect(revoked.textContent).toContain('Removed 1 hour ago');
  });

  test('offers record removal, not revocation, for an already-revoked device', async () => {
    const { calls } = stubHost({
      devices: [device({ name: 'Turned off', revokedAt: Date.now() - HOUR })],
    });
    renderPanel();

    await screen.findByText('Turned off');
    expect(
      screen.queryByRole('button', { name: 'Remove Turned off' }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Remove the record for Turned off',
      }),
    );
    await waitFor(() => {
      expect(calls).toContainEqual({
        method: 'DELETE',
        url: 'https://station.example.ts.net/api/pairing/devices/device-1/record',
        auth: 'Bearer secret-credential',
      });
    });
  });

  describe('deleting the record of a device nobody answered for', () => {
    const waiting = {
      name: 'Old laptop',
      revokedAt: Date.now() - HOUR,
      ownerConfirmation: 'unconfirmed' as const,
      viewerCanAnswerOwner: true,
    };
    const changes = (calls: RecordedCall[]) =>
      calls
        .filter(({ method }) => method !== 'GET')
        .map(({ method, url }) => `${method} ${url.split('/device-1')[1]}`);
    const ask = async () => {
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Remove the record for Old laptop',
        }),
      );
      return screen.getByRole('group', { name: 'Was this your device?' });
    };

    test('asks whose it was, and “Cancel” changes nothing', async () => {
      const { calls } = stubHost({ devices: [device(waiting)] });
      renderPanel();
      const question = await ask();
      expect(changes(calls)).toEqual([]);
      fireEvent.click(within(question).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByText('Was this your device?')).toBeNull();
      expect(changes(calls)).toEqual([]);
    });

    test.each([
      ['It was mine', ['POST /owner', 'DELETE /record']],
      ['Somebody else’s', ['DELETE /record']],
    ])('“%s” sends %j', async (answer, sent) => {
      const { calls } = stubHost({ devices: [device(waiting)] });
      renderPanel();
      fireEvent.click(
        within(await ask()).getByRole('button', { name: answer }),
      );
      await waitFor(() => expect(changes(calls)).toEqual(sent));
    });

    test('an answer that isn’t saved deletes nothing and says so', async () => {
      const { calls } = stubHost({
        devices: [device(waiting)],
        ownerStatus: 500,
      });
      renderPanel();
      fireEvent.click(
        within(await ask()).getByRole('button', { name: 'It was mine' }),
      );
      expect((await screen.findByRole('alert')).textContent).toContain(
        'could not remove the record for “Old laptop”',
      );
      expect(changes(calls)).toEqual(['POST /owner']);
    });

    test.each([
      ['may not answer', { viewerCanAnswerOwner: false }],
      ['is answered', { ownerConfirmation: undefined }],
      [
        'came with a sign-in',
        {
          requester: {
            provider: 'tailscale-serve' as const,
            login: 'sam@example.test',
          },
        },
      ],
    ])('no question when the viewer or the device %s', async (_why, change) => {
      const { calls } = stubHost({
        devices: [device({ ...waiting, ...change })],
      });
      renderPanel();
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Remove the record for Old laptop',
        }),
      );
      await waitFor(() => expect(changes(calls)).toEqual(['DELETE /record']));
      expect(screen.queryByText('Was this your device?')).toBeNull();
    });
  });

  test('RD-2: asks the operator once whose an older device is, and records the answer', async () => {
    const { calls } = stubHost({
      devices: [
        device({
          id: 'tablet',
          name: 'Shared tablet',
          ownerConfirmation: 'unconfirmed',
          viewerCanAnswerOwner: true,
        }),
        device({
          id: 'own-phone',
          name: 'Own phone',
          ownerConfirmation: 'self-binding-review',
          viewerCanAnswerOwner: true,
          principalBinding: {
            provider: 'tailscale-serve',
            subject: 'owner@example.test',
            approvedAt: 1,
            approvalId: 'approval',
            approvedBy: 'human:local:operator',
          },
        }),
        device({ id: 'plain', name: 'Laptop' }),
        device({
          id: 'restricted',
          name: 'Other phone',
          ownerConfirmation: 'unconfirmed',
          viewerCanAnswerOwner: false,
        }),
      ],
    });
    renderPanel();
    const tablet = await screen.findByRole('region', {
      name: 'Whose is Shared tablet?',
    });
    expect(tablet.textContent).toMatch(/can open none of your Projects/);
    expect(
      screen.queryByRole('region', { name: 'Whose is Other phone?' }),
    ).toBeNull();
    expect(
      screen.queryByRole('region', { name: 'Whose is Laptop?' }),
    ).toBeNull();
    const phone = screen.getByRole('region', { name: 'Whose is Own phone?' });
    expect(
      screen.getByRole('button', { name: 'Keep as owner@example.test' }),
    ).toBeTruthy();
    expect(phone.textContent).toMatch(/owner@example\.test/);

    fireEvent.click(screen.getByRole('button', { name: 'This is my device' }));
    expect(tablet.textContent).toContain('Connected with a code, no sign-in.');
    expect(tablet.textContent).toContain(
      'Only if “Shared tablet” is your own device. It will act as you, the Station owner, with the access it has now.',
    );
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
    fireEvent.click(within(tablet).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(
      within(tablet).getByRole('button', { name: 'This is my device' }),
    );
    fireEvent.click(
      within(tablet).getByRole('button', { name: 'Yes, this device is mine' }),
    );
    await waitFor(() =>
      expect(
        calls.find(
          (call) => call.method === 'POST' && call.url.endsWith('/owner'),
        )?.url,
      ).toBe('https://station.example.ts.net/api/pairing/devices/tablet/owner'),
    );
    const sent = vi
      .mocked(globalThis.fetch)
      .mock.calls.find(([input]) => String(input).endsWith('/tablet/owner'));
    expect(JSON.parse(String(sent?.[1]?.body))).toEqual({ decision: 'mine' });
  });

  test('RD-2: a login this host did not prove is kept by default; making it mine takes an explicit confirmation', async () => {
    const binding = {
      provider: 'tailscale-serve' as const,
      subject: 'bob@example.test',
      approvedAt: 1,
      approvalId: 'approval',
      approvedBy: 'human:local:operator',
    };
    const { calls } = stubHost({
      devices: [
        device({
          id: 'bob-phone',
          name: 'Bob phone',
          ownerConfirmation: 'self-binding-review',
          viewerCanAnswerOwner: true,
          principalBinding: binding,
        }),
        device({
          id: 'own-phone',
          name: 'Own phone',
          ownerConfirmation: 'self-binding-review',
          viewerCanAnswerOwner: true,
          ownerHostLogin: true,
          principalBinding: { ...binding, subject: 'owner@example.test' },
        }),
      ],
    });
    renderPanel();
    const bob = await screen.findByRole('region', {
      name: 'Whose is Bob phone?',
    });
    const actions = (region: HTMLElement) =>
      [...region.querySelectorAll('button')].map((button) => ({
        label: button.textContent,
        primary: button.className.includes('--primary'),
      }));
    expect(bob.textContent).toContain(
      'If this sign-in isn’t yours, choose “Keep as”. Its chats then leave your list.',
    );
    // Keeping it as that person is the primary answer.
    expect(actions(bob)).toEqual([
      { label: 'Keep as bob@example.test', primary: true },
      { label: 'This is mine', primary: false },
    ]);
    const posted = () =>
      calls.filter(
        (call) => call.method === 'POST' && call.url.endsWith('/owner'),
      );
    fireEvent.click(
      bob.querySelector('button:nth-of-type(2)') as HTMLButtonElement,
    );
    // Nothing is sent until the operator confirms it explicitly.
    expect(posted()).toHaveLength(0);
    expect(bob.textContent).toContain(
      'Only if bob@example.test is your own. Everything under it will act as you, the Station owner, and can run commands on Station’s computer.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(posted()).toHaveLength(0);
    fireEvent.click(
      bob.querySelector('button:nth-of-type(2)') as HTMLButtonElement,
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Yes, bob@example.test is mine' }),
    );
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]?.url).toContain('/bob-phone/owner');
    // The host's own proven login keeps "This is mine" first, unconfirmed.
    const own = screen.getByRole('region', { name: 'Whose is Own phone?' });
    expect(own.textContent).toContain('its chats leave your list');
    expect(actions(own)).toEqual([
      { label: 'This is mine', primary: true },
      { label: 'Keep as owner@example.test', primary: false },
    ]);
  });

  test('RD-2: an operator session answers whose a device is through a passkey review', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    const request = vi.fn(
      async (input: URL | RequestInfo, init?: RequestInit) =>
        init?.method === 'POST' && String(input).endsWith('/owner')
          ? new Response(
              JSON.stringify({
                status: 'step_up_required',
                transaction: {
                  id: 'owner-transaction',
                  reviewUrl:
                    'https://station.example.ts.net:8443/consent/owner-transaction',
                  expiresAt: Date.now() + HOUR,
                },
              }),
              { status: 202 },
            )
          : new Response(
              JSON.stringify({
                devices: [
                  device({
                    id: 'tablet',
                    name: 'Shared tablet',
                    ownerConfirmation: 'unconfirmed',
                    viewerCanAnswerOwner: true,
                  }),
                ],
                operatorSession: { expiresAt: Date.now() + HOUR },
              }),
            ),
    );
    await act(async () => {
      renderPanel({ request, getCredential: () => undefined });
    });
    await act(async () => {
      fireEvent.click(
        await screen.findByRole('button', { name: 'This is my device' }),
      );
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Yes, this device is mine' }),
    );
    expect(
      (
        await screen.findByRole('link', { name: 'Review access change' })
      ).getAttribute('href'),
    ).toContain(':8443/consent/owner-transaction');
  });

  test('Not mine asks before removing the code device', async () => {
    const { calls } = stubHost({
      devices: [
        device({
          id: 'tablet',
          name: 'Shared tablet',
          ownerConfirmation: 'unconfirmed',
          viewerCanAnswerOwner: true,
        }),
      ],
    });
    renderPanel();
    const card = within(
      await screen.findByRole('region', { name: 'Whose is Shared tablet?' }),
    );
    fireEvent.click(card.getByRole('button', { name: 'Not mine' }));
    expect(card.getByText('Is Shared tablet not yours?')).toBeTruthy();
    expect(
      card.getByText(
        'It loses access right away. You can take this back later in Manage Station › Devices with access, under Removed.',
      ),
    ).toBeTruthy();
    expect(calls.some((call) => call.method !== 'GET')).toBe(false);
    fireEvent.click(card.getByRole('button', { name: 'Not mine' }));
    await waitFor(() =>
      expect(calls.find((call) => call.method === 'DELETE')?.url).toBe(
        'https://station.example.ts.net/api/pairing/devices/tablet',
      ),
    );
  });

  test('requires a confirmation before revoking, and sends the credential', async () => {
    const { calls } = stubHost({
      devices: [device({ id: 'abc', name: 'Pixel 9' })],
    });
    renderPanel();

    const remove = await screen.findByRole('button', {
      name: 'Remove Pixel 9',
    });
    // The word Station › Devices with access shows too.
    expect(remove.textContent).toBe(PAIRING_LABELS.removeDevice);
    fireEvent.click(remove);
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      const revoke = calls.find((call) => call.method === 'DELETE');
      expect(revoke?.url).toBe(
        'https://station.example.ts.net/api/pairing/devices/abc',
      );
      expect(revoke?.auth).toBe('Bearer secret-credential');
    });
  });

  test('#1796 G3: a revoke shows what it reset and what stays at full access, as text', async () => {
    stubHost({
      devices: [device({ id: 'abc', name: 'Pixel 9' })],
      revokeBody: {
        id: 'abc',
        fullAccessRevocation: {
          cause: 'device-revoked',
          reset: [
            {
              conversationId: 'conversation:reset-1',
              title: '[Fix the build](https://evil.example)',
              sessionId: 'session-reset-1',
              was: 'never',
            },
          ],
          reconfined: [{ conversationId: 'conversation:reset-1' }],
          stillUnconfined: [
            { conversationId: 'conversation:running', until: 'engine-restart' },
          ],
          stillFullAccess: [
            {
              conversationId: '[x](https://evil.example)',
              reason: 'station-default',
            },
          ],
          unattributedHostStarts: {
            sessions: [
              {
                conversationId: 'older-host',
                startedAt: '2026-09-01T00:00:00.000Z',
              },
            ],
            total: 2,
          },
        },
      },
    });
    renderPanel();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove Pixel 9' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    const notice = await screen.findByTestId('full-access-revocation');
    expect(notice.textContent).toContain(
      '“Pixel 9” was revoked, and so was the full access it had given.',
    );
    expect(notice.textContent).toContain(
      '[Fix the build](https://evil.example) conversation:reset-1 (was its full-access decision)',
    );
    // The title opens the session in Chat; it is text, never markup.
    const open = screen.getByRole('link', {
      name: '[Fix the build](https://evil.example)',
    });
    expect(open.getAttribute('href')).toBe(
      '/?surface=chat&session=session-reset-1',
    );
    expect(notice.textContent).toContain(
      'Untitled conversation [x](https://evil.example), because of the Station’s default approval mode',
    );
    expect(notice.textContent).toContain(
      'Untitled conversation older-host, started 2026-09-01T00:00:00.000Z',
    );
    expect(notice.textContent).toContain('…and 1 more (2 in all).');
    expect(notice.textContent).toContain(
      'Re-confined from its next turn (runs inside the workspace again):Untitled conversation conversation:reset-1',
    );
    expect(notice.textContent).toContain(
      'Untitled conversation conversation:running, because its engine is running with no decision to re-apply',
    );
    // The only link is the one Station built; no id or title becomes one.
    expect(notice.querySelectorAll('a')).toHaveLength(1);
  });

  test('#2898: a session still running unconfined can be stopped now from the revoke notice', async () => {
    const calls: Array<RecordedCall & { body?: string }> = [];
    let stopStatus = 500;
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async (input: URL | RequestInfo, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        calls.push({
          url: String(input),
          method,
          auth: new Headers(init?.headers).get('Authorization'),
          ...(typeof init?.body === 'string' ? { body: init.body } : {}),
        });
        if (method === 'DELETE')
          return new Response(
            JSON.stringify({
              id: 'abc',
              fullAccessRevocation: {
                cause: 'device-revoked',
                reset: [],
                stillFullAccess: [],
                reconfined: [],
                stillUnconfined: [
                  {
                    conversationId: 'conversation:running',
                    title: 'Deploy',
                    sessionId: 'session-running',
                    until: 'next-turn',
                  },
                  // An older Station's answer: nothing to stop it by here.
                  {
                    conversationId: 'conversation:older',
                    until: 'engine-restart',
                  },
                ],
                unattributedHostStarts: { sessions: [], total: 0 },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        if (method === 'POST')
          return new Response(JSON.stringify({ success: true }), {
            status: stopStatus,
            headers: { 'Content-Type': 'application/json' },
          });
        return new Response(
          JSON.stringify({ devices: [device({ id: 'abc', name: 'Pixel 9' })] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    );
    renderPanel();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove Pixel 9' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    const notice = await screen.findByTestId('full-access-revocation');
    expect(notice.textContent).toContain(
      'Deploy conversation:running, because its engine is running: a turn already running finishes unconfined, and its next turn runs confined',
    );
    // Only the entry that names a running session offers a stop.
    expect(screen.getAllByRole('button', { name: /^Stop / })).toHaveLength(1);

    // A refused stop says so, and can be tried again.
    fireEvent.click(screen.getByRole('button', { name: 'Stop Deploy now' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Station could not stop it.',
    );
    stopStatus = 200;
    fireEvent.click(screen.getByRole('button', { name: 'Stop Deploy now' }));
    await waitFor(() =>
      expect(notice.textContent).toContain(
        'Deploy conversation:running, stopped: its next start runs confined.',
      ),
    );

    const stops = calls.filter((call) => call.method === 'POST');
    expect(stops).toHaveLength(2);
    expect(stops[1]).toMatchObject({
      url: 'https://station.example.ts.net/api/orchestration/commands',
      auth: 'Bearer secret-credential',
    });
    expect(JSON.parse(stops[1]!.body!)).toEqual({
      type: 'stopSession',
      threadId: 'session-running',
    });
    expect(
      screen.queryByRole('button', { name: 'Stop Deploy now' }),
    ).toBeNull();
  });

  test('#1796 G3: a revoke notice strips bidi and zero-width characters from titles', async () => {
    // RLO reverses what follows; LRI/PDI isolate; ZWSP/ZWJ are invisible.
    // Left in, a title could read as another conversation's.
    const hostile = '\u202Edliub eht xiF\u202C \u2066ops\u2069\u200B\u200D';
    stubHost({
      devices: [device({ id: 'abc', name: 'Pixel 9' })],
      revokeBody: {
        id: 'abc',
        fullAccessRevocation: {
          cause: 'device-revoked',
          reset: [
            {
              conversationId: 'conversation:reset-1',
              title: hostile,
              sessionId: 'session-reset-1',
              was: 'never',
            },
            {
              conversationId: 'conversation:reset-2',
              title: '\u200B\u2067\u2069',
              was: 'never',
            },
          ],
          stillFullAccess: [],
          unattributedHostStarts: { sessions: [], total: 0 },
        },
      },
    });
    renderPanel();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove Pixel 9' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    const notice = await screen.findByTestId('full-access-revocation');
    const open = screen.getByRole('link', { name: 'dliub eht xiF ops' });
    expect(open.textContent).toBe('dliub eht xiF ops');
    // Nothing visible left: it reads as untitled.
    expect(notice.textContent).toContain(
      'Untitled conversation conversation:reset-2',
    );
    expect(notice.textContent).not.toMatch(
      /[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/u,
    );
  });

  test('#1796 G3: revoking a device that had put nothing at full access adds no notice', async () => {
    const { calls } = stubHost({
      devices: [device({ id: 'abc', name: 'Pixel 9' })],
      revokeBody: {
        id: 'abc',
        fullAccessRevocation: {
          cause: 'device-revoked',
          reset: [],
          stillFullAccess: [],
          unattributedHostStarts: { sessions: [], total: 0 },
        },
      },
    });
    renderPanel();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove Pixel 9' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(calls.some((call) => call.method === 'DELETE')).toBe(true),
    );
    await waitFor(() =>
      expect(calls.filter((call) => call.method === 'GET').length).toBe(2),
    );
    expect(screen.queryByTestId('full-access-revocation')).toBeNull();
  });

  test('abandons the revoke when the confirmation is cancelled', async () => {
    const { calls } = stubHost({ devices: [device({ name: 'Pixel 9' })] });
    renderPanel();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove Pixel 9' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    expect(screen.getByRole('button', { name: 'Remove Pixel 9' })).toBeTruthy();
  });

  test('reports a rejected revoke instead of implying access was cut', async () => {
    stubHost({ devices: [device({ name: 'Pixel 9' })], revokeStatus: 401 });
    renderPanel();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove Pixel 9' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Sign in as operator');
  });

  test.each([
    'approved',
    'denied',
    'target_changed',
    'session_ended',
    'expired',
  ] as const)(
    'a cookie session polls a %s review without a paste field',
    async (outcome) => {
      vi.useFakeTimers();
      vi.spyOn(window, 'open').mockReturnValue(null);
      const writes: string[] = [];
      let applied = false;
      let statusReads = 0;
      const request = vi.fn(
        async (input: URL | RequestInfo, init?: RequestInit) => {
          const url = String(input);
          expect(new Headers(init?.headers).has('Authorization')).toBe(false);
          if (init?.method === 'DELETE') {
            writes.push(url);
            return new Response(
              JSON.stringify({
                status: 'step_up_required',
                transaction: {
                  id: 'transaction-1',
                  reviewUrl:
                    'https://station.example.ts.net:8443/consent/transaction-1',
                  expiresAt: Date.now() + 1_000,
                },
              }),
              { status: 202 },
            );
          }
          if (url.endsWith('/device-access-transactions/transaction-1')) {
            expect(
              new Headers(init?.headers).get('X-Station-Background-Refresh'),
            ).toBe('1');
            if (++statusReads === 1)
              return new Response(JSON.stringify({ status: 'pending' }));
            if (outcome === 'session_ended')
              return Response.json(
                {
                  error: { code: 'operator_session_required' },
                  signInUrl:
                    'https://station.example.ts.net:8443/operator/sign-in',
                },
                { status: 403 },
              );
            applied = outcome === 'approved';
            return new Response(
              JSON.stringify({
                status: outcome,
                effect: device({ revokedAt: Date.now() }),
              }),
            );
          }
          if (applied)
            expect(
              new Headers(init?.headers).get('X-Station-Background-Refresh'),
            ).toBe('1');
          return new Response(
            JSON.stringify({
              devices: [device({ revokedAt: applied ? Date.now() : null })],
              operatorSession: { expiresAt: Date.now() + HOUR },
            }),
          );
        },
      );
      await act(async () => {
        renderPanel({ request, getCredential: () => undefined });
      });
      expect(
        screen.queryByLabelText('Operator credential for device changes'),
      ).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Remove Pixel 9' }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
      });
      expect(
        screen
          .getByRole('link', { name: 'Review access change' })
          .getAttribute('href'),
      ).toContain(':8443/consent/transaction-1');
      expect(applied).toBe(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(
        screen.getByRole('link', { name: 'Review access change' }),
      ).toBeTruthy();
      expect(applied).toBe(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(writes).toHaveLength(1);
      expect(applied).toBe(outcome === 'approved');
      if (outcome !== 'approved')
        expect(screen.getByRole('alert').textContent).toContain(
          outcome === 'denied'
            ? 'Cancelled. Nothing was applied.'
            : outcome === 'target_changed'
              ? 'This changed since you asked. Nothing was applied; open a new request.'
              : outcome === 'session_ended'
                ? 'Your operator session ended. Sign in again, then check device access.'
                : 'The review expired. Nothing was applied.',
        );
      if (outcome === 'target_changed')
        expect(screen.getByRole('alert').textContent).not.toContain('expired');
      expect(
        screen.queryByRole('link', { name: 'Review access change' }),
      ).toBeNull();
    },
  );

  test('does not render or use a manual credential when the native host owns it', async () => {
    const { calls } = stubHost({
      devices: [device({ id: 'abc', name: 'Pixel 9' })],
    });
    renderPanel({
      allowManualCredentials: false,
      hostAppName: 'Station Desktop',
    });

    expect(
      await screen.findByText(/Station Desktop can list devices/),
    ).toBeTruthy();
    expect(
      screen.queryByLabelText('Operator credential for device changes'),
    ).toBeNull();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove Pixel 9' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(calls).toContainEqual({
        method: 'DELETE',
        url: 'https://station.example.ts.net/api/pairing/devices/abc',
        auth: null,
      });
    });
  });

  test('points a native host at the CLI when the host credential is refused for a scope change', async () => {
    stubHost({
      devices: [
        device({
          id: 'abc',
          name: 'Pixel 9',
          scope: 'orchestration:read orchestration:operate',
        }),
      ],
      scopeStatus: 401,
    });
    renderPanel({
      allowManualCredentials: false,
      hostAppName: 'Station Desktop',
    });

    fireEvent.click(
      await screen.findByRole('button', { name: 'Change access for Pixel 9' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Station Desktop can’t change a device’s access. Run `station environment access scope <device> --add|--remove|--set` on the host, then reopen this list.',
    );
    expect(alert.textContent).not.toContain('managed by');
  });

  test('points a native host at the CLI when the host credential is refused for a revoke', async () => {
    stubHost({
      devices: [device({ id: 'abc', name: 'Pixel 9' })],
      revokeStatus: 401,
    });
    renderPanel({
      allowManualCredentials: false,
      hostAppName: 'Station Desktop',
    });

    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove Pixel 9' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Station Desktop can’t remove a device. Run `station environment access revoke <device>` on the host, then reopen this list.',
    );
    expect(alert.textContent).not.toContain('managed by');
  });

  test('points a native host at the CLI when the host credential is refused for a record removal', async () => {
    stubHost({
      devices: [device({ name: 'Turned off', revokedAt: Date.now() - HOUR })],
      revokeStatus: 401,
    });
    renderPanel({
      allowManualCredentials: false,
      hostAppName: 'Station Desktop',
    });

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Remove the record for Turned off',
      }),
    );

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(
      'Station Desktop can’t remove a device record. Run `station environment access remove <device>` on the host, then reopen this list.',
    );
    expect(alert.textContent).not.toContain('managed by');
  });

  test('explains that an unauthorized device needs review and reconnection', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 401 }),
    );
    renderPanel();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      "This device's access to this Station needs review. Reconnect it, then try again.",
    );
  });

  test('says so plainly when no device has ever been paired', async () => {
    stubHost({ devices: [] });
    renderPanel();

    expect(
      await screen.findByText(/No devices are paired with this Station yet/),
    ).toBeTruthy();
  });

  test('routes to the pairing flow rather than issuing a credential itself', async () => {
    const onPairDevice = vi.fn();
    stubHost({ devices: [] });
    renderPanel({ onPairDevice });

    fireEvent.click(
      await screen.findByRole('button', { name: 'Connect a device' }),
    );
    expect(onPairDevice).toHaveBeenCalledTimes(1);
  });

  test('station#1123 slice 1: a delegation grant is visibly distinct and revocable from the same list', async () => {
    const { calls } = stubHost({
      devices: [
        device({
          id: 'peer-grant',
          name: 'Peer: box-b',
          kind: 'delegation',
          scope: 'orchestration:read orchestration:operate',
        }),
        device({ id: 'ordinary', name: 'Pixel 9', kind: 'device' }),
      ],
    });
    renderPanel();

    await screen.findByText('Peer: box-b');
    // The delegation badge appears once, next to the delegation grant only.
    expect(screen.getAllByText('Delegation')).toHaveLength(1);
    const row = screen.getByText('Peer: box-b').closest('.station-connect-row');
    expect(row?.textContent).toContain('Delegation');

    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove Peer: box-b' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      const revoke = calls.find((call) => call.method === 'DELETE');
      expect(revoke?.url).toBe(
        'https://station.example.ts.net/api/pairing/devices/peer-grant',
      );
    });
  });

  test('keeps the account binding visible next to an account-bound grant', async () => {
    stubHost({
      devices: [
        device({
          id: 'guest-browser',
          name: 'Guest browser',
          scope: 'orchestration:read orchestration:operate',
          principalBinding: {
            kind: 'account',
            issuer: 'urn:station:test',
            subject: 'guest-person',
            displayName: 'Guest Person',
            approvedAt: Date.now(),
            approvalId: 'approval-1',
            approvedBy: 'operator',
          },
        }),
        device({ id: 'ordinary', name: 'Pixel 9', kind: 'device' }),
      ],
    });
    renderPanel();

    await screen.findByText('Guest browser');
    const row = screen
      .getByText('Guest browser')
      .closest('.station-connect-row');
    expect(row?.textContent).toContain('Account: Guest Person');
    const ordinary = screen
      .getByText('Pixel 9')
      .closest('.station-connect-row');
    expect(ordinary?.textContent).not.toContain('Account:');
  });
});
