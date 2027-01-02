// @vitest-environment jsdom

import {
  agentId,
  engineConnectionId,
  engineId,
} from '@kontourai/station-contracts/agent-identity';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  cleanup,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { NewChatModal } from '../components/modals/NewChatModal';
import { GLOBAL_CONTEXT } from '../components/modals/new-chat-modal-utils';
import type { AgentData } from '../contexts/AgentsContext';
import { navigationStore } from '../contexts/navigation-store';

const previews = vi.hoisted(() => ({ chatWorkspace: false }));

// NewChatModal's Enable posts to `/agents/materialize-engine` through this
// SDK mutation; a minimal mock keeps react-query's provider requirement out
// of this render tree.
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../contexts/ApiBaseContext')>()),
  useHostRequestAuthorityScope: () => undefined,
}));

vi.mock('@kontourai/station-sdk', () => ({
  // Station config behind the No project folder hint (#4389): nothing saved.
  useConfigQuery: () => ({
    data: undefined,
    error: null,
    dataUpdatedAt: 0,
    isFetching: false,
    refetch: vi.fn(),
  }),
  // The Station list behind the draft's "on <Station>" line: no saved or
  // paired Stations, so only this one.
  useSshEnvironmentsQuery: () => ({ isSuccess: false, isError: false }),
  usePeerCredentialsQuery: () => ({ isSuccess: false, isError: false }),
  useFeaturePreviewsQuery: () => ({
    data: [
      { id: 'visual-skills', enabled: true },
      { id: 'chat-workspace', enabled: previews.chatWorkspace },
    ],
  }),
  useSkillExperienceInventoryQuery: () => ({
    data: { experiences: [], diagnostics: [] },
    refetch: vi.fn(),
  }),
  useMaterializeEngineAgentMutation: () => ({ mutateAsync: vi.fn() }),
  authenticatedFetch: vi.fn(async () => ({ ok: false })),
}));

vi.mock('../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => false,
}));
vi.mock('../hooks/useDevicePresentation', () => ({
  useDevicePresentation: () => undefined,
}));

// The two engine connections a single external engine can produce
// (docs/design/agent-engine-unification.md §8.1): a native runtime
// connection and an ACP connection, both surfaced under the same display
// name "OpenCode" — disambiguated by the ACP row's model suffix.
const NATIVE_OPENCODE: AgentData = {
  slug: agentId('opencode'),
  name: 'OpenCode',
  source: 'local',
  model: 'shared-model',
  modelOptions: [
    {
      id: 'gpt-5.6-terra',
      name: 'GPT-5.6 Terra',
      originalId: 'gpt-5.6-terra',
      capabilities: {
        supportsEffort: true,
        supportedEffortLevels: ['low', 'high'],
      },
    },
  ],
};
const ACP_OPENCODE: AgentData = {
  slug: agentId('opencode-conn-2'),
  name: 'OpenCode',
  source: 'acp',
  engineConnectionType: 'acp',
  connectionName: 'OpenCode',
  model: 'GLM-4.7',
};
const STATION_AGENT: AgentData = {
  slug: agentId('code-reviewer'),
  name: 'Code Reviewer',
};
// Engine-managed runtime connection (Bedrock/Ollama) — Station-side
// execution is disambiguated by explicit engine identity.
const MANAGED_BEDROCK: AgentData = {
  slug: agentId('station'),
  name: 'Amazon Bedrock',
  source: 'local',
  engineId: engineId('station'),
  engineDefault: true,
  execution: {
    agentConnectionId: engineConnectionId('station'),
    runtimeOptions: { providerId: 'bedrock prod/primary' },
  },
  available: false,
  unavailableReason: 'Amazon Bedrock credentials are not configured.',
  unavailableFix: { kind: 'model-connection' },
};
const CUSTOM_CONFIG_AGENT: AgentData = {
  slug: agentId('custom-config-agent'),
  name: 'Custom configuration',
  source: 'local',
  available: false,
  unavailableReason: 'This Agent configuration needs attention.',
  unavailableFix: { kind: 'agent-configuration' },
};
const UNKNOWN_UNAVAILABLE_AGENT: AgentData = {
  slug: agentId('unknown-unavailable-agent'),
  name: 'Unknown unavailable state',
  source: 'local',
  available: false,
  unavailableReason: 'An external policy currently prevents launch.',
  unavailableFix: { kind: 'unknown' },
};

