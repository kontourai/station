import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { STATION_BROWSER_TOOL_NAMES } from '../../../tools/station-browser-policy.js';
import { STATION_CONTROL_DISCOVERY_TOOL_NAMES } from '../../../tools/station-control-disclosure.js';
import { stationControlToolCatalog } from '../../../tools/station-control-mcp-server.js';
import { stationControlToolPolicy } from '../../../tools/station-control-policy.js';
import { stationControlTokenAssurance } from '../../mcp/station-control-mcp-token.js';
import {
  assertStationInstructionBounds,
  composeStationInstructions,
  effectiveStationControlTools,
  STATION_INSTRUCTION_SECTION_MAX_BYTES,
  STATION_INSTRUCTIONS_MAX_BYTES,
  type StationInstructionCapabilities,
  stationControlAssuranceFor,
  wrapFirstTurnStationInstructions,
} from '../station-orchestration-instructions.js';

const CATALOG = stationControlToolCatalog().map((t) => t.name);
const BROWSER: readonly string[] = STATION_BROWSER_TOOL_NAMES;
const DISCOVERY: readonly string[] = Object.values(
  STATION_CONTROL_DISCOVERY_TOOL_NAMES,
);
const ASSURANCES = ['bound', 'delegated-custody', 'bearer-exposed'] as const;

/** Backticked words in the text that are parameters or answers, not tools. */
const NON_TOOL_TOKENS = [
  'afterEventCursor',
  'clientTurnId',
  'currentSessionId',
  'eventCursor',
  'indeterminate',
  'nextCursor',
  'notifyOnAttention',
  'notifyOnSettle',
  'requestKey',
  'session_busy',
  'sessionId',
  'superseded',
  'station',
  'claude',
  'codex',
  'adb',
];

function caps(
  over: Partial<StationInstructionCapabilities> & {
    assurance?: (typeof ASSURANCES)[number];
  } = {},
): StationInstructionCapabilities {
  const { assurance = 'bound', ...rest } = over;
  return {
    controlTools: effectiveStationControlTools({}, CATALOG, assurance),
    browser: true,
    devices: true,
    delegated: false,
    harness: 'claude',
    toolSearch: true,
    progressiveFamilies: true,
    ...rest,
  };
}

/** Catalog, browser and discovery names appearing as whole words in `text`. */
function namedTools(text: string): Set<string> {
  const out = new Set<string>();
  for (const name of [...CATALOG, ...BROWSER, ...DISCOVERY]) {
    if (new RegExp(`(?<![a-z0-9_])${name}(?![a-z0-9_])`).test(text)) {
      out.add(name);
    }
  }
  return out;
}

function backticked(text: string): string[] {
  return [...text.matchAll(/`([a-z][A-Za-z0-9_]*)`/g)].map((m) => m[1]);
}

function compose(c: StationInstructionCapabilities) {
  const r = composeStationInstructions(c);
  if (!r) throw new Error('expected instructions');
  return r;
}

test.each(['claude', 'codex', 'acp', 'muse', 'other'] as const)(
  '%s uses the same wait and parent handoff when the tools are available',
  (harness) => {
    const parent = compose(caps({ harness })).text;
    expect(parent).toContain('watch_pull_request_status');
    expect(parent).toContain('end your turn');
    expect(parent).toContain('Do not poll');
    const child = compose(caps({ harness, delegated: true })).text;
    expect(child).toContain('The parent owns the wait');
    expect(child).not.toContain('Do not poll or sleep');
  },
);

