/**
 * The publisher end to end: a real EventBus, a real pairing registry, push
 * key and registration store on a temp home, session rows folded by the real
 * read-model builder from canonical events (entry identity included), and a
 * fake gateway `fetch` that runs the REAL gateway verifier and request
 * parser and then opens the sealed card the way the phone does — so a card
 * the deployed gateway would refuse, or a phone could not open, fails here.
 */
import { createDecipheriv } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NATIVE_PUSH_SEALED_AAD_PREFIX } from '@kontourai/station-contracts/native-push';
import type { SessionControlMode } from '@kontourai/station-contracts/provider';
import type { CanonicalRuntimeEvent } from '@kontourai/station-contracts/runtime-events';
import { SERVER_EVENTS } from '@kontourai/station-contracts/runtime-events';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { parseSendRequest } from '../../../../deploy/push-gateway/src/send-request.js';
import { verifyStationRequest } from '../../../../deploy/push-gateway/src/station-auth.js';
import { createAgentActivitySessionReader } from '../../../runtime/routes/agent-activity-session-reader.js';
import { EventBus } from '../../orchestration/event-bus.js';
import { FinishedAlertEpisodes } from '../../orchestration/finished-alert-episodes.js';
import { collectOpenRequests } from '../../orchestration/open-requests.js';
import { buildOrchestrationSessionSummary } from '../../orchestration/orchestration-session-state.js';
import { orchestrationStreamPresenceSubjectForSession } from '../../orchestration/orchestration-stream-presence.js';
import {
  FINISHED_ALERT_CONFIRM_MS,
  FINISHED_ALERT_RECHECK_MS,
  wireTurnCompletionNotifications,
} from '../../orchestration/turn-completion-notifications.js';
import { DevicePairingService } from '../../ssh/device-pairing-service.js';
import {
  agentActivityEntryId,
  agentActivityPhaseFor,
} from '../agent-activity-card.js';
import {
  type AgentActivitySessionRow,
  agentActivityRowFromSummary,
  agentActivityRowsWithEntries,
  resolvePushGatewayConfig,
  wireAgentActivityPublisher,
} from '../agent-activity-publisher.js';
import type { NativePushRegistration } from '../native-push-registration-store.js';
import {
  createNativePushSendFloor,
  NATIVE_PUSH_MIN_SEND_INTERVAL_MS,
  type NativePushSendFloor,
} from '../native-push-send-floor.js';
import { NotificationService } from '../notification-service.js';
import { PushSigningKeyStore } from '../push-signing-key-store.js';

const ENVIRONMENT_ID = '11111111-1111-4111-8111-111111111111';
const GATEWAY = resolvePushGatewayConfig({})!;
const PACKAGES = ['io.kontourai.station', 'io.kontourai.station.debug'];
const TOKEN = `fcm-token-${'a'.repeat(60)}`;
const START = Date.parse('2026-09-24T10:00:00.000Z');
const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0))
    rmSync(home, { recursive: true, force: true });
});

// Content that exists in the session and must never reach a card.
const SECRETS = [
  'ASSISTANT_REPLY_SECRET',
  'TOOL_OUTPUT_SECRET',
  'REQUEST_TITLE_SECRET',
  'REQUEST_DESCRIPTION_SECRET',
  '/Users/someone/private-repo',
  'SECOND_PROMPT_SECRET',
];

type SessionState = 'running' | 'approval' | 'input' | 'completed';

let eventCounter = 0;
function ev(
  threadId: string,
  at: number,
  fields: Record<string, unknown>,
): CanonicalRuntimeEvent {
  eventCounter += 1;
  return {
    provider: 'claude',
    threadId,
    createdAt: new Date(at).toISOString(),
    eventId: `${threadId}-${eventCounter}`,
    ...fields,
  } as unknown as CanonicalRuntimeEvent;
}

/** A realistic event log: two prompts, output, a tool, then `state`. */
function sessionEvents(
  threadId: string,
  state: SessionState,
  at: number,
  controlMode: SessionControlMode = 'station-owned',
): CanonicalRuntimeEvent[] {
  const events = [
    ev(threadId, at - 5000, {
      method: 'session.started',
      sessionId: threadId,
      metadata: {
        controlMode,
        projectSlug: 'login-app',
        cwd: '/Users/someone/private-repo',
      },
    }),
    ev(threadId, at - 4000, {
      method: 'turn.started',
      turnId: 'turn-1',
      prompt: 'Fix the flaky login test',
    }),
    ev(threadId, at - 3500, {
      method: 'content.text-delta',
      turnId: 'turn-1',
      itemId: 'item-1',
      delta: 'ASSISTANT_REPLY_SECRET',
    }),
    ev(threadId, at - 3000, {
      method: 'turn.completed',
      turnId: 'turn-1',
    }),
    // The second message must never become the title or reach the card.
    ev(threadId, at - 2000, {
      method: 'turn.started',
      turnId: 'turn-2',
      prompt: 'SECOND_PROMPT_SECRET please also rotate the keys',
    }),
    ev(threadId, at - 1500, {
      method: 'tool.completed',
      turnId: 'turn-2',
      itemId: 'item-2',
      toolCallId: 'call-1',
      toolName: 'bash',
      status: 'success',
      output: 'TOOL_OUTPUT_SECRET at /Users/someone/private-repo',
    }),
  ];
  if (state === 'approval' || state === 'input')
    events.push(openRequest(threadId, `${threadId}-req`, state, at));
  if (state === 'completed')
    events.push(
      ev(threadId, at, { method: 'turn.completed', turnId: 'turn-2' }),
    );
  return events;
}

function openRequest(
  threadId: string,
  requestId: string,
  kind: 'approval' | 'input',
  at: number,
) {
  return ev(threadId, at, {
    method: 'request.opened',
    turnId: 'turn-2',
    requestId,
    requestType: kind,
    title: 'REQUEST_TITLE_SECRET',
    description:
      'REQUEST_DESCRIPTION_SECRET rm -rf /Users/someone/private-repo',
  });
}

/** The read model's session summaries, folded by the real builder. */
function readSummaries(sessions: Map<string, CanonicalRuntimeEvent[]>) {
  return [...sessions].map(([threadId, events]) => {
    const started = events.find((event) => event.method === 'session.started');
    const session = {
      provider: 'claude',
      threadId,
      status: 'running',
      controlMode: started?.metadata?.controlMode ?? 'station-owned',
      cwd: '/Users/someone/private-repo',
      createdAt: events[0]?.createdAt,
      updatedAt: events.at(-1)?.createdAt,
    } as never;
    return buildOrchestrationSessionSummary({
      loaded: session,
      persisted: session,
      events,
      openRequestIds: [...collectOpenRequests(events).keys()],
      answerability: { answerable: true } as never,
    });
  });
}

test('a detached turn with a lost outcome cannot announce Done or disclose its receipt', () => {
  const at = Date.now();
  const events = sessionEvents('unknown', 'running', at);
  events.push(
    ev('unknown', at, {
      method: 'session.state-changed',
      sessionState: 'blocked',
      turnId: 'turn-2',
      turnObservationLost: {
        boundaryId: 'PRIVATE_BOUNDARY',
        providerTurnId: 'turn-2',
      },
    }),
  );
  const [summary] = readSummaries(new Map([['unknown', events]]));
  const row = agentActivityRowFromSummary(
    { ...summary!, status: 'closed', isLoaded: false },
    () => undefined,
  );
  expect(agentActivityPhaseFor(row)).toBeNull();
  expect(row.turnObservationLost).toBe(true);
  expect(JSON.stringify(row)).not.toContain('PRIVATE_BOUNDARY');
  expect(
    agentActivityPhaseFor({ ...row, isLoaded: true, status: 'ready' }),
  ).toBe('stale');
});

/** Folds sessions exactly as the runtime wiring does. */
function readRows(
  sessions: Map<string, CanonicalRuntimeEvent[]>,
  /** The completion episodes the turn-completion producer writes. */
  episodes: FinishedAlertEpisodes = new FinishedAlertEpisodes(),
  /** Delegated children: their finish is their parent's to announce. */
  quiet: ReadonlySet<string> = new Set(),
) {
  const rows = readSummaries(sessions).map((summary) =>
    agentActivityRowFromSummary(
      summary,
      (slug) => (slug === 'login-app' ? 'Login App' : undefined),
      {
        held: (threadId) => episodes.isPending(threadId),
        release: (threadId) => episodes.releaseFor(threadId),
        quiet: (threadId) => quiet.has(threadId),
      },
    ),
  );
  return agentActivityRowsWithEntries(
    rows,
    (ids) => new Map(ids.map((id) => [id, sessions.get(id) ?? []])),
  );
}

/** The runtime's reader (runtime-route-support.ts) over a pairing registry. */
function pairingReader(
  pairing: () => DevicePairingService,
  sessions: Map<string, CanonicalRuntimeEvent[]>,
  /** The runtime's finished-alert deps, as runtime-route-support.ts wires them. */
  finish?: {
    episodes: FinishedAlertEpisodes;
    delegated: ReadonlySet<string>;
  },
) {
  return createAgentActivitySessionReader({
    ...(finish
      ? {
          finishedAlertHeld: (threadId: string) =>
            finish.episodes.isPending(threadId),
          finishedAlertRelease: (threadId: string) =>
            finish.episodes.releaseFor(threadId),
          isDelegatedChildSession: (threadId: string) =>
            finish.delegated.has(threadId),
        }
      : {}),
    listDevices: () => pairing().listDevices(),
    deviceLocality: (deviceId) => pairing().deviceLocality(deviceId),
    listSessionReadModel: async () => readSummaries(sessions),
    listProjectionEvents: (ids) =>
      new Map(ids.map((id) => [id, sessions.get(id) ?? []])),
    projectNames: () => new Map([['login-app', 'Login App']]),
  });
}

type GatewayAnswer = number | Error;

interface Delivered {
  token: string;
  data: Record<string, string>;
  card: Record<string, string>;
}

