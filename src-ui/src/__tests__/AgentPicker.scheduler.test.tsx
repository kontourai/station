/** @vitest-environment jsdom */

import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { EnrichedAgentProjection } from '@kontourai/station-contracts/enriched-agent';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const useAgents = vi.hoisted(() => vi.fn());
/** The READ's state, so a fixture can express settled-but-FAILED (#1536 D2). */
const catalogRead = vi.hoisted(() => ({
  loaded: true,
  settled: true,
  failed: false,
}));

vi.mock('../contexts/AgentsContext', () => ({
  useAgents,
  useAgentsLoaded: () => catalogRead.loaded,
  useAgentCatalogRead: () => ({ ...catalogRead, retry: () => {} }),
}));

import { AgentPicker } from '../components/scheduler/AgentPicker';
import {
  SCHEDULER_ENGINE_AGENT_REASON,
  schedulerAgentOptions,
  schedulerAgentRunnability,
} from '../components/scheduler/schedulerAgentOptions';

const agent = (
  slug: string,
  overrides: Partial<EnrichedAgentProjection> = {},
): EnrichedAgentProjection => ({
  slug: agentId(slug),
  name: slug,
  ...overrides,
});

describe('scheduler Agent options', () => {
  beforeEach(() => {
    catalogRead.loaded = true;
    catalogRead.settled = true;
    catalogRead.failed = false;
  });

  test('lists every agent the in-process runner can resolve, and only those', () => {
    // #1536 L2: this used to assert a `schedulerRunnableAgents` helper with no
    // production consumer, under a name describing what the PICKER does. The
    // picker lists `eligible`; runnability decides which of those rows a click
    // may take. Both are asserted here, on the derivation the picker uses.
    const options = schedulerAgentOptions([
      agent('station'),
      agent('external-station', {
        execution: { agentConnectionId: engineConnectionId('claude') },
      }),
      agent('reviewer'),
      agent('claude', {
        execution: { agentConnectionId: engineConnectionId('claude') },
      }),
      agent('offline', { available: false }),
    ]);

    // Every Station-engine Agent is a ROW, including the one that cannot run:
    // its reason is the only thing that says what to fix.
    expect(options.eligible.map(({ slug }) => slug)).toEqual([
      'station',
      'reviewer',
      'offline',
    ]);
    // The bound ones are not offered at all — the runner cannot resolve them.
    expect(options.excludedEngineAgents.map(({ slug }) => slug)).toEqual([
      'external-station',
      'claude',
    ]);
    // And only a runnable row is selectable.
    expect(
      options.eligible
        .filter(
          ({ slug }) =>
            schedulerAgentRunnability(options.eligible, slug).runnable,
        )
        .map(({ slug }) => slug),
    ).toEqual(['station', 'reviewer']);
  });

  test('separates the engine-binding contract from current readiness', () => {
    const options = schedulerAgentOptions([
      agent('station', {
        available: false,
        unavailableReason: 'No model resolves yet.',
      }),
      agent('claude', {
        name: 'Claude Code',
        execution: { agentConnectionId: engineConnectionId('claude') },
      }),
      agent('reviewer'),
    ]);

    // An eligible-but-unready Agent is still listed; a bound one never is.
    expect(options.eligible.map(({ slug }) => slug)).toEqual([
      'station',
      'reviewer',
    ]);
    expect(options.excludedEngineAgents.map(({ slug }) => slug)).toEqual([
      'claude',
    ]);
    // The default is the first eligible Agent that can actually run.
    expect(options.defaultSlug).toBe('reviewer');
  });

  test('reports an engine-bound agent as unrunnable for the scheduler even when the server calls it available', () => {
    const agents = [
      agent('claude', {
        available: true,
        execution: { agentConnectionId: engineConnectionId('claude') },
      }),
    ];

    expect(schedulerAgentRunnability(agents, 'claude')).toEqual({
      runnable: false,
      reason: SCHEDULER_ENGINE_AGENT_REASON,
    });
    expect(schedulerAgentOptions(agents).defaultSlug).toBeNull();
  });

  test('passes the server reason through for an eligible agent that cannot run', () => {
    expect(
      schedulerAgentRunnability(
        [
          agent('station', {
            available: false,
            unavailableReason: 'No model resolves yet.',
          }),
        ],
        'station',
      ),
    ).toEqual({ runnable: false, reason: 'No model resolves yet.' });
  });

  test('keeps a bound non-runnable agent visible when no agent is selectable', () => {
    useAgents.mockReturnValue([
      agent('claude', {
        name: 'Claude Code',
        execution: { agentConnectionId: engineConnectionId('claude') },
      }),
    ]);

    render(<AgentPicker value="claude" onChange={vi.fn()} />);

    const trigger = screen.getByRole('button', {
      name: /Claude Code.*not runnable here/i,
    });
    expect((trigger as HTMLButtonElement).disabled).toBe(true);
    expect(trigger.textContent).not.toContain('No runnable agents');
  });

  test('shows the selected agent’s engine and model, read only', () => {
    const onChange = vi.fn();
    useAgents.mockReturnValue([
      agent('reviewer', {
        name: 'Reviewer',
        engineDisplayName: 'Example Engine',
        model: 'Example Model',
      }),
    ]);
    render(<AgentPicker value="reviewer" onChange={onChange} />);
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Reviewer Example Engine · Example Model',
      }),
    );
    expect(screen.getByRole('dialog').textContent).toContain(
      'Example Engine · Example Model',
    );
    expect(onChange).not.toHaveBeenCalled();
  });

  test('lists an eligible-but-unready agent as a disabled row carrying its reason', () => {
    const onChange = vi.fn();
    useAgents.mockReturnValue([
      agent('station', {
        name: 'Station',
        available: false,
        unavailableReason: 'No model resolves yet.',
      }),
      agent('reviewer', { name: 'Reviewer' }),
    ]);

    render(<AgentPicker value="reviewer" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /Reviewer/ }));

    const stationRow = screen.getByRole('button', {
      name: /^Station.*Not runnable here/,
    });
    expect((stationRow as HTMLButtonElement).disabled).toBe(true);
    expect(stationRow.textContent).toContain('No model resolves yet.');
    fireEvent.click(stationRow);
    expect(onChange).not.toHaveBeenCalled();
  });

  test('offers an agent that cannot run now when the choice only records it', () => {
    const onChange = vi.fn();
    useAgents.mockReturnValue([
      agent('station', {
        name: 'Station',
        available: false,
        unavailableReason: 'No model resolves yet.',
      }),
      agent('reviewer', { name: 'Reviewer' }),
    ]);

    render(
      <AgentPicker value="station" onChange={onChange} allowUnavailable />,
    );
    const trigger = screen.getByRole('button', { name: /^Station/ });
    expect(trigger.textContent).not.toContain('Not runnable here');
    fireEvent.click(trigger);

    const list = screen.getByRole('dialog');
    expect(list.textContent).not.toContain('Not runnable here');
    fireEvent.click(within(list).getByRole('button', { name: /^Station/ }));
    expect(onChange).toHaveBeenCalledWith('station');
  });

  test('withholds the "no runnable agents" verdict until the catalog answers', () => {
    // #1536 H1-2: an unanswered catalog is `[]`, indistinguishable from one that
    // genuinely holds nothing. A verdict waits for the answer.
    catalogRead.loaded = false;
    catalogRead.settled = false;
    useAgents.mockReturnValue([]);

    render(<AgentPicker value="station" onChange={vi.fn()} />);

    // The shared loading primitive stands in for the control; its `label` is
    // the placeholder's accessible name.
    expect(screen.getByLabelText('Loading agents')).toBeTruthy();
    expect(screen.queryByText('No runnable agents')).toBeNull();
  });

  test('stops waiting once the read has ANSWERED with a failure', () => {
    // #1536 D2: gating the skeleton on `isSuccess` left it spinning forever
    // after a failed read — beside the field's own "could not load the Agent
    // catalog / Try again", which is the sentence that explains it.
    catalogRead.loaded = false;
    catalogRead.settled = true;
    catalogRead.failed = true;
    useAgents.mockReturnValue([]);

    render(<AgentPicker value="station" onChange={vi.fn()} />);

    expect(screen.queryByLabelText('Loading agents')).toBeNull();
    // No second, weaker account of the same failure either.
    expect(screen.queryByText('No runnable agents')).toBeNull();
    // #1536 R5: "Agent unavailable" overclaimed — no Agent was found
    // unavailable; the CATALOG did not load, which is a different fact and the
    // one the field's error explains.
    const trigger = screen.getByRole('button', {
      name: 'Agent catalog unavailable',
    }) as HTMLButtonElement;
    expect(trigger.disabled).toBe(true);
    expect(
      screen.queryByRole('button', { name: 'Agent unavailable' }),
    ).toBeNull();
    // #1536 S1: it points at the id its HOST gave it — hardcoding one is how the
    // monitor branch came to name an element that was not rendered. With no id
    // supplied it describes nothing rather than dangling.
    expect(trigger.getAttribute('aria-describedby')).toBeNull();
  });

  test('describes itself by the id its host supplies, and nothing otherwise', () => {
    catalogRead.loaded = false;
    catalogRead.settled = true;
    catalogRead.failed = true;
    useAgents.mockReturnValue([]);

    const { unmount } = render(
      <AgentPicker
        value="station"
        onChange={vi.fn()}
        catalogErrorId="host-owned-error"
      />,
    );
    expect(
      screen
        .getByRole('button', { name: 'Agent catalog unavailable' })
        .getAttribute('aria-describedby'),
    ).toBe('host-owned-error');
    unmount();
  });
});

