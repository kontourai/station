import type { ExternalEngineReadinessProjection } from '@kontourai/station-contracts/system-status';
import type {
  AgentConnectionView,
  Prerequisite,
} from '@kontourai/station-contracts/tool';
import { describe, expect, test } from 'vitest';
import { weeklyAllowanceLeft } from '../../../lib/accountAllowance';
import {
  buildFoundEngines,
  engineSignInVerified,
  foundEnginesLede,
} from '../found-engines';

function prerequisite(
  id: string,
  status: Prerequisite['status'],
): Prerequisite {
  return {
    id,
    name: id,
    description: id,
    status,
    category: 'required',
  };
}

/** An engine in the shape `/api/connections/agents` returns. */
function connection(
  overrides: Partial<Omit<AgentConnectionView, 'id'>> & {
    id: string;
    name: string;
  },
): AgentConnectionView {
  return {
    kind: 'agent',
    type: overrides.id,
    enabled: true,
    status: 'ready',
    capabilities: ['agent-runtime'],
    config: { engineId: overrides.id },
    prerequisites: [],
    setup: { state: 'ready', detected: true, configured: true },
    ...overrides,
  } as AgentConnectionView;
}

const SIGNED_IN_CLAUDE = connection({
  id: 'claude',
  name: 'Claude Code',
  prerequisites: [
    prerequisite('claude-cli', 'installed'),
    prerequisite('claude-auth', 'installed'),
  ],
});
const SIGNED_IN_CODEX = connection({
  id: 'codex',
  name: 'Codex',
  prerequisites: [
    prerequisite('codex-cli', 'installed'),
    prerequisite('codex-auth', 'installed'),
  ],
});
const SIGNED_OUT_CLAUDE = connection({
  id: 'claude',
  name: 'Claude Code',
  status: 'error',
  prerequisites: [
    prerequisite('claude-cli', 'installed'),
    prerequisite('claude-auth', 'missing'),
  ],
});
// An engine reached as a local command, signed out by its own check.
const SIGNED_OUT_ACP = connection({
  id: 'goose',
  name: 'Goose',
  type: 'acp',
  status: 'error',
  prerequisites: [
    prerequisite('goose-cli', 'installed'),
    prerequisite('goose-auth', 'missing'),
  ],
});
// Ready to run, with no sign-in check Station can make.
const UNCHECKED_OPENCODE = connection({
  id: 'opencode',
  name: 'OpenCode',
  type: 'acp',
  prerequisites: [prerequisite('opencode-cli', 'installed')],
});

function detected(
  overrides: Partial<ExternalEngineReadinessProjection> & { name: string },
): ExternalEngineReadinessProjection {
  return {
    engineId: overrides.name.toLowerCase(),
    detected: true,
    ready: false,
    source: null,
    reason: 'not_connected',
    ...overrides,
  } as ExternalEngineReadinessProjection;
}

describe('engineSignInVerified', () => {
  test('is true only for a met sign-in check', () => {
    expect(engineSignInVerified(SIGNED_IN_CLAUDE)).toBe(true);
    expect(engineSignInVerified(SIGNED_OUT_CLAUDE)).toBe(false);
    // A login Station could not check is written as errored, never met.
    expect(
      engineSignInVerified({
        prerequisites: [prerequisite('codex-auth', 'error')],
      }),
    ).toBe(false);
    expect(engineSignInVerified(UNCHECKED_OPENCODE)).toBe(false);
    expect(engineSignInVerified(undefined)).toBe(false);
  });
});