describe('registry', () => {
  test('every tool-shaped name in the full text is a registered tool or pinned vocabulary', () => {
    const { text } = compose(caps());
    const registered = new Set([...CATALOG, ...BROWSER, ...DISCOVERY]);
    const unknown = backticked(text).filter(
      (n) => !registered.has(n) && !NON_TOOL_TOKENS.includes(n),
    );
    expect(unknown).toEqual([]);
  });

  test('the full text names exactly the intended tools (the draft, minus respond_to_task_request)', () => {
    const { text } = compose(caps());
    expect([...namedTools(text)].sort()).toEqual(
      [
        'delegate_task',
        'list_delegation_environments',
        'list_delegation_targets',
        'list_engine_setup',
        'open_engine_setup',
        'list_agents',
        'continue_task',
        'get_task',
        'get_task_events',
        'wait_session',
        'interrupt_task',
        'send_to_session',
        'watch_pull_request_status',
        'cancel_coordination_subscription',
        'interrupt_session',
        'list_project_activity',
        'list_conversations',
        'claim_work',
        'release_claim',
        'html_preview',
        'html_render',
        'schedule_wake_up',
        'declare_pull_request',
        'declare_file',
        'notify_user',
        'browser_status',
        'browser_open',
        'browser_snapshot',
        'browser_close',
        'device_list',
        'device_open',
        'device_screenshot',
        'device_snapshot',
        'device_input',
        'list_tool_families',
        'load_tool_family',
      ].sort(),
    );
    expect(text).not.toContain('respond_to_task_request');
  });

  test('the registry holds what the text relies on being absent from it', () => {
    // Pins the real registry facts the fallback text depends on.
    expect(CATALOG).toContain('list_delegation_targets');
    expect(stationControlToolPolicy('list_delegation_targets')?.assurance).toBe(
      'any',
    );
    expect(stationControlToolPolicy('device_open')?.assurance).toBe('bound');
    expect(CATALOG).toContain('list_agents');
  });
});

describe('assurance', () => {
  test('maps each engine to the assurance its station-control token channel yields', () => {
    const channelFor = {
      claude: 'sdk-in-process',
      codex: 'http-header-token',
      acp: 'http-header-token',
      opencode: 'http-header-token',
      // #6067: the default orchestration tools' header credential.
      muse: 'http-header-token',
      'copilot-sdk': 'http-header-token',
    } as const;
    for (const [engine, channel] of Object.entries(channelFor)) {
      expect(stationControlAssuranceFor(engine)).toBe(
        stationControlTokenAssurance(channel),
      );
    }
    expect(stationControlAssuranceFor('claude')).toBe('bound');
    expect(stationControlAssuranceFor('codex')).toBe('delegated-custody');
    expect(stationControlAssuranceFor('acp')).toBe('delegated-custody');
    expect(stationControlAssuranceFor('muse')).toBe('delegated-custody');
    expect(stationControlAssuranceFor('copilot-sdk')).toBe('delegated-custody');
    expect(stationControlAssuranceFor('remote-task')).toBeUndefined();
    expect(stationControlAssuranceFor('bedrock')).toBeUndefined();
    expect(stationControlAssuranceFor('station')).toBeUndefined();
  });
});

describe('effectiveStationControlTools', () => {
  test('defaults to the whole catalog filtered by listability', () => {
    const bound = effectiveStationControlTools({}, CATALOG, 'bound');
    const custody = effectiveStationControlTools(
      {},
      CATALOG,
      'delegated-custody',
    );
    expect(bound.has('device_open')).toBe(true);
    expect(custody.has('device_open')).toBe(false);
    expect(custody.has('list_delegation_targets')).toBe(true);
    expect(custody.has('delegate_task')).toBe(true);
    expect(custody.size).toBeLessThan(bound.size);
  });

  test('allowedTools wins over toolNames, disabledTools subtracts, unknown names are dropped', () => {
    const s = effectiveStationControlTools(
      {
        allowedTools: [
          'delegate_task',
          'list_agents',
          'not_a_tool',
          'get_task',
        ],
        toolNames: ['notify_user'],
        disabledTools: ['get_task'],
      },
      CATALOG,
      'bound',
    );
    expect([...s].sort()).toEqual(['delegate_task', 'list_agents']);
  });

  test('toolNames is used when there is no allowedTools', () => {
    const s = effectiveStationControlTools(
      { toolNames: ['notify_user', 'device_open'] },
      CATALOG,
      'delegated-custody',
    );
    expect([...s]).toEqual(['notify_user']);
  });
});