async function harness(
  options: {
    answers?: GatewayAnswer[];
    answerFor?: (token: string) => GatewayAnswer | undefined;
    /** Per-device reading principal; default: every device reads everything. */
    principalFor?: (
      deviceId: string,
    ) => { principalId: string; sessionIds: string[] } | null;
    /** Principals whose session read throws. */
    failingPrincipals?: Set<string>;
    /**
     * Read through the runtime's own reader over this pairing registry, so a
     * device's stored scope decides whether it may read, as in production.
     */
    readerFromPairing?: boolean;
    /**
     * With `readerFromPairing`: the reader also gets the runtime's
     * finished-alert deps over `episodes` and `quiet` (delegated children).
     */
    finishFromRuntime?: boolean;
    /** The floor shared with the Station notification channel (#2588). */
    sendFloor?: NativePushSendFloor;
  } = {},
) {
  const homeDir = mkdtempSync(join(tmpdir(), 'station-agent-activity-'));
  homes.push(homeDir);
  mkdirSync(join(homeDir, 'security'), { mode: 0o700 });
  const pairing = new DevicePairingService({
    homeDir,
    environmentId: ENVIRONMENT_ID,
  });
  const keys = new PushSigningKeyStore(homeDir, () => pairing.environmentId());
  const eventBus = new EventBus();
  let clock = START;
  const sessions = new Map<string, CanonicalRuntimeEvent[]>();
  const episodes = new FinishedAlertEpisodes();
  const quiet = new Set<string>();
  const listSessions = vi.fn(async () => readRows(sessions, episodes, quiet));
  const answers = [...(options.answers ?? [])];
  const delivered: Delivered[] = [];
  const refused: string[] = [];
  const beforeAnswer: Array<() => void> = [];
  const fetchInits: RequestInit[] = [];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    fetchInits.push(init);
    expect(url).toBe('https://push.kontourai.io/v1/fcm/send');
    const body = new Uint8Array(init.body as Buffer) as Uint8Array<ArrayBuffer>;
    const auth = await verifyStationRequest({
      authorization: new Headers(init.headers).get('authorization'),
      body,
      audiences: ['https://push.kontourai.io'],
      nowSeconds: Math.floor(clock / 1000),
    });
    if (!auth.ok) {
      refused.push(auth.reason);
      return new Response('{}', { status: 401 });
    }
    const parsed = parseSendRequest(body, PACKAGES);
    if (!parsed.ok) {
      refused.push(parsed.reason);
      return new Response('{}', { status: 400 });
    }
    for (const hook of beforeAnswer.splice(0)) hook();
    const answer =
      options.answerFor?.(parsed.request.token) ?? answers.shift() ?? 200;
    if (answer instanceof Error) throw answer;
    if (answer === 200) {
      const { data } = parsed.request;
      const registration = registrationFor(data.device_id ?? '');
      delivered.push({
        token: parsed.request.token,
        data: { ...data, station_key: auth.keyThumbprint },
        card: openCard(data.sealed ?? '', registration),
      });
    }
    return new Response('{}', { status: answer });
  });
  const registered = new Map<string, NativePushRegistration>();
  function registrationFor(registrationId: string) {
    const found = registered.get(registrationId);
    if (!found) throw new Error('card for an unknown registration');
    return found;
  }
  const timers: Array<{ fn: () => void; at: number; live: boolean }> = [];
  const setTimer = (fn: () => void, delayMs: number) => {
    const timer = { fn, at: clock + delayMs, live: true };
    timers.push(timer);
    return () => {
      timer.live = false;
    };
  };
  const warn = vi.fn();
  const publisher = wireAgentActivityPublisher({
    eventBus,
    devicePairing: pairing,
    signingKey: keys,
    sessionReaderFor: (deviceId) => {
      if (options.readerFromPairing)
        return pairingReader(
          () => pairing,
          sessions,
          options.finishFromRuntime
            ? { episodes, delegated: quiet }
            : undefined,
        )(deviceId);
      if (!options.principalFor) return { principalId: 'reader', listSessions };
      const reader = options.principalFor(deviceId);
      if (!reader) return null;
      return {
        principalId: reader.principalId,
        listSessions: async () => {
          if (options.failingPrincipals?.has(reader.principalId))
            throw new Error(`read failed for ${reader.principalId}`);
          return (await listSessions()).filter((row) =>
            reader.sessionIds.includes(row.sessionId),
          );
        },
      };
    },
    gateway: GATEWAY,
    logger: { warn },
    ...(options.sendFloor ? { sendFloor: options.sendFloor } : {}),
    fetchImpl: fetchImpl as unknown as typeof fetch,
    now: () => clock,
    windowMs: 1,
    setTimer,
  });
  async function pairAndRegister(
    name = 'Pixel',
    token = TOKEN,
    packageName:
      | 'io.kontourai.station'
      | 'io.kontourai.station.debug' = 'io.kontourai.station',
  ) {
    const offer = pairing.createOffer({
      endpoint: 'https://station.example.test',
    });
    const request = pairing.requestPairing({
      requesterPosition: 'off-box',
      offerId: offer.offerId,
      proof: offer.challenge,
      deviceName: name,
    });
    pairing.confirmRequest(
      request.requestId,
      {
        kind: 'presented-credential',
      },
      undefined,
      { matchNumber: request.matchNumber, mayDeny: true },
    );
    const paired = pairing.exchange({
      offerId: offer.offerId,
      proof: offer.challenge,
      requestId: request.requestId,
    });
    const key = await keys.loadOrCreate();
    const registration = pairing.setNativePush(
      paired.device.id,
      { token, packageName, platform: 'android' },
      key.thumbprint,
    );
    registered.set(registration.registrationId, registration);
    return { deviceId: paired.device.id, registration };
  }
  const emit = (method: string, threadId = 's1') =>
    eventBus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, {
      event: { method, threadId },
    });
  const liveTimers = () => timers.filter((timer) => timer.live);
  return {
    homeDir,
    pairing,
    keys,
    eventBus,
    sessions,
    episodes,
    quiet,
    setTimer,
    listSessions,
    fetchImpl,
    fetchInits,
    delivered,
    refused,
    warn,
    publisher,
    beforeAnswer,
    registered,
    pairAndRegister,
    emit,
    settle: () => publisher.drain(),
    advance: (ms: number) => {
      clock += ms;
    },
    now: () => clock,
    liveTimers,
    /** Moves the clock to the next timer and runs it. */
    async fireNextTimer() {
      const next = liveTimers().sort((a, b) => a.at - b.at)[0];
      if (!next) throw new Error('no timer armed');
      clock = Math.max(clock, next.at);
      next.live = false;
      next.fn();
      await publisher.drain();
      return next;
    },
  };
}

/** Opens a sealed card as the phone does. */
function openCard(sealed: string, registration: NativePushRegistration) {
  const bytes = Buffer.from(sealed, 'base64url');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    Buffer.from(registration.payloadKey, 'base64url'),
    bytes.subarray(0, 12),
  );
  decipher.setAAD(
    Buffer.from(
      `${NATIVE_PUSH_SEALED_AAD_PREFIX}${registration.registrationId}`,
      'utf8',
    ),
  );
  decipher.setAuthTag(bytes.subarray(bytes.length - 16));
  return JSON.parse(
    Buffer.concat([
      decipher.update(bytes.subarray(12, bytes.length - 16)),
      decipher.final(),
    ]).toString('utf8'),
  ) as Record<string, string>;
}