describe('buildFoundEngines', () => {
  test('leaves a missing added engine out of the found rows and count', () => {
    const muse = connection({
      id: 'muse',
      name: 'Muse Code',
      status: 'missing_prerequisites',
      prerequisites: [prerequisite('muse-cli', 'missing')],
    });
    const found = buildFoundEngines({
      connections: [SIGNED_IN_CLAUDE, muse],
      // Discovery can lag behind a saved connection. Never offer it twice.
      detected: [detected({ name: 'Muse Code', registryEntryId: 'muse' })],
    });
    expect(found.map(({ id }) => id)).toEqual(['claude']);
    expect(foundEnginesLede(found, 'Test Host')).toContain('one coding engine');
  });

  const rows = (
    connections: AgentConnectionView[],
    found: ExternalEngineReadinessProjection[] = [],
  ) =>
    buildFoundEngines({
      connections,
      detected: found,
    });

  test('ready: a verified sign-in is Signed in, and only Claude Code and Codex carry an allowance', () => {
    const [claude, codex] = rows([SIGNED_IN_CODEX, SIGNED_IN_CLAUDE]);
    expect(claude).toMatchObject({
      name: 'Claude Code',
      step: 'signed-in',
      allowanceEngine: 'claude',
    });
    expect(codex).toMatchObject({
      name: 'Codex',
      step: 'signed-in',
      allowanceEngine: 'codex',
    });
  });

  test('needs sign-in: an engine whose own check says signed out is not signed in, and says so', () => {
    const [claude] = rows([SIGNED_OUT_CLAUDE]);
    expect(claude).toMatchObject({
      step: 'sign-in-needed',
      detail: 'This engine needs a sign-in to start chats.',
    });
  });

  test('Claude Code and Codex are signed in by Station through their own commands; other engines through their sign-in panel', () => {
    const [claude] = rows([SIGNED_OUT_CLAUDE]);
    const [goose] = rows([SIGNED_OUT_ACP]);
    // Native adapters: Station signs in the default account, and the engine's
    // own command is how a person does it by hand.
    expect(claude.signIn).toEqual({
      kind: 'account',
      command: 'claude auth login',
    });
    // An engine reached as a local command has the panel Customize › Engines uses.
    expect(goose).toMatchObject({
      step: 'sign-in-needed',
      signIn: { kind: 'panel' },
    });
  });

  test('Codex signs in with its own command', () => {
    const [codex] = rows([
      connection({
        id: 'codex',
        name: 'Codex',
        status: 'error',
        prerequisites: [
          prerequisite('codex-cli', 'installed'),
          prerequisite('codex-auth', 'missing'),
        ],
      }),
    ]);
    expect(codex.signIn).toEqual({ kind: 'account', command: 'codex login' });
  });

  test('only Claude Code and Codex read Signed in: another verified engine is ready, with no pill', () => {
    const [other] = rows([
      connection({
        id: 'goose',
        name: 'Goose',
        type: 'acp',
        prerequisites: [
          prerequisite('goose-cli', 'installed'),
          prerequisite('goose-auth', 'installed'),
        ],
      }),
    ]);
    expect(other.step).toBe('ready');
    expect(other.allowanceEngine).toBeUndefined();
  });

  test('not checked: a ready engine with no sign-in check is never shown as signed in', () => {
    const [opencode] = rows([UNCHECKED_OPENCODE]);
    expect(opencode.step).toBe('sign-in-not-checked');
    expect(opencode.allowanceEngine).toBeUndefined();
    expect(opencode.detail).toBe(
      'Installed. Station can’t check OpenCode’s sign-in; if a chat fails, it will say why.',
    );
  });

  test('a detected engine Station has not added is a suggestion with an Add step, not a row it wrote', () => {
    const result = rows(
      [SIGNED_IN_CLAUDE],
      [detected({ name: 'Kiro CLI', registryEntryId: 'kiro' })],
    );
    expect(result.map((row) => row.step)).toEqual(['signed-in', 'add']);
    expect(result[1]).toMatchObject({
      id: 'kiro',
      registryEntryId: 'kiro',
      detail: 'Found on this computer',
    });
  });

  test('an available connection is not listed as added: only the detected suggestion stands for it', () => {
    const available = connection({
      id: 'kiro',
      name: 'Kiro CLI',
      status: 'unavailable' as never,
      setup: { state: 'available', detected: true, configured: false },
    });
    const result = rows(
      [available],
      [detected({ name: 'Kiro CLI', registryEntryId: 'kiro' })],
    );
    expect(result).toHaveLength(1);
    expect(result[0].step).toBe('add');
  });

  test('engines Station did not detect are not listed, and Station’s own engine is not found software', () => {
    expect(
      rows(
        [
          connection({
            id: 'station',
            name: 'Station',
            config: { engineId: 'station' },
          }),
        ],
        [
          detected({
            name: 'Not here',
            detected: false,
            registryEntryId: 'nope',
          }),
        ],
      ),
    ).toEqual([]);
  });

  test('rows follow the new-chat order: Claude Code, Codex, then the rest by name', () => {
    expect(
      rows([UNCHECKED_OPENCODE, SIGNED_IN_CODEX, SIGNED_IN_CLAUDE]).map(
        (row) => row.name,
      ),
    ).toEqual(['Claude Code', 'Codex', 'OpenCode']);
  });
});

