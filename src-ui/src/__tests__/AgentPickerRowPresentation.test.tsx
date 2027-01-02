// @vitest-environment jsdom

import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { AgentPickerGroups } from '../components/chat-start/AgentPickerRow';
import type { AgentData } from '../contexts/AgentsContext';

vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => ({ hostName: 'home-server' }),
}));

// The engine-default row for a connection its owner named after the engine
// plus where it runs, as the phone picker showed it.
const PROXIED_CLAUDE: AgentData = {
  slug: agentId('claude-code'),
  name: 'Claude Code',
  source: 'local',
  engineDefault: true,
  engineDisplayName: 'Claude Code (home-server proxy)',
  execution: { agentConnectionId: engineConnectionId('claude-proxy') },
};
// A custom Agent on that same engine: its name is not the engine's, so the
// whole engine name is what tells the user where it runs.
const REVIEWER_ON_PROXY: AgentData = {
  slug: agentId('reviewer'),
  name: 'Reviewer',
  source: 'local',
  engineDisplayName: 'Claude Code (home-server proxy)',
  execution: { agentConnectionId: engineConnectionId('claude-proxy') },
};
const KIRO: AgentData = {
  slug: agentId('kiro'),
  name: 'Kiro CLI',
  source: 'acp',
  engineConnectionType: 'acp',
  connectionName: 'Kiro CLI',
};

function renderRows(
  agents: AgentData[],
  model: (agent: AgentData) => { label: string; unavailable: boolean },
  newChatDefaultSlug?: string,
) {
  return render(
    <AgentPickerGroups
      groups={[{ label: 'Coding apps', glyph: 'engine', agents }]}
      flatList={agents}
      selectedIndex={0}
      onChoose={() => {}}
      onHover={() => {}}
      modelLabelFor={(agent) => model(agent).label}
      modelUnavailableFor={(agent) => model(agent).unavailable}
      onOpenModel={() => {}}
      fixDisabledFor={() => undefined}
      onFix={() => {}}
      newChatDefaultSlug={newChatDefaultSlug}
    />,
  );
}

function row(slug: string): HTMLElement {
  const button = document.querySelector(`[data-agent-slug="${slug}"]`);
  const element = button?.closest('.new-chat-modal__agent-row');
  if (!(element instanceof HTMLElement)) throw new Error(`no row ${slug}`);
  return element;
}

afterEach(cleanup);