describe('agent-activity publisher', () => {
  test('does nothing at all while no phone is registered', async () => {
    const h = await harness();
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    // The boot timer finds no registration either.
    await h.fireNextTimer();
    expect(h.listSessions).not.toHaveBeenCalled();
    expect(h.fetchImpl).not.toHaveBeenCalled();
    await h.publisher.stop();
  });

  test.each(['running', 'approval', 'input', 'completed'] as const)(
    'external %s transcripts never appear or alert on a mobile card',
    async (state) => {
      const h = await harness();
      await h.pairAndRegister();
      h.sessions.set('owned', sessionEvents('owned', 'running', START));
      const external = sessionEvents(
        'external',
        state,
        START,
        'read-only-attached',
      );
      h.sessions.set('external', external);
      h.emit('turn.completed');
      await h.settle();
      expect(h.refused).toEqual([]);
      expect(h.delivered).toHaveLength(1);
      expect(h.delivered[0]?.card).toMatchObject({
        activity_active_count: '1',
        activity_attention_count: '0',
        activity_session_id: 'owned',
      });
      expect(h.delivered[0]?.card.alert_id).toBeUndefined();
      expect(JSON.stringify(h.delivered[0]?.card)).not.toContain('external');
      await h.publisher.stop();
    },
  );

  test('seals one card per phone: only routing data travels in clear', async () => {
    const h = await harness();
    const first = await h.pairAndRegister('A');
    const second = await h.pairAndRegister(
      'B',
      `fcm-token-${'b'.repeat(60)}`,
      'io.kontourai.station.debug',
    );
    h.sessions.set('s1', sessionEvents('s1', 'running', START - 1000));
    h.emit('turn.started');
    await h.settle();

    expect(h.refused).toEqual([]);
    expect(h.delivered).toHaveLength(2);
    for (const delivery of h.delivered)
      expect(Object.keys(delivery.data).sort()).toEqual([
        'device_id',
        'sealed',
        'station_key',
        'station_kind',
      ]);
    const byDevice = new Map(h.delivered.map((d) => [d.data.device_id, d]));
    const a = byDevice.get(first.registration.registrationId);
    expect(byDevice.get(second.registration.registrationId)).toBeDefined();
    expect(a?.token).toBe(TOKEN);
    expect(a?.data).toMatchObject({
      station_kind: 'agent_activity',
      // Stamped by the gateway from the verified key: the value the phone pins.
      station_key: h.keys.read()?.thumbprint,
    });
    expect(a?.card).toMatchObject({
      user_id: ENVIRONMENT_ID,
      updated_at: String(START),
      active: 'true',
      activity_phase: 'running',
      activity_line_0: 'Working\tFix the flaky login test\tLogin App',
      activity_active_count: '1',
      activity_attention_count: '0',
      // The session a tap opens (#2515), from the read model's thread id and
      // project slug — sealed, never in the clear routing fields.
      activity_session_id: 's1',
      activity_project_slug: 'login-app',
    });
    expect(JSON.stringify(a?.data)).not.toContain('login-app');
    expect(a?.card.station_kind).toBeUndefined();
    expect(a?.card.device_id).toBeUndefined();
    // Each phone's card is sealed under its own key.
    expect(() => openCard(a?.data.sealed ?? '', second.registration)).toThrow();
    // Redirects are refused, never followed with the token.
    expect(h.fetchInits.every((init) => init.redirect === 'error')).toBe(true);
    // The card is not collapsible either (#2588): it sends no collapse key,
    // so it never competes for FCM's four per device.
    for (const init of h.fetchInits)
      expect(
        JSON.parse(Buffer.from(init.body as Buffer).toString('utf8')),
      ).not.toHaveProperty('collapseKey');
    await h.publisher.stop();
  });

  test('never sends transcript, later prompts, tool output, request text or paths — sealed or in clear', async () => {
    const h = await harness();
    await h.pairAndRegister();
    h.sessions.set('s1', sessionEvents('s1', 'approval', START));
    h.sessions.set('s2', sessionEvents('s2', 'input', START));
    h.sessions.set('s3', sessionEvents('s3', 'completed', START));
    h.emit('request.opened');
    await h.settle();
    expect(h.delivered).toHaveLength(1);
    const card = JSON.stringify(h.delivered[0]?.card);
    const clear = JSON.stringify(h.delivered[0]?.data);
    for (const secret of SECRETS) {
      expect(card).not.toContain(secret);
      expect(clear).not.toContain(secret);
    }
    // The title is the FIRST prompt, even though a later one exists.
    expect(card).toContain('Fix the flaky login test');
    expect(clear).not.toContain('Fix the flaky login test');
    expect(h.delivered[0]?.card.activity_attention_count).toBe('2');
    await h.publisher.stop();
  });

  test('a second approval on the same session alerts again, even inside one coalescing window', async () => {
    const h = await harness();
    await h.pairAndRegister();
    const events = sessionEvents('s1', 'running', START);
    events.push(openRequest('s1', 'req-A', 'approval', START + 100));
    h.sessions.set('s1', events);
    h.emit('request.opened');
    await h.settle();
    expect(h.delivered[0]?.card.alert_id).toBe(
      agentActivityEntryId({
        stationId: ENVIRONMENT_ID,
        sessionId: 's1',
        phase: 'waiting_for_approval',
        entryKey: 'request:req-A',
      }),
    );

    // A is answered and B opens before the publisher looks again: the
    // session never leaves waiting_for_approval as far as it can see.
    h.advance(5000);
    events.push(
      ev('s1', START + 4000, {
        method: 'request.resolved',
        requestId: 'req-A',
        status: 'approved',
      }),
      openRequest('s1', 'req-B', 'approval', START + 4500),
    );
    h.emit('request.resolved');
    h.emit('request.opened');
    await h.settle();
    expect(h.delivered).toHaveLength(2);
    expect(h.delivered[1]?.card.alert_id).toBe(
      agentActivityEntryId({
        stationId: ENVIRONMENT_ID,
        sessionId: 's1',
        phase: 'waiting_for_approval',
        entryKey: 'request:req-B',
      }),
    );
    expect(h.delivered[1]?.card.alert_title).toBe('Approval needed');
    await h.publisher.stop();
  });

  test('ten chats a restart cut off raise one alert, once', async () => {
    const h = await harness();
    for (let n = 0; n < 10; n += 1) {
      const id = `s${n}`;
      const events = sessionEvents(id, 'running', START - 1000);
      events.push(
        ev(id, START + n, {
          method: 'turn.aborted',
          turnId: 'turn-2',
          reason: 'Turn interrupted',
          recoveryTerminal: true,
        }),
        ev(id, START + n, {
          method: 'session.state-changed',
          sessionId: id,
          from: 'running',
          to: 'awaiting-approval',
          sessionState: 'needs_input',
          transitionReason: 'runtime_exit',
          transitionSource: 'system_recovery',
          interruptedTurnBoundary: { boundaryId: `boundary-${n}` },
        }),
      );
      h.sessions.set(id, events);
    }
    await h.pairAndRegister();
    for (let n = 0; n < 10; n += 1) h.emit('session.state-changed');
    await h.settle();
    const alerts = () =>
      h.delivered.flatMap(({ card }) =>
        card.alert_title ? [card.alert_title] : [],
      );
    expect(alerts()).toEqual(['10 chats were interrupted']);
    expect(h.delivered[0]?.card.activity_line_0).toContain('Interrupted\t');
    // Nothing is running, so the card does not claim that anything is.
    expect(h.delivered[0]?.card.activity_active_count).toBe('0');
    h.publisher.requestFlush();
    await h.settle();
    expect(alerts()).toHaveLength(1);
    await h.publisher.stop();
  });

  test.each([
    ['a question it waited on', undefined, 'before you answered.'],
    ['a request that never held it up', false, 'while this was running.'],
  ])(
    'one chat a restart cut off, with %s, says what happened to it',
    async (_open, blocking, sentence) => {
      const h = await harness();
      const events = sessionEvents('s1', 'running', START - 1000);
      const request = {
        turnId: 'turn-2',
        requestId: 'req-1',
        ...(blocking === undefined ? {} : { blocking }),
      };
      events.push(
        ev('s1', START - 500, {
          method: 'request.opened',
          requestType: 'input',
          title: 'REQUEST_TITLE_SECRET',
          ...request,
        }),
        ev('s1', START, {
          method: 'request.resolved',
          status: 'expired',
          response: { reason: 'turn-interrupted' },
          ...request,
        }),
        ev('s1', START, {
          method: 'turn.aborted',
          turnId: 'turn-2',
          reason: 'Turn interrupted',
          recoveryTerminal: true,
        }),
        ev('s1', START, {
          method: 'session.state-changed',
          sessionId: 's1',
          from: 'running',
          to: 'awaiting-approval',
          sessionState: 'needs_input',
          transitionReason: 'runtime_exit',
          transitionSource: 'system_recovery',
          interruptedTurnBoundary: { boundaryId: 'boundary-1' },
        }),
      );
      h.sessions.set('s1', events);
      await h.pairAndRegister();
      h.emit('session.state-changed');
      await h.settle();
      expect(h.delivered[0]?.card).toMatchObject({
        alert_title: 'Work interrupted',
        alert_body: `Fix the flaky login test · Login App · Station restarted ${sentence}`,
      });
      await h.publisher.stop();
    },
  );

  test('a question an engine sent as an approval alerts as a question, without its text', async () => {
    const h = await harness();
    h.sessions.set('s1', [
      ...sessionEvents('s1', 'running', START - 1000),
      ev('s1', START, {
        method: 'request.opened',
        turnId: 'turn-2',
        requestId: 'req-1',
        requestType: 'approval',
        title: 'REQUEST_TITLE_SECRET',
        payload: {
          toolName: 'question',
          inputRequest: {
            schema: 'station.input-request/v1',
            source: 'harness:opencode',
            requester: 'OpenCode',
            message: 'REQUEST_DESCRIPTION_SECRET',
            body: {
              kind: 'form',
              fields: [{ name: 'q', kind: 'string', required: true }],
            },
          },
        },
      }),
    ]);
    await h.pairAndRegister();
    h.emit('request.opened');
    await h.settle();
    const [sent] = h.delivered;
    expect(sent?.card).toMatchObject({
      alert_title: 'Question',
      alert_body: 'Fix the flaky login test · Login App',
      activity_phase: 'waiting_for_input',
      activity_line_0: 'Input\tFix the flaky login test\tLogin App',
    });
    for (const secret of SECRETS)
      expect(JSON.stringify(sent?.card)).not.toContain(secret);
    await h.publisher.stop();
  });

  test('a cut-off chat reaches the card with its connection closed, a finished one does not alert', () => {
    const cutOff = agentActivityRowFromSummary(
      {
        ...readSummaries(
          new Map([['s1', sessionEvents('s1', 'running', START)]]),
        )[0]!,
        status: 'closed',
        isLoaded: false,
        lifecycleState: 'needs_input',
        transitionReason: 'runtime_exit',
        transitionSource: 'system_recovery',
      },
      () => undefined,
    );
    expect(agentActivityPhaseFor(cutOff)).toBe('waiting_for_input');
    expect(
      agentActivityPhaseFor({ ...cutOff, transitionReason: 'input_requested' }),
    ).toBe('completed');
  });

  test('several new alerts in one flush arrive as one grouped alert, raised once', async () => {
    const h = await harness();
    h.sessions.set('s1', sessionEvents('s1', 'approval', START));
    h.sessions.set('s2', sessionEvents('s2', 'input', START - 10));
    await h.pairAndRegister();
    h.publisher.requestFlush();
    await h.settle();
    expect(h.delivered[0]?.card.alert_title).toBe('2 agents need you');
    expect(h.delivered[0]?.card.alert_body?.split('\n')).toHaveLength(2);

    // A card change without a new entry carries no alert at all.
    h.advance(5000);
    h.sessions.set('s3', sessionEvents('s3', 'running', START + 4000));
    h.emit('turn.started', 's3');
    await h.settle();
    expect(h.delivered).toHaveLength(2);
    expect(h.delivered[1]?.card.alert_id).toBeUndefined();
    await h.publisher.stop();
  });

  test('streamed content does not trigger a read; unchanged cards are not re-sent', async () => {
    const h = await harness();
    await h.pairAndRegister();
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('content.text-delta');
    h.emit('tool.completed');
    await h.settle();
    expect(h.listSessions).not.toHaveBeenCalled();

    h.emit('turn.started');
    await h.settle();
    expect(h.delivered).toHaveLength(1);
    h.advance(5000);
    h.emit('turn.started');
    await h.settle();
    expect(h.listSessions).toHaveBeenCalledTimes(2);
    expect(h.delivered).toHaveLength(1);
    await h.publisher.stop();
  });

  test('updated_at is strictly increasing across sends', async () => {
    const h = await harness();
    await h.pairAndRegister();
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    h.advance(4000);
    h.sessions.set('s1', sessionEvents('s1', 'input', START + 4000));
    h.emit('request.opened');
    await h.settle();
    const stamps = h.delivered.map((d) => Number(d.card.updated_at));
    expect(stamps).toHaveLength(2);
    expect(stamps[1]).toBeGreaterThan(stamps[0] ?? Infinity);
    await h.publisher.stop();
  });

  test('a canceled-only Station clears the card', async () => {
    const h = await harness();
    await h.pairAndRegister();
    const events = sessionEvents('s1', 'running', START);
    h.sessions.set('s1', events);
    h.emit('turn.started');
    await h.settle();
    h.advance(5000);
    events.push(
      ev('s1', START + 4000, { method: 'turn.aborted', turnId: 'turn-2' }),
    );
    h.emit('turn.aborted');
    await h.settle();
    expect(h.delivered).toHaveLength(2);
    expect(h.delivered[1]?.card).toMatchObject({
      active: 'false',
      activity_expires_at: String(START + 5000),
      activity_active_count: '0',
    });
    expect(h.delivered[1]?.card.activity_line_0).toBeUndefined();
    await h.publisher.stop();
  });

  test('a 410 clears that registration only', async () => {
    const h = await harness({
      answerFor: (token) => (token === TOKEN ? 410 : 200),
    });
    await h.pairAndRegister('A');
    const live = await h.pairAndRegister('B', `fcm-token-${'c'.repeat(60)}`);
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    expect(
      h.pairing.listNativePushRegistrations().map((entry) => entry.deviceId),
    ).toEqual([live.deviceId]);
    await h.publisher.stop();
  });

  test('a 410 for an old token does not erase a registration refreshed meanwhile', async () => {
    const h = await harness({ answers: [410] });
    const { deviceId, registration } = await h.pairAndRegister();
    const fresh = `fcm-token-${'d'.repeat(60)}`;
    h.beforeAnswer.push(() => {
      h.pairing.setNativePush(
        deviceId,
        {
          token: fresh,
          packageName: 'io.kontourai.station',
          platform: 'android',
        },
        registration.stationKey,
      );
    });
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    expect(h.pairing.listNativePushRegistrations()).toEqual([
      { deviceId, registration: expect.objectContaining({ token: fresh }) },
    ]);
    await h.publisher.stop();
  });

  test('503 and 429 wait for the timer with backoff instead of retrying at once, and a waiting alert is not lost', async () => {
    const h = await harness({ answers: [503, 429] });
    await h.pairAndRegister();
    h.sessions.set('s1', sessionEvents('s1', 'approval', START));
    h.emit('request.opened');
    await h.settle();
    expect(h.fetchImpl).toHaveBeenCalledTimes(1);

    const retry = await h.fireNextTimer();
    expect(retry.at).toBe(START + 5000);
    expect(h.fetchImpl).toHaveBeenCalledTimes(2);
    const second = await h.fireNextTimer();
    expect(second.at).toBe(START + 5000 + 15_000);
    expect(h.delivered).toHaveLength(1);
    expect(h.delivered[0]?.card.alert_title).toBe('Approval needed');
    await h.publisher.stop();
  });

  test('timed retries are bounded', async () => {
    const h = await harness({ answers: Array(20).fill(503) });
    await h.pairAndRegister();
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    let fired = 0;
    while (
      h.liveTimers().some((timer) => timer.at <= h.now() + 10 * 60_000) &&
      fired < 50
    ) {
      await h.fireNextTimer();
      fired += 1;
    }
    expect(h.fetchImpl).toHaveBeenCalledTimes(9);
    await h.publisher.stop();
  });

  test('never sends to one phone more often than every three seconds; the change is coalesced', async () => {
    const h = await harness();
    await h.pairAndRegister();
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    h.advance(1000);
    h.sessions.set('s1', sessionEvents('s1', 'input', START + 1000));
    h.emit('request.opened');
    await h.settle();
    expect(h.delivered).toHaveLength(1);
    const deferred = await h.fireNextTimer();
    expect(deferred.at).toBe(START + 3000);
    expect(h.delivered).toHaveLength(2);
    expect(h.delivered[1]?.card.activity_phase).toBe('waiting_for_input');
    await h.publisher.stop();
  });

  test('a live card is re-sent before the phone would expire it', async () => {
    const h = await harness();
    await h.pairAndRegister();
    h.sessions.set('s1', sessionEvents('s1', 'approval', START));
    h.emit('request.opened');
    await h.settle();
    expect(h.delivered[0]?.card.activity_expires_at).toBe(
      String(START + 2 * 3_600_000),
    );
    const refresh = await h.fireNextTimer();
    expect(refresh.at).toBe(START + 90 * 60_000);
    expect(h.delivered).toHaveLength(2);
    expect(h.delivered[1]?.card.activity_expires_at).toBe(
      String(START + 90 * 60_000 + 2 * 3_600_000),
    );
    // The alert was already delivered; a refresh does not raise it again.
    expect(h.delivered[1]?.card.alert_id).toBeUndefined();
    await h.publisher.stop();
  });

  test('flushes once at boot when phones are registered', async () => {
    const earlier = await harness();
    await earlier.pairAndRegister();
    const boot = earlier.liveTimers()[0];
    expect(boot?.at).toBe(START + 5000);
    earlier.sessions.set('s1', sessionEvents('s1', 'running', START));
    await earlier.fireNextTimer();
    expect(earlier.delivered).toHaveLength(1);
    await earlier.publisher.stop();
    expect(earlier.liveTimers()).toEqual([]);
  });

  test('a registration pinned to a previous push key is dropped, not sent to', async () => {
    const h = await harness();
    const { deviceId, registration } = await h.pairAndRegister();
    h.pairing.setNativePush(
      deviceId,
      {
        token: registration.token,
        packageName: 'io.kontourai.station',
        platform: 'android',
      },
      'Z'.repeat(43),
    );
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    expect(h.fetchImpl).not.toHaveBeenCalled();
    expect(h.pairing.listNativePushRegistrations()).toEqual([]);
    expect(h.warn).toHaveBeenCalledWith(
      'agent-activity: dropped a registration pinned to a previous push key',
    );
    await h.publisher.stop();
  });

  test('an unreadable push key fails closed and is logged once, not per flush', async () => {
    const h = await harness();
    await h.pairAndRegister();
    const read = vi.spyOn(h.keys, 'read').mockImplementation(() => {
      throw new Error('key_store_invalid');
    });
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    h.advance(5000);
    h.emit('turn.completed');
    await h.settle();
    expect(read).toHaveBeenCalledTimes(2);
    expect(h.fetchImpl).not.toHaveBeenCalled();
    expect(
      h.warn.mock.calls.filter(([message]) =>
        String(message).includes('push signing key file is unreadable'),
      ),
    ).toHaveLength(1);
    await h.publisher.stop();
  });

  test('a slot a Station notification reserved on the shared floor holds the card back (#2588)', async () => {
    const sendFloor = createNativePushSendFloor();
    const h = await harness({ sendFloor });
    const { deviceId } = await h.pairAndRegister();
    // A notification to this phone went out half a second ago and another
    // holds the slot two and a half seconds from now.
    sendFloor.record(deviceId, START - 500);
    expect(sendFloor.reserve(deviceId, START)).toBe(START + 2500);
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    expect(h.fetchImpl).not.toHaveBeenCalled();
    // Paced to the slot after the reserved one, not dropped.
    for (let i = 0; i < 5 && h.delivered.length === 0; i += 1)
      await h.fireNextTimer();
    expect(h.delivered).toHaveLength(1);
    expect(h.now()).toBe(START + 5500);
    // And the card's own send is on the floor for the next notification.
    expect(sendFloor.lastSendAt(deviceId)).toBe(START + 5500);
    await h.publisher.stop();
  });

  test('each time a notification slot holds the card back it counts, so the queue yields it a slot (#2588)', async () => {
    const sendFloor = createNativePushSendFloor();
    const h = await harness({ sendFloor });
    const { deviceId } = await h.pairAndRegister();
    // A notification queue keeps taking the phone's slots.
    sendFloor.record(deviceId, START - 500);
    expect(sendFloor.reserve(deviceId, START)).toBe(START + 2500);
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    // Held back once (by a notification's slot, not its own card).
    expect(sendFloor.takeCardYield(deviceId)).toBe(false);
    // The queue takes the slot the card was waiting for, too.
    expect(sendFloor.reserve(deviceId, START + 2500)).toBe(START + 5500);
    while (h.now() < START + 5500) await h.fireNextTimer();
    expect(h.fetchImpl).not.toHaveBeenCalled();
    // Held back twice: the next slot is the card's.
    expect(sendFloor.takeCardYield(deviceId)).toBe(true);
    for (let i = 0; i < 5 && h.delivered.length === 0; i += 1)
      await h.fireNextTimer();
    expect(h.delivered).toHaveLength(1);
    expect(h.now()).toBe(START + 8500);
    await h.publisher.stop();
  });

  test('held back only by its own last card, the card does not count against notifications (#2588)', async () => {
    const sendFloor = createNativePushSendFloor();
    const deferCard = vi.spyOn(sendFloor, 'deferCard');
    const h = await harness({ sendFloor });
    await h.pairAndRegister();
    const events = sessionEvents('s1', 'running', START);
    h.sessions.set('s1', events);
    h.emit('turn.started');
    await h.settle();
    expect(h.delivered).toHaveLength(1);
    // A change inside the card's own interval: held back, not by a notification.
    h.advance(1000);
    events.push(openRequest('s1', 'req-A', 'approval', START + 1000));
    h.emit('request.opened');
    await h.settle();
    expect(h.delivered).toHaveLength(1);
    expect(deferCard).not.toHaveBeenCalled();
    await h.fireNextTimer();
    expect(h.delivered).toHaveLength(2);
    expect(deferCard).not.toHaveBeenCalled();
    await h.publisher.stop();
  });

  test('a card with nothing left to send clears its hold-backs, so an idle phone is never skipped (#2588)', async () => {
    const sendFloor = createNativePushSendFloor();
    const h = await harness({ sendFloor });
    const { deviceId } = await h.pairAndRegister();
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    expect(h.delivered).toHaveLength(1);
    // Hold-backs counted earlier, for an update that is no longer waiting.
    sendFloor.deferCard(deviceId);
    sendFloor.deferCard(deviceId);
    h.advance(10_000);
    h.emit('turn.started');
    await h.settle();
    // Nothing changed: no card is pending, and the count is gone.
    expect(h.delivered).toHaveLength(1);
    expect(sendFloor.takeCardYield(deviceId)).toBe(false);
    await h.publisher.stop();
  });

  test('a change that reverts inside the send interval leaves no retry timer spinning', async () => {
    const h = await harness();
    await h.pairAndRegister();
    const events = sessionEvents('s1', 'running', START);
    h.sessions.set('s1', events);
    h.emit('turn.started');
    await h.settle();
    // An approval opens (held back by the 3 s interval)…
    h.advance(1000);
    events.push(openRequest('s1', 'req-A', 'approval', START + 1000));
    h.emit('request.opened');
    await h.settle();
    // …and is answered before the interval ends: the card is back to what
    // the phone already has.
    h.advance(1000);
    events.push(
      ev('s1', START + 2000, {
        method: 'request.resolved',
        requestId: 'req-A',
        status: 'approved',
      }),
    );
    h.emit('request.resolved');
    await h.settle();
    const readsBefore = h.listSessions.mock.calls.length;
    let fired = 0;
    while (
      h.liveTimers().some((timer) => timer.at <= START + 2 * 3_600_000) &&
      fired < 100
    ) {
      await h.fireNextTimer();
      fired += 1;
    }
    // Over two simulated hours: the deferred wake, then the one refresh of
    // the live card — not a flush a second.
    expect(fired).toBeLessThanOrEqual(3);
    expect(h.listSessions.mock.calls.length - readsBefore).toBeLessThanOrEqual(
      3,
    );
    await h.publisher.stop();
  });

  test('a finished card whose change reverts arms no timer at all', async () => {
    const h = await harness();
    await h.pairAndRegister();
    h.sessions.set('s1', sessionEvents('s1', 'completed', START - 60_000));
    h.emit('turn.completed');
    await h.settle();
    expect(h.delivered).toHaveLength(1);
    h.advance(1000);
    const briefly = sessionEvents('s2', 'running', START + 1000);
    h.sessions.set('s2', briefly);
    h.emit('turn.started', 's2');
    await h.settle();
    h.advance(1000);
    h.sessions.delete('s2');
    h.emit('turn.aborted', 's2');
    await h.settle();
    let fired = 0;
    while (h.liveTimers().length > 0 && fired < 100) {
      await h.fireNextTimer();
      fired += 1;
    }
    expect(fired).toBeLessThanOrEqual(1);
    expect(h.delivered).toHaveLength(1);
    await h.publisher.stop();
  });

  test('a later failure is a new entry, not the earlier failure it follows', async () => {
    const h = await harness();
    await h.pairAndRegister();
    const events = sessionEvents('s1', 'running', START);
    events.push(
      ev('s1', START, {
        method: 'runtime.error',
        turnId: 'turn-2',
        message: 'first failure',
      }),
    );
    h.sessions.set('s1', events);
    h.emit('runtime.error');
    await h.settle();
    const firstAlert = h.delivered[0]?.card.alert_id;
    expect(h.delivered[0]?.card.alert_title).toBe('Agent failed');

    // An hour later a new turn runs and fails through a state change, with
    // no runtime.error of its own.
    h.advance(60 * 60_000);
    events.push(
      ev('s1', START + 60 * 60_000, {
        method: 'turn.started',
        turnId: 'turn-3',
        prompt: 'try again',
      }),
      ev('s1', START + 60 * 60_000 + 500, {
        method: 'session.state-changed',
        from: 'running',
        to: 'errored',
      }),
    );
    h.emit('session.state-changed');
    await h.settle();
    const latest = h.delivered.at(-1)?.card;
    expect(latest?.activity_line_0).toBe(
      'Failed\tFix the flaky login test\tLogin App',
    );
    expect(latest?.alert_title).toBe('Agent failed');
    expect(latest?.alert_id).not.toBe(firstAlert);
    await h.publisher.stop();
  });

  test('a terminal event from before the latest turn is not this outcome’s entry', () => {
    const events = [
      ev('s1', START, {
        method: 'runtime.error',
        turnId: 'turn-1',
        message: 'earlier failure',
      }),
      ev('s1', START + 60 * 60_000, {
        method: 'turn.started',
        turnId: 'turn-2',
        prompt: 'try again',
      }),
    ];
    const [row] = agentActivityRowsWithEntries(
      [
        {
          sessionId: 's1',
          lifecycleState: 'failed',
          status: 'running',
          isLoaded: true,
        },
      ],
      () => new Map([['s1', events]]),
    );
    // No terminal event of this run: the publisher falls back to the time it
    // observes the failure, rather than dating it an hour back.
    expect(row?.entry).toBeUndefined();
  });

  test('an entry event older than the phase already observed is not trusted', async () => {
    const h = await harness();
    const { registration } = await h.pairAndRegister();
    const cards: Array<Record<string, string>> = [];
    let clock = START;
    let rows: AgentActivitySessionRow[] = [];
    const publisher = wireAgentActivityPublisher({
      eventBus: new EventBus(),
      devicePairing: h.pairing,
      signingKey: h.keys,
      sessionReaderFor: () => ({
        principalId: 'reader',
        listSessions: async () => rows,
      }),
      gateway: GATEWAY,
      logger: { warn: vi.fn() },
      now: () => clock,
      windowMs: 1,
      setTimer: () => () => {},
      fetchImpl: (async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(Buffer.from(init.body as Buffer)));
        cards.push(openCard(body.data.sealed, registration));
        return new Response('{}', { status: 200 });
      }) as unknown as typeof fetch,
    });
    const base = {
      sessionId: 's1',
      title: 'Fix the flaky login test',
      project: 'Login App',
      status: 'running' as const,
      isLoaded: true,
      hasActiveTurn: true,
    };
    rows = [
      {
        ...base,
        lifecycleState: 'running',
        entry: { key: 'turn:2', at: START },
      },
    ];
    publisher.requestFlush();
    await publisher.drain();
    // The session fails; the only terminal event the log offers is from long
    // before the run this publisher watched start.
    clock = START + 60_000;
    rows = [
      {
        ...base,
        lifecycleState: 'failed',
        entry: { key: 'event:old', at: START - 60 * 60_000 },
      },
    ];
    publisher.requestFlush();
    await publisher.drain();
    expect(cards.at(-1)?.activity_line_0).toBe(
      'Failed\tFix the flaky login test\tLogin App',
    );
    expect(cards.at(-1)?.alert_title).toBe('Agent failed');
    await publisher.stop();
    await h.publisher.stop();
  });

  test('a grouped alert is not raised again after a restart or a token rotation', async () => {
    const h = await harness();
    h.sessions.set('s1', sessionEvents('s1', 'approval', START));
    h.sessions.set('s2', sessionEvents('s2', 'input', START - 10));
    const { deviceId, registration } = await h.pairAndRegister();
    h.publisher.requestFlush();
    await h.settle();
    expect(h.delivered[0]?.card.alert_title).toBe('2 agents need you');
    await h.publisher.stop();

    // Token rotation, then a fresh publisher (a restart) over the same home.
    const rotated = h.pairing.setNativePush(
      deviceId,
      {
        token: `fcm-token-${'r'.repeat(60)}`,
        packageName: 'io.kontourai.station',
        platform: 'android',
      },
      registration.stationKey,
    );
    expect(rotated.registrationId).toBe(registration.registrationId);
    const cards: Array<Record<string, string>> = [];
    // A new process: nothing in memory, only what is on disk.
    const reopened = new DevicePairingService({
      homeDir: h.homeDir,
      environmentId: ENVIRONMENT_ID,
    });
    const restarted = wireAgentActivityPublisher({
      eventBus: new EventBus(),
      devicePairing: reopened,
      signingKey: h.keys,
      sessionReaderFor: () => ({
        principalId: 'reader',
        listSessions: h.listSessions,
      }),
      gateway: GATEWAY,
      logger: { warn: vi.fn() },
      now: () => h.now() + 10_000,
      windowMs: 1,
      setTimer: () => () => {},
      fetchImpl: (async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(Buffer.from(init.body as Buffer)));
        cards.push(openCard(body.data.sealed, rotated));
        return new Response('{}', { status: 200 });
      }) as unknown as typeof fetch,
    });
    restarted.requestFlush();
    await restarted.drain();
    expect(cards).toHaveLength(1);
    expect(cards[0]?.alert_id).toBeUndefined();
    await restarted.stop();
  });

  test('a failed session read still re-arms the timer, without spinning it', async () => {
    const h = await harness();
    await h.pairAndRegister();
    h.sessions.set('s1', sessionEvents('s1', 'approval', START));
    h.emit('request.opened');
    await h.settle();
    const refresh = h.liveTimers()[0];
    expect(refresh?.at).toBe(START + 90 * 60_000);
    h.listSessions.mockRejectedValueOnce(new Error('read model down'));
    await h.fireNextTimer();
    const rearmed = h.liveTimers();
    expect(rearmed).toHaveLength(1);
    expect(rearmed[0]?.at).toBeGreaterThanOrEqual(h.now() + 60_000);
    await h.fireNextTimer();
    expect(h.delivered).toHaveLength(2);
    await h.publisher.stop();
  });

  test('a 401 is retried on the timer and does not use up the alert; a 422 is final', async () => {
    const h = await harness({ answers: [401] });
    await h.pairAndRegister();
    h.sessions.set('s1', sessionEvents('s1', 'approval', START));
    h.emit('request.opened');
    await h.settle();
    expect(h.delivered).toHaveLength(0);
    await h.fireNextTimer();
    expect(h.delivered).toHaveLength(1);
    expect(h.delivered[0]?.card.alert_title).toBe('Approval needed');
    await h.publisher.stop();

    const final = await harness({ answers: [422] });
    await final.pairAndRegister();
    final.sessions.set('s1', sessionEvents('s1', 'running', START));
    final.emit('turn.started');
    await final.settle();
    expect(final.fetchImpl).toHaveBeenCalledTimes(1);
    expect(final.liveTimers()).toEqual([]);
    await final.publisher.stop();
  });

  test('an unreadable registration store is not "nobody registered": delivery state survives it', async () => {
    const h = await harness();
    await h.pairAndRegister();
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    const list = vi
      .spyOn(h.pairing, 'listNativePushRegistrations')
      .mockImplementationOnce(() => {
        throw new Error('store unreadable');
      });
    h.advance(5000);
    h.publisher.requestFlush();
    await h.settle();
    list.mockRestore();
    h.advance(5000);
    h.publisher.requestFlush();
    await h.settle();
    // The same card is not re-sent just because one read failed.
    expect(h.delivered).toHaveLength(1);
    await h.publisher.stop();
  });

  test('each phone gets only the sessions its own device may read, one read per principal', async () => {
    let first = '';
    let second = '';
    let third = '';
    const h = await harness({
      principalFor: (deviceId) =>
        deviceId === first
          ? { principalId: 'principal-a', sessionIds: ['s1'] }
          : deviceId === second
            ? { principalId: 'principal-b', sessionIds: ['s2'] }
            : deviceId === third
              ? { principalId: 'principal-a', sessionIds: ['s1'] }
              : null,
    });
    first = (await h.pairAndRegister('A')).deviceId;
    second = (await h.pairAndRegister('B', `fcm-token-${'b'.repeat(60)}`))
      .deviceId;
    third = (await h.pairAndRegister('C', `fcm-token-${'c'.repeat(60)}`))
      .deviceId;
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.sessions.set('s2', sessionEvents('s2', 'approval', START));
    h.emit('turn.started');
    await h.settle();
    const byToken = new Map(h.delivered.map((d) => [d.token, d.card]));
    expect(byToken.get(TOKEN)?.activity_active_count).toBe('1');
    expect(byToken.get(TOKEN)?.activity_phase).toBe('running');
    expect(byToken.get(TOKEN)?.alert_id).toBeUndefined();
    expect(byToken.get(`fcm-token-${'b'.repeat(60)}`)?.activity_phase).toBe(
      'waiting_for_approval',
    );
    expect(byToken.get(`fcm-token-${'c'.repeat(60)}`)?.activity_phase).toBe(
      'running',
    );
    // Two principals, two reads — the third device shares principal-a's.
    expect(h.listSessions).toHaveBeenCalledTimes(2);
    await h.publisher.stop();
  });

  test("one principal's failed read skips only its phones, and they are retried in a minute", async () => {
    let first = '';
    let second = '';
    const failing = new Set<string>();
    const h = await harness({
      principalFor: (deviceId) =>
        deviceId === first
          ? { principalId: 'principal-a', sessionIds: ['s1'] }
          : deviceId === second
            ? { principalId: 'principal-b', sessionIds: ['s1'] }
            : null,
      failingPrincipals: failing,
    });
    first = (await h.pairAndRegister('A')).deviceId;
    second = (await h.pairAndRegister('B', `fcm-token-${'b'.repeat(60)}`))
      .deviceId;
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    failing.add('principal-a');
    h.emit('turn.started');
    await h.settle();
    // B's card went out although A's read failed first.
    expect(h.delivered.map((d) => d.token)).toEqual([
      `fcm-token-${'b'.repeat(60)}`,
    ]);
    const retry = h.liveTimers().sort((a, b) => a.at - b.at)[0];
    expect(retry?.at).toBe(START + 60_000);
    failing.clear();
    await h.fireNextTimer();
    expect(h.delivered.map((d) => d.token)).toContain(TOKEN);
    await h.publisher.stop();
  });

  test('a device whose reader cannot be resolved skips only that phone', async () => {
    let first = '';
    const h = await harness({
      principalFor: (deviceId) => {
        if (deviceId === first) throw new Error('corrupt device record');
        return { principalId: 'principal-b', sessionIds: ['s1'] };
      },
    });
    first = (await h.pairAndRegister('A')).deviceId;
    await h.pairAndRegister('B', `fcm-token-${'b'.repeat(60)}`);
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    expect(h.delivered.map((d) => d.token)).toEqual([
      `fcm-token-${'b'.repeat(60)}`,
    ]);
    await h.publisher.stop();
  });

  test('a failed read keeps a longer backoff and warns once per failure spell', async () => {
    const failing = new Set<string>();
    const h = await harness({
      principalFor: () => ({ principalId: 'principal-a', sessionIds: ['s1'] }),
      failingPrincipals: failing,
      answers: [503, 503, 503, 503],
    });
    await h.pairAndRegister();
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    // Four failed sends: the next send may not happen for 5 s x 3^3 = 135 s.
    await h.fireNextTimer();
    await h.fireNextTimer();
    await h.fireNextTimer();
    const attempts = h.fetchImpl.mock.calls.length;
    expect(attempts).toBe(4);
    const backoffAt = Math.min(...h.liveTimers().map((t) => t.at));
    failing.add('principal-a');
    h.emit('turn.started');
    await h.settle();
    h.emit('turn.started');
    await h.settle();
    // The read recovers at the stalled-read retry (60 s), but the phone's own
    // backoff still stands: no send before it.
    failing.clear();
    await h.fireNextTimer();
    expect(h.fetchImpl.mock.calls.length).toBe(attempts);
    while (h.liveTimers().some((t) => t.at <= backoffAt))
      await h.fireNextTimer();
    expect(h.fetchImpl.mock.calls.length).toBeGreaterThan(attempts);
    const readWarnings = h.warn.mock.calls.filter(
      (call) => call[0] === 'agent-activity: session read failed',
    );
    expect(readWarnings).toHaveLength(1);
    await h.publisher.stop();
  });

  test('a first flush that reads nothing is looked at again, with no device state yet', async () => {
    const h = await harness({
      principalFor: () => ({ principalId: 'principal-a', sessionIds: ['s1'] }),
      failingPrincipals: new Set(['principal-a']),
    });
    await h.pairAndRegister();
    h.emit('turn.started');
    await h.settle();
    const armed = h.liveTimers();
    expect(armed).toHaveLength(1);
    expect(armed[0]?.at).toBe(START + 60_000);
    await h.publisher.stop();
  });

  test('a registered device that may no longer read sessions is sent nothing', async () => {
    const h = await harness({ principalFor: () => null });
    await h.pairAndRegister();
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    expect(h.fetchImpl).not.toHaveBeenCalled();
    expect(h.liveTimers()).toEqual([]);
    await h.publisher.stop();
  });

  test('a phone that unregisters and registers again gets the card again', async () => {
    const h = await harness();
    const { deviceId, registration } = await h.pairAndRegister();
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    h.pairing.clearNativePush(deviceId);
    const again = h.pairing.setNativePush(
      deviceId,
      {
        token: TOKEN,
        packageName: 'io.kontourai.station',
        platform: 'android',
      },
      registration.stationKey,
    );
    h.registered.set(again.registrationId, again);
    h.advance(5000);
    h.publisher.requestFlush();
    await h.settle();
    expect(h.delivered).toHaveLength(2);
    expect(h.delivered[1]?.data.device_id).toBe(again.registrationId);
    await h.publisher.stop();
  });

  test('the listener never throws, whatever fails underneath', async () => {
    const h = await harness({ answers: [new Error('ECONNRESET')] });
    await h.pairAndRegister();
    const subscribe = vi.spyOn(EventBus.prototype, 'subscribe');
    const bus = new EventBus();
    const publisher = wireAgentActivityPublisher({
      eventBus: bus,
      devicePairing: {
        listNativePushRegistrations: () => {
          throw new Error('registry unreadable');
        },
        clearNativePush: () => {},
        recordNativePushAlerts: () => {},
        updateNativePushLiveActivity: () => {},
        recordNativePushCardShown: () => {},
        onDeviceAccessChanged: () => () => {},
        environmentId: () => ENVIRONMENT_ID,
      },
      signingKey: h.keys,
      sessionReaderFor: () => ({
        principalId: 'reader',
        listSessions: async () => [],
      }),
      gateway: GATEWAY,
      logger: { warn: vi.fn() },
      windowMs: 1,
      setTimer: () => () => {},
    });
    const listener = subscribe.mock.calls.at(-1)?.[0];
    subscribe.mockRestore();
    expect(listener).toBeTypeOf('function');
    expect(() =>
      listener?.({
        event: SERVER_EVENTS.ORCHESTRATION_EVENT,
        data: { event: { method: 'turn.started', threadId: 's1' } },
      }),
    ).not.toThrow();
    expect(() =>
      listener?.({ event: SERVER_EVENTS.ORCHESTRATION_EVENT, data: undefined }),
    ).not.toThrow();
    await publisher.stop();

    // Network errors and a failing session read are logged, not thrown.
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    h.emit('turn.started');
    await h.settle();
    expect(h.warn).toHaveBeenCalledWith(
      'agent-activity: gateway request failed',
      { error: 'ECONNRESET' },
    );
    h.listSessions.mockRejectedValueOnce(new Error('read model down'));
    h.emit('turn.completed');
    await expect(h.settle()).resolves.toBeUndefined();
    expect(h.warn).toHaveBeenCalledWith('agent-activity: session read failed', {
      error: 'read model down',
    });
    await h.publisher.stop();
  });

  test('hosted mode does not subscribe', () => {
    const bus = new EventBus();
    const subscribe = vi.spyOn(bus, 'subscribe');
    wireAgentActivityPublisher({
      eventBus: bus,
      devicePairing: {
        listNativePushRegistrations: () => [],
        clearNativePush: () => {},
        recordNativePushAlerts: () => {},
        updateNativePushLiveActivity: () => {},
        recordNativePushCardShown: () => {},
        onDeviceAccessChanged: () => () => {},
        environmentId: () => ENVIRONMENT_ID,
      },
      signingKey: { read: () => null },
      sessionReaderFor: () => ({
        principalId: 'reader',
        listSessions: async () => [],
      }),
      gateway: GATEWAY,
      logger: { warn: vi.fn() },
      enabled: false,
    });
    expect(subscribe).not.toHaveBeenCalled();
  });
});

