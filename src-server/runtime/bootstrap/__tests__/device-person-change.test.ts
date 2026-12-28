/**
 * What is already open to a device while somebody else signs in there.
 *
 * A real `StationRuntime` with local accounts and its own listener, real
 * pairing, a real account sign-in and a real shell. The live picture has a
 * suite of its own, with a real Chromium.
 */
import { mkdirSync, realpathSync } from 'node:fs';
import { type ClientRequest, request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { pairingScopePresetString } from '@kontourai/station-contracts';
import type { PrincipalRef } from '@kontourai/station-contracts/principal';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import {
  decodeTerminalFrame,
  encodeTerminalFrame,
  TERMINAL_INPUT,
  TERMINAL_OUTPUT,
  TERMINAL_SOCKET_PATH,
  TERMINAL_SOCKET_PROTOCOL,
  TERMINAL_TICKET_PATH,
  TERMINAL_TICKET_PROTOCOL_PREFIX,
} from '@kontourai/station-contracts/terminal-transport';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { WebSocket } from 'ws';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../../services/identity/principal-resolver.js';
import { TerminalGateway } from '../../../services/terminal/terminal-gateway.js';
import { TerminalSessionRefusal } from '../../../services/terminal/terminal-sessions.js';
import { StationRuntime } from '../station-runtime.js';
import {
  DIRECT_LISTENER_LINK,
  installListenerLink,
  listenDirect,
} from '../supervisor-link.js';

vi.mock('../engine-prerequisite-priming.js', () => ({
  primeEnginePrerequisites: async () => {},
}));

const ORIGIN = 'https://station.person.test';
const OWNER: PrincipalRef = {
  id: LOCAL_OPERATOR_PRINCIPAL_ID,
  kind: 'human',
  display: 'Owner',
};
const CASEY = { username: 'casey', password: 'casey password 12345' };
/** Room for a busy machine; an open terminal asks once a second. */
const SOON = { timeout: 20_000, interval: 50 };

interface Pairing {
  createOffer(input: unknown): { offerId: string; challenge: string };
  requestPairing(input: unknown): { requestId: string; matchNumber: string };
  confirmRequest(...args: unknown[]): unknown;
  exchange(input: unknown): { credential: string };
  mintDeviceSession(input: unknown): { credential: string };
}

const temp = trackTempDirs({ lifetime: 'file' });

describe('what is open to a device ends when somebody else signs in there', () => {
  let runtime: StationRuntime;
  let base: string;
  let projectId: string;
  let voicePort = 0;
  let consentPort = 0;
  const bearer: Record<string, string> = {};
  const open: Array<() => void> = [];

  const headersOf = (device: string, cookie?: string) => ({
    authorization: `Bearer ${bearer[device]}`,
    ...(cookie ? { cookie } : {}),
  });
  const call = async (
    method: string,
    path: string,
    headers: Record<string, string>,
    body?: unknown,
  ) => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...headers,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return {
      status: response.status,
      text: await response.text(),
      cookie: response.headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; '),
    };
  };
  const signIn = async (device: string) => {
    // Station allows a few sign-ins in ten seconds; this suite needs more.
    const answer = await vi.waitFor(
      async () => {
        const said = await call(
          'POST',
          '/api/account-auth/sign-in/username',
          { ...headersOf(device), origin: ORIGIN },
          CASEY,
        );
        expect(said.status).not.toBe(429);
        return said;
      },
      { timeout: 40_000, interval: 2_000 },
    );
    expect(answer.status, answer.text).toBe(200);
    expect(answer.cookie).toContain('session_token=');
    return answer.cookie;
  };
  const signOut = async (device: string, cookie: string) => {
    const answer = await call(
      'POST',
      '/api/account-auth/sign-out',
      { ...headersOf(device, cookie), origin: ORIGIN },
      {},
    );
    expect(answer.status, answer.text).toBe(200);
  };

  /** An event stream, read for as long as it runs. */
  const stream = (path: string, device: string) =>
    new Promise<{ status: number; text(): string; ended(): boolean }>(
      (resolve, reject) => {
        const req: ClientRequest = httpRequest(
          `${base}${path}`,
          { headers: headersOf(device) },
          (res) => {
            let text = '';
            let ended = false;
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => {
              text += chunk;
            });
            res.on('error', () => {});
            res.on('close', () => {
              ended = true;
            });
            resolve({
              status: res.statusCode ?? 0,
              text: () => text,
              ended: () => ended,
            });
          },
        );
        open.push(() => req.destroy());
        req.on('error', reject);
        req.end();
      },
    );
  /** Something every open stream carries. */
  const announce = () =>
    runtime.eventBus.emit(SERVER_EVENTS.AGENTS_CHANGED, {});
  const carried = (text: string) =>
    text.split(SERVER_EVENTS.AGENTS_CHANGED).length - 1;

  /** A terminal connection as the page opens one: ticket, then socket. */
  const terminal = async (device: string) => {
    const ticket = await call('POST', TERMINAL_TICKET_PATH, headersOf(device));
    expect(ticket.status, ticket.text).toBe(200);
    const socket = new WebSocket(
      `${base.replace('http', 'ws')}${TERMINAL_SOCKET_PATH}`,
      [
        TERMINAL_SOCKET_PROTOCOL,
        `${TERMINAL_TICKET_PROTOCOL_PREFIX}${
          (JSON.parse(ticket.text) as { data: { ticket: string } }).data.ticket
        }`,
      ],
    );
    open.push(() => socket.terminate());
    const said: Array<Record<string, unknown>> = [];
    let shown = '';
    socket.on('message', (raw, binary) => {
      if (!binary) {
        said.push(JSON.parse(raw.toString()));
        return;
      }
      const frame = decodeTerminalFrame(raw as Buffer);
      if (frame.kind !== TERMINAL_OUTPUT) return;
      shown += Buffer.from(frame.data).toString('utf8');
      socket.send(
        JSON.stringify({ type: 'ack', channel: frame.channel, seq: frame.seq }),
      );
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', reject);
    });
    const ask = async (work: Record<string, unknown>) => {
      const requestId = `r${said.length}-${Math.random()}`;
      socket.send(JSON.stringify({ ...work, requestId }));
      return vi.waitFor(() => {
        const answer = said.find((entry) => entry.requestId === requestId);
        expect(answer).toBeDefined();
        return answer!;
      }, SOON);
    };
    const closed = new Promise<number>((resolve) => {
      socket.once('close', (code) => resolve(code));
    });
    return {
      ask,
      closed,
      said,
      shown: () => shown,
      type: (channel: number, seq: number, text: string) =>
        socket.send(
          encodeTerminalFrame(TERMINAL_INPUT, channel, seq, Buffer.from(text)),
        ),
    };
  };
  const shell = () => ({
    type: 'open',
    projectId,
    bindingKey: 'project',
    cols: 80,
    rows: 24,
  });

  beforeAll(async () => {
    const root = realpathSync(temp('station-device-person-'));
    vi.stubEnv('ALLOWED_ORIGINS', ORIGIN);
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'no-claude'));
    vi.stubEnv('CODEX_HOME', join(root, 'no-codex'));
    vi.stubEnv('SHELL', '/bin/sh');
    for (const folder of ['no-claude', 'no-codex', 'home', 'team'])
      mkdirSync(join(root, folder));
    let port = 0;
    installListenerLink({
      ...DIRECT_LISTENER_LINK,
      listen: async (name, server, address) => {
        // Port 0 here: voice counts on from the API's, which is not known yet.
        const bound = await listenDirect(server, {
          ...address,
          port: 0,
          host: '127.0.0.1',
        });
        if (name === 'api') port = bound.port;
        if (name === 'voice') voicePort = bound.port;
        if (name === 'consent') consentPort = bound.port;
        return bound;
      },
    });
    runtime = new StationRuntime({
      projectHomeDir: join(root, 'home'),
      port,
      host: '127.0.0.1',
      logLevel: 'error',
      projectSharing: true,
      localAccounts: { publicOrigin: ORIGIN },
    });
    await runtime.initialize();
    base = `http://127.0.0.1:${port}`;
    const security = runtime['environmentSecurityService'] as unknown as {
      initialize(): Promise<{ credential: string }>;
      devicePairing: Pairing;
    };
    bearer.owner = (await security.initialize()).credential;
    const pair = (name: string) => {
      const pairing = security.devicePairing;
      const offer = pairing.createOffer({
        endpoint: base,
        scope: pairingScopePresetString('standard'),
        kind: 'device',
      });
      const asked = pairing.requestPairing({
        requesterPosition: 'off-box',
        offerId: offer.offerId,
        proof: offer.challenge,
        deviceName: name,
        source: 'pairing-code',
      });
      pairing.confirmRequest(
        asked.requestId,
        { kind: 'presented-credential' },
        undefined,
        { matchNumber: asked.matchNumber, mayDeny: true },
      );
      return pairing.exchange({
        offerId: offer.offerId,
        proof: offer.challenge,
        requestId: asked.requestId,
      }).credential;
    };
    bearer.phone = pair('Owner phone');
    bearer.tablet = pair('Owner tablet');
    bearer.thisComputer = security.devicePairing.mintDeviceSession({
      endpoint: base,
      deviceName: 'Mac · Chrome',
      locality: 'home-possession',
      mintKind: 'ui-bootstrap',
    }).credential;

    const made = await call('POST', '/api/projects', headersOf('owner'), {
      name: 'Team',
      slug: 'team',
      workingDirectory: join(root, 'team'),
    });
    if (made.status >= 300) throw new Error(`project: ${made.text}`);
    projectId = (JSON.parse(made.text) as { data: { id: string } }).data.id;

    const membership = (
      runtime['projectMembership'] as unknown as {
        service: {
          enable(...args: unknown[]): Promise<{ scope: unknown }>;
          invite(...args: unknown[]): Promise<{ token: string }>;
        };
      }
    ).service;
    const asOwner = {
      current: async () => ({ principal: OWNER, verifiedEmails: [] }),
      operator: async () => {},
    };
    const enabled = await membership.enable('team', projectId, asOwner);
    const { token } = await membership.invite(
      enabled.scope,
      {
        email: null,
        role: 'admin',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      },
      asOwner,
    );
    const registered = await call(
      'POST',
      '/api/account-auth/sign-up/username',
      { origin: ORIGIN, 'x-station-invitation': token },
      CASEY,
    );
    if (registered.status !== 200)
      throw new Error(`sign-up: ${registered.text}`);
  }, 240_000);

  afterAll(async () => {
    for (const close of open) close();
    try {
      await runtime?.shutdown();
    } finally {
      installListenerLink(null);
      vi.unstubAllEnvs();
    }
  }, 60_000);

  test.each([
    ['the chat stream', '/api/orchestration/events'],
    ['the stream with notifications', '/events'],
  ])(
    '%s ends at its next event, the owner’s other devices keep theirs, and signing out opens it again',
    async (_name, path) => {
      const phone = await stream(path, 'phone');
      const tablet = await stream(path, 'tablet');
      const here = await stream(path, 'thisComputer');
      for (const one of [phone, tablet, here]) expect(one.status).toBe(200);
      // The control: all three carry the same, so an end below means something.
      await vi.waitFor(() => {
        announce();
        for (const one of path === '/events' ? [phone, tablet, here] : [])
          expect(carried(one.text())).toBeGreaterThan(0);
        for (const one of [phone, tablet, here])
          expect(one.text().length).toBeGreaterThan(0);
      }, SOON);

      const cookie = await signIn('phone');
      const before = phone.text();
      announce();
      await vi.waitFor(() => expect(phone.ended()).toBe(true), SOON);
      expect(phone.text()).toBe(before);
      expect(tablet.ended()).toBe(false);
      if (path === '/events') {
        const had = carried(tablet.text());
        announce();
        await vi.waitFor(
          () => expect(carried(tablet.text())).toBeGreaterThan(had),
          SOON,
        );
      }

      // Station's own computer stays the owner's, whoever signs in there.
      const cookieHere = await signIn('thisComputer');
      announce();
      announce();
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(here.ended()).toBe(false);
      await signOut('thisComputer', cookieHere);

      // Signing out moves it on too: the phone is the owner's and connects anew.
      await signOut('phone', cookie);
      const again = await stream(path, 'phone');
      expect(again.status).toBe(200);
      announce();
      await vi.waitFor(
        () => expect(again.text().length).toBeGreaterThan(0),
        SOON,
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(again.ended()).toBe(false);
    },
    90_000,
  );

  test.each(['channel', 'socket'] as const)(
    'an open terminal stops showing output and taking input while the command continues (%s first)',
    async (first) => {
      const phone = await terminal('phone');
      const attached = await phone.ask({ ...shell(), channel: 1 });
      expect(attached).toMatchObject({ type: 'attached', readOnly: false });
      const terminalId = attached.terminalId as string;
      phone.type(
        1,
        1,
        'i=0; while :; do i=$((i+1)); echo tick-$i; sleep 0.2; done\n',
      );
      await vi.waitFor(() => expect(phone.shown()).toContain('tick-3'), SOON);
      const tablet = await terminal('tablet');
      expect(
        await tablet.ask({
          type: 'attach',
          channel: 1,
          projectId,
          bindingKey: 'project',
          terminalId,
        }),
      ).toMatchObject({ type: 'attached' });
      await vi.waitFor(() => expect(tablet.shown()).toContain('tick-3'), SOON);

      const early = await call(
        'POST',
        TERMINAL_TICKET_PATH,
        headersOf('phone'),
      );
      // The socket heartbeat and the channel's next read race. Hold the
      // heartbeat until the second open has answered. For socket-first, delay
      // only delivery of a failed read. Successful output is never held back.
      const heartbeat = vi
        .spyOn(TerminalGateway.prototype as unknown as { ping(): void }, 'ping')
        .mockImplementation(() => {});
      const sessions = runtime['scopedTerminals'].sessions!;
      const read = sessions.read.bind(sessions);
      let delayedRefusal = false;
      const reads = vi
        .spyOn(sessions, 'read')
        .mockImplementation(async (...args) => {
          try {
            return await read(...args);
          } catch (error) {
            if (first === 'socket' && error instanceof TerminalSessionRefusal) {
              delayedRefusal = true;
              await phone.closed;
            }
            throw error;
          }
        });
      try {
        const cookie = await signIn('phone');
        const last = phone.shown();
        // A ticket the owner fetched a moment before opens no connection.
        const { ticket } = (
          JSON.parse(early.text) as { data: { ticket: string } }
        ).data;
        const late = new WebSocket(
          `${base.replace('http', 'ws')}${TERMINAL_SOCKET_PATH}`,
          [
            TERMINAL_SOCKET_PROTOCOL,
            `${TERMINAL_TICKET_PROTOCOL_PREFIX}${ticket}`,
          ],
        );
        open.push(() => late.terminate());
        expect(
          await new Promise((resolve) => {
            late.once('open', () => resolve('opened'));
            late.once('error', (error) => resolve(error.message));
          }),
        ).toContain('401');
        // Everything is refused at once, with nothing typed in between.
        expect(await phone.ask({ ...shell(), channel: 2 })).toMatchObject({
          type: 'error',
          code: 'terminal-refused',
        });
        const refusal = { type: 'error', channel: 1, code: 'terminal-refused' };
        const errors = () =>
          phone.said.filter(
            (entry) => entry.channel === 1 && entry.type === 'error',
          );
        if (first === 'channel') {
          await vi.waitFor(() => expect(errors()).toEqual([refusal]), SOON);
        } else {
          await vi.waitFor(() => expect(delayedRefusal).toBe(true), SOON);
          expect(errors()).toEqual([]);
        }
        // Try to interrupt the command while the socket is still open, even
        // when the channel hasn't yet received its own refusal.
        const afterInput = [...errors(), refusal];
        phone.type(1, 2, '\u0003');
        await vi.waitFor(() => expect(errors()).toEqual(afterInput), SOON);

        // The command goes on, and the owner sees it on the other device.
        const ticks = (text: string) => text.split('tick-').length;
        const had = ticks(tablet.shown());
        await vi.waitFor(
          () => expect(ticks(tablet.shown())).toBeGreaterThan(had + 10),
          SOON,
        );
        expect(phone.shown()).toBe(last);
        heartbeat.mockRestore();
        expect(await phone.closed).toBe(1008);
        expect(errors()).toEqual(afterInput);
        expect(phone.shown()).toBe(last);

        await signOut('phone', cookie);
        const again = await terminal('phone');
        expect(
          await again.ask({
            type: 'attach',
            channel: 1,
            projectId,
            bindingKey: 'project',
            terminalId,
          }),
        ).toMatchObject({ type: 'attached', readOnly: false });
        again.type(1, 1, '\u0003');
        await again.ask({ type: 'close', channel: 1 });
      } finally {
        reads.mockRestore();
        heartbeat.mockRestore();
      }
    },
    120_000,
  );

  test('somebody signed in on the owner’s phone gets no new terminal ticket and none of the owner’s device views', async () => {
    // Before the sign-in the phone is the owner's: it gets a ticket, and the
    // device view isn't refused as somebody else's.
    expect(
      (await call('POST', TERMINAL_TICKET_PATH, headersOf('phone'))).status,
    ).toBe(200);
    const view = '/api/mobile-devices/agent-reveals';
    expect((await call('GET', view, headersOf('phone'))).text).not.toContain(
      'station_owner_only',
    );
    const cookie = await signIn('phone');
    const ticket = await call(
      'POST',
      TERMINAL_TICKET_PATH,
      headersOf('phone', cookie),
    );
    expect(ticket.status, ticket.text).toBe(403);
    const viewed = await call('GET', view, headersOf('phone', cookie));
    expect(viewed.status, viewed.text).toBe(403);
    await signOut('phone', cookie);
  }, 90_000);

  test('voice answers the owner alone: asked for, connected and already open', async () => {
    // This Station has no speech engine, and a session without one ends at
    // once; what follows the admission is not started.
    const takenFor: Array<string | undefined> = [];
    const service = runtime['voiceService'];
    vi.spyOn(service, 'createSession').mockImplementation(((
      _socket: unknown,
      options?: { principalId?: string },
    ) => {
      takenFor.push(options?.principalId);
    }) as never);
    const ask = (device: string, cookie?: string) =>
      call('POST', '/api/voice/sessions', headersOf(device, cookie), {});
    const ticketIn = (text: string) =>
      (JSON.parse(text) as { data?: { ticket?: string } }).data?.ticket;
    /** A voice connection as the app opens one: the ticket, then speech. */
    const connect = async (presented: string, cookie?: string) => {
      const url = new URL(base.replace('http', 'ws'));
      url.port = String(voicePort);
      url.searchParams.set('authenticate', '1');
      const socket = new WebSocket(url, {
        headers: cookie ? { cookie } : {},
      });
      open.push(() => socket.terminate());
      const closed = new Promise<number>((resolve, reject) => {
        socket.once('close', (code) => resolve(code));
        socket.once('error', reject);
      });
      await new Promise<void>((resolve) =>
        socket.once('open', () => resolve()),
      );
      const accepted = new Promise<string>((resolve) =>
        socket.once('message', (raw) =>
          resolve(JSON.parse(raw.toString()).type),
        ),
      );
      socket.send(
        JSON.stringify({
          type: 'auth',
          protocolVersion: 1,
          credential: presented,
        }),
      );
      return { closed, answer: await Promise.race([accepted, closed]) };
    };

    const asked = await ask('phone');
    expect(asked.status, asked.text).toBe(200);
    const phone = await connect(ticketIn(asked.text)!);
    expect(phone.answer).toBe('authenticated');
    expect(takenFor).toEqual([LOCAL_OPERATOR_PRINCIPAL_ID]);
    const early = ticketIn((await ask('phone')).text)!;

    const cookie = await signIn('phone');
    // Nothing is said in between: the quiet connection closes by itself.
    expect(await phone.closed).toBe(4401);
    expect((await connect(early, cookie)).answer).toBe(4401);
    const refused = await ask('phone', cookie);
    expect(refused.status).toBe(403);
    expect(ticketIn(refused.text)).toBeUndefined();
    // The device's own credential opens nothing, whoever is signed in.
    expect((await connect(bearer.phone!, cookie)).answer).toBe(4401);
    expect(takenFor).toHaveLength(1);

    await signOut('phone', cookie);
    const again = await connect(ticketIn((await ask('phone')).text)!);
    expect(again.answer).toBe('authenticated');
    expect(takenFor).toHaveLength(2);
  }, 120_000);

  test('the consent page shows and decides the owner’s requests for the owner alone', async () => {
    const channel = runtime['consentChannel'];
    let applied = 0;
    const created = channel.store.create({
      tenantId: channel.tenantId,
      target: {
        kind: 'plugin-trusted-permissions',
        subject: 'demo',
        fingerprint: '1',
      },
      description: {
        title: 'Trust Demo Plugin?',
        summary: 'Review it.',
        items: [],
        approveLabel: 'Approve',
        denyLabel: 'Deny',
      },
      requester: { kind: 'plugin-ui', id: 'demo' },
      rateKey: 'plugin-ui',
      revalidateTarget: async () => ({
        kind: 'plugin-trusted-permissions',
        subject: 'demo',
        fingerprint: '1',
      }),
      commitApproval: async () => {
        applied += 1;
      },
    });
    if (!created.ok) throw new Error('no consent request');
    const { id } = created.transaction;
    const send = (
      method: 'GET' | 'POST',
      path: string,
      cookies: Array<string | undefined>,
      headers: Record<string, string>,
      body?: string,
    ) =>
      new Promise<{ status?: number; text: string }>((resolve, reject) => {
        const req = httpRequest(
          `http://127.0.0.1:${consentPort}${path}`,
          {
            method,
            headers: {
              cookie: cookies.filter(Boolean).join('; '),
              'sec-fetch-mode': 'navigate',
              'sec-fetch-dest': 'document',
              ...headers,
            },
          },
          (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => {
              text += chunk;
            });
            res.on('end', () => resolve({ status: res.statusCode, text }));
          },
        );
        req.on('error', reject);
        req.end(body);
      });
    /** The page, and the one-use value its buttons send. */
    const review = async (cookies: Array<string | undefined>) => {
      const { status, text } = await send('GET', `/consent/${id}`, cookies, {});
      nonce = /name="nonce" value="([^"]+)"/.exec(text)?.[1] ?? nonce;
      return { status, shown: text.includes('Trust Demo Plugin?') };
    };
    let nonce = '';
    /** Presses Approve on the page that was shown last. */
    const approve = async (cookies: Array<string | undefined>) =>
      (
        await send(
          'POST',
          `/consent/${id}/decide`,
          cookies,
          {
            origin: `http://127.0.0.1:${consentPort}`,
            'sec-fetch-site': 'same-origin',
            'sec-fetch-user': '?1',
            'content-type': 'application/x-www-form-urlencoded',
          },
          new URLSearchParams({ decision: 'approve', nonce }).toString(),
        )
      ).status;
    const device = (name: string) => `station-device=${bearer[name]}`;
    const secret = channel.store.decisionSessionSecretFor(channel.tenantId, id);
    const opened = `station-consent=${secret}`;
    const shown = { status: 200, shown: true };
    const refused = { status: 403, shown: false };

    expect(await review([device('phone'), opened])).toEqual(shown);
    const onScreen = nonce;
    const cookie = await signIn('phone');
    // The button of the page that is still open decides nothing.
    expect(await approve([device('phone'), opened, cookie])).toBe(403);
    expect(applied).toBe(0);
    expect(channel.store.get(channel.tenantId, id)?.status).toBe('pending');
    expect(await review([device('phone'), opened, cookie])).toEqual(refused);
    expect(nonce).toBe(onScreen);
    expect(await review([opened, cookie])).toEqual(refused);
    // On Station's own computer the owner stays the owner.
    expect(await review([device('thisComputer'), opened, cookie])).toEqual(
      shown,
    );
    await signOut('phone', cookie);
    expect(await review([device('phone'), opened])).toEqual(shown);
    // The control: the same press, by the owner again, goes through.
    expect(await approve([device('phone'), opened])).toBe(200);
    expect(applied).toBe(1);
  }, 120_000);
});
