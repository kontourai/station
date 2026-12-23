/**
 * @vitest-environment jsdom
 */

import { publishCurrentDevicePlatform } from '@kontourai/station-connect/current-device';
import {
  decodeDevicePairingPayload,
  encodeDevicePairingPayload,
} from '@kontourai/station-connect/device-pairing';
import { encodeBrowserPairingLink } from '@kontourai/station-connect/pairing-deep-link';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { FULL_DEVICE_ACCESS_SCOPE } from '../../../packages/connect/src/core/deviceActivity';

const native = vi.hoisted(() => ({
  isTauri: false,
  isMobile: false,
  isDesktop: false,
  productName: 'Station',
}));

const preview = vi.hoisted(() => ({ stationRoutes: false }));
vi.mock('../hooks/useDeveloperFeatures', () => ({
  useDeveloperFeatures: () => preview,
}));

vi.mock('../views/connections-hub/BrowserRelayRoutes', () => ({
  BrowserRelayRoutes: ({
    onEnrollmentOpenChange,
  }: {
    onEnrollmentOpenChange: (open: boolean) => void;
  }) => (
    <button type="button" onClick={() => onEnrollmentOpenChange(true)}>
      Advanced: broker setup
    </button>
  ),
}));

vi.mock('../lib/serverHealth', () => ({
  checkServerHealth: vi.fn(),
  checkServerHealthDetailed: vi.fn(),
}));

vi.mock('../platform/PlatformProfileContext', () => ({
  usePlatformProfile: () => ({
    isTauri: native.isTauri,
    isDesktop: native.isDesktop,
    isMobile: native.isMobile,
    productName: native.productName,
  }),
}));

vi.mock('../lib/compatibilityLoader', () => ({
  checkHostCompatibility: vi.fn(async () => ({
    blocking: false,
    verdict: 'compatible',
  })),
}));

const STANDARD_SCOPE =
  'orchestration:read orchestration:operate terminal:operate';

/** What a Station reports about a device it just connected. */
const PAIRED = {
  environmentId: 'environment-1',
  endpoint: 'https://studio.example.test:8443',
  clientInstanceId: '00000000-0000-4000-8000-000000000000',
  browserSession: false,
  device: {
    id: 'device-1',
    name: 'Phone · Safari',
    scope: STANDARD_SCOPE,
    createdAt: 1,
    revokedAt: null,
  },
  // What the Station resolved for the issued credential.
  access: { effectiveScope: STANDARD_SCOPE, ownerStanding: false },
} as {
  environmentId: string;
  endpoint: string;
  clientInstanceId: string;
  browserSession: boolean;
  device: {
    id: string;
    name: string;
    scope: string;
    createdAt: number;
    revokedAt: null;
  };
  access?: {
    effectiveScope: string;
    ownerStanding: boolean;
    stationName?: string;
  };
};

/** The receipt `PAIRED` carries, replaced by a test that needs another. */
const receipt = vi.hoisted(() => ({
  current: undefined as
    | { effectiveScope: string; ownerStanding: boolean; stationName?: string }
    | undefined
    | 'default',
  grant: undefined as string | undefined,
}));