describe('agent-activity publisher: a device narrowed below read access (#2517)', () => {
  const READ_ONLY = ['orchestration:read'] as const;
  const NO_READ = ['inference:invoke'] as const;
  const operator = { kind: 'presented-credential' } as const;

  function stored(h: Awaited<ReturnType<typeof harness>>, deviceId: string) {
    return h.pairing
      .listNativePushRegistrations()
      .find((entry) => entry.deviceId === deviceId)?.registration;
  }

  /**
   * A new process over the same home: nothing in memory, only what is on
   * disk. Its boot flush is the only thing that runs.
   */
  function restart(h: Awaited<ReturnType<typeof harness>>) {
    const reopened = new DevicePairingService({
      homeDir: h.homeDir,
      environmentId: ENVIRONMENT_ID,
    });
    const cards: Array<Record<string, string>> = [];
    const boot: Array<() => void> = [];
    const publisher = wireAgentActivityPublisher({
      eventBus: new EventBus(),
      devicePairing: reopened,
      signingKey: h.keys,
      sessionReaderFor: pairingReader(() => reopened, h.sessions),
      gateway: GATEWAY,
      logger: { warn: vi.fn() },
      now: () => h.now() + 10_000,
      windowMs: 1,
      setTimer: (fn) => {
        boot.push(fn);
        return () => {};
      },
      fetchImpl: (async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(Buffer.from(init.body as Buffer)));
        const registration = [...h.registered.values()].find(
          (entry) => entry.registrationId === body.data.device_id,
        );
        if (!registration) throw new Error('card for an unknown registration');
        cards.push(openCard(body.data.sealed, registration));
        return new Response('{}', { status: 200 });
      }) as unknown as typeof fetch,
    });
    return {
      reopened,
      publisher,
      cards,
      async boot() {
        for (const fn of boot.splice(0)) fn();
        await publisher.drain();
      },
    };
  }

  test('the scope change itself sends the final empty card, with no other event', async () => {
    const h = await harness({ readerFromPairing: true });
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    const { deviceId } = await h.pairAndRegister();
    h.emit('turn.started');
    await h.settle();
    expect(h.delivered).toHaveLength(1);
    expect(h.delivered[0]?.card.activity_line_0).toBeDefined();
    expect(stored(h, deviceId)?.cardShown).toBe(true);

    h.advance(5000);
    h.pairing.setDeviceScope(deviceId, [...NO_READ], operator);
    await h.settle();
    expect(h.delivered).toHaveLength(2);
    const last = h.delivered[1]?.card;
    expect(last?.active).toBe('false');
    expect(last?.activity_line_0).toBeUndefined();
    expect(last?.activity_active_count).toBe('0');
    // The phone now shows nothing, and that is durable.
    expect(stored(h, deviceId)?.cardShown).toBeUndefined();

    // Nothing after that, whatever happens.
    h.advance(5000);
    h.emit('turn.completed');
    await h.settle();
    expect(h.delivered).toHaveLength(2);
    await h.publisher.stop();
  });

  test('a narrowing inside the send interval is paced, not dropped', async () => {
    const h = await harness({ readerFromPairing: true });
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    const { deviceId } = await h.pairAndRegister();
    h.emit('turn.started');
    await h.settle();
    h.advance(1000);
    h.pairing.setDeviceScope(deviceId, [...NO_READ], operator);
    await h.settle();
    // Inside the three-second floor: held back, with a timer for it.
    expect(h.delivered).toHaveLength(1);
    await h.fireNextTimer();
    expect(h.now()).toBe(START + 3000);
    expect(h.delivered).toHaveLength(2);
    expect(h.delivered[1]?.card.activity_line_0).toBeUndefined();
    await h.publisher.stop();
  });

  test('a restart between the narrowing and its flush still sends the final empty card', async () => {
    const h = await harness({ readerFromPairing: true });
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    const { deviceId } = await h.pairAndRegister();
    h.emit('turn.started');
    await h.settle();
    expect(h.delivered).toHaveLength(1);
    // The process goes away before any flush can follow the narrowing.
    await h.publisher.stop();
    h.pairing.setDeviceScope(deviceId, [...NO_READ], operator);

    const first = restart(h);
    await first.boot();
    expect(first.cards).toHaveLength(1);
    expect(first.cards[0]?.active).toBe('false');
    expect(first.cards[0]?.activity_line_0).toBeUndefined();
    expect(
      first.reopened
        .listNativePushRegistrations()
        .find((entry) => entry.deviceId === deviceId)?.registration.cardShown,
    ).toBeUndefined();
    await first.publisher.stop();

    // Once only: the next process sends it nothing.
    const second = restart(h);
    await second.boot();
    expect(second.cards).toEqual([]);
    await second.publisher.stop();
  });

  test('a device that never showed a row is sent no empty card, before or after a restart', async () => {
    const h = await harness({ readerFromPairing: true });
    // Registered while nothing was running: it was only ever sent an empty
    // card.
    const quiet = await h.pairAndRegister('Quiet');
    const never = await h.pairAndRegister(
      'Never',
      `fcm-token-${'n'.repeat(60)}`,
    );
    h.publisher.requestFlush();
    await h.settle();
    expect(h.delivered).toHaveLength(2);
    expect(h.delivered.every((d) => d.card.activity_line_0 === undefined)).toBe(
      true,
    );
    expect(stored(h, quiet.deviceId)?.cardShown).toBeUndefined();
    await h.publisher.stop();
    h.pairing.setDeviceScope(quiet.deviceId, [...NO_READ], operator);
    h.pairing.setDeviceScope(never.deviceId, [...NO_READ], operator);

    const after = restart(h);
    await after.boot();
    expect(after.cards).toEqual([]);
    await after.publisher.stop();

    // In process too: registered, narrowed, and never sent anything.
    const fresh = await harness({ readerFromPairing: true });
    fresh.sessions.set('s1', sessionEvents('s1', 'running', START));
    const { deviceId } = await fresh.pairAndRegister();
    fresh.pairing.setDeviceScope(deviceId, [...NO_READ], operator);
    await fresh.settle();
    expect(fresh.fetchImpl).not.toHaveBeenCalled();
    await fresh.publisher.stop();
  });

  test('only a card the phone accepted changes the persisted bit', async () => {
    // A refused final empty card: the phone still shows rows.
    const h = await harness({ readerFromPairing: true, answers: [200, 422] });
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    const { deviceId } = await h.pairAndRegister();
    h.emit('turn.started');
    await h.settle();
    expect(stored(h, deviceId)?.cardShown).toBe(true);
    h.advance(5000);
    h.pairing.setDeviceScope(deviceId, [...NO_READ], operator);
    await h.settle();
    expect(h.fetchImpl).toHaveBeenCalledTimes(2);
    expect(h.delivered).toHaveLength(1);
    expect(stored(h, deviceId)?.cardShown).toBe(true);
    await h.publisher.stop();

    // A refused card with rows: the phone never showed one.
    const refused = await harness({ readerFromPairing: true, answers: [422] });
    refused.sessions.set('s1', sessionEvents('s1', 'running', START));
    const other = await refused.pairAndRegister();
    refused.emit('turn.started');
    await refused.settle();
    expect(refused.fetchImpl).toHaveBeenCalledTimes(1);
    expect(refused.delivered).toEqual([]);
    expect(stored(refused, other.deviceId)?.cardShown).toBeUndefined();
    await refused.publisher.stop();
  });

  test('widening sends no spurious empty card, and re-widening restores the real card', async () => {
    const h = await harness({ readerFromPairing: true });
    h.sessions.set('s1', sessionEvents('s1', 'running', START));
    const { deviceId } = await h.pairAndRegister();
    h.pairing.setDeviceScope(deviceId, [...READ_ONLY], operator);
    await h.settle();
    expect(h.delivered).toHaveLength(1);
    expect(h.delivered[0]?.card.activity_line_0).toBeDefined();

    // Widened while it could already read: the card is unchanged, not re-sent.
    h.advance(5000);
    h.pairing.setDeviceScope(
      deviceId,
      [...READ_ONLY, 'inference:invoke'],
      operator,
    );
    await h.settle();
    expect(h.delivered).toHaveLength(1);

    // Narrowed, then given read back: the second send is the real card.
    h.pairing.setDeviceScope(deviceId, [...NO_READ], operator);
    await h.settle();
    expect(h.delivered).toHaveLength(2);
    h.advance(5000);
    h.pairing.setDeviceScope(deviceId, [...READ_ONLY], operator);
    await h.settle();
    expect(h.delivered).toHaveLength(3);
    expect(h.delivered[2]?.card.activity_line_0).toBeDefined();
    expect(h.delivered[2]?.card.active).toBe('true');
    expect(stored(h, deviceId)?.cardShown).toBe(true);
    await h.publisher.stop();
  });
});

