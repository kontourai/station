import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ConsentChannelService } from '../../consent/consent-channel.js';
import { APP_ORIGIN_INDETERMINATE } from '../lan-discovery.js';
import { RoutePublications } from '../route-publications.js';

const HOST = 'station.example.ts.net';
const APP = `https://${HOST}:8448`;
const CONSENT = `https://${HOST}:8449`;

function setup() {
  const state = {
    enabled: true,
    configured: undefined as string | undefined,
    exitCode: 0,
    serve: {
      TCP: { '8448': { HTTPS: true }, '8449': { HTTPS: true } },
      Web: {
        [`${HOST}:8448`]: {
          Handlers: { '/': { Proxy: 'http://127.0.0.1:5284' } },
        },
        [`${HOST}:8449`]: {
          Handlers: { '/': { Proxy: 'http://127.0.0.1:3285' } },
        },
      },
      AllowFunnel: {} as Record<string, boolean>,
    },
  };
  const cli = vi.fn(async (args: readonly string[]) => ({
    exitCode: state.exitCode,
    stdout: JSON.stringify(
      args[0] === 'status'
        ? { Self: { DNSName: `${HOST}.`, Online: true } }
        : state.serve,
    ),
  }));
  const publications = new RoutePublications({
    appPorts: [3282, 5284],
    consentPort: 3285,
    enabled: () => state.enabled,
    configuredOrigin: () => state.configured,
    legacyOrigin: null,
    cli,
  });
  return { state, cli, publications };
}

afterEach(() => vi.useRealTimers());