describe('foundEnginesLede', () => {
  const lede = (...connections: AgentConnectionView[]) =>
    foundEnginesLede(
      buildFoundEngines({ connections, detected: [] }),
      'Studio Mac',
    );

  test('names the computer and says both signed-in engines can start right away', () => {
    expect(lede(SIGNED_IN_CLAUDE, SIGNED_IN_CODEX)).toBe(
      'Station found two coding engines on Studio Mac, both signed in. You can start right away.',
    );
  });

  test('says how many need a sign-in when one does', () => {
    expect(lede(SIGNED_IN_CODEX, SIGNED_OUT_CLAUDE, UNCHECKED_OPENCODE)).toBe(
      'Station found three coding engines on Studio Mac. One needs you to sign in.',
    );
  });

  test('with nothing able to run and an Add row, the lede points at Add', () => {
    const rowsWithAdd = buildFoundEngines({
      connections: [SIGNED_OUT_ACP],
      detected: [detected({ name: 'Kiro CLI', registryEntryId: 'kiro' })],
    });
    // Nothing can run, so the open step is Add, not the sign-in count.
    expect(foundEnginesLede(rowsWithAdd, 'Studio Mac')).toBe(
      'Station found two coding engines on Studio Mac. Add one to start.',
    );
    // The mixed case: two signed-out engines and a detected one to Add.
    const mixed = buildFoundEngines({
      connections: [SIGNED_OUT_CLAUDE, SIGNED_OUT_ACP],
      detected: [detected({ name: 'Kiro CLI', registryEntryId: 'kiro' })],
    });
    expect(mixed.map((row) => row.step)).toEqual([
      'sign-in-needed',
      'sign-in-needed',
      'add',
    ]);
    expect(foundEnginesLede(mixed, 'Studio Mac')).toBe(
      'Station found three coding engines on Studio Mac. Add one to start.',
    );
    // With one engine that can run, the sign-in count is still what is said.
    const withRunnable = buildFoundEngines({
      connections: [SIGNED_IN_CODEX, SIGNED_OUT_CLAUDE],
      detected: [detected({ name: 'Kiro CLI', registryEntryId: 'kiro' })],
    });
    expect(foundEnginesLede(withRunnable, 'Studio Mac')).toBe(
      'Station found three coding engines on Studio Mac. One needs you to sign in.',
    );
    const onlyAdd = buildFoundEngines({
      connections: [],
      detected: [detected({ name: 'Kiro CLI', registryEntryId: 'kiro' })],
    });
    // One engine is "it", not "one" of several.
    expect(foundEnginesLede(onlyAdd, 'Studio Mac')).toBe(
      'Station found one coding engine on Studio Mac. Add it to start.',
    );
  });

  test('a provider can start a chat before any discovered engine is added', () => {
    const suggestions = buildFoundEngines({
      connections: [],
      detected: [
        detected({ name: 'Codex' }),
        detected({ name: 'Claude Code' }),
      ],
    });
    expect(foundEnginesLede(suggestions, 'Studio Mac', true)).toBe(
      'Station found two coding engines on Studio Mac. Ready to chat.',
    );
    expect(foundEnginesLede(suggestions, 'Studio Mac', false)).toBe(
      'Station found two coding engines on Studio Mac. Add one to start.',
    );
  });

  test('with an engine already added but off, and another to add, the lede says to turn one on too', () => {
    const rows = buildFoundEngines({
      connections: [
        connection({
          id: 'codex',
          name: 'Codex',
          enabled: false,
          status: 'disabled' as never,
          prerequisites: [prerequisite('codex-cli', 'installed')],
        }),
      ],
      detected: [detected({ name: 'Kiro CLI', registryEntryId: 'kiro' })],
    });
    expect(rows.map((row) => row.step)).toEqual(['off', 'add']);
    expect(foundEnginesLede(rows, 'Studio Mac')).toBe(
      'Station found two coding engines on Studio Mac. Turn one on or add one to start.',
    );
  });

  test('with every engine off and no Add row, the lede says to turn one on, not that nothing can run', () => {
    const off = buildFoundEngines({
      connections: [
        connection({
          id: 'codex',
          name: 'Codex',
          enabled: false,
          status: 'disabled' as never,
          prerequisites: [prerequisite('codex-cli', 'installed')],
        }),
      ],
      detected: [],
    });
    expect(off.map((row) => row.step)).toEqual(['off']);
    expect(foundEnginesLede(off, 'Studio Mac')).toBe(
      'Station found one coding engine on Studio Mac. Turn it on to start.',
    );
    expect(foundEnginesLede(off, 'Studio Mac', true)).toBe(
      'Station found one coding engine on Studio Mac. Ready to chat.',
    );
  });

  test('with two engines all off, the lede says to turn one on', () => {
    const offPair = buildFoundEngines({
      connections: ['codex', 'claude'].map((id) =>
        connection({
          id,
          name: id,
          enabled: false,
          status: 'disabled' as never,
          prerequisites: [prerequisite(`${id}-cli`, 'installed')],
        }),
      ),
      detected: [],
    });
    expect(foundEnginesLede(offPair, 'Studio Mac')).toBe(
      'Station found two coding engines on Studio Mac. Turn one on to start.',
    );
  });

  test('with one engine off and one failing, nothing is promised that turning on would fix', () => {
    const rows = buildFoundEngines({
      connections: [
        connection({
          id: 'codex',
          name: 'Codex',
          enabled: false,
          status: 'disabled' as never,
          prerequisites: [prerequisite('codex-cli', 'installed')],
        }),
        connection({
          id: 'claude',
          name: 'Claude Code',
          status: 'error' as never,
          prerequisites: [prerequisite('claude-cli', 'installed')],
        }),
      ],
      detected: [],
    });
    expect(rows.map((row) => row.step).sort()).toEqual(['off', 'other']);
    expect(foundEnginesLede(rows, 'Studio Mac')).toBe(
      'Station found two coding engines on Studio Mac. None of them can run chats yet.',
    );
  });

  test('says nothing when nothing was found', () => {
    expect(lede()).toBeUndefined();
  });
});