describe('resolvePushGatewayConfig', () => {
  test('defaults to the Kontour gateway', () => {
    expect(resolvePushGatewayConfig({})).toEqual({
      sendUrl: 'https://push.kontourai.io/v1/fcm/send',
      liveActivityUrl: 'https://push.kontourai.io/v1/apns/live-activity',
      channelsUrl: 'https://push.kontourai.io/v1/apns/channels',
      alertUrl: 'https://push.kontourai.io/v1/apns/alert',
      audience: 'https://push.kontourai.io',
    });
  });

  test('accepts a bare https origin', () => {
    expect(
      resolvePushGatewayConfig({
        STATION_PUSH_GATEWAY_URL: 'https://push.example.test/',
      }),
    ).toEqual({
      sendUrl: 'https://push.example.test/v1/fcm/send',
      liveActivityUrl: 'https://push.example.test/v1/apns/live-activity',
      channelsUrl: 'https://push.example.test/v1/apns/channels',
      alertUrl: 'https://push.example.test/v1/apns/alert',
      audience: 'https://push.example.test',
    });
  });

  test.each([
    'http://push.example.test',
    'not a url',
    'https://user:pass@push.example.test',
    'https://push.example.test/some/path',
    'https://push.example.test/?x=1',
    'https://push.example.test/#frag',
  ])('refuses %s', (value) => {
    expect(
      resolvePushGatewayConfig({ STATION_PUSH_GATEWAY_URL: value }),
    ).toBeNull();
  });
});