vi.mock('../hooks/useNewChatSelectionModel', () => ({
  useNewChatSelectionModel: () => {
    const [modelPickerAgent, setModelPickerAgent] = useState<AgentData | null>(
      null,
    );
    const [modelChoices, setModelChoices] = useState<
      Record<
        string,
        { modelId?: string; providerOptions: Record<string, unknown> }
      >
    >({});
    const modelsForAgent = (agent: AgentData) =>
      agent.slug === NATIVE_OPENCODE.slug
        ? [
            {
              id: 'shared-model',
              name: 'Shared model · Provider one',
              providerId: 'provider-one',
              providerName: 'Provider one',
              providerType: 'bedrock',
              capabilities: {
                supportsEffort: true,
                supportedEffortLevels: ['low', 'high'],
              },
            },
            {
              id: 'shared-model',
              name: 'Shared model · Provider two',
              providerId: 'provider-two',
              providerName: 'Provider two',
              providerType: 'ollama',
            },
          ]
        : (agent.modelOptions ?? []);
    return {
      viewModel: {
        isGlobal: true,
        selectedProject: undefined,
        contextOptions: [
          { value: GLOBAL_CONTEXT, label: 'No workspace', glyph: 'globe' },
        ],
        filteredContextOptions: [
          { value: GLOBAL_CONTEXT, label: 'No workspace', glyph: 'globe' },
        ],
        currentContextOption: {
          value: GLOBAL_CONTEXT,
          label: 'No workspace',
          glyph: 'globe',
        },
        groups: [
          { label: 'Station', glyph: 'engine', agents: [STATION_AGENT] },
          {
            label: 'Coding apps',
            note: 'Work on code in a folder',
            glyph: 'engine',
            agents: [NATIVE_OPENCODE, ACP_OPENCODE],
          },
          {
            label: 'My agents',
            glyph: 'globe',
            agents: [
              MANAGED_BEDROCK,
              CUSTOM_CONFIG_AGENT,
              UNKNOWN_UNAVAILABLE_AGENT,
            ],
          },
        ],
        flatList: [
          NATIVE_OPENCODE,
          ACP_OPENCODE,
          STATION_AGENT,
          MANAGED_BEDROCK,
          CUSTOM_CONFIG_AGENT,
          UNKNOWN_UNAVAILABLE_AGENT,
        ],
        compatibilityMessage: undefined,
      },
      agentConnections: [],
      modelConnections: [
        {
          id: 'bedrock prod/primary',
          kind: 'model',
          type: 'bedrock',
          name: 'Amazon Bedrock',
          enabled: true,
          capabilities: ['llm'],
          config: {},
          status: 'error',
          prerequisites: [],
        },
      ],
      runtimeLoading: false,
      modelsLoading: false,
      modelPickerAgent,
      setModelPickerAgent,
      modelChoices,
      setModelChoices,
      modelsForAgent,
      executionModelsForAgent: modelsForAgent,
      stillAnsweringFor: () => [],
      modelChoiceKey: (agent: AgentData) => agent.slug,
      defaultEffectiveModelForAgent: (agent: AgentData) => ({
        id: agent.model,
        label: agent.model ?? 'Model not reported',
        source: 'agent default',
        // Provider two is the bound default despite Provider one arriving
        // first in the catalog. The picker must not infer from inventory order.
        providerId: 'provider-two',
      }),
    };
  },
}));

afterEach(() => {
  cleanup();
  previews.chatWorkspace = false;
  vi.restoreAllMocks();
});
beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  });
  Element.prototype.scrollIntoView = vi.fn();
});

