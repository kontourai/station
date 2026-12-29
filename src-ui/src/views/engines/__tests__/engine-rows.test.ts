import {
  agentId,
  engineConnectionId,
  engineId,
} from '@kontourai/station-contracts/agent-identity';
import type { ExternalEngineReadinessProjection } from '@kontourai/station-contracts/system-status';
import type {
  AgentConnectionView,
  Prerequisite,
} from '@kontourai/station-contracts/tool';
import { describe, expect, test } from 'vitest';
import type { ProviderConnection } from '../../provider-settings/types';
import {
  buildEngineRows,
  type EngineRowModel,
  rowsInGroup,
  stationEngineCanRun,
} from '../engine-rows';

function prerequisite(
  id: string,
  status: Prerequisite['status'],
): Prerequisite {
  return { id, name: id, description: id, status, category: 'required' };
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
// Ready, with a program found and no sign-in check at all.
const OPENCODE = connection({
  id: 'opencode',
  name: 'OpenCode',
  type: 'acp',
  prerequisites: [prerequisite('opencode-cli', 'installed')],
});
const STATION = connection({ id: 'station', name: 'Station' });

function provider(
  overrides: Partial<ProviderConnection> & { id: string; name: string },
): ProviderConnection {
  return {
    kind: 'model',
    type: 'ollama',
    enabled: true,
    status: 'ready',
    capabilities: ['llm'],
    prerequisites: [],
    config: { baseUrl: 'http://localhost:11434' },
    readinessEvidence: {
      evidenceVersion: 1,
      level: 'catalog-ready',
      observedAt: '2026-12-02T09:00:00.000Z',
      freshness: 'fresh',
      summary: 'The provider listed its models.',
      smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
      check: { status: 'passed', checkedAt: '2026-12-02T09:00:00.000Z' },
    },
    ...overrides,
  } as ProviderConnection;
}
const PASSED = provider({ id: 'ollama', name: 'Ollama' });
const FAILED = provider({
  id: 'zai',
  name: 'Z.AI',
  type: 'openai-compat',
  readinessEvidence: {
    evidenceVersion: 1,
    level: 'prerequisite-ready',
    observedAt: '2026-12-02T09:00:00.000Z',
    freshness: 'fresh',
    summary: 'The provider refused the saved key.',
    smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
    check: { status: 'failed', checkedAt: '2026-12-02T09:00:00.000Z' },
  },
} as Partial<ProviderConnection> & { id: string; name: string });

function build(
  connections: AgentConnectionView[],
  extra: Partial<Parameters<typeof buildEngineRows>[0]> = {},
): EngineRowModel[] {
  return buildEngineRows({
    connections,
    detected: [],
    notConnected: [],
    providers: [],
    ...extra,
  });
}
test('puts missing programs and adopted signed-out engines under Not set up', () => {
  const muse = connection({
    id: 'muse',
    name: 'Muse Code',
    status: 'missing_prerequisites',
    prerequisites: [prerequisite('muse-cli', 'missing')],
  });
  const codex = connection({
    id: 'codex',
    name: 'Codex',
    status: 'missing_prerequisites',
    addedBy: 'station',
    prerequisites: [
      prerequisite('codex-cli', 'installed'),
      prerequisite('codex-auth', 'missing'),
    ],
  });
  expect(
    rowsInGroup(build([muse, codex]), 'setup').map(({ status, attention }) => ({
      label: status.label,
      fix: attention?.fix?.label,
    })),
  ).toEqual([
    { label: 'Sign in required', fix: 'Sign in' },
    { label: 'Not installed', fix: 'Install' },
  ]);
});

const groupOf = (rows: EngineRowModel[], id: string) =>
  rows.find((row) => row.id === id)?.group;

describe('what can run now', () => {
  test('an engine whose sign-in Station verified is listed there, signed in', () => {
    const rows = build([SIGNED_IN_CLAUDE]);
    expect(groupOf(rows, 'claude')).toBe('running');
    expect(rows[0].status).toEqual({ label: 'Signed in', tone: 'positive' });
  });

  test('a ready engine with no sign-in check is never listed there, however ready it reads', () => {
    const rows = build([SIGNED_IN_CLAUDE, OPENCODE]);
    expect(groupOf(rows, 'opencode')).toBe('unchecked');
    expect(rowsInGroup(rows, 'running').map((row) => row.id)).toEqual([
      'claude',
    ]);
    expect(rows.find((row) => row.id === 'opencode')?.status.label).toBe(
      'Not checked',
    );
  });

  test('an engine whose sign-in the engine says is missing needs attention instead', () => {
    const rows = build([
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
    expect(groupOf(rows, 'codex')).toBe('attention');
    expect(rows[0].attention).toEqual({ retry: 'connection' });
  });

  test("Station's own engine is listed there only once a provider passed its check", () => {
    expect(groupOf(build([STATION], { providers: [PASSED] }), 'station')).toBe(
      'running',
    );
    // Saved providers nobody checked, and providers that failed, do not count.
    expect(groupOf(build([STATION], { providers: [] }), 'station')).toBe(
      'attention',
    );
    const failedOnly = build([STATION], { providers: [FAILED] });
    expect(groupOf(failedOnly, 'station')).toBe('attention');
    expect(failedOnly[0].reason).toBe('Z.AI failed its last check.');
  });

  test("Station's own engine sends a failing provider to Providers, with no Connect again that could not mend it", () => {
    const [row] = build([STATION], { providers: [FAILED] });
    expect(row.reason).toBe('Z.AI failed its last check.');
    expect(row.attention).toEqual({
      retry: null,
      fix: { label: 'Open Providers', to: '/customize/providers' },
    });
  });

  test('several failing providers read in the plural', () => {
    const second = { ...FAILED, id: 'groq', name: 'Groq' };
    const [row] = build([STATION], { providers: [FAILED, second] });
    expect(row.reason).toBe('Z.AI and Groq failed their last checks.');
  });

  test('a provider added but not yet checked is named as waiting, and the fix is Providers', () => {
    const unchecked = provider({
      id: 'zai',
      name: 'Z.AI',
      readinessEvidence: {
        evidenceVersion: 1,
        level: 'prerequisite-ready',
        observedAt: '2026-12-02T09:00:00.000Z',
        freshness: 'fresh',
        summary: 'Saved, not verified.',
        smoke: { status: 'not-tested', freshness: 'unknown', turnLimit: 1 },
        check: { status: 'not-checked' },
      },
    } as Partial<ProviderConnection> & { id: string; name: string });
    const [row] = build([STATION], { providers: [unchecked] });
    expect(row.group).toBe('attention');
    expect(row.reason).toBe("Z.AI hasn't passed a check yet.");
    expect(row.attention).toEqual({
      retry: null,
      fix: { label: 'Open Providers', to: '/customize/providers' },
    });
    const second = { ...unchecked, id: 'groq', name: 'Groq' };
    const [plural] = build([STATION], { providers: [unchecked, second] });
    expect(plural.reason).toBe("Z.AI and Groq haven't passed a check yet.");
  });

  test("Station's own engine with no provider offers to add one", () => {
    const [row] = build([STATION], { providers: [] });
    expect(row.reason).toBe("Add a provider so Station's own engine can run.");
    expect(row.attention).toEqual({
      retry: null,
      fix: { label: 'Add provider', to: '/customize/providers/new' },
    });
  });

  test("Station's own engine whose own check failed keeps Connect again", () => {
    const [row] = build([{ ...STATION, status: 'error' }], {
      providers: [PASSED],
    });
    expect(row.group).toBe('attention');
    expect(row.attention).toEqual({ retry: 'connection' });
  });

  test("Station's own engine names the providers that passed and the ones failing", () => {
    const rows = build([STATION], { providers: [PASSED, FAILED] });
    expect(rows[0].runsThrough).toEqual({
      kind: 'providers',
      ready: ['Ollama'],
      failing: ['Z.AI'],
    });
  });

  test('an engine that connects through a provider reads Ready, not Signed in', () => {
    const rows = build(
      [
        {
          ...SIGNED_IN_CLAUDE,
          config: { engineId: 'claude', proxyConnectionId: 'ollama' },
        },
      ],
      { providers: [PASSED] },
    );
    expect(rows[0].group).toBe('running');
    expect(rows[0].status.label).toBe('Ready');
    expect(rows[0].runsThrough).toEqual({ kind: 'proxy', name: 'Ollama' });
  });
});

describe("one rule decides whether Station's own engine can run", () => {
  const stationAgent = {
    slug: agentId('station'),
    name: 'Station Assistant',
    available: true,
    engineId: engineId('station'),
    execution: { agentConnectionId: engineConnectionId('station') },
  };
  const run = (providers: ProviderConnection[], agents = [stationAgent]) =>
    stationEngineCanRun({
      engines: [STATION],
      providers,
      agents: agents as never,
      managedStateFor: () => undefined,
    });

  test('it can run once a provider passed its check, and the list places it as running', () => {
    expect(run([PASSED])).toBe(true);
    expect(groupOf(build([STATION], { providers: [PASSED] }), 'station')).toBe(
      'running',
    );
  });

  test('a provider that was added but never checked does not make it run, and the list agrees', () => {
    // Saved with its readiness read, but its check never ran.
    const unchecked = provider({
      id: 'zai',
      name: 'Z.AI',
      readinessEvidence: {
        ...PASSED.readinessEvidence,
        check: { status: 'not-checked' },
      },
    } as Partial<ProviderConnection> & { id: string; name: string });
    expect(run([unchecked])).toBe(false);
    expect(
      groupOf(build([STATION], { providers: [unchecked] }), 'station'),
    ).toBe('attention');
  });

  test('a provider that failed its check does not make it run, and the list agrees', () => {
    expect(run([FAILED])).toBe(false);
    expect(groupOf(build([STATION], { providers: [FAILED] }), 'station')).toBe(
      'attention',
    );
  });

  test('without a runnable Agent for it, it cannot run whatever providers passed', () => {
    expect(run([PASSED], [])).toBe(false);
  });
});

describe('the other groups', () => {
  test('a turned-off engine is off, never attention and never running', () => {
    const rows = build([
      { ...SIGNED_IN_CLAUDE, enabled: false, status: 'disabled' },
    ]);
    expect(rows[0].group).toBe('off');
    expect(rows[0].status).toEqual({ label: 'Off', tone: 'neutral' });
  });

  test('an engine the machine policy refuses is off and says so', () => {
    const rows = build([SIGNED_IN_CLAUDE], { isDisallowed: () => true });
    expect(rows[0].group).toBe('off');
    expect(rows[0].status.label).toBe('Not allowed');
    expect(rows[0].policy).toBe(true);
    expect(rows[0].reason).toBe(
      'Your organization does not allow this engine.',
    );
  });

  test('an engine the person turned off is not a policy refusal', () => {
    const [row] = build([
      { ...SIGNED_IN_CLAUDE, enabled: false, status: 'disabled' },
    ]);
    expect(row.policy).toBe(false);
  });

  test('a saved engine that never connected needs attention with a retry that reconnects it', () => {
    const rows = build([], {
      notConnected: [
        { id: 'lab', name: 'Lab Engine', slow: false },
        { id: 'slow', name: 'Slow One', slow: true },
      ],
    });
    expect(
      rows.map((row) => [row.id, row.group, row.attention?.retry]),
    ).toEqual([
      ['lab', 'attention', 'acp'],
      ['slow', 'attention', 'acp'],
    ]);
    expect(rows[1].status.label).toBe('Slow to answer');
  });

  test('found engines come only from the detected list, and only those not yet connected', () => {
    const detected: ExternalEngineReadinessProjection[] = [
      {
        engineId: 'kiro',
        name: 'Kiro CLI',
        registryEntryId: 'kiro-cli',
        detected: true,
        ready: false,
        source: 'path',
        reason: 'not_connected',
      },
      // Detected but already connected, and one that was not found: neither is offered.
      {
        engineId: 'claude',
        name: 'Claude Code',
        detected: true,
        ready: true,
        source: 'path',
      },
      {
        engineId: 'grok',
        name: 'Grok Build',
        registryEntryId: 'grok-build',
        detected: false,
        ready: false,
        source: null,
        reason: 'not_installed',
      },
    ];
    const rows = build([SIGNED_IN_CLAUDE], { detected });
    expect(rowsInGroup(rows, 'found').map((row) => row.name)).toEqual([
      'Kiro CLI',
    ]);
    expect(rows.find((row) => row.id === 'kiro-cli')?.registryEntryId).toBe(
      'kiro-cli',
    );
  });

  test('an engine that is only supported, not added, is not listed', () => {
    const available = connection({
      id: 'muse',
      name: 'Muse',
      setup: { state: 'available', detected: true, configured: false },
    });
    expect(build([available])).toEqual([]);
  });

  test('groups are in name order and hold every engine the page lists', () => {
    const rows = build([OPENCODE, SIGNED_IN_CLAUDE, STATION], {
      providers: [PASSED],
    });
    expect(rowsInGroup(rows, 'running').map((row) => row.name)).toEqual([
      'Claude Code',
      'Station',
    ]);
    expect(rowsInGroup(rows, 'unchecked').map((row) => row.name)).toEqual([
      'OpenCode',
    ]);
  });
});

describe('one row per engine while the inventories settle', () => {
  const FOUND_OPENCODE: ExternalEngineReadinessProjection = {
    engineId: 'opencode',
    name: 'OpenCode',
    registryEntryId: 'opencode',
    detected: true,
    ready: false,
    source: 'path',
    reason: 'not_connected',
  };

  test('an engine that just registered is one row, though the unregistered list still holds it', () => {
    // The registered inventory has updated; the independent unregistered
    // query has not, so it still names the same engine as never connected.
    const rows = build([OPENCODE], {
      notConnected: [
        { id: 'opencode', name: 'OpenCode', slow: false, enabled: true },
      ],
      detected: [FOUND_OPENCODE],
    });
    expect(rows.filter((row) => row.id === 'opencode')).toHaveLength(1);
    expect(groupOf(rows, 'opencode')).toBe('unchecked');
    expect(rowsInGroup(rows, 'attention')).toEqual([]);
    expect(rowsInGroup(rows, 'found')).toEqual([]);
  });

  test('an engine in the unregistered list is not also offered as found', () => {
    const rows = build([], {
      notConnected: [
        {
          id: 'opencode-copy',
          name: 'OpenCode',
          slow: false,
          registryId: 'opencode',
        },
      ],
      detected: [FOUND_OPENCODE],
    });
    expect(rows.map((row) => row.group)).toEqual(['attention']);
  });

  test('a saved engine that never connected and is turned off is in Off, not Needs attention', () => {
    const rows = build([], {
      notConnected: [
        { id: 'kiro-cli', name: 'Kiro', slow: false, enabled: false },
      ],
    });
    expect(groupOf(rows, 'kiro-cli')).toBe('off');
    expect(rows[0].status).toEqual({ label: 'Off', tone: 'neutral' });
    expect(rows[0].attention).toBeUndefined();
  });

  test('a saved engine that never connected and is on still needs attention', () => {
    const rows = build([], {
      notConnected: [
        { id: 'kiro-cli', name: 'Kiro', slow: false, enabled: true },
      ],
    });
    expect(groupOf(rows, 'kiro-cli')).toBe('attention');
    expect(rows[0].attention).toEqual({ retry: 'acp' });
  });
});

describe('an engine or provider that has not answered yet', () => {
  const asked = (
    row: AgentConnectionView,
    readiness: 'checking' | 'no-answer' = 'checking',
  ): AgentConnectionView => ({ ...row, status: 'degraded', readiness });
  const rowsOf = (
    connections: AgentConnectionView[],
    providers: ProviderConnection[] = [],
  ) =>
    buildEngineRows({ connections, detected: [], notConnected: [], providers });
  const place = (row: EngineRowModel) => [row.group, row.status.label];

  test('stands where it will be once it has answered, and says so', () => {
    const rows = rowsOf(
      [asked(STATION), asked(SIGNED_IN_CLAUDE), asked(OPENCODE)],
      [PASSED],
    );
    expect(rows.map(place)).toEqual([
      ['running', 'Checking…'],
      ['running', 'Checking…'],
      ['unchecked', 'Checking…'],
    ]);
    expect(
      rowsOf([STATION, SIGNED_IN_CLAUDE, OPENCODE], [PASSED]).map(
        ({ group }) => group,
      ),
    ).toEqual(rows.map(({ group }) => group));
    for (const row of rows) expect(row.attention).toBeUndefined();
  });

  test('offers to ask again once it stayed silent, without a message', () => {
    const [claude, opencode] = rowsOf([
      asked(SIGNED_IN_CLAUDE, 'no-answer'),
      asked(OPENCODE, 'no-answer'),
    ]);
    expect(place(claude)).toEqual(['attention', 'No answer yet']);
    expect(claude.status.tone).toBe('neutral');
    expect(claude.attention).toEqual({ retry: 'connection', silent: true });
    expect(opencode.attention).toEqual({ retry: 'acp', silent: true });
  });

  test('Station’s own engine does not ask for a provider while one is asked', () => {
    const [waiting] = rowsOf(
      [STATION],
      [{ ...PASSED, status: 'degraded', readiness: 'checking' }],
    );
    expect(place(waiting)).toEqual(['running', 'Checking…']);
    const [needs] = rowsOf([STATION], [FAILED]);
    expect(place(needs)).toEqual(['attention', 'Needs a provider']);
  });

  test('an engine that is turned off is off, whatever is asked', () => {
    const [off] = rowsOf([
      { ...asked(SIGNED_IN_CLAUDE), enabled: false, status: 'disabled' },
    ]);
    expect(place(off)).toEqual(['off', 'Off']);
  });
});