describe('weeklyAllowanceLeft', () => {
  test('keeps the week-long window’s remaining balance for the meter', () => {
    expect(
      weeklyAllowanceLeft([
        {
          id: 'primary',
          scope: 'account',
          usedPercent: 10,
          durationSeconds: 18_000,
        },
        {
          id: 'secondary',
          scope: 'account',
          usedPercent: 37.6,
          durationSeconds: 604_800,
        },
      ]),
    ).toBeCloseTo(62.4);
  });

  test('uses the account week even when a model limit has a duration and the account does not', () => {
    const model = {
      id: 'seven_day_sonnet',
      durationSeconds: 604_800,
      usedPercent: 70,
    };
    expect(weeklyAllowanceLeft([model])).toBeUndefined();
    expect(
      weeklyAllowanceLeft([
        model,
        { id: 'seven-day', scope: 'account', usedPercent: 100 },
      ]),
    ).toBe(0);
  });

  test('claims no number when the provider reported no weekly window', () => {
    expect(
      weeklyAllowanceLeft([
        {
          id: 'primary',
          scope: 'account',
          usedPercent: 10,
          durationSeconds: 18_000,
        },
      ]),
    ).toBeUndefined();
    expect(weeklyAllowanceLeft([])).toBeUndefined();
  });
});