describe('NewChatModal engine chips', () => {
  test.each([true, false])(
    'preserves the exact provider choice for launch with Chat workspace %s',
    async (chatWorkspace) => {
      previews.chatWorkspace = chatWorkspace;
      const pickerTitle = 'Agent & model';
      const effortTitle = chatWorkspace ? 'Effort' : 'Thinking effort';
      const onSelect = vi.fn();
      render(
        <NewChatModal
          projectIconBySlug={new Map()}
          agents={[NATIVE_OPENCODE]}
          projects={[]}
          onSelect={onSelect}
          onClose={vi.fn()}
        />,
      );

      fireEvent.click(
        screen.getByRole('button', {
          name: 'Model: Shared model · Provider two',
        }),
      );

      expect(
        await screen.findByRole('searchbox', { name: 'Search models' }),
      ).toBeTruthy();
      const picker = within(screen.getByRole('dialog', { name: pickerTitle }));
      const collections = within(
        picker.getByRole('navigation', { name: 'Model collections' }),
      );
      expect(
        collections.getByRole('button', { name: 'Favorites' }),
      ).toBeTruthy();
      expect(collections.getByRole('button', { name: 'Recent' })).toBeTruthy();
      expect(
        collections
          .getByRole('button', { name: chatWorkspace ? 'All 2' : 'All models' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      expect(
        screen
          .getByRole('button', { name: /^Shared model · Provider two/ })
          .getAttribute('aria-current'),
      ).toBe('true');
      expect(picker.queryByRole('group', { name: effortTitle })).toBeNull();
      fireEvent.click(
        collections.getByRole('button', { name: 'Provider one' }),
      );
      expect(
        picker.queryByRole('button', { name: /^Shared model · Provider two/ }),
      ).toBeNull();
      fireEvent.click(
        screen.getByRole('button', { name: /^Shared model · Provider one/ }),
      );
      // Choosing a Model finishes the picker, as it does in a chat's composer.
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: pickerTitle })).toBeNull(),
      );

      fireEvent.click(
        screen.getByRole('button', {
          name: 'Model: Shared model · Provider one',
        }),
      );
      const reopened = within(
        await screen.findByRole('dialog', { name: pickerTitle }),
      );
      // The reset names the default's source, never the choice it clears.
      expect(
        screen.getByRole('button', { name: 'Use agent default' }),
      ).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: /session override/ }),
      ).toBeNull();
      // An effort change keeps the picker open.
      const effort = within(
        await reopened.findByRole('group', { name: effortTitle }),
      );
      fireEvent.click(effort.getByRole('radio', { name: 'High' }));
      expect(screen.getByRole('dialog', { name: pickerTitle })).toBeTruthy();
      fireEvent.click(reopened.getByRole('button', { name: 'Provider two' }));
      expect(
        reopened.queryByRole('button', {
          name: /^Shared model · Provider one/,
        }),
      ).toBeNull();
      fireEvent.click(
        screen.getByRole('button', { name: /^Shared model · Provider two/ }),
      );
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: pickerTitle })).toBeNull(),
      );
      fireEvent.click(
        document.querySelector(
          '[data-agent-slug="opencode"]',
        ) as HTMLButtonElement,
      );

      expect(onSelect).toHaveBeenCalledTimes(1);
      expect(onSelect.mock.calls[0]?.[4]).toBe('shared-model');
      expect(onSelect.mock.calls[0]?.[9]).toBe('provider-two');
      expect(onSelect.mock.calls[0]?.[10]).toBe('ollama');
      expect(onSelect.mock.calls[0]?.[8]).not.toHaveProperty('effort');
    },
  );

  test('disambiguates the two identically-named OpenCode entries with engine chips', () => {
    render(
      <NewChatModal
        projectIconBySlug={new Map()}
        agents={[
          NATIVE_OPENCODE,
          ACP_OPENCODE,
          STATION_AGENT,
          MANAGED_BEDROCK,
          CUSTOM_CONFIG_AGENT,
          UNKNOWN_UNAVAILABLE_AGENT,
        ]}
        projects={[]}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const rows = screen
      .getAllByRole('button')
      .filter((button) => button.hasAttribute('data-agent-slug'));
    // The engine label sits beside the model, outside the select button, so
    // what a row SAYS is read from the whole row.
    const wholeRow = (button: HTMLElement | undefined) =>
      button?.closest('.new-chat-modal__agent-row');
    const nativeRow = rows.find(
      (row) => row.getAttribute('data-agent-slug') === NATIVE_OPENCODE.slug,
    );
    const acpRow = rows.find(
      (row) => row.getAttribute('data-agent-slug') === ACP_OPENCODE.slug,
    );
    const stationRow = rows.find(
      (row) => row.getAttribute('data-agent-slug') === STATION_AGENT.slug,
    );
    const managedRow = rows.find(
      (row) => row.getAttribute('data-agent-slug') === MANAGED_BEDROCK.slug,
    );

    // Both rows say "OpenCode"; only the ACP-connected row adds the
    // disambiguating model suffix.
    expect(wholeRow(nativeRow)?.textContent).toContain('OpenCode');
    expect(wholeRow(nativeRow)?.textContent).not.toContain('GLM 4.7');
    expect(wholeRow(acpRow)?.textContent).toContain('OpenCode · GLM 4.7');

    // Station agents and engine-managed connections now render a "Station"
    // chip — the pre-#894 quiet default case is gone.
    expect(wholeRow(stationRow)?.textContent).toContain('Station');
    expect(wholeRow(managedRow)?.textContent).toContain('Station');
    expect(managedRow?.hasAttribute('disabled')).toBe(true);
    expect(wholeRow(managedRow)?.textContent).toContain(
      'Amazon Bedrock credentials are not configured.',
    );
    expect(wholeRow(managedRow)?.textContent).not.toContain(
      'Configure the engine connection to continue.',
    );

    // No row anywhere says "External" or "ACP" — permanent regression
    // guard.
    for (const row of rows) {
      expect(wholeRow(row)?.textContent).not.toContain('External');
      expect(wholeRow(row)?.textContent).not.toContain('ACP');
    }
  });

  test('keeps an unavailable Agent non-selectable with its one server-selected repair', async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    render(
      <NewChatModal
        projectIconBySlug={new Map()}
        requestAuthority={{
          apiBase: 'http://station.test/api',
          authorityKey: 'station:operator',
          isCurrent: () => true,
        }}
        agents={[
          NATIVE_OPENCODE,
          ACP_OPENCODE,
          STATION_AGENT,
          MANAGED_BEDROCK,
          CUSTOM_CONFIG_AGENT,
          UNKNOWN_UNAVAILABLE_AGENT,
        ]}
        projects={[]}
        onSelect={onSelect}
        onClose={onClose}
      />,
    );

    const unavailableRow = screen
      .getAllByRole('button')
      .find((button) => button.dataset.agentSlug === MANAGED_BEDROCK.slug);
    expect(unavailableRow?.hasAttribute('disabled')).toBe(true);

    // The server's `model-connection` kind is the one repair; the picker
    // never re-derives a provider-specific destination from local inventory.
    fireEvent.click(
      screen.getByRole('button', { name: 'Connect Amazon Bedrock' }),
    );

    expect(onSelect).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(navigationStore.getSnapshot().pathname).toBe(
        '/customize/providers',
      ),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  test('leaves agent configuration and unknown unavailable states with an editor action, not a guessed fix', async () => {
    const onClose = vi.fn();

    render(
      <NewChatModal
        projectIconBySlug={new Map()}
        requestAuthority={{
          apiBase: 'http://station.test/api',
          authorityKey: 'station:operator',
          isCurrent: () => true,
        }}
        agents={[
          NATIVE_OPENCODE,
          ACP_OPENCODE,
          STATION_AGENT,
          MANAGED_BEDROCK,
          CUSTOM_CONFIG_AGENT,
          UNKNOWN_UNAVAILABLE_AGENT,
        ]}
        projects={[]}
        onSelect={vi.fn()}
        onClose={onClose}
      />,
    );

    for (const agent of [CUSTOM_CONFIG_AGENT, UNKNOWN_UNAVAILABLE_AGENT]) {
      const edit = screen.getByRole('button', {
        name: `Edit agent ${agent.name}`,
      });
      expect(edit).toBeTruthy();
      expect(
        edit
          .closest('.new-chat-modal__agent-row')
          ?.querySelector('[data-agent-action="remedy"]'),
      ).toBeNull();
    }

    fireEvent.click(
      screen.getByRole('button', { name: 'Edit agent Custom configuration' }),
    );
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(navigationStore.getSnapshot().pathname).toBe(
        '/agents/custom-config-agent',
      ),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

// archive#3027(d). The owner's report: "throughout this app.. the important
// text is not well separated and just all ends up being white text on dark
// background hard to visually separate things". In this picker every line of
// a row — name, engine chip, description, reason — sat at one size and one
// weight, so nothing in a row was its subject. These tests pin the STRUCTURE
// that carries the hierarchy (which element is which, and where it lives),
// not the pixel values, which belong to `src-ui/src/index.css`.
describe('NewChatModal row hierarchy', () => {
  function renderPicker() {
    render(
      <NewChatModal
        projectIconBySlug={new Map()}
        agents={[
          NATIVE_OPENCODE,
          ACP_OPENCODE,
          STATION_AGENT,
          MANAGED_BEDROCK,
          CUSTOM_CONFIG_AGENT,
          UNKNOWN_UNAVAILABLE_AGENT,
        ]}
        projects={[]}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );
  }

  function row(slug: string) {
    const button = document.querySelector(
      `button[data-agent-slug="${slug}"]`,
    ) as HTMLButtonElement;
    expect(button).toBeTruthy();
    return button;
  }

  test('the engine reads at the end of the name line, not on a line of its own', () => {
    renderPicker();
    const select = row(ACP_OPENCODE.slug);
    const header = select.querySelector(
      '.new-chat-modal__agent-header',
    ) as HTMLElement;
    const name = header.querySelector('.new-chat-modal__agent-name');
    const engine = header.querySelector(
      '.new-chat-modal__agent-engine',
    ) as HTMLElement;
    expect(engine?.textContent).toBe('OpenCode · GLM 4.7');
    // On the name (header) line, after the name: no second line, no pill.
    expect(
      name!.compareDocumentPosition(engine) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(select.querySelector('.new-chat-modal__agent-meta')).toBeNull();
    expect(select.querySelector('.engine-chip')).toBeNull();
  });

  test('a row that cannot start dims its name; a startable row does not', () => {
    renderPicker();

    const dimmed = 'new-chat-modal__agent-name--dimmed';
    // MANAGED_BEDROCK is `available: false` — it cannot start a chat.
    expect(
      row(MANAGED_BEDROCK.slug)
        .querySelector('.new-chat-modal__agent-name')
        ?.className.includes(dimmed),
    ).toBe(true);
    // NATIVE_OPENCODE can. Absence must read as absence, so presence must
    // not: without this half the class would be inert to prove.
    expect(
      row(NATIVE_OPENCODE.slug)
        .querySelector('.new-chat-modal__agent-name')
        ?.className.includes(dimmed),
    ).toBe(false);
  });

  test('state and actions sit in the row action area, never inside the select button', () => {
    renderPicker();

    const select = row(MANAGED_BEDROCK.slug);
    const container = select.closest(
      '.new-chat-modal__agent-row',
    ) as HTMLElement;
    const side = container.querySelector('.new-chat-modal__agent-side');
    expect(side).toBeTruthy();

    const remedy = container.querySelector('[data-agent-action="remedy"]');
    expect(side?.contains(remedy as Node)).toBe(true);
    // A control nested inside the row's own <button> would be an invalid,
    // unclickable nesting; the previous layout kept them as bare siblings
    // with nowhere to sit, which is why they wrapped below every row.
    expect(select.contains(remedy as Node)).toBe(false);
  });

  test('each group renders exactly one header, and only later ones carry the rule', () => {
    renderPicker();

    const labels = Array.from(
      document.querySelectorAll('.new-chat-modal__group-label'),
    );
    expect(labels.map((label) => label.textContent?.trim())).toEqual([
      'Station',
      // The heading says once what sets every row under it apart.
      'Coding appsWork on code in a folder',
      'My agents',
    ]);
    const divided = 'new-chat-modal__group-label--divided';
    // The hairline separates groups, so the first header must not draw one.
    expect(labels[0]?.className.includes(divided)).toBe(false);
    expect(labels[1]?.className.includes(divided)).toBe(true);
    expect(labels[2]?.className.includes(divided)).toBe(true);
  });
});

function render(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderView(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}
