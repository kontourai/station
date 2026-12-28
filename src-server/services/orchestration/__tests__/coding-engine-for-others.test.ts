import { describe, expect, test } from 'vitest';
import { LOCAL_OPERATOR_PRINCIPAL_ID } from '../../identity/principal-resolver.js';
import {
  assertEngineRunAllowed,
  CONNECTED_STATIONS_HAVE_THEIR_OWN_RULE,
  ENGINE_OWNER_ONLY_CODE,
  ENGINE_OWNER_ONLY_REASON,
  EngineOwnerOnlyError,
  engineRunRefusal,
} from '../coding-engine-for-others.js';
import { StationItself } from '../station-itself.js';

const OWNER = LOCAL_OPERATOR_PRINCIPAL_ID;
const MEMBER = 'human:tailscale-serve:member@example.test';
const STATION = 'station:peer-station';

describe('whose access has ended', () => {
  const accessState = (id: string) =>
    id === 'station:unknown'
      ? ('waits' as const)
      : id === 'station:gone' || id === OWNERS_PHONE
        ? ('ended' as const)
        : ('stands' as const);
  const OWNERS_PHONE = 'human:device:old-phone';
  const isOwner = (id: string | undefined) =>
    id === 'human:local:operator' || id === OWNERS_PHONE;
  const refusal = (askerId: string | undefined, readerId: string) =>
    engineRunRefusal({
      provider: 'codex',
      askerId,
      readerId,
      isOwner,
      accessState,
    })?.code;

  test('Station starts nothing for a Station that is gone; one that stands goes on', () => {
    expect(refusal(undefined, 'station:gone')).toBe('access_ended');
    expect(refusal('station:gone', 'station:gone')).toBe('access_ended');
    expect(refusal(undefined, 'station:here')).toBeUndefined();
    // Not known is no reason to start either.
    expect(refusal(undefined, 'station:unknown')).toBe('access_ended');
  });

  test('while the owner is still asked whose a device is, Station starts nothing for it by itself, on no engine', () => {
    const run = (
      askerId: string | undefined,
      provider: string,
      sentByStation = false,
    ) =>
      engineRunRefusal({
        provider,
        askerId,
        sentByStation,
        readerId: 'human:device:asked',
        reachesComputer: false,
        isOwner,
        accessState: () => 'waits',
      });
    for (const provider of ['codex', 'station-agent'])
      for (const refused of [
        run(undefined, provider),
        // In the device's name, as a queued continuation is sent.
        run('human:device:asked', provider, true),
      ])
        expect(refused?.reason, provider).toContain('Not started');
    // Whoever writes there in person meets the rule for people, as before.
    expect(run('human:device:asked', 'station-agent')).toBeUndefined();
    expect(run('human:device:asked', 'codex')?.code).toBe('engine_owner_only');
  });

  test.each(['ended', 'waits'] as const)(
    'a login whose access is “%s” gets nothing from Station by itself; whoever writes under it now meets the rule for people',
    (state) => {
      const run = (askerId?: string, sentByStation = false) =>
        engineRunRefusal({
          provider: 'station-agent',
          askerId,
          sentByStation,
          readerId: MEMBER,
          reachesComputer: false,
          isOwner,
          accessState: () => state,
        })?.code;
      expect(run()).toBe('access_ended');
      expect(run(MEMBER, true)).toBe('access_ended');
      expect(run(MEMBER)).toBeUndefined();
    },
  );

  test('for a phone the owner is asked about Station starts nothing by itself, also while it still counts as theirs; the phone goes on', () => {
    const run = (askerId?: string, sentByStation = false) =>
      engineRunRefusal({
        provider: 'codex',
        askerId,
        sentByStation,
        readerId: OWNERS_PHONE,
        isOwner,
        accessState: (id) => (id === OWNERS_PHONE ? 'waits' : undefined),
      })?.reason;
    expect(run()).toContain('Not started');
    expect(run('human:local:operator', true)).toContain('Not started');
    expect(run(OWNERS_PHONE, true)).toContain('Not started');
    expect(run(OWNERS_PHONE)).toBeUndefined();
    expect(run('human:local:operator')).toBeUndefined();
  });

  test('a removed device of the owner’s leaves their chats as they are', () => {
    expect(refusal(undefined, OWNERS_PHONE)).toBeUndefined();
  });
});