/**
 * The phone card and the "finished" push agree on one finish per completion
 * episode, sent after its confirmation window. The REAL turn-completion
 * producer writes the episodes (`finished-alert-episodes.ts`) the REAL
 * publisher reads, on one bus and one clock, as the runtime composes them
 * (runtime-route-support.ts), and every card is opened as the phone opens it.
 */
describe('one "Agent finished" per completion episode', () => {
  async function episodeWorld() {
    const sendFloor = createNativePushSendFloor();
    // The runtime's own reader: device scope, episodes, delegated children.
    const h = await harness({
      sendFloor,
      readerFromPairing: true,
      finishFromRuntime: true,
    });
    const { deviceId } = await h.pairAndRegister();
    const recordsHome = join(h.homeDir, 'notification-records');
    mkdirSync(recordsHome);
    const notifications = new NotificationService(
      h.eventBus,
      recordsHome,
      999_999,
    );
    const producerWarn = vi.fn();
    await notifications.start();
    const holds = new Set<string>();
    const delegated = new Set<string>();
    const unwire = wireTurnCompletionNotifications(
      h.eventBus,
      {
        isReadOnlyAttachedSession: () => false,
        isEphemeralSession: () => false,
        resolveSessionPresenceSubject: () =>
          orchestrationStreamPresenceSubjectForSession('owner-1'),
        readFinishedAlertHold: (threadId) =>
          holds.has(threadId) ? ['child-agent'] : [],
        isDelegatedChildSession: (threadId) => delegated.has(threadId),
      },
      notifications,
      { warn: producerWarn },
      { episodes: h.episodes, setTimer: h.setTimer, now: h.now },
    );
    // As the runtime composes them.
    const offEpisodes = h.episodes.subscribe(() => h.publisher.requestFlush());
    const settle = async () => {
      for (let round = 0; round < 3; round += 1) {
        await notifications.drainAsyncDispatch();
        await h.settle();
      }
    };
    /** Appends to the session's log and publishes it, as the runtime does. */
    const push = async (threadId: string, fields: Record<string, unknown>) => {
      const event = ev(threadId, h.now(), fields);
      h.sessions.get(threadId)?.push(event);
      h.eventBus.emit(SERVER_EVENTS.ORCHESTRATION_EVENT, { event });
      await settle();
      return event;
    };
    /** Runs every timer due within `ms`, in order, then moves the clock. */
    const runFor = async (ms: number) => {
      const until = h.now() + ms;
      for (let fired = 0; fired < 1_000; fired += 1) {
        const due = h.liveTimers().some((timer) => timer.at <= until);
        if (!due) break;
        await h.fireNextTimer();
        await settle();
      }
      if (until > h.now()) h.advance(until - h.now());
      await settle();
    };
    const alerts = () =>
      h.delivered
        .filter((entry) => entry.card.alert_title !== undefined)
        .map((entry) => entry.card.alert_title);
    const records = async () =>
      (await notifications.list()).filter(
        (record) => record.source === 'turn-completion',
      );
    const lastPhase = () => h.delivered.at(-1)?.card.activity_phase;
    const dispose = async () => {
      // Every finish above was written: none failed on the way.
      expect(producerWarn).not.toHaveBeenCalled();
      offEpisodes();
      unwire();
      await notifications.shutdown();
      await h.publisher.stop();
    };
    return {
      h,
      deviceId,
      sendFloor,
      holds,
      delegated,
      notifications,
      producerWarn,
      push,
      runFor,
      alerts,
      records,
      lastPhase,
      dispose,
    };
  }

  test('a finished turn reads Running through its confirmation window, then alerts exactly once', async () => {
    const w = await episodeWorld();
    w.h.sessions.set('s1', sessionEvents('s1', 'running', START));
    w.h.publisher.requestFlush();
    await w.runFor(0);
    expect(w.lastPhase()).toBe('running');

    await w.push('s1', { method: 'turn.completed', turnId: 'turn-2' });
    await w.runFor(FINISHED_ALERT_CONFIRM_MS - 1);
    // Not yet confirmed: no record, and the card neither reads Done nor
    // alerts.
    expect(await w.records()).toEqual([]);
    expect(w.lastPhase()).toBe('running');
    expect(w.alerts()).toEqual([]);

    await w.runFor(1 + NATIVE_PUSH_MIN_SEND_INTERVAL_MS);
    expect(await w.records()).toHaveLength(1);
    expect(w.lastPhase()).toBe('completed');
    expect(w.alerts()).toEqual(['Agent finished']);

    // Later refreshes of the same Done never alert again.
    w.h.publisher.requestFlush();
    await w.runFor(60_000);
    expect(w.alerts()).toEqual(['Agent finished']);
    await w.dispose();
  });

  // The card owns the phone's alert: a turn the engine stopped at its output
  // limit keeps the completed phase but must not be announced as finished.
  test('a reply cut off at the output limit reads Cut off on the card and alerts as Reply cut off, with the cut-off record', async () => {
    const w = await episodeWorld();
    w.h.sessions.set('s1', sessionEvents('s1', 'running', START));
    await w.push('s1', {
      method: 'turn.completed',
      turnId: 'turn-2',
      finishReason: 'max-tokens',
    });
    await w.runFor(
      FINISHED_ALERT_CONFIRM_MS + NATIVE_PUSH_MIN_SEND_INTERVAL_MS,
    );

    expect(w.lastPhase()).toBe('completed');
    expect(w.h.delivered.at(-1)?.card.activity_line_0?.split('\t')[0]).toBe(
      'Cut off',
    );
    expect(w.alerts()).toEqual(['Reply cut off']);
    expect(await w.records()).toEqual([
      expect.objectContaining({ title: "Your agent's reply was cut off" }),
    ]);
    await w.dispose();
  });

  test('a user turn and the provider reply that follows it are one finish, on the card and in the record', async () => {
    const w = await episodeWorld();
    w.h.sessions.set('s1', sessionEvents('s1', 'running', START));
    await w.push('s1', { method: 'turn.completed', turnId: 'turn-2' });
    await w.runFor(2_000);
    // Claude opens its own turn after a background child settled.
    const provider = { trigger: 'provider' };
    await w.push('s1', {
      method: 'turn.started',
      turnId: 'turn-3',
      metadata: provider,
    });
    await w.runFor(10_000);
    await w.push('s1', {
      method: 'turn.completed',
      turnId: 'turn-3',
      metadata: provider,
    });
    await w.runFor(
      FINISHED_ALERT_CONFIRM_MS + NATIVE_PUSH_MIN_SEND_INTERVAL_MS,
    );

    expect(w.alerts()).toEqual(['Agent finished']);
    expect(await w.records()).toEqual([
      expect.objectContaining({
        title: 'Your agent finished',
        metadata: expect.objectContaining({ turnId: 'turn-3' }),
      }),
    ]);
    await w.dispose();
  });

  test('a finish held past the alert window alerts once on release, even when the send waits on the floor', async () => {
    const w = await episodeWorld();
    w.h.sessions.set('s1', sessionEvents('s1', 'running', START));
    w.holds.add('s1');
    await w.push('s1', { method: 'turn.completed', turnId: 'turn-2' });
    // A subagent runs for ten minutes: Running throughout, no alert.
    await w.runFor(10 * 60_000);
    expect(w.lastPhase()).toBe('running');
    expect(w.alerts()).toEqual([]);

    // It settles: the next recheck opens the window.
    w.holds.delete('s1');
    await w.push('s1', { method: 'child-work.updated' });
    await w.runFor(FINISHED_ALERT_CONFIRM_MS - 10);
    expect(w.alerts()).toEqual([]);
    // A Station notification took this phone's send slot just before the
    // release: the card waits out the floor and is read again before it
    // goes. That read must still date the Done from the release.
    w.sendFloor.record(w.deviceId, w.h.now());
    await w.runFor(10);
    expect(await w.records()).toHaveLength(1);
    await w.runFor(NATIVE_PUSH_MIN_SEND_INTERVAL_MS * 2);
    expect(w.lastPhase()).toBe('completed');
    expect(w.alerts()).toEqual(['Agent finished']);
    await w.dispose();
  });

  test('a hold that releases with no event on the bus updates the card by the next recheck', async () => {
    const w = await episodeWorld();
    w.h.sessions.set('s1', sessionEvents('s1', 'running', START));
    w.holds.add('s1');
    await w.push('s1', { method: 'turn.completed', turnId: 'turn-2' });
    await w.runFor(30_000);
    expect(w.lastPhase()).toBe('running');
    // Claude's follow-up-pending fact expires: nothing is published.
    w.holds.delete('s1');
    await w.runFor(
      FINISHED_ALERT_RECHECK_MS +
        FINISHED_ALERT_CONFIRM_MS +
        NATIVE_PUSH_MIN_SEND_INTERVAL_MS,
    );
    expect(w.lastPhase()).toBe('completed');
    expect(w.alerts()).toEqual(['Agent finished']);
    await w.dispose();
  });

  test('only the released finish alerts: a later successful exit adds no second alert, and a Done the producer never released adds none', async () => {
    const w = await episodeWorld();
    w.h.sessions.set('s1', sessionEvents('s1', 'running', START));
    await w.push('s1', { method: 'turn.completed', turnId: 'turn-2' });
    await w.runFor(
      FINISHED_ALERT_CONFIRM_MS + NATIVE_PUSH_MIN_SEND_INTERVAL_MS,
    );
    expect(w.alerts()).toEqual(['Agent finished']);
    // The session then exits cleanly: still the same one finish.
    await w.push('s1', { method: 'session.exited', exitCode: 0 });
    await w.runFor(NATIVE_PUSH_MIN_SEND_INTERVAL_MS * 2);
    expect(w.lastPhase()).toBe('completed');
    expect(w.alerts()).toEqual(['Agent finished']);

    // A second session ends with no turn terminal the producer released.
    w.h.sessions.set('s2', sessionEvents('s2', 'running', START));
    await w.push('s2', { method: 'session.exited', exitCode: 0 });
    await w.runFor(NATIVE_PUSH_MIN_SEND_INTERVAL_MS * 2);
    expect(w.alerts()).toEqual(['Agent finished']);
    expect(await w.records()).toHaveLength(1);
    await w.dispose();
  });

  test('a provider turn that closes without a result after a held finish still lets that finish alert once', async () => {
    const w = await episodeWorld();
    w.h.sessions.set('s1', sessionEvents('s1', 'running', START));
    w.holds.add('s1');
    await w.push('s1', { method: 'turn.completed', turnId: 'turn-2' });
    await w.runFor(10_000);
    // Claude opens its own turn, which then closes with no result of its
    // own: the card's Done now derives from that later terminal.
    const provider = { trigger: 'provider' };
    await w.push('s1', {
      method: 'turn.started',
      turnId: 'turn-3',
      metadata: provider,
    });
    await w.push('s1', {
      method: 'turn.completed',
      turnId: 'turn-3',
      finishReason: 'other',
      metadata: { ...provider, closedWithoutResult: 'session-ended' },
    });
    w.holds.delete('s1');
    await w.push('s1', { method: 'child-work.updated' });
    await w.runFor(
      FINISHED_ALERT_CONFIRM_MS + NATIVE_PUSH_MIN_SEND_INTERVAL_MS * 2,
    );
    expect(await w.records()).toHaveLength(1);
    expect(w.lastPhase()).toBe('completed');
    expect(w.alerts()).toEqual(['Agent finished']);
    await w.dispose();
  });

  test('a finish whose tag another producer already owns reads Done on the card without an "Agent finished"', async () => {
    const w = await episodeWorld();
    w.h.sessions.set('s1', sessionEvents('s1', 'running', START));
    await w.notifications.schedule('scheduler', {
      category: 'turn-completed',
      title: 'Not this producer',
      body: 'A colliding record',
      dedupeTag: 'turn-completion:s1:turn-2',
    } as never);
    await w.push('s1', { method: 'turn.completed', turnId: 'turn-2' });
    await w.runFor(
      FINISHED_ALERT_CONFIRM_MS + NATIVE_PUSH_MIN_SEND_INTERVAL_MS * 2,
    );
    expect(w.producerWarn).toHaveBeenCalledWith(
      'turn-completion: a finished alert cannot be written; its tag belongs to another producer',
      expect.anything(),
    );
    w.producerWarn.mockClear();
    expect(w.lastPhase()).toBe('completed');
    expect(w.alerts()).toEqual([]);
    expect(await w.records()).toEqual([]);
    await w.dispose();
  });

  test('a delegated child reads Done but raises no "Agent finished"; its failure still alerts', async () => {
    const w = await episodeWorld();
    w.delegated.add('s1');
    w.h.quiet.add('s1');
    w.h.sessions.set('s1', sessionEvents('s1', 'running', START));
    await w.push('s1', { method: 'turn.completed', turnId: 'turn-2' });
    await w.runFor(
      FINISHED_ALERT_CONFIRM_MS + NATIVE_PUSH_MIN_SEND_INTERVAL_MS,
    );
    expect(w.lastPhase()).toBe('completed');
    expect(w.alerts()).toEqual([]);
    expect(await w.records()).toEqual([]);

    await w.push('s1', { method: 'turn.started', turnId: 'turn-3' });
    await w.runFor(NATIVE_PUSH_MIN_SEND_INTERVAL_MS);
    await w.push('s1', {
      method: 'runtime.error',
      turnId: 'turn-3',
      message: 'boom',
    });
    await w.runFor(NATIVE_PUSH_MIN_SEND_INTERVAL_MS);
    expect(w.alerts()).toEqual(['Agent failed']);
    await w.dispose();
  });
});