// Pin the literal: the row reason is derived from this constant everywhere.
test("the engine-bound row reason names Station's engine", () => {
  expect(SCHEDULER_ENGINE_AGENT_REASON).toBe(
    "Automations run on Station's engine. This agent uses another engine.",
  );
});

describe('the scheduled Agent picker inside the New automation dialog', () => {
  beforeEach(() => {
    catalogRead.loaded = true;
    catalogRead.settled = true;
    catalogRead.failed = false;
    useAgents.mockReturnValue([agent('station'), agent('reviewer')]);
    document.documentElement.style.setProperty(
      '--layer-surface-popover',
      '9250',
    );
  });

  test('opens above its dialog host, ready to filter', () => {
    try {
      // The dialog's layer, stated inline: jsdom loads no stylesheet.
      render(
        <div style={{ position: 'fixed', zIndex: 10000 }}>
          <AgentPicker value="station" onChange={vi.fn()} />
        </div>,
      );
      fireEvent.click(screen.getByRole('button', { name: /station/ }));

      const picker = screen.getByRole('dialog', {
        name: 'Choose scheduled Agent',
      });
      const overlay = picker.closest<HTMLElement>(
        '.responsive-surface-overlay',
      );
      expect(
        overlay?.style.getPropertyValue('--responsive-host-raised-layer'),
      ).toBe('10001');
      expect(document.activeElement).toBe(
        screen.getByRole('textbox', { name: 'Filter agents' }),
      );
    } finally {
      document.documentElement.style.removeProperty('--layer-surface-popover');
    }
  });
});
