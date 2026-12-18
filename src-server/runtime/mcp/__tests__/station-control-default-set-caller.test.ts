/**
 * #6067 review: "this credential carries the default tools" is read from the
 * session's own start record and carried to the Station Control caller, on
 * every credential channel. The real token registry and the real caller
 * derivation; only the stored start metadata is supplied.
 */
import { STATION_SESSION_TOOLS_METADATA_KEY } from '@kontourai/station-contracts/provider';
import { afterEach, describe, expect, test } from 'vitest';
import {
  createStationControlCallerRecordResolver,
  resolveStationControlCallerFromToken,
  startRecordsStationDefaultSet,
} from '../station-control-caller.js';
import {
  __resetStationControlMcpTokensForTests,
  mintStationControlMcpHeaderAuth,
  mintStationControlMcpToken,
} from '../station-control-mcp-token.js';

const ORCHESTRATION = {
  [STATION_SESSION_TOOLS_METADATA_KEY]: { version: 1, tools: 'orchestration' },
};
const OWNER = { id: 'human:local:operator', source: 'session-owner' as const };

afterEach(() => __resetStationControlMcpTokensForTests());

/** The production record resolver over one session's stored start. */
const recordsFor = (metadata: Record<string, unknown> | undefined) =>
  createStationControlCallerRecordResolver({
    actingPrincipal: () => OWNER,
    startedMetadata: () => metadata,
    localProjectId: () => undefined,
    conversationId: () => 'chat',
    coordinatorOwner: () => OWNER.id,
  });

describe('the start record names the default set', () => {
  test.each([
    ['an ordinary Agent with the record', { agentSlug: 'claude' }, true],
    ['a session with the record and no Agent', {}, true],
    [
      'the reserved Station Agent with the record',
      { agentSlug: 'station' },
      false,
    ],
  ])('%s', (_label, extra, expected) => {
    expect(startRecordsStationDefaultSet({ ...ORCHESTRATION, ...extra })).toBe(
      expected,
    );
  });

  test.each([
    ['no record', { agentSlug: 'claude' }],
    [
      'a record of none',
      {
        agentSlug: 'claude',
        [STATION_SESSION_TOOLS_METADATA_KEY]: { version: 1, tools: 'none' },
      },
    ],
    [
      'a record Station did not write in this shape',
      {
        agentSlug: 'claude',
        [STATION_SESSION_TOOLS_METADATA_KEY]: 'orchestration',
      },
    ],
    ['no start at all', undefined],
  ])('%s is not the default set', (_label, metadata) => {
    expect(startRecordsStationDefaultSet(metadata)).toBe(false);
  });
});

describe('the caller a credential names', () => {
  const metadata = { ...ORCHESTRATION, agentSlug: 'claude' };

  test('an in-process credential stays bound and is marked as the default set', () => {
    const { token } = mintStationControlMcpToken('s', 'sdk-in-process');
    const caller = resolveStationControlCallerFromToken(
      token,
      recordsFor(metadata),
    );
    expect(caller).toMatchObject({ assurance: 'bound', defaultSet: true });
  });

  test('a header credential is marked too', () => {
    const { token } = mintStationControlMcpHeaderAuth(4321, 's');
    expect(
      resolveStationControlCallerFromToken(token, recordsFor(metadata)),
    ).toMatchObject({ assurance: 'delegated-custody', defaultSet: true });
  });

  test("a coordinator's credential on the same conversation is not: it is the designation's", () => {
    const { token } = mintStationControlMcpToken(
      's',
      'sdk-in-process',
      undefined,
      undefined,
      undefined,
      'coordinator-control',
      undefined,
      () => true,
    );
    const caller = resolveStationControlCallerFromToken(
      token,
      recordsFor(metadata),
    );
    expect(caller).toMatchObject({ assurance: 'bound' });
    expect(caller?.defaultSet).toBeUndefined();
  });

  test('a session whose start has no record is not marked', () => {
    const { token } = mintStationControlMcpToken('s', 'sdk-in-process');
    const caller = resolveStationControlCallerFromToken(
      token,
      recordsFor({ agentSlug: 'claude' }),
    );
    expect(caller).toMatchObject({ assurance: 'bound' });
    expect(caller?.defaultSet).toBeUndefined();
  });
});