describe('a run for someone who is not the owner starts no coding engine here', () => {
  test.each([
    ['the owner asks in their own chat', 'claude', OWNER, OWNER, true],
    ['Station itself, for the owner’s chat', 'codex', undefined, OWNER, true],
    ['a member asks in their own chat', 'claude', MEMBER, MEMBER, false],
    ['the owner asks in a member’s chat', 'codex', OWNER, MEMBER, false],
    ['a member asks in the owner’s chat', 'acp', MEMBER, OWNER, false],
    // Decided where Stations are connected (`CONNECTED_STATIONS_HAVE_THEIR_OWN_RULE`).
    ['a connected Station’s work', 'claude', STATION, STATION, true],
    [
      'a connected Station asks in the owner’s chat',
      'codex',
      STATION,
      OWNER,
      true,
    ],
    [
      'a connected Station asks in a member’s chat',
      'codex',
      STATION,
      MEMBER,
      false,
    ],
    ['a chat whose owner is not known', 'claude', OWNER, undefined, false],
    ['Station itself, for a member’s chat', 'codex', undefined, MEMBER, false],
  ] as const)('%s on %s', (_label, provider, askerId, readerId, runs) => {
    expect(engineRunRefusal({ provider, askerId, readerId })).toEqual(
      runs
        ? undefined
        : { code: ENGINE_OWNER_ONLY_CODE, reason: ENGINE_OWNER_ONLY_REASON },
    );
  });

  test('Station’s own work stands in for nobody who is named', () => {
    const stationItself = StationItself.forOwner('connection-test');
    const ask = (askerId?: string, readerId?: string) =>
      engineRunRefusal({
        provider: 'claude',
        askerId,
        readerId,
        stationItself,
      });
    expect(ask()).toBeUndefined();
    expect(ask(undefined, OWNER)).toBeUndefined();
    expect(ask(undefined, MEMBER)).toMatchObject({
      code: ENGINE_OWNER_ONLY_CODE,
    });
    expect(ask(MEMBER)).toMatchObject({ code: ENGINE_OWNER_ONLY_CODE });
  });

  test.each([
    ['an Agent with no tool that reaches the computer', false, true],
    ['an Agent with such a tool', true, false],
    ['an Agent whose tools cannot be told', 'unknown', false],
    ['nothing said about its tools', undefined, false],
  ] as const)(
    'Station’s own engine for a member: %s',
    (_label, reachesComputer, runs) => {
      expect(
        engineRunRefusal({
          provider: 'station-agent',
          askerId: MEMBER,
          readerId: MEMBER,
          ...(reachesComputer === undefined ? {} : { reachesComputer }),
        }) === undefined,
      ).toBe(runs);
    },
  );

  test('work that is certainly a connected Station’s is decided where Stations are connected', () => {
    expect(CONNECTED_STATIONS_HAVE_THEIR_OWN_RULE).toBe(true);
    // An older Station chat under a device id is not certainly one: refused.
    expect(
      engineRunRefusal({
        provider: 'claude',
        askerId: 'human:device:old-station-device',
        readerId: 'human:device:old-station-device',
      }),
    ).toBeDefined();
  });

  test('a hosted Station keeps its tenant rules', () => {
    expect(
      engineRunRefusal({
        provider: 'claude',
        askerId: 'human:tenant:alpha:alice',
        readerId: 'human:tenant:alpha:alice',
        hosted: true,
      }),
    ).toBeUndefined();
  });

  test('another Station the owner answered "mine" for counts as the owner, with its own reason otherwise', () => {
    const mine = (id: string | undefined) => id === OWNER || id === STATION;
    expect(
      engineRunRefusal({
        provider: 'claude',
        askerId: STATION,
        readerId: STATION,
        isOwner: mine,
      }),
    ).toBeUndefined();
    expect(
      engineRunRefusal({
        provider: 'claude',
        askerId: 'station:another',
        readerId: MEMBER,
        isOwner: mine,
        reason: "The owner hasn't said yet that this computer is theirs.",
      }),
    ).toEqual({
      code: ENGINE_OWNER_ONLY_CODE,
      reason: "The owner hasn't said yet that this computer is theirs.",
    });
  });

  test('the refusal is a typed, non-retryable refusal with the stable code', () => {
    let thrown: unknown;
    try {
      assertEngineRunAllowed({
        provider: 'claude',
        askerId: MEMBER,
        readerId: MEMBER,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(EngineOwnerOnlyError);
    expect(thrown).toMatchObject({
      code: ENGINE_OWNER_ONLY_CODE,
      message: ENGINE_OWNER_ONLY_REASON,
      kind: 'permission_denied',
      retryable: false,
    });
    expect(() =>
      assertEngineRunAllowed({
        provider: 'claude',
        askerId: OWNER,
        readerId: OWNER,
      }),
    ).not.toThrow();
  });
});