describe('composition', () => {
  test('returns undefined when nothing is offered', () => {
    expect(
      composeStationInstructions(
        caps({
          controlTools: new Set(),
          browser: false,
          devices: false,
          progressiveFamilies: false,
        }),
      ),
    ).toBeUndefined();
  });

  test('every capability combination stays inside the section and total byte bounds', () => {
    let composed = 0;
    for (const assurance of ASSURANCES) {
      for (const delegated of [false, true]) {
        for (const browser of [false, true]) {
          for (const devices of [false, true]) {
            for (const harness of ['claude', 'codex', 'acp', 'muse'] as const) {
              for (const progressiveFamilies of [false, true]) {
                const c = caps({
                  assurance,
                  delegated,
                  browser,
                  devices,
                  harness,
                  toolSearch: harness === 'claude',
                  progressiveFamilies,
                });
                const r = composeStationInstructions(c);
                if (!r) continue;
                composed++;
                expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(
                  STATION_INSTRUCTIONS_MAX_BYTES,
                );
                for (const s of r.sections) {
                  expect(Buffer.byteLength(s.text)).toBeLessThanOrEqual(
                    STATION_INSTRUCTION_SECTION_MAX_BYTES,
                  );
                  expect(s.text.trim().length).toBeGreaterThan(0);
                }
              }
            }
          }
        }
      }
    }
    expect(composed).toBeGreaterThan(50);
  });

  test('the full text is a real fraction of the limits, not trivially empty', () => {
    const r = compose(caps());
    expect(r.sections.map((s) => s.id)).toEqual([
      'orchestration',
      'engine-setup',
      'sessions',
      'replies',
      'browser',
      'devices',
      'tool-loading',
    ]);
    expect(Buffer.byteLength(r.text)).toBeGreaterThan(2_000);
  });

  test('bound checker rejects an oversized section and an oversized total', () => {
    const big = 'x'.repeat(STATION_INSTRUCTION_SECTION_MAX_BYTES + 1);
    expect(() =>
      assertStationInstructionBounds([{ id: 'a', text: big }], big),
    ).toThrow(/section "a"/);
    const ok = 'y'.repeat(STATION_INSTRUCTION_SECTION_MAX_BYTES);
    expect(() =>
      assertStationInstructionBounds(
        [{ id: 'a', text: ok }],
        'z'.repeat(STATION_INSTRUCTIONS_MAX_BYTES + 1),
      ),
    ).toThrow(/Station instructions are/);
    expect(() =>
      assertStationInstructionBounds([{ id: 'a', text: ok }], ok),
    ).not.toThrow();
  });

  test('removing any single tool removes every mention of it', () => {
    const full = caps();
    const baseline = namedTools(compose(full).text);
    for (const tool of full.controlTools) {
      if (!baseline.has(tool)) continue;
      const without = new Set(full.controlTools);
      without.delete(tool);
      const r = composeStationInstructions({ ...full, controlTools: without });
      expect(namedTools(r?.text ?? ''), `after removing ${tool}`).not.toContain(
        tool,
      );
    }
  });

  test('file-only access distinguishes deliverables from edits without offering PRs', () => {
    const { text } = compose(caps({ controlTools: new Set(['declare_file']) }));
    expect(text).toContain('`declare_file` for finished deliverables only');
    expect(text).toContain('Skip code and mere edits');
    expect(text).toContain('mcp__station-control__declare_file');
    expect(text).not.toContain('declare_pull_request');
  });

  test('says when to delegate only as far as the offered tools allow', () => {
    const text = (names: string[], delegated = false) =>
      composeStationInstructions(
        caps({
          controlTools: new Set(names),
          delegated,
          canDelegateFromChild: delegated,
        }),
      )?.text ?? '';
    const SPLIT = 'Split only independent work. Name the proof';
    const DEVICE = 'If work needs an OS, choose a Station';
    const REVIEW = 'For a review, prefer a ready model family other than';
    const every = [
      'delegate_task',
      'list_delegation_targets',
      'list_delegation_environments',
    ];
    for (const line of [SPLIT, DEVICE, REVIEW])
      expect(text(every)).toContain(line);
    // The rules the guidance must not loosen are still said beside it.
    expect(text(every)).toContain('Native subagents only on request.');
    expect(text(every)).toContain('Get approval to switch Agent or model.');

    expect(text(['delegate_task'])).toContain(SPLIT);
    expect(text(['delegate_task'])).not.toContain(DEVICE);
    // Without the target list a ready model is not knowable.
    expect(text(['delegate_task'])).not.toContain(REVIEW);
    // A delegated child stays on this Station, so it is not told to choose one.
    expect(text(every, true)).toContain(SPLIT);
    expect(text(every, true)).not.toContain(DEVICE);
    expect(text(every.slice(1))).not.toMatch(/Split only|choose a Station/);
  });

  test('omits whole sections when their tools are not offered', () => {
    const only = (...names: string[]) =>
      composeStationInstructions(
        caps({
          controlTools: new Set(names),
          browser: false,
          devices: false,
          progressiveFamilies: false,
          toolSearch: false,
        }),
      );
    expect(only('notify_user')?.sections.map((s) => s.id)).toEqual(['replies']);
    expect(only('wait_session')?.sections.map((s) => s.id)).toEqual([
      'sessions',
    ]);
    expect(only('list_conversations')?.text).toContain(
      'Find chats via `list_conversations`. Report gaps.',
    );
    expect(only('list_agents', 'get_task')).toBeUndefined();
    expect(only('delegate_task')?.sections.map((s) => s.id)).toEqual([
      'orchestration',
    ]);
    // device tools offered but devices disabled, or the reverse
    expect(
      composeStationInstructions(
        caps({ devices: false, browser: false, progressiveFamilies: false }),
      )?.sections.map((s) => s.id),
    ).not.toContain('devices');
    expect(
      composeStationInstructions(
        caps({
          controlTools: new Set(['notify_user']),
          devices: true,
          browser: false,
          progressiveFamilies: false,
          toolSearch: false,
        }),
      )?.sections.map((s) => s.id),
    ).toEqual(['replies']);
  });

  test('visual replies route through html_preview then html_render by default, with the preview refusal fallback', () => {
    const text = compose(caps()).text;
    // The default route for a chart or visual, before any Artifact skill.
    expect(text).toContain('`html_preview`, then `html_render`');
    // Preview failure still permits publication.
    expect(text).toContain(
      'If WebRTC or Artifact auth blocks preview, ensure `html_render` publishes it inline. Never substitute a file or local server',
    );
    // Neither line exists when the visual tools are not offered.
    const without = compose(
      caps({
        controlTools: new Set(['notify_user']),
        browser: false,
        devices: false,
        progressiveFamilies: false,
        toolSearch: false,
      }),
    ).text;
    expect(without).not.toContain('html_preview');
    expect(without).not.toContain('html_render');
    expect(without).not.toContain('Artifact');
  });

  test('orchestration discovery follows what is offered', () => {
    const base = ['delegate_task', 'wait_session'];
    const withTargets = compose(
      caps({
        controlTools: new Set([
          ...base,
          'list_delegation_targets',
          'list_agents',
        ]),
      }),
    ).text;
    expect(withTargets).toContain('call `list_delegation_targets` once');
    expect(withTargets).toContain('use `list_agents` and delegate only');

    const targetsOnly = compose(
      caps({ controlTools: new Set([...base, 'list_delegation_targets']) }),
    ).text;
    expect(targetsOnly).toContain('If it is refused, delegate only');
    expect(namedTools(targetsOnly)).not.toContain('list_agents');

    const agentsOnly = compose(
      caps({ controlTools: new Set([...base, 'list_agents']) }),
    ).text;
    expect(agentsOnly).toContain('call `list_agents` once');
    expect(namedTools(agentsOnly)).not.toContain('list_delegation_targets');

    const neither = compose(caps({ controlTools: new Set(base) })).text;
    expect(neither).toContain('Delegate only to an Agent the user named.');
  });
});

