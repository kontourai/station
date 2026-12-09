import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  decodeDevicePairingPayload,
  encodeDevicePairingPayload,
} from '../core/devicePairing';
import {
  encodeBrowserPairingLink,
  encodePairingDeepLink,
  PAIRING_LINK_REMEDY,
  parsePairingDeepLink,
  readPairingCode,
} from '../core/pairingDeepLink';

const payload = encodeDevicePairingPayload({
  protocolVersion: 1,
  environmentId: 'backend-identity-is-independent',
  offerId: 'offer-test',
  challenge: 'challenge-test',
  manualCode: 'ABCDE12345',
  endpoint: 'https://station.example.test',
  scope: 'orchestration:read',
  expiresAt: Date.now() + 60_000,
});

describe('channel-aware pairing deep links', () => {
  test.each(['stable', 'nightly'] as const)(
    'round-trips the %s client route without constraining backend identity',
    (clientChannel) => {
      const link = encodePairingDeepLink({ payload, clientChannel });
      expect(link).toMatch(
        new RegExp(
          `^station-${clientChannel}://pair\\?linkVersion=1&clientChannel=${clientChannel}&payload=`,
        ),
      );
      expect(parsePairingDeepLink(link, { clientChannel })).toEqual({
        status: 'ok',
        payload,
      });
    },
  );

  test.each([
    'station://pair?payload=anything',
    `station-beta://pair?linkVersion=1&clientChannel=beta&payload=${encodeURIComponent(payload)}`,
    `station-stable://pair?linkVersion=2&clientChannel=stable&payload=${encodeURIComponent(payload)}`,
    `station-stable://pair?linkVersion=1&clientChannel=beta&payload=${encodeURIComponent(payload)}`,
    `station-stable://pair?linkVersion=1&clientChannel=stable&payload=${encodeURIComponent(payload)}&payload=again`,
    `station-stable://pair/?linkVersion=1&clientChannel=stable&payload=${encodeURIComponent(payload)}`,
    `station-stable://user@pair?linkVersion=1&clientChannel=stable&payload=${encodeURIComponent(payload)}`,
    `station-stable://pair?linkVersion=1&clientChannel=stable&payload=${encodeURIComponent(payload)}#fragment`,
    'station-stable://pair?linkVersion=1&clientChannel=stable&payload=malformed',
  ])('rejects obsolete, foreign, malformed, or ambiguous input', (url) => {
    const parsed = parsePairingDeepLink(url, { clientChannel: 'stable' });
    expect(parsed.status).toBe('error');
    if (parsed.status === 'error')
      expect(parsed.message).toContain(PAIRING_LINK_REMEDY);
  });

  function deepLinkWithOffer(extra: Record<string, unknown>): string {
    const encoded = btoa(
      JSON.stringify({
        protocolVersion: 1,
        environmentId: 'backend-identity-is-independent',
        offerId: 'offer-test',
        challenge: 'challenge-test',
        endpoint: 'https://station.example.test',
        scope: 'orchestration:read',
        expiresAt: Date.now() + 60_000,
        ...extra,
      }),
    )
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    return `station-stable://pair?linkVersion=1&clientChannel=stable&payload=${encodeURIComponent(`station-pairing:v1:${encoded}`)}`;
  }

  test('admits a hand-encoded offer carrying only canonical fields', () => {
    expect(
      parsePairingDeepLink(deepLinkWithOffer({}), { clientChannel: 'stable' })
        .status,
    ).toBe('ok');
  });

  // The rejection comes from canonical-field enforcement, not from scanning
  // for credentials: benign additive data is refused the same way, so no
  // extra field reaches URL admission whatever it carries.
  test.each([
    { metadata: { note: 'plain' } },
    { metadata: { credential: 'must-not-enter-url-admission' } },
    { metadata: { authorization: { bearer: 'must-not-enter-url-admission' } } },
  ])(
    'rejects any non-canonical offer field at the deep-link boundary',
    (extra) => {
      expect(
        parsePairingDeepLink(deepLinkWithOffer(extra), {
          clientChannel: 'stable',
        }).status,
      ).toBe('error');
    },
  );
});