describe('Agent picker row presentation', () => {
  test('the provider warning follows the affected model and keeps it selectable', () => {
    const routeFailures = [
      { model: 'codex/example', reason: 'limit' as const },
    ];
    renderRows(
      [
        { ...PROXIED_CLAUDE, routeFailures, model: 'codex/example' },
        { ...REVIEWER_ON_PROXY, routeFailures, model: 'zai/example' },
      ],
      (agent) => ({ label: agent.model!, unavailable: false }),
    );
    expect(
      within(row(PROXIED_CLAUDE.slug)).getByText('Provider limit reached'),
    ).toBeTruthy();
    expect(
      within(row(REVIEWER_ON_PROXY.slug)).queryByText('Provider limit reached'),
    ).toBeNull();
    expect(
      document.querySelector<HTMLButtonElement>(
        `[data-agent-slug="${PROXIED_CLAUDE.slug}"]`,
      )?.disabled,
    ).toBe(false);
  });

  test('a row whose engine has not answered yet says so and can be chosen', () => {
    renderRows(
      [
        { ...PROXIED_CLAUDE, readiness: 'checking' },
        { ...REVIEWER_ON_PROXY, readiness: 'no-answer' },
        KIRO,
      ],
      () => ({ label: 'Opus', unavailable: false }),
    );
    expect(
      within(row(PROXIED_CLAUDE.slug)).getByText('Checking…'),
    ).toBeTruthy();
    expect(
      within(row(REVIEWER_ON_PROXY.slug)).getByText('No answer yet'),
    ).toBeTruthy();
    for (const { slug } of [PROXIED_CLAUDE, REVIEWER_ON_PROXY, KIRO])
      expect(
        document.querySelector<HTMLButtonElement>(`[data-agent-slug="${slug}"]`)
          ?.disabled,
      ).toBe(false);
    expect(row(KIRO.slug).textContent).not.toMatch(/Checking|No answer/);
  });

  test('the Agent the default for new chats names, and only it, is tagged', () => {
    renderRows(
      [PROXIED_CLAUDE, REVIEWER_ON_PROXY, KIRO],
      () => ({ label: 'Opus', unavailable: false }),
      REVIEWER_ON_PROXY.slug,
    );
    expect(
      within(row(REVIEWER_ON_PROXY.slug)).getByText('Default for new chats'),
    ).toBeTruthy();
    expect(screen.getAllByText('Default for new chats')).toHaveLength(1);
  });

  test('the tag is the row’s description, not part of its name', () => {
    renderRows(
      [PROXIED_CLAUDE, REVIEWER_ON_PROXY],
      () => ({ label: 'Opus', unavailable: false }),
      REVIEWER_ON_PROXY.slug,
    );
    // Named by the Agent and its purpose, as before; the tag is read once,
    // as the description.
    const tagged = screen.getByRole('button', {
      name: /^Reviewer/,
      description: 'Default for new chats',
    });
    expect(tagged.getAttribute('data-agent-slug')).toBe('reviewer');
    expect(
      screen.queryByRole('button', { name: /Default for new chats/ }),
    ).toBeNull();
    expect(
      screen.getByRole('button', { name: /^Claude Code/, description: '' }),
    ).toBeTruthy();
  });

  test('with no default recorded, no row is tagged', () => {
    renderRows([PROXIED_CLAUDE, KIRO], () => ({
      label: 'Opus',
      unavailable: false,
    }));
    expect(screen.queryByText('Default for new chats')).toBeNull();
  });

  test('shows the detected coding app mark and respects custom artwork', async () => {
    const gemini: AgentData = {
      slug: agentId('gemini-default'),
      name: 'Gemini CLI',
      source: 'acp',
      engineId: 'acp',
      execution: { agentConnectionId: engineConnectionId('gemini') },
      provenance: {
        origin: 'engine-detection',
        engineId: 'gemini',
        detectedAt: '2026-11-18T00:00:00Z',
      },
    };
    const custom = { ...gemini, slug: agentId('gemini-custom'), icon: '★' };
    renderRows([gemini, custom], () => ({
      label: 'Default',
      unavailable: false,
    }));

    await waitFor(() =>
      expect(
        row(gemini.slug).querySelector('[style*="/provider-icons/gemini.svg"]'),
      ).toBeTruthy(),
    );
    expect(within(row(custom.slug)).getByText('★')).toBeTruthy();
  });

  test('an engine named after the Agent shows only its qualifier', () => {
    renderRows([PROXIED_CLAUDE, REVIEWER_ON_PROXY], () => ({
      label: 'Opus',
      unavailable: false,
    }));
    const proxied = within(row(PROXIED_CLAUDE.slug));
    expect(proxied.getByText('home-server proxy')).toBeTruthy();
    expect(proxied.queryByText('Claude Code (home-server proxy)')).toBeNull();
    // An Agent with its own name keeps the whole engine name.
    expect(
      within(row(REVIEWER_ON_PROXY.slug)).getByText(
        'Claude Code (home-server proxy)',
      ),
    ).toBeTruthy();
  });

  test('only a single trailing qualifier is split off the engine name', () => {
    const twoGroups: AgentData = {
      ...PROXIED_CLAUDE,
      slug: agentId('claude-two'),
      engineDisplayName: 'Claude Code (a) (b)',
    };
    renderRows([twoGroups], () => ({ label: 'Opus', unavailable: false }));
    expect(
      within(row(twoGroups.slug)).getByText('Claude Code (a) (b)'),
    ).toBeTruthy();
  });

  test('a row with no resolvable engine draws no empty engine label', () => {
    // A custom Agent bound to a connection the catalog cannot name has no
    // engine descriptor; its meta line used to render empty and add height.
    const unresolved: AgentData = {
      slug: agentId('unresolved'),
      name: 'Unresolved',
      source: 'local',
      execution: { agentConnectionId: engineConnectionId('elsewhere') },
    };
    renderRows([unresolved], () => ({ label: 'Opus', unavailable: false }));
    expect(
      row(unresolved.slug).querySelector('.new-chat-modal__agent-engine'),
    ).toBeNull();
  });

  test('a state badge appears only on a blocked row with no fix of its own', () => {
    const fixable: AgentData = {
      ...KIRO,
      slug: agentId('kiro-fixable'),
      available: false,
      unavailableReason: 'Kiro CLI connection is broken.',
      unavailableFix: { kind: 'connection-broken' },
    };
    const policy: AgentData = {
      ...KIRO,
      slug: agentId('kiro-policy'),
      available: false,
      unavailableReason: 'An external policy currently prevents launch.',
      unavailableFix: { kind: 'policy' },
    };
    renderRows([PROXIED_CLAUDE, fixable, policy], () => ({
      label: 'Opus',
      unavailable: false,
    }));
    const badge = (slug: string) =>
      row(slug).querySelector('.agent-readiness__status');
    // Ready: choosable says it; no "Ready" badge.
    expect(badge(PROXIED_CLAUDE.slug)).toBeNull();
    expect(within(row(PROXIED_CLAUDE.slug)).queryByText('Ready')).toBeNull();
    // Blocked with a fix: disabled, with its one button, and no badge.
    const fixableSelect = row(fixable.slug).querySelector(
      'button[data-agent-slug]',
    ) as HTMLButtonElement;
    expect(fixableSelect.disabled).toBe(true);
    expect(
      within(row(fixable.slug)).getByRole('button', { name: /Set up/ }),
    ).toBeTruthy();
    expect(badge(fixable.slug)).toBeNull();
    // A row that cannot start still offers its Model: a choice made before
    // the repair survives it (NewChatModalSetupReturn).
    expect(
      within(row(fixable.slug)).getByRole('button', { name: 'Model: Opus' }),
    ).toBeTruthy();
    // Blocked with no fix: the badge is the row's only stated reason.
    expect(badge(policy.slug)?.textContent).toBe('Not set up');
    // The engine pill follows the name on its line.
    expect(
      row(PROXIED_CLAUDE.slug).querySelector(
        '.new-chat-modal__agent-header .new-chat-modal__agent-engine .engine-chip__pill',
      )?.textContent,
    ).toBe('home-server proxy');
  });

  test('rows do not repeat the Station every row runs on', () => {
    renderRows([PROXIED_CLAUDE, KIRO], () => ({
      label: 'Opus',
      unavailable: false,
    }));
    expect(screen.queryByText(/^on home-server$/)).toBeNull();
  });

  test('an unreported model is not printed as a model', () => {
    renderRows([PROXIED_CLAUDE, KIRO], (agent) =>
      agent.slug === KIRO.slug
        ? { label: 'Model not reported', unavailable: true }
        : { label: 'Opus', unavailable: true },
    );
    expect(
      within(row(KIRO.slug)).queryByRole('button', { name: /^Model: / }),
    ).toBeNull();
    expect(screen.queryByText('Model not reported')).toBeNull();
    // A named model with no catalog keeps its disabled trigger.
    const named = within(row(PROXIED_CLAUDE.slug)).getByRole('button', {
      name: 'Model: Opus',
    });
    expect((named as HTMLButtonElement).disabled).toBe(true);
  });

  test('an unreported model with a catalog asks for a choice', () => {
    const opened: HTMLElement[] = [];
    render(
      <AgentPickerGroups
        groups={[{ label: 'Coding apps', glyph: 'code', agents: [KIRO] }]}
        flatList={[KIRO]}
        selectedIndex={0}
        onChoose={() => {}}
        onHover={() => {}}
        modelLabelFor={() => 'Model not reported'}
        modelUnavailableFor={() => false}
        onOpenModel={(_agent, trigger) => opened.push(trigger)}
        fixDisabledFor={() => undefined}
        onFix={() => {}}
      />,
    );
    const trigger = within(row(KIRO.slug)).getByRole('button', {
      name: 'Model: Choose model',
    });
    expect(trigger.textContent).toBe('Choose model');
    expect(screen.queryByText('Model not reported')).toBeNull();
    trigger.click();
    expect(opened).toEqual([trigger]);
  });
});
