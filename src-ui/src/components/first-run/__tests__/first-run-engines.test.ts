/**
 * Which engines the automatic engine preparation may offer, tested where the
 * decision lives.
 */

import type { ExternalEngineReadinessProjection } from '@kontourai/station-contracts/system-status';
import { describe, expect, test } from 'vitest';
import type { AgentData } from '../../../contexts/AgentsContext';
import { buildFirstRunEngineOptions } from '../first-run-engines';

function engine(
  overrides: Partial<ExternalEngineReadinessProjection> & { name: string },
): ExternalEngineReadinessProjection {
  return {
    engineId: overrides.name.toLowerCase(),
    detected: false,
    ready: false,
    source: null,
    ...overrides,
  } as ExternalEngineReadinessProjection;
}

function agent(overrides: Partial<AgentData>): AgentData {
  return {
    slug: 'an-agent',
    name: 'An Agent',
    ...overrides,
  } as AgentData;
}

const READY_CODEX = engine({
  name: 'Codex',
  engineConnectionId: 'codex' as never,
  detected: true,
  ready: true,
  source: 'cli',
});

describe('buildFirstRunEngineOptions — what the checklist may offer', () => {
  test('a detected registry Engine is selectable, pre-ticked, and labelled as a connect action', () => {
    const [option] = buildFirstRunEngineOptions({
      engines: [
        engine({
          name: 'Kiro CLI',
          detected: true,
          reason: 'not_connected',
          registryEntryId: 'kiro',
        }),
      ],
      agents: [],
    });
    expect(option).toMatchObject({
      state: 'detected_connect',
      registryEntryId: 'kiro',
      defaultChecked: true,
      selectable: true,
    });
    expect(option.note).toBe(
      'Kiro CLI is available to connect on this Station.',
    );
  });
  test('a ready, addressable engine is offered and pre-ticked', () => {
    const [option] = buildFirstRunEngineOptions({
      engines: [READY_CODEX],
      agents: [],
    });
    expect(option).toMatchObject({
      engineId: 'codex',
      name: 'Codex',
      state: 'available',
      defaultChecked: true,
      selectable: true,
    });
  });

  test('an engine that already has an authored Agent is ticked and locked', () => {
    // Idempotency has to be VISIBLE, not merely safe: a second device against
    // the same home must show the user what they already have.
    const [option] = buildFirstRunEngineOptions({
      engines: [READY_CODEX],
      agents: [
        agent({
          name: 'Codex Agent',
          execution: { agentConnectionId: 'codex' } as never,
        }),
      ],
    });
    expect(option).toMatchObject({
      state: 'enabled',
      defaultChecked: true,
      selectable: false,
    });
    expect(option.note).toContain('Codex Agent');
  });

  test('a project-OWNED Agent does not make an engine read as already enabled', () => {
    // First run has no project context, and §3.3 A1 says an owned Agent never
    // appears outside its own project. Counting one here would claim "Already
    // set up as X" for an Agent this context cannot reach, while the global
    // picker still offers Enable for the same engine (archive#3027, the defect
    // the picker already paid a to fix).
    const [option] = buildFirstRunEngineOptions({
      engines: [READY_CODEX],
      agents: [
        agent({
          name: 'Codex Agent',
          project: 'some-project',
          execution: { agentConnectionId: 'codex' } as never,
        }),
      ],
    });
    expect(option.state).toBe('available');
    expect(option.selectable).toBe(true);
  });

  test('a global Agent bound to the engine still counts', () => {
    // The other direction, so the scoping cannot pass by excluding everything.
    const [option] = buildFirstRunEngineOptions({
      engines: [READY_CODEX],
      agents: [
        agent({
          name: 'Codex Agent',
          execution: { agentConnectionId: 'codex' } as never,
        }),
      ],
    });
    expect(option.state).toBe('enabled');
  });

  test('the engine-default alias row itself never counts as already enabled', () => {
    // The alias carries the same binding as the authored Agent would, so the
    // FIND has to exclude it — otherwise every engine reads as done and the
    // chapter creates nothing, ever.
    const [option] = buildFirstRunEngineOptions({
      engines: [READY_CODEX],
      agents: [
        agent({
          name: 'Codex',
          engineDefault: true,
          execution: { agentConnectionId: 'codex' } as never,
        }),
      ],
    });
    expect(option.state).toBe('available');
  });

  test('an already-enabled engine that is no longer ready says both things', () => {
    const [option] = buildFirstRunEngineOptions({
      engines: [
        engine({
          name: 'Codex',
          engineConnectionId: 'codex' as never,
          detected: true,
          reason: 'sign_in_required',
        }),
      ],
      agents: [
        agent({
          name: 'Codex Agent',
          execution: { agentConnectionId: 'codex' } as never,
        }),
      ],
    });
    expect(option.state).toBe('enabled');
    expect(option.note).toContain('Codex Agent');
    expect(option.note).toContain('Sign in to Codex');
  });

  test('a detected but unready engine is shown with its reason and cannot be ticked', () => {
    // The server withholds the alias row's `enable` signal for exactly these,
    // so offering one would offer a click that could not succeed.
    const [option] = buildFirstRunEngineOptions({
      engines: [
        engine({
          name: 'Claude Code',
          engineConnectionId: 'claude' as never,
          detected: true,
          reason: 'sign_in_required',
        }),
      ],
      agents: [],
    });
    expect(option).toMatchObject({
      state: 'blocked',
      defaultChecked: false,
      selectable: false,
    });
    expect(option.note).toBe('Sign in to Claude Code to use it here.');
  });

  test.each([
    ['disabled' as const, 'Codex is turned off in Customize.'],
    ['cannot_verify' as const, 'Station could not verify Codex is ready.'],
    ['missing_prerequisites' as const, 'Codex needs its setup finished first.'],
    [undefined, 'Codex is not ready yet.'],
  ])('states the reason for %s', (reason, expected) => {
    const [option] = buildFirstRunEngineOptions({
      engines: [
        engine({
          name: 'Codex',
          engineConnectionId: 'codex' as never,
          detected: true,
          ...(reason ? { reason } : {}),
        }),
      ],
      agents: [],
    });
    expect(option.note).toBe(expected);
  });

  test('an unverifiable engine is shown even though nothing was detected', () => {
    // Mirrors `setupBannerVariant`'s existing rule: an adapter Station could
    // not probe is an unknown, not an absence.
    const [option] = buildFirstRunEngineOptions({
      engines: [
        engine({
          name: 'Plugin Engine',
          engineConnectionId: 'plugin' as never,
          reason: 'cannot_verify',
        }),
      ],
      agents: [],
    });
    expect(option.state).toBe('blocked');
  });

  test('a ready engine with no connection identity is shown, not offered', () => {
    // There is nothing an Agent could bind to, and
    // dropping the row would be indistinguishable from Station not supporting
    // the engine at all.
    const [option] = buildFirstRunEngineOptions({
      engines: [engine({ name: 'Unbound', detected: true, ready: true })],
      agents: [],
    });
    expect(option).toMatchObject({ state: 'blocked', selectable: false });
    expect(option.note).toBe('Station has no connection for Unbound yet.');
  });

  test('an undetected engine is secondary and never ticked', () => {
    const [option] = buildFirstRunEngineOptions({
      engines: [
        engine({
          name: 'Codex',
          engineConnectionId: 'codex' as never,
          reason: 'missing_prerequisites',
        }),
      ],
      agents: [],
    });
    expect(option).toMatchObject({
      state: 'undetected',
      defaultChecked: false,
      selectable: false,
      note: 'Not found on this computer.',
    });
  });

  test('orders actionable rows first and keeps the producer order inside a group', () => {
    const options = buildFirstRunEngineOptions({
      engines: [
        engine({ name: 'Gone', engineConnectionId: 'gone' as never }),
        engine({
          name: 'Blocked',
          engineConnectionId: 'blocked' as never,
          detected: true,
        }),
        { ...READY_CODEX, engineId: 'codex' as never, name: 'Codex' },
        engine({
          name: 'Second Ready',
          engineId: 'second' as never,
          engineConnectionId: 'second' as never,
          detected: true,
          ready: true,
        }),
      ],
      agents: [],
    });
    expect(options.map((option) => option.name)).toEqual([
      'Codex',
      'Second Ready',
      'Blocked',
      'Gone',
    ]);
  });
});