vi.mock('@kontourai/station-connect', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@kontourai/station-connect')>()),
  ConnectionManagerModal: ({
    isOpen,
    initialPanel,
    hostAppName,
    hasLocalStation,
    onPairingSucceeded,
    initialPairingPayload,
  }: {
    isOpen: boolean;
    initialPanel?: string;
    hostAppName?: string;
    hasLocalStation?: boolean;
    onPairingSucceeded?: (paired: {
      deviceName: string;
      scope: string;
      endpoint: string;
    }) => void;
    initialPairingPayload?: string;
  }) =>
    isOpen ? (
      <div
        data-pairing-payload={initialPairingPayload}
        data-host-app-name={hostAppName}
        data-has-local-station={String(hasLocalStation)}
        data-testid="connection-manager"
      >
        Connection manager: {initialPanel ?? 'list'}
        <button
          type="button"
          onClick={() =>
            onPairingSucceeded?.({
              deviceName: 'Approved laptop',
              scope: 'orchestration:read',
              endpoint: 'https://studio.example.test:8443',
            })
          }
        >
          Complete pairing
        </button>
      </div>
    ) : null,
  JoinDevicePairingPanel: ({
    layout,
    initialMode,
    onPaired,
    onAddressChange,
    onAddressRefused,
  }: {
    layout?: string;
    initialMode?: string;
    onPaired: (result: typeof PAIRED) => void;
    onAddressChange?: (typed: string) => void;
    onAddressRefused?: (address: string | null) => void;
  }) => (
    <div
      data-testid="inline-code-form"
      data-layout={layout}
      data-mode={initialMode}
    >
      <button type="button" onClick={() => onPaired(PAIRED)}>
        Connect with the typed code
      </button>
      <button
        type="button"
        onClick={() => onAddressChange?.('https://studio.example.test:8443')}
      >
        Type another Station’s address
      </button>
      <button
        type="button"
        onClick={() => onAddressRefused?.('https://this-page.example.test')}
      >
        Station refuses this page
      </button>
    </div>
  ),
  usePairedDeviceCompletion:
    ({
      onPairingSucceeded,
    }: {
      onPairingSucceeded?: (paired: {
        deviceName: string;
        scope: string;
        endpoint: string;
      }) => void;
    }) =>
    async (result: typeof PAIRED) => {
      onPairingSucceeded?.({
        deviceName: result.device.name,
        scope: receipt.grant ?? result.device.scope,
        endpoint: result.endpoint,
        ...(receipt.current === 'default'
          ? result.access
            ? { access: result.access }
            : {}
          : receipt.current
            ? { access: receipt.current }
            : {}),
      });
      return { id: 'connection-1' };
    },
}));

import GuidedConnect from '../components/GuidedConnect';

