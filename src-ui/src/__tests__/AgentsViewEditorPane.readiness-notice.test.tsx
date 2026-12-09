// @vitest-environment jsdom

import {
  fireEvent,
  render as renderComponent,
  screen,
  within,
} from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { DetailFooterSlot } from '../components/DetailFooterSlot';
import { PageFrame } from '../components/page-frame';
import type { AgentData } from '../contexts/AgentsContext';
import { NavigationProvider } from '../contexts/NavigationContext';
import { AgentsViewEditorPane } from '../views/agent-editor/AgentsViewEditorPane';
import { createEmptyAgentForm } from '../views/agent-editor/agentsViewUtils';

let isMobile = false;
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'ui-scope-test-authority',
    isCurrent: () => true,
  }),
}));

vi.mock('../hooks/useIsMobile', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../hooks/useIsMobile')>()),
  useIsMobile: () => isMobile,
}));

vi.mock('@kontourai/station-sdk', () => ({
  useEngineConnectionsQuery: () => ({ data: [] }),
  useModelConnectionsQuery: () => ({ data: [] }),
  useIntegrationsQuery: () => ({ data: [] }),
  useProjectsQuery: () => ({ data: [] }),
  useReconnectIntegrationMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
  useCredentialRecoveryQuery: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
  }),
  // The Tools tab's workflow section mounts these on every editor render;
  // inert here, exercised in AgentEditorWorkflows.test.tsx.
  useAgentWorkflowsQuery: () => ({ data: [], isLoading: false, error: null }),
  useWorkflowContentQuery: () => ({
    data: undefined,
    isLoading: false,
    error: null,
  }),
  useUpdateWorkflowMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useCreateWorkflowMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteWorkflowMutation: () => ({ mutate: vi.fn(), isPending: false }),
  // The approval-default field reads ACP connections on every editor render;
  // none are registered here, exercised in AgentEditorApprovalDefault.test.tsx.
  useACPConnectionsQuery: () => ({ data: [] }),
}));

vi.mock('../views/agent-editor/AgentOverview', () => ({
  AgentOverview: () => null,
  AgentProjectAvailability: () => null,
  audienceWords: () => 'Only you',
}));

function render(children: ReactNode) {
  return renderComponent(
    <NavigationProvider>
      <PageFrame spec={{ title: 'Agent' }} routeIdentity="agent-edit:station">
        {children}
      </PageFrame>
    </NavigationProvider>,
  );
}

vi.mock('../components/icons/AgentIcon', () => ({
  AgentIcon: () => <div>icon</div>,
}));

vi.mock('../components/ModelSelector', () => ({
  ModelSelector: () => <div>model-selector</div>,
}));

/**
 * A materialized Station-engine agent with no LLM provider connection at
 * all — the exact wire shape `enriched-agents.ts` sends for this reason.
 * archive#4521: `execution` is OMITTED, not an object with empty
 * strings — a Station agent that has never had its execution configured has
 * no `spec.execution` at all (`execution: spec.execution` in
 * enriched-agents.ts, and an unconfigured spec's `execution` is `undefined`,
 * not `{}`). Every reader downstream already reads it with optional
 * chaining (`agent.execution?.agentConnectionId`), so this omission is the
 * one that actually exercises those paths.
 */
function stationAgentNeedingModelConnection(): AgentData {
  return {
    slug: 'station',
    name: 'Station',
    available: false,
    unavailableReason: 'No enabled LLM provider connection is configured.',
    unavailableFix: { kind: 'model-connection' },
  } as unknown as AgentData;
}