describe('assurance filtering', () => {
  test('a non-bound caller is never told about bound-only tools', () => {
    const boundOnly = CATALOG.filter(
      (n) => stationControlToolPolicy(n)?.assurance === 'bound',
    );
    expect(boundOnly.length).toBeGreaterThan(10);
    for (const assurance of ['delegated-custody', 'bearer-exposed'] as const) {
      const r = compose(
        caps({ assurance, harness: 'codex', toolSearch: false }),
      );
      const named = namedTools(r.text);
      for (const n of boundOnly)
        expect(named, `${assurance}: ${n}`).not.toContain(n);
      expect(r.sections.map((s) => s.id)).not.toContain('devices');
      expect(named).toContain('list_delegation_targets');
    }
  });

  test('every assurance names only tools its effective set offers', () => {
    for (const assurance of ASSURANCES) {
      const c = caps({ assurance });
      const r = compose(c);
      const allowed = new Set([...c.controlTools, ...BROWSER, ...DISCOVERY]);
      for (const n of namedTools(r.text)) {
        expect(allowed.has(n), `${assurance}: ${n}`).toBe(true);
      }
    }
  });
});

describe('delegated child', () => {
  test('replaces orchestration and offers neither delegate_task nor send_message', () => {
    const c = caps({ delegated: true });
    expect(c.controlTools.has('delegate_task')).toBe(true);
    const r = compose(c);
    const ids = r.sections.map((s) => s.id);
    expect(ids).toContain('delegated-child');
    expect(ids).not.toContain('orchestration');
    for (const s of r.sections) {
      if (s.id === 'delegated-child') continue;
      const named = namedTools(s.text);
      expect(named, s.id).not.toContain('delegate_task');
      expect(named, s.id).not.toContain('send_message');
    }
    // the tool-loading line never asks to load the refused tools
    const loading = r.sections.find((s) => s.id === 'tool-loading')?.text ?? '';
    expect(loading).toContain('select:');
    expect(loading).not.toContain('delegate_task');
    expect(loading).not.toContain('send_message');
    // the child section states the prohibition rather than offering
    const child =
      r.sections.find((s) => s.id === 'delegated-child')?.text ?? '';
    expect(child).toContain('tell your parent');

    const canDelegate = compose(
      caps({ delegated: true, canDelegateFromChild: true }),
    );
    expect(namedTools(canDelegate.text)).toContain('delegate_task');
    expect(namedTools(canDelegate.text)).not.toContain('send_message');
  });

  test('the devices section does not advise delegating device work to a delegated child', () => {
    const parent = compose(caps());
    const parentDevices =
      parent.sections.find((s) => s.id === 'devices')?.text ?? '';
    expect(parentDevices).toContain('When you delegate device work');
    const child = compose(caps({ delegated: true }));
    const childDevices =
      child.sections.find((s) => s.id === 'devices')?.text ?? '';
    expect(childDevices).toContain('`device_open`');
    expect(childDevices).not.toContain('delegate');
  });

  test('says nothing about delegation when neither tool is offered', () => {
    const tools = new Set(['wait_session', 'notify_user']);
    const r = compose(caps({ delegated: true, controlTools: tools }));
    expect(r.sections.map((s) => s.id)).not.toContain('delegated-child');
    expect(r.text).not.toContain('delegate_task');
  });
});