describe('readPairingCode: one reader for every code a Station shows', () => {
  const expired = encodeDevicePairingPayload({
    protocolVersion: 1,
    environmentId: 'backend-identity-is-independent',
    offerId: 'offer-test',
    challenge: 'challenge-test',
    endpoint: 'https://station.example.test',
    scope: 'orchestration:read',
    expiresAt: Date.now() - 1_000,
  });
  const EXPIRED = {
    status: 'unusable',
    message: 'This pairing code expired. Make a new one on the Station.',
  };
  const UNUSABLE = {
    status: 'unusable',
    message: 'This pairing code can’t be used. Make a new one on the Station.',
  };
  const NEWER_APP = {
    status: 'unusable',
    message:
      'This pairing code needs a newer Station app. Update Station, then try again.',
  };

  test('reads the raw payload, with surrounding whitespace', () => {
    expect(readPairingCode(`  ${payload}\n`)).toEqual({
      status: 'ok',
      payload,
    });
  });

  // Inside the app the link's channel does not matter: it only picks which
  // installed app the phone's camera opens, and this app is already open.
  test.each([
    encodePairingDeepLink({ payload, clientChannel: 'stable' }),
    encodePairingDeepLink({ payload, clientChannel: 'nightly' }),
    encodePairingDeepLink({
      payload,
      clientChannel: 'dev',
      devScheme: 'station-dev-connect-flows',
    }),
    `station-beta://pair?linkVersion=1&clientChannel=beta&payload=${encodeURIComponent(payload)}`,
  ])('reads the payload from an app link of any channel: %s', (link) => {
    expect(readPairingCode(link)).toEqual({ status: 'ok', payload });
  });

  describe('a browser pairing link', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });
    const endpointOf = (reading: ReturnType<typeof readPairingCode>) =>
      reading.status === 'ok'
        ? decodeDevicePairingPayload(reading.payload)?.endpoint
        : reading;

    // The host's browser address defaults to its own page, often a localhost
    // or LAN address that means another machine to whoever reads the link.
    test.each([
      'http://localhost:3000',
      'http://192.168.1.20:5173',
      'https://web.station.test/somewhere',
    ])(
      'read away from %s, pairs with the offer’s own endpoint',
      (browserUrl) => {
        vi.stubGlobal('location', { origin: 'https://elsewhere.test' });
        expect(
          endpointOf(
            readPairingCode(encodeBrowserPairingLink({ payload, browserUrl })),
          ),
        ).toBe('https://station.example.test');
      },
    );

    test('read with no page at all (the app), pairs with the offer’s own endpoint', () => {
      expect(
        endpointOf(
          readPairingCode(
            encodeBrowserPairingLink({
              payload,
              browserUrl: 'http://localhost:3000',
            }),
          ),
        ),
      ).toBe('https://station.example.test');
    });

    test.each(['https://web.station.test', 'http://localhost:3000'])(
      'read on its own browser address %s, pairs through that address',
      (origin) => {
        vi.stubGlobal('location', { origin });
        expect(
          endpointOf(
            readPairingCode(
              encodeBrowserPairingLink({ payload, browserUrl: origin }),
            ),
          ),
        ).toBe(origin);
      },
    );

    test('read on its own plain-HTTP LAN address, is a code that cannot be used there, never ok', () => {
      vi.stubGlobal('location', { origin: 'http://192.168.1.20:5173' });
      expect(
        readPairingCode(
          encodeBrowserPairingLink({
            payload,
            browserUrl: 'http://192.168.1.20:5173',
          }),
        ),
      ).toEqual({
        status: 'unusable',
        message:
          'This pairing link’s address can’t be used here. Scan the code shown on the Station.',
      });
    });
  });

  test.each([
    ['a raw payload', expired],
    [
      'an app link',
      encodePairingDeepLink({ payload: expired, clientChannel: 'nightly' }),
    ],
    [
      'a browser link',
      encodeBrowserPairingLink({
        payload: expired,
        browserUrl: 'https://web.station.test',
      }),
    ],
  ])('says an expired code expired, from %s', (_label, value) => {
    expect(readPairingCode(value)).toEqual(EXPIRED);
  });

  test.each([
    ['a damaged payload', 'station-pairing:v1:not-base64-json'],
    [
      'an app link with extra fields',
      `station-stable://pair?linkVersion=1&clientChannel=stable&payload=${encodeURIComponent(payload)}&payload=again`,
    ],
    [
      'an app link with a fragment',
      `station-stable://pair?linkVersion=1&clientChannel=stable&payload=${encodeURIComponent(payload)}#x`,
    ],
    [
      'an app link with no payload',
      'station-nightly://pair?linkVersion=1&clientChannel=nightly&payload=',
    ],
    [
      'a browser link with a damaged payload',
      'https://web.station.test/#station-pairing=junk',
    ],
  ])('names %s as a Station code that cannot be used', (_label, value) => {
    expect(readPairingCode(value)).toEqual(UNUSABLE);
  });

  test.each([
    [
      'a newer link version',
      `station-stable://pair?linkVersion=2&clientChannel=stable&payload=${encodeURIComponent(payload)}`,
    ],
    ['a newer payload version', 'station-pairing:v2:anything'],
  ])('names %s as needing a newer app', (_label, value) => {
    expect(readPairingCode(value)).toEqual(NEWER_APP);
  });

  test.each([
    'https://example.com/menu',
    'https://web.station.test/#other=1',
    'PAIRME2345',
    'station-stable://settings',
    '',
  ])('does not claim %j is a Station code', (value) => {
    expect(readPairingCode(value)).toEqual({ status: 'unrecognized' });
  });
});