function baseProps(overrides: Record<string, unknown> = {}) {
  const agent = stationAgentNeedingModelConnection();
  return {
    isLoading: false,
    notFound: false,
    loadError: null,
    error: null,
    isCreating: false,
    startingPointChosen: true,
    copyPicking: false,
    onCopyPicking: vi.fn(),
    onStartWithModel: vi.fn(),
    onStartWithCli: vi.fn(),
    onCopyAgent: vi.fn(),
    onDuplicate: vi.fn(),
    onFixAgent: vi.fn(),
    engineKind: 'model' as const,
    onEngineKindChange: vi.fn(),
    stationConnectionId: '',
    createBlocked: false,
    promptIsRequired: false,
    createdNotice: null,
    onChat: vi.fn(),
    agents: [agent],
    selectedSlug: 'station',
    selectedAgent: agent,
    isAcp: false,
    isPlugin: false,
    locked: false,
    isLocked: false,
    dirty: true,
    unsavedCount: 1,
    saveState: { kind: 'idle' },
    onCheckSave: vi.fn(),
    onDiscard: vi.fn(),
    isSaving: false,
    validationErrors: {},
    availableTools: [],
    availableSkills: [],
    integrationTools: {},
    appConfig: {},
    enrich: vi.fn(),
    isEnriching: false,
    onNavigate: vi.fn(),
    onDeselect: vi.fn(),
    onRetryLoad: vi.fn(),
    onDelete: vi.fn(),
    onSave: vi.fn(),
    onUnlockPlugin: vi.fn(),
    form: { ...createEmptyAgentForm(''), slug: 'station', name: 'Station' },
    setForm: vi.fn(),
    selectedRunnability: {
      runnable: false,
      reason: 'No enabled LLM provider connection is configured.',
    },
    selectedIsUnmaterializedEngine: false,
    onEnable: vi.fn(),
    enableInFlight: false,
    enableError: null,
    onConfigureConnection: vi.fn(),
    toolsActivating: false,
    toolsActivationTimedOut: false,
    onRetryActivation: vi.fn(),
    ...overrides,
  };
}

describe('AgentsViewEditorPane — readiness notice (station#4521 items 1/2)', () => {
  beforeEach(() => {
    isMobile = false;
  });

  test('the title shows the short caution state for an unavailable agent', () => {
    render(<AgentsViewEditorPane {...(baseProps() as any)} />);
    const title = screen.getByRole('heading', { level: 1 });
    expect(within(title).getByText("Can't start")).toBeTruthy();
    expect(within(title).queryByText(/No enabled LLM provider/)).toBeNull();
  });

  test('a Ready agent still gets its short state chip in the header', () => {
    const agent = {
      ...stationAgentNeedingModelConnection(),
      available: true,
      unavailableReason: undefined,
      unavailableFix: undefined,
    };
    render(
      <AgentsViewEditorPane
        {...(baseProps({
          selectedAgent: agent,
          selectedRunnability: { runnable: true },
        }) as any)}
      />,
    );
    expect(screen.getByText('Ready')).toBeTruthy();
  });

  test('the notice reads in sentence case with the app’s notice banner grammar', () => {
    render(<AgentsViewEditorPane {...(baseProps() as any)} />);
    expect(
      screen.getByText(
        'Not set up: No enabled LLM provider connection is configured.',
      ),
    ).toBeTruthy();
  });

  test('the notice is actionable: it routes to the model-connection remedy', () => {
    const onFixAgent = vi.fn();
    const agent = stationAgentNeedingModelConnection();
    render(
      <AgentsViewEditorPane
        {...(baseProps({ onFixAgent, selectedAgent: agent }) as any)}
      />,
    );
    // Scoped to the notice banner itself: the Model section further down
    // this same page (archive#4521) now shares the identical "Add
    // model connection" wording for its own, unrelated inline repair, so an
    // unscoped query is ambiguous between the two — this asserts the
    // NOTICE's own button, not merely that the text exists somewhere.
    const banner = screen
      .getByText(/^Not set up:/)
      .closest('.editor__lock-banner') as HTMLElement;
    const button = within(banner).getByRole('button', {
      name: 'Add provider',
    });
    fireEvent.click(button);
    expect(onFixAgent).toHaveBeenCalledWith(agent, 'models');
  });

  test('a connection-scoped agent keeps routing to Configure in Customize, unaffected', () => {
    const onConfigureConnection = vi.fn();
    const onFixAgent = vi.fn();
    const agent: AgentData = {
      ...stationAgentNeedingModelConnection(),
      execution: {
        agentConnectionId: 'claude',
        modelConnectionId: '',
        runtimeOptions: {},
      },
      unavailableReason:
        'The engine this agent runs on is no longer connected.',
      unavailableFix: { kind: 'connection-broken' },
    } as unknown as AgentData;
    render(
      <AgentsViewEditorPane
        {...(baseProps({
          selectedAgent: agent,
          onConfigureConnection,
          onFixAgent,
          selectedRunnability: {
            runnable: false,
            reason: 'The engine this agent runs on is no longer connected.',
          },
          // A CLI-bound agent, truthfully — matches `execution` above and
          // (archive#4521) keeps §3.3's Model section off the page,
          // which otherwise shares this same wording for its own unrelated
          // repair and would make an unscoped query ambiguous.
          engineKind: 'cli' as const,
        }) as any)}
      />,
    );
    const button = screen.getByRole('button', {
      name: 'Configure in Customize',
    });
    fireEvent.click(button);
    expect(onConfigureConnection).toHaveBeenCalled();
    expect(onFixAgent).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Add provider' })).toBeNull();
  });
});