describe('GuidedConnect', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    preview.stationRoutes = false;
    native.isTauri = false;
    native.isMobile = false;
    native.isDesktop = false;
    native.productName = 'Station';
    receipt.current = 'default';
    receipt.grant = undefined;
  });

  test.each([
    ['a computer browser', false, false],
    ['a phone', true, false],
    ['the native app', false, true],
  ] as const)(
    'is one screen with one title and lede on %s',
    (_name, isMobile, isTauri) => {
      native.isMobile = isMobile;
      native.isTauri = isTauri;
      render(<GuidedConnect />);
      expect(
        screen.getByRole('heading', {
          level: 1,
          name: 'Connect to your Station',
        }),
      ).toBeTruthy();
      expect(
        screen.getByText(
          'Station runs on your computer. Connect this device to it to chat and follow your work from here.',
        ),
      ).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByTestId('connection-manager')).toBeNull();
    },
  );

  test('the code card is inline: steps, then the code form, with no button or dialog between', () => {
    render(<GuidedConnect />);
    const card = screen.getByRole('region', {
      name: 'Use the code from your computer',
    });
    expect(card.textContent).toContain(
      'On the computer running Station, open the Station menu at the top right and choose Connect a device.',
    );
    expect(card.textContent).toContain(
      'Type the pairing code it shows, and the Station’s address, here.',
    );
    // A phone's camera opens the Station app from the QR code, never this
    // page, so the screen no longer promises that (#6048).
    expect(card.textContent).toContain(
      'It opens the Station app, not this page.',
    );
    expect(card.textContent).not.toContain('already connected');
    const form = within(card).getByTestId('inline-code-form');
    expect(form.getAttribute('data-layout')).toBe('card');
    expect(form.getAttribute('data-mode')).toBe('manual');
    expect(
      screen.queryByRole('button', { name: 'Pair with a code' }),
    ).toBeNull();
    expect(screen.queryByTestId('connection-manager')).toBeNull();
  });

  test('has two quieter rows: asking for access, and getting Station', () => {
    render(<GuidedConnect />);
    const rows = screen.getByRole('list', { name: 'Other ways to start' });
    const ask = within(rows).getByRole('button', {
      name: /No code\? Ask for access/,
    });
    expect(ask.textContent).toContain(
      'Someone at the computer approves this device.',
    );
    const install = within(rows).getByRole('link', {
      name: /Don’t have Station yet\?/,
    });
    expect(install.textContent).toContain(
      'Install it on the computer you code on.',
    );
    expect(install.getAttribute('href')).toBe(
      'https://station.kontourai.io/#start',
    );
    expect(install.getAttribute('target')).toBe('_blank');
    expect(install.getAttribute('rel')).toBe('noopener noreferrer');
    fireEvent.click(ask);
    expect(screen.getByText('Connection manager: request-access')).toBeTruthy();
  });

  test('only offers broker setup in a preview browser and forwards enrollment state', async () => {
    const onRelayOnboardingChange = vi.fn();
    const welcome = () => (
      <GuidedConnect onRelayOnboardingChange={onRelayOnboardingChange} />
    );
    const { rerender } = render(welcome());
    expect(screen.queryByText('Advanced: broker setup')).toBeNull();
    preview.stationRoutes = true;
    rerender(welcome());
    fireEvent.click(await screen.findByText('Advanced: broker setup'));
    expect(onRelayOnboardingChange).toHaveBeenCalledWith(true);
    native.isTauri = true;
    rerender(welcome());
    expect(screen.queryByText('Advanced: broker setup')).toBeNull();
  });

  test('drops what the new screen replaces', () => {
    render(<GuidedConnect />);
    for (const gone of [
      'At this address',
      'On this computer',
      'Request access to this Station',
      'I haven’t set up a Station yet',
      'Other ways to connect',
      'Enter Station address',
      'Use a broker invitation',
      'Set up a broker route',
    ])
      expect(screen.queryByText(gone), gone).toBeNull();
  });

  test('a browser on the Station’s own computer, which cannot scan its own screen, gets one line to open the app', () => {
    // jsdom's page is localhost.
    render(<GuidedConnect />);
    const line = screen.getByText(/On the computer running Station\?/);
    const link = within(line.closest('p') as HTMLElement).getByRole('link', {
      name: 'Open it in the Station app.',
    });
    expect(link.getAttribute('href')).toBe('station-stable://open-browser');
  });

  test('offers only the production app, even from a Nightly web build', () => {
    vi.stubEnv('VITE_NATIVE_APP_UPDATE_CHANNEL', 'nightly');
    render(<GuidedConnect />);
    expect(
      screen
        .getByRole('link', { name: 'Open it in the Station app.' })
        .getAttribute('href'),
    ).toBe('station-stable://open-browser');
    expect(screen.queryByText('Station Nightly')).toBeNull();
  });

  test('the native app has no handoff line: it is the app', () => {
    native.isTauri = true;
    render(<GuidedConnect />);
    expect(screen.queryByText(/On the computer running Station\?/)).toBeNull();
  });

  test.each([
    ['This browser', false, false],
    ['This computer', true, false],
    ['This device', true, true],
  ] as const)(
    'names the removed client and offers recovery: %s',
    (name, isTauri, isMobile) => {
      native.isTauri = isTauri;
      native.isMobile = isMobile;
      native.isDesktop = isTauri && !isMobile;
      publishCurrentDevicePlatform(native);
      try {
        render(<GuidedConnect notice={{ kind: 'removed' }} />);
        expect(screen.getByRole('alert').textContent).toBe(
          `${name} was removed. Use a new sign-in link or code to reconnect.`,
        );
      } finally {
        publishCurrentDevicePlatform({
          isTauri: false,
          isMobile: false,
          isDesktop: false,
        });
      }
    },
  );

  test.each([
    [403, /already used or replaced, or this address isn’t allowed/],
    [429, /Too many sign-ins right now/],
    [500, /Station refused this sign-in link/],
  ])(
    'explains a refused sign-in link (%s) without its status number',
    (status, text) => {
      render(<GuidedConnect notice={{ kind: 'launcher-refused', status }} />);
      const notice = screen.getByRole('alert').textContent ?? '';
      expect(notice).toMatch(text);
      expect(notice).not.toContain(String(status));
    },
  );

  test('at the device limit it names the way out in the terminal, never a fresh link', () => {
    render(
      <GuidedConnect
        notice={{ kind: 'launcher-refused', status: 409, deviceLimit: true }}
      />,
    );
    const notice = screen.getByRole('alert').textContent ?? '';
    expect(notice).toContain('as many devices as it allows');
    expect(notice).toContain('station environment access devices');
    expect(notice).toContain('station environment access revoke');
    expect(notice).not.toContain('fresh');
  });

  test('says why this browser landed here inside the full-screen layer (#2612)', () => {
    const { container } = render(
      <GuidedConnect notice="This sign-in link was already used, or a newer one replaced it." />,
    );

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(
      'This sign-in link was already used, or a newer one replaced it.',
    );
    // Inside the screen's own layer: it covers the viewport, so a notice
    // rendered beside it (where the gate used to put it) is never seen.
    expect(alert.closest('.guided-connect')).toBe(
      container.querySelector('.guided-connect'),
    );
    // Under the lede, above the card.
    const lede = screen.getByText(/Station runs on your computer/);
    expect(
      lede.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test.each([
    ['a web browser', false, false],
    ['the desktop app', true, false],
    ['a phone browser', false, true],
    ['the native phone access gate', true, true],
  ] as const)(
    'keeps the sample off the pairing screen in %s',
    (_name, isTauri, isMobile) => {
      native.isTauri = isTauri;
      native.isMobile = isMobile;
      render(<GuidedConnect />);
      expect(screen.getByText(/Station runs on your computer/)).toBeTruthy();
      expect(screen.queryByText('look around a sample')).toBeNull();
    },
  );

  test.each([
    ['web browser profile', false, false, 'true'],
    ['phone client profile', true, true, 'false'],
    ['desktop app profile', true, false, 'true'],
  ] as const)(
    'passes hasLocalStation=%s to the connection manager for a %s',
    (_label, isTauri, isMobile, expected) => {
      native.isTauri = isTauri;
      native.isMobile = isMobile;
      render(<GuidedConnect />);

      fireEvent.click(screen.getByRole('button', { name: /Ask for access/ }));

      expect(
        screen
          .getByTestId('connection-manager')
          .getAttribute('data-has-local-station'),
      ).toBe(expected);
    },
  );

  test('uses the local native package name for Request Access device naming', () => {
    native.isTauri = true;
    native.productName = 'Station Nightly';
    render(<GuidedConnect />);

    fireEvent.click(screen.getByRole('button', { name: /Ask for access/ }));

    expect(
      screen
        .getByTestId('connection-manager')
        .getAttribute('data-host-app-name'),
    ).toBe('Station Nightly');
  });

  describe('the rows follow what the form knows', () => {
    test('while the Station refuses this page, "Copy this address" leads the list and says Copied', async () => {
      const writeText = vi.fn(async () => undefined);
      vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
      try {
        render(<GuidedConnect />);
        const rows = screen.getByRole('list', { name: 'Other ways to start' });
        expect(within(rows).queryByText('Copy this address')).toBeNull();
        fireEvent.click(
          screen.getByRole('button', { name: 'Station refuses this page' }),
        );
        const first = within(rows).getAllByRole('listitem')[0]!;
        expect(first.textContent).toContain('Copy this address');
        expect(first.textContent).toContain(
          'To paste into the Station’s allowed addresses',
        );
        fireEvent.click(within(first).getByRole('button'));
        expect(writeText).toHaveBeenCalledWith(
          'https://this-page.example.test',
        );
        await within(first).findByText('Copied');
        expect(within(first).getByRole('status').textContent).toBe(
          'Address copied',
        );
      } finally {
        vi.unstubAllGlobals();
      }
    });

    test('an address typed for another Station makes the row point at that Station’s own address', () => {
      render(<GuidedConnect />);
      expect(
        screen.getByRole('button', { name: /No code\? Ask for access/ }),
      ).toBeTruthy();
      fireEvent.click(
        screen.getByRole('button', { name: 'Type another Station’s address' }),
      );
      expect(
        screen.queryByRole('button', { name: /No code\? Ask for access/ }),
      ).toBeNull();
      const link = screen.getByRole('link', {
        name: /Ask from the Station’s own address/,
      });
      expect(link.getAttribute('href')).toBe(
        'https://studio.example.test:8443',
      );
      expect(link.textContent).toContain('Open studio.example.test:8443');
    });
  });

  describe('after a connection (first-run-12)', () => {
    test('a typed code shows what this device is and may do, and waits for Open Station', () => {
      const onSessionEstablished = vi.fn();
      render(<GuidedConnect onSessionEstablished={onSessionEstablished} />);

      fireEvent.click(
        screen.getByRole('button', { name: 'Connect with the typed code' }),
      );

      expect(
        screen.getByRole('heading', { name: 'Connected to the Station' }),
      ).toBeTruthy();
      expect(
        screen.getByText(
          'This device stays signed in until you remove it from the Station.',
        ),
      ).toBeTruthy();
      const facts = (term: string) =>
        screen.getByText(term, { selector: 'dt' }).nextElementSibling
          ?.textContent;
      expect(facts('This device')).toBe('Phone · Safari');
      expect(facts('Access')).toBe('Standard');
      expect(facts('Can')).toBe('Chat, start and follow work, open a terminal');
      expect(facts('Can’t')).toBe(
        'Skip approval prompts, or connect and remove devices',
      );
      expect(facts('Reaches it via')).toBe('studio.example.test:8443');
      expect(
        screen.getByText(
          'Someone on the Station can change this or remove the device in Station › Devices with access.',
        ),
      ).toBeTruthy();
      // Nothing moves on until the person says so.
      expect(onSessionEstablished).not.toHaveBeenCalled();
      expect(screen.queryByTestId('inline-code-form')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Open Station' }));
      expect(onSessionEstablished).toHaveBeenCalledTimes(1);
    });

    describe('claims only what the known scope proves', () => {
      const facts = (term: string) =>
        screen.queryByText(term, { selector: 'dt' })?.nextElementSibling
          ?.textContent ?? null;
      const connect = () => {
        render(<GuidedConnect />);
        fireEvent.click(
          screen.getByRole('button', { name: 'Connect with the typed code' }),
        );
      };

      test('Standard on a personal Station with owner standing may connect and remove devices', () => {
        receipt.current = {
          effectiveScope: STANDARD_SCOPE,
          ownerStanding: true,
        };
        connect();
        expect(facts('Can')).toBe(
          'Chat, start and follow work, open a terminal, and connect and remove devices',
        );
        expect(facts('Can’t')).toBe('Skip approval prompts');
      });

      test('Standard with no owner standing is told it cannot connect or remove devices', () => {
        connect();
        expect(facts('Can’t')).toBe(
          'Skip approval prompts, or connect and remove devices',
        );
      });

      test('Full device access with owner standing has no Can’t row', () => {
        receipt.grant = FULL_DEVICE_ACCESS_SCOPE;
        receipt.current = {
          effectiveScope: FULL_DEVICE_ACCESS_SCOPE,
          ownerStanding: true,
        };
        connect();
        expect(facts('Access')).toBe('Full device access');
        expect(facts('Can')).toBe(
          'Everything Standard can, run one-off commands, skip approval prompts, and connect and remove devices',
        );
        expect(facts('Can’t')).toBeNull();
      });

      test('a Full grant narrowed by the Member ceiling shows what it can use, and what it asked for', () => {
        receipt.grant = FULL_DEVICE_ACCESS_SCOPE;
        receipt.current = {
          effectiveScope: STANDARD_SCOPE,
          ownerStanding: false,
        };
        connect();
        expect(facts('Access')).toContain('Standard');
        expect(facts('Access')).toContain(
          'Limited by its person’s group (asked for Full device access).',
        );
        // The rows follow the effective level, never the grant.
        expect(facts('Can')).toBe(
          'Chat, start and follow work, open a terminal',
        );
        expect(document.body.textContent).not.toMatch(
          /one-off commands|skip approval prompts,? and/i,
        );
        expect(facts('Can’t')).toBe(
          'Skip approval prompts, or connect and remove devices',
        );
      });

      test('with only the grant known, a Full grant promises no more than a Standard device does', () => {
        receipt.grant = FULL_DEVICE_ACCESS_SCOPE;
        receipt.current = undefined;
        connect();
        expect(facts('Access')).toBe('Full device access');
        expect(facts('Can')).toBe(
          'Chat, start and follow work, open a terminal',
        );
        expect(facts('Can’t')).toBeNull();
        expect(facts('May also')).toBe(
          'Run one-off commands and skip approval prompts, if its person’s group allows it',
        );
      });

      test('with only the grant known, Standard and Read-only claim what the grant itself bounds', () => {
        receipt.current = undefined;
        connect();
        expect(facts('Can’t')).toBe('Skip approval prompts');
        cleanup();
        receipt.grant = 'orchestration:read';
        connect();
        expect(facts('Can’t')).toBe('Change anything');
      });

      test('a level the table does not describe shows its name alone', () => {
        receipt.grant = 'orchestration:read terminal:observe';
        receipt.current = undefined;
        connect();
        expect(facts('Access')).toBe('Custom access');
        expect(facts('Can')).toBeNull();
        expect(facts('Can’t')).toBeNull();
      });

      test('the Station’s own name, when it told the device, titles the screen', () => {
        receipt.current = {
          effectiveScope: STANDARD_SCOPE,
          ownerStanding: false,
          stationName: 'Studio',
        };
        connect();
        expect(
          screen.getByRole('heading', { name: 'Connected to Studio' }),
        ).toBeTruthy();
        expect(
          screen.getByText(
            'This device stays signed in until you remove it from Studio.',
          ),
        ).toBeTruthy();
      });
    });

    test('an approved access request, or a scanned link, ends on the same screen', () => {
      const onSessionEstablished = vi.fn();
      render(<GuidedConnect onSessionEstablished={onSessionEstablished} />);
      fireEvent.click(screen.getByRole('button', { name: /Ask for access/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Complete pairing' }));

      expect(
        screen.getByRole('heading', { name: 'Connected to the Station' }),
      ).toBeTruthy();
      expect(
        screen.getByText('This device', { selector: 'dt' }).nextElementSibling
          ?.textContent,
      ).toBe('Approved laptop');
      expect(
        screen.getByText('Access', { selector: 'dt' }).nextElementSibling
          ?.textContent,
      ).toBe('Read-only');
      expect(onSessionEstablished).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Open Station' }));
      expect(onSessionEstablished).toHaveBeenCalledTimes(1);
    });
  });
});

afterEach(() => window.history.replaceState(null, '', '/'));

test('an unpaired browser opens its invitation review before the protected application mounts', async () => {
  const payload = encodeDevicePairingPayload({
    protocolVersion: 1,
    environmentId: 'invited-station',
    offerId: 'browser-offer',
    manualCode: 'ABCDE12345',
    challenge: 'browser-proof',
    endpoint: 'http://127.0.0.1:43141',
    scope: 'orchestration:read',
    expiresAt: Date.now() + 60_000,
  });
  window.history.replaceState(
    null,
    '',
    encodeBrowserPairingLink({ payload, browserUrl: window.location.origin }),
  );
  render(<GuidedConnect />);
  const review = await screen.findByTestId('connection-manager');
  const received = decodeDevicePairingPayload(
    review.getAttribute('data-pairing-payload')!,
  );
  expect(received).toMatchObject({
    environmentId: 'invited-station',
    offerId: 'browser-offer',
    challenge: 'browser-proof',
    endpoint: window.location.origin,
  });
  expect(screen.getByText('Connection manager: pair-device')).toBeTruthy();
  expect(window.location.hash).toBe('');
});