describe('live route publications', () => {
  test('preview off preserves legacy behavior without consulting Tailscale', async () => {
    const { state, cli, publications } = setup();
    state.enabled = false;
    expect(await publications.resolve()).toMatchObject({
      status: 'disabled',
      consentOrigin: null,
      appOrigins: [],
    });
    expect(cli).not.toHaveBeenCalled();
  });

  test('names a Nearby app address only for exactly one owned HTTPS app origin', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const { state, publications } = setup();
    expect(await publications.nearbyAppOrigin()).toBe(APP);
    // Serve points the address at another program: not this Station's.
    state.serve.Web[`${HOST}:8448`] = {
      Handlers: { '/': { Proxy: 'http://127.0.0.1:9999' } },
    };
    await vi.advanceTimersByTimeAsync(1001);
    expect(await publications.nearbyAppOrigin()).toBeUndefined();
    // Two owned addresses: none is chosen.
    state.serve.Web[`${HOST}:8448`] = {
      Handlers: { '/': { Proxy: 'http://127.0.0.1:5284' } },
    };
    (state.serve.Web as Record<string, unknown>)[`${HOST}:8450`] = {
      Handlers: { '/': { Proxy: 'http://127.0.0.1:3282' } },
    };
    (state.serve.TCP as Record<string, unknown>)['8450'] = { HTTPS: true };
    await vi.advanceTimersByTimeAsync(1001);
    expect(await publications.nearbyAppOrigin()).toBeUndefined();
    // Funnel makes the address public, so it is no longer owned.
    delete (state.serve.Web as Record<string, unknown>)[`${HOST}:8450`];
    state.serve.AllowFunnel[`${HOST}:8448`] = true;
    await vi.advanceTimersByTimeAsync(1001);
    expect(await publications.nearbyAppOrigin()).toBeUndefined();
    state.serve.AllowFunnel[`${HOST}:8448`] = false;
    await vi.advanceTimersByTimeAsync(1001);
    expect(await publications.nearbyAppOrigin()).toBe(APP);
    state.enabled = false;
    expect(await publications.nearbyAppOrigin()).toBeUndefined();
  });

  test('asks Tailscale once a minute for an app address that stays the same', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const { state, cli, publications } = setup();
    // As Nearby discovery does: a look every five seconds.
    const look = async () => {
      await vi.advanceTimersByTimeAsync(5000);
      return publications.nearbyAppOrigin({ mayRepeat: true });
    };
    const lookups = () => cli.mock.calls.length / 2;
    expect(await look()).toBe(APP);
    expect(await look()).toBe(APP);
    expect(lookups()).toBe(2);
    for (let turn = 1; turn < 12; turn += 1) expect(await look()).toBe(APP);
    expect(lookups()).toBe(2);
    expect(await look()).toBe(APP);
    expect(lookups()).toBe(3);

    // Turning the preview off or on shows at the very next look.
    state.enabled = false;
    expect(await look()).toBeUndefined();
    expect(lookups()).toBe(3);
    state.enabled = true;
    expect(await look()).toBe(APP);
    expect(await look()).toBe(APP);
    expect(lookups()).toBe(5);

    // A caller that needs to know now is never given the old answer.
    state.serve.AllowFunnel[`${HOST}:8448`] = true;
    expect(await look()).toBe(APP);
    expect(await publications.nearbyAppOrigin()).toBeUndefined();
    state.serve.AllowFunnel[`${HOST}:8448`] = false;
    expect(await look()).toBe(APP);
    expect(await look()).toBe(APP);

    // Station's own change counts at once, whatever was read a moment ago.
    state.serve.AllowFunnel[`${HOST}:8448`] = true;
    expect(
      await publications.nearbyAppOrigin({ changed: true }),
    ).toBeUndefined();
    state.serve.AllowFunnel[`${HOST}:8448`] = false;
    expect(await publications.nearbyAppOrigin({ changed: true })).toBe(APP);
    expect(await look()).toBe(APP);

    // No answer is no address that stayed the same: asked again each time.
    await vi.advanceTimersByTimeAsync(60_000);
    state.exitCode = 1;
    const before = cli.mock.calls.length;
    expect(await look()).toBe(APP_ORIGIN_INDETERMINATE);
    expect(await look()).toBe(APP_ORIGIN_INDETERMINATE);
    expect(cli.mock.calls.length).toBe(before + 2);
  });

  test('who may connect is asked anew while the Nearby address is repeated', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const { state, publications } = setup();
    for (let turn = 0; turn < 3; turn += 1) {
      await vi.advanceTimersByTimeAsync(5000);
      expect(await publications.nearbyAppOrigin({ mayRepeat: true })).toBe(APP);
    }
    state.serve.AllowFunnel[`${HOST}:8448`] = true;
    await vi.advanceTimersByTimeAsync(1001);
    expect(await publications.nearbyAppOrigin({ mayRepeat: true })).toBe(APP);
    expect((await publications.resolve()).appOrigins).toEqual([]);
  });

  test('tells a lookup that could not answer apart from an answered "no Nearby address"', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    let mode:
      | 'ok'
      | 'failed'
      | 'offline'
      | 'hung'
      | 'funnel'
      | 'absent'
      | 'no-magicdns' = 'ok';
    const publications = new RoutePublications({
      appPorts: [5284],
      consentPort: 3285,
      enabled: () => true,
      configuredOrigin: () => undefined,
      legacyOrigin: null,
      cli: (args) => {
        if (mode === 'hung') return new Promise(() => {});
        if (mode === 'absent')
          return Promise.resolve({
            stdout: '',
            exitCode: null,
            unavailable: true,
          });
        if (mode === 'failed')
          return Promise.resolve({ stdout: '', exitCode: 1 });
        const status =
          mode === 'offline'
            ? { Self: { DNSName: `${HOST}.`, Online: false } }
            : mode === 'no-magicdns'
              ? { Self: { DNSName: 'station.example.internal.', Online: true } }
              : { Self: { DNSName: `${HOST}.`, Online: true } };
        const serve = {
          TCP: { '8448': { HTTPS: true } },
          Web: {
            [`${HOST}:8448`]: {
              Handlers: { '/': { Proxy: 'http://127.0.0.1:5284' } },
            },
          },
          AllowFunnel: mode === 'funnel' ? { [`${HOST}:8448`]: true } : {},
        };
        return Promise.resolve({
          exitCode: 0,
          stdout: JSON.stringify(args[0] === 'status' ? status : serve),
        });
      },
    });
    const observe = async (next: typeof mode) => {
      mode = next;
      await vi.advanceTimersByTimeAsync(1001);
      const observed = publications.nearbyAppOrigin();
      // A hung CLI is cut off by the three-second admission deadline.
      await vi.advanceTimersByTimeAsync(3001);
      return observed;
    };
    expect(await observe('ok')).toBe(APP);
    // Couldn't tell: the caller keeps what it advertised.
    expect(await observe('failed')).toBe(APP_ORIGIN_INDETERMINATE);
    expect(await observe('offline')).toBe(APP_ORIGIN_INDETERMINATE);
    expect(await observe('hung')).toBe(APP_ORIGIN_INDETERMINATE);
    // Answered: the address is public, or there is nothing to map.
    expect(await observe('funnel')).toBeUndefined();
    expect(await observe('absent')).toBeUndefined();
    expect(await observe('no-magicdns')).toBeUndefined();
    expect(await observe('ok')).toBe(APP);
  });

  test('resolves app and approval roles from one owned Serve snapshot', async () => {
    const { publications, cli } = setup();
    expect(await publications.resolve()).toEqual({
      consentOrigin: CONSENT,
      appOrigins: [APP],
      source: 'tailscale',
      status: 'ready',
    });
    expect(cli.mock.calls.map(([args]) => args)).toEqual([
      ['status', '--json'],
      ['serve', 'status', '--json'],
    ]);
  });

  test('route removal and Funnel changes withdraw approval authority while running', async () => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    const { state, publications } = setup();
    expect((await publications.resolve()).consentOrigin).toBe(CONSENT);
    state.serve.AllowFunnel[`${HOST}:8449`] = true;
    await vi.advanceTimersByTimeAsync(1001);
    expect((await publications.resolve()).consentOrigin).toBeNull();
    state.serve.AllowFunnel = {};
    await vi.advanceTimersByTimeAsync(1001);
    expect((await publications.resolve()).consentOrigin).toBe(CONSENT);
    delete (state.serve.Web as Record<string, unknown>)[`${HOST}:8449`];
    await vi.advanceTimersByTimeAsync(1001);
    expect(await publications.resolve()).toMatchObject({
      status: 'unavailable',
      consentOrigin: null,
      appOrigins: [APP],
    });
  });

  test('failed daemon evidence cannot create trusted origins', async () => {
    const { state, publications } = setup();
    state.exitCode = 1;
    expect(await publications.resolve()).toMatchObject({
      consentOrigin: null,
      appOrigins: [],
      status: 'unavailable',
    });
  });

  test('ambiguous and mixed-handler approval mappings fail closed rather than selecting a port', async () => {
    const { state, publications } = setup();
    Object.assign(state.serve.TCP, { '8450': { HTTPS: true } });
    Object.assign(state.serve.Web, {
      [`${HOST}:8450`]: {
        Handlers: { '/': { Proxy: 'http://127.0.0.1:3285' } },
      },
    });
    expect(await publications.resolve()).toMatchObject({
      status: 'ambiguous',
      consentOrigin: null,
      appOrigins: [APP],
    });
    const mixed = setup();
    Object.assign(mixed.state.serve.Web[`${HOST}:8449`]!.Handlers, {
      '/foreign': { Proxy: 'http://127.0.0.1:9000' },
    });
    expect(await mixed.publications.resolve()).toMatchObject({
      status: 'unavailable',
      consentOrigin: null,
      appOrigins: [APP],
    });
  });

  test('persisted operator choice changes live, empty restores discovery, and an app origin cannot be an approval origin', async () => {
    const { state, publications } = setup();
    state.configured = 'https://approvals.example.test';
    expect(await publications.resolve()).toMatchObject({
      consentOrigin: state.configured,
      source: 'configured',
    });
    state.configured = APP;
    expect(await publications.resolve()).toMatchObject({
      consentOrigin: null,
      status: 'unavailable',
    });
    state.configured = '';
    expect((await publications.resolve()).consentOrigin).toBe(CONSENT);
  });

  test('request snapshots stay isolated across concurrent requests and change on the next request', async () => {
    const { state, publications } = setup();
    const channel = new ConsentChannelService({
      resolvePublication: () => publications.resolve(),
    });
    const app = new Hono();
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    app.use('*', async (_context, next) => channel.withPublication(next));
    app.get('/first', async (context) => {
      started();
      await waiting;
      return context.json({ origin: channel.trustedOrigin });
    });
    app.get('/next', (context) =>
      context.json({ origin: channel.trustedOrigin }),
    );
    const first = app.request('/first');
    await ready;
    state.configured = 'https://new.example.test';
    expect(await (await app.request('/next')).json()).toEqual({
      origin: state.configured,
    });
    release();
    expect(await (await first).json()).toEqual({ origin: CONSENT });
    expect(channel.trustedOrigin).toBeNull();
  });
});