describe('AgentsViewEditorPane — Agent actions popover anchoring (station#4521 item 3)', () => {
  beforeEach(() => {
    isMobile = false;
  });

  test('the ready-made Station agent offers Duplicate and protects its identity from Delete', () => {
    const onDuplicate = vi.fn();
    render(<AgentsViewEditorPane {...(baseProps({ onDuplicate }) as any)} />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Duplicate' }));
    expect(onDuplicate).toHaveBeenCalledWith(
      stationAgentNeedingModelConnection(),
    );
  });

  test('a route with no authoritative Agent detail exposes no mutation menu', () => {
    render(
      <AgentsViewEditorPane
        {...(baseProps({
          agents: [],
          selectedSlug: 'persisted-route-agent',
          selectedAgent: undefined,
        }) as any)}
      />,
    );

    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });
});

describe('AgentsViewEditorPane — one save affordance on mobile (station#4521 item 4)', () => {
  test('header actions are siblings of identity, never nested in an interactive row', () => {
    isMobile = false;
    const { container } = render(
      <AgentsViewEditorPane {...(baseProps() as any)} />,
    );
    const header = container.querySelector('.page__header');
    expect(header).not.toBeNull();
    expect(header?.matches('button, a, [role="button"], [role="link"]')).toBe(
      false,
    );
    for (const button of header?.querySelectorAll('button') ?? []) {
      expect(
        button.parentElement?.closest(
          'button, a, [role="button"], [role="link"]',
        ),
      ).toBeNull();
    }
  });

  test('desktop shows one Save button while dirty', () => {
    isMobile = false;
    render(<AgentsViewEditorPane {...(baseProps() as any)} />);
    // Tightened from `toBeGreaterThanOrEqual(1)`: that had zero power
    // against a desktop duplicate (a regression this exact class already
    // shipped once on mobile) — it would have passed unchanged at 2.
    expect(screen.getAllByRole('button', { name: 'Save' })).toHaveLength(1);
  });

  test('mobile renders exactly one save affordance, not a header row plus a footer row', () => {
    isMobile = true;
    // The shell mounts the slot the mobile bar portals into (DetailFooterSlot).
    render(
      <>
        <AgentsViewEditorPane {...(baseProps() as any)} />
        <DetailFooterSlot />
      </>,
    );
    const saveButtons = screen.getAllByRole('button', {
      name: /^Save changes$|^Saving…$|^Save$/,
    });
    expect(saveButtons).toHaveLength(1);
  });

  test('mobile’s one save affordance carries the same Create agent wording the header used to', () => {
    isMobile = true;
    render(
      <>
        <AgentsViewEditorPane
          {...(baseProps({
            isCreating: true,
            startingPointChosen: true,
          }) as any)}
        />
        <DetailFooterSlot />
      </>,
    );
    const saveButtons = screen.getAllByRole('button', {
      name: /Create agent|Save changes/,
    });
    expect(saveButtons).toHaveLength(1);
    expect(saveButtons[0].textContent).toContain('Create agent');
  });

  // #5996: a plugin update keeps the person's engine, model and approval
  // choices and replaces the rest, and the lock banner says which.
  test('a locked plugin Agent says which edits survive a plugin update', () => {
    render(
      <AgentsViewEditorPane
        {...(baseProps({
          isPlugin: true,
          locked: true,
          isLocked: true,
        }) as any)}
      />,
    );
    expect(
      screen.getByText(
        /Updates keep your engine, model and approvals, and replace other edits\./,
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Unlock' })).toBeTruthy();
  });
});