describe('tool loading', () => {
  const loadingOf = (c: StationInstructionCapabilities) =>
    composeStationInstructions(c)?.sections.find((s) => s.id === 'tool-loading')
      ?.text ?? '';

  test('Claude ToolSearch line selects exactly the tools named above, with the right server prefixes', () => {
    const r = compose(caps({ progressiveFamilies: false }));
    const loading = r.sections.find((s) => s.id === 'tool-loading')?.text ?? '';
    const m = loading.match(/select:([^`]+)`/);
    expect(m).not.toBeNull();
    const selected = (m?.[1] ?? '').split(',');
    const aboveText = r.sections
      .filter((s) => s.id !== 'tool-loading')
      .map((s) => s.text)
      .join('\n');
    const above = namedTools(aboveText);
    const expected = [...above].map((n) =>
      BROWSER.includes(n)
        ? `mcp__station-browser__${n}`
        : `mcp__station-control__${n}`,
    );
    expect(selected.sort()).toEqual(expected.sort());
    expect(
      selected.some((s) => s === 'mcp__station-browser__browser_open'),
    ).toBe(true);
    expect(
      selected.some((s) => s === 'mcp__station-control__delegate_task'),
    ).toBe(true);
    expect(
      selected.every((s) =>
        /^mcp__station-(control|browser)__[a-z_]+$/.test(s),
      ),
    ).toBe(true);
  });

  test('is absent for non-Claude harnesses and when ToolSearch is off', () => {
    expect(
      loadingOf(caps({ harness: 'codex', progressiveFamilies: false })),
    ).toBe('');
    expect(
      loadingOf(caps({ toolSearch: false, progressiveFamilies: false })),
    ).toBe('');
    expect(
      loadingOf(
        caps({
          toolSearch: true,
          harness: 'claude',
          progressiveFamilies: false,
        }),
      ),
    ).toContain('ToolSearch');
  });

  test('progressive families line appears only when enabled and names the discovery tools', () => {
    expect(loadingOf(caps({ harness: 'codex', toolSearch: false }))).toContain(
      '`list_tool_families`, then `load_tool_family`',
    );
    expect(
      loadingOf(
        caps({
          harness: 'codex',
          toolSearch: false,
          progressiveFamilies: false,
        }),
      ),
    ).toBe('');
  });

  test('browser tools are only loaded when the browser is delivered', () => {
    const loading = loadingOf(
      caps({ browser: false, progressiveFamilies: false }),
    );
    expect(loading).toContain('mcp__station-control__');
    expect(loading).not.toContain('mcp__station-browser__');
  });
});

describe('digest and wrapper', () => {
  test('digest is a stable hash of the composed text', () => {
    const a = compose(caps());
    const b = compose(caps());
    expect(a.digest).toBe(b.digest);
    expect(a.digest).toMatch(/^[0-9a-f]{16}$/);
    const c = compose(caps({ browser: false }));
    expect(c.digest).not.toBe(a.digest);
  });

  test('wraps first-turn text in a station_instructions tag', () => {
    expect(wrapFirstTurnStationInstructions('hello')).toBe(
      '<station_instructions>\nhello\n</station_instructions>',
    );
  });
});

// #6067 review finding 6: a session that holds Station Control without the
// default set reads what it read before the default set existed. The digests
// below are the base commit's own output: `composeStationInstructions` of
// `54be624b39` (`git show 54be624b39:` this module, run on 2026-12-18 against
// these exact inputs), recorded as `sha256[0..16]:bytes` of the text. They
// include the engine setup button and return prompt updates, and the
// shorter Session, chat discovery, browser and file guidance in the whole-catalog case.
// The guidance on when to delegate came
// later and is said to every session that can delegate, so it is set aside
// here, by its exact lines; anything else that changes still fails.
describe('a session without the default set is told what the base commit told it', () => {
  const digest = (text: string | undefined) =>
    text === undefined
      ? 'none'
      : `${createHash('sha256').update(text).digest('hex').slice(0, 16)}:${Buffer.byteLength(text)}`;
  const WHEN_TO_DELEGATE = [
    '- Split only independent work. Name the proof each child must return.\n',
    '- If work needs an OS, choose a Station that has it with `list_delegation_environments`. An unlisted fact is unknown.\n',
    '- For a review, prefer a ready model family other than the author’s unless the user named one.\n',
    // The ToolSearch line loads the tool the guidance names.
    'mcp__station-control__list_delegation_environments,',
  ];
  const withoutWhenToDelegate = (text: string | undefined) =>
    WHEN_TO_DELEGATE.reduce((rest, added) => rest?.replace(added, ''), text);
  const shape = {
    browser: false,
    devices: false,
    delegated: false,
    toolSearch: false,
    progressiveFamilies: false,
  };
  const INPUTS: Record<string, [StationInstructionCapabilities, string]> = {
    'a narrowed selection with no wait_session (Claude)': [
      {
        ...shape,
        harness: 'claude',
        controlTools: new Set([
          'delegate_task',
          'get_task',
          'list_delegation_targets',
          'list_delegated_tasks',
          'send_message',
        ]),
      },
      '96dab52781c81e7e:813',
    ],
    'a narrowed selection with no wait_session (ACP)': [
      {
        ...shape,
        harness: 'acp',
        controlTools: new Set(['delegate_task', 'get_task', 'list_agents']),
      },
      '56a964b4c25abc6d:736',
    ],
    'the whole catalog (Claude, browser, devices, tool search)': [
      {
        ...shape,
        harness: 'claude',
        browser: true,
        devices: true,
        toolSearch: true,
        controlTools: new Set(CATALOG),
      },
      '0eb477ec07ceee70:5207',
    ],
  };

  test.each(Object.entries(INPUTS))('%s', (_label, [input, recorded]) => {
    expect(
      digest(withoutWhenToDelegate(composeStationInstructions(input)?.text)),
    ).toBe(recorded);
  });

  test('only the default set, which cannot wait on a Session, is told a result arrives and not to poll', () => {
    const POLL =
      'A task’s result arrives here when it settles. End your turn; do not poll.';
    const [narrowed] =
      INPUTS['a narrowed selection with no wait_session (Claude)']!;
    expect(composeStationInstructions(narrowed)?.text).not.toContain(POLL);
    expect(
      composeStationInstructions({ ...narrowed, defaultSet: true })?.text,
    ).toContain(POLL);
    // A default set that could wait would be told how instead.
    expect(
      composeStationInstructions({
        ...narrowed,
        defaultSet: true,
        controlTools: new Set([...narrowed.controlTools, 'wait_session']),
      })?.text,
    ).not.toContain(POLL);
  });
});
