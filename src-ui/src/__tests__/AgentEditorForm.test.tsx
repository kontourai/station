/**
 * @vitest-environment jsdom
 */

import { agentId } from '@kontourai/station-contracts/agent-identity';
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, test, vi } from 'vitest';
import { NavigationProvider } from '../contexts/NavigationContext';
import { AgentEditorForm } from '../views/AgentEditorForm';
import { formFromAgent } from '../views/agent-editor/agentsViewUtils';
import type { AgentFormData } from '../views/agent-editor/types';

let agentConnections: any[] = [];
const modelConnections: any[] = [];
const sharing = {
  previews: [] as { id: string; enabled: boolean }[],
  issue: undefined as string | undefined,
  checked: true,
};

vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'ui-scope-test-authority',
    isCurrent: () => true,
  }),
}));

vi.mock('@kontourai/station-sdk', () => ({
  useReconnectIntegrationMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
  }),
  useEngineConnectionsQuery: () => ({ data: agentConnections }),
  useFeaturePreviewsQuery: () => ({
    isSuccess: true,
    isFetchedAfterMount: sharing.checked,
    data: sharing.previews,
  }),
  useAgentsQuery: () => ({
    data: [{ slug: 'agent-one', sharedRequestsIssue: sharing.issue }],
  }),
  useModelConnectionsQuery: () => ({ data: modelConnections }),
  useProjectsQuery: () => ({ data: [] }),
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

vi.mock('../contexts/ProjectsContext', () => ({
  useScopedProjectsQuery: () => ({ data: [] }),
}));

vi.mock('../components/icons/AgentIcon', () => ({
  AgentIcon: () => <div>icon</div>,
}));

vi.mock('../components/ModelSelector', () => ({
  ModelSelector: () => <div>model-selector</div>,
}));

function createForm(overrides: Partial<AgentFormData> = {}): AgentFormData {
  return {
    slug: 'agent-one',
    name: 'Agent One',
    description: '',
    prompt: '',
    modelId: '',
    region: '',
    guardrails: null,
    maxSteps: '',
    tools: {
      mcpServers: [],
      available: [],
      autoApprove: [],
      unattendedAutoApprove: [],
      browser: true,
    },
    execution: {
      agentConnectionId: 'bedrock-runtime',
      modelConnectionId: '',
      runtimeOptions: {},
    },
    icon: '',
    skills: [],
    project: '',
    ...overrides,
  };
}

function baseProps(overrides: Record<string, unknown> = {}) {
  return {
    form: createForm(),
    tab: 'runs-on' as const,
    setForm: vi.fn(),
    isCreating: false,
    locked: false,
    isPlugin: false,
    isLocked: false,
    validationErrors: {},
    availableTools: [],
    availableSkills: [],
    integrationTools: {},
    appConfig: {},
    draftInstructions: vi.fn(),
    isEnriching: false,
    onNavigate: vi.fn(),
    onOpenAddModal: vi.fn(),
    agentConnections,
    // §3.2's engine answer is a prop now; a test that does not care about the
    // engine branch states the one its fixture's binding implies.
    engineKind: 'cli' as const,
    promptIsRequired: false,
    ...overrides,
  };
}

describe('AgentEditorForm', () => {
  test('an unavailable shared model policy remains inspectable without offering execution', () => {
    agentConnections = [];
    const form = createForm({
      project: 'scout',
      execution: {
        agentConnectionId: '',
        modelConnectionId: 'offline',
        runtimeOptions: {},
        sharedTurns: {
          version: 'station.agent-shared-turns/v1',
          mode: 'model-only',
          allowedModelIds: ['writer:latest', 'offline:7b'],
        },
      },
    });
    render(
      <NavigationProvider>
        <AgentEditorForm {...baseProps({ form, engineKind: 'model' })} />
      </NavigationProvider>,
    );
    const disclosure = screen.getByRole('button', { name: 'View 2 models' });
    expect(disclosure.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(disclosure);
    expect(disclosure.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByLabelText('Model')).toHaveProperty('disabled', true);
    expect(screen.getByLabelText('Provider')).toHaveProperty(
      'value',
      'offline',
    );
    expect(screen.getByText('writer:latest')).toBeTruthy();
    expect(screen.getByText('offline:7b')).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: 'Manage models in Project settings' })
        .getAttribute('href'),
    ).toBe('/projects/scout/edit#agents');
    expect(screen.getByText(/Engine and model locked\./)).toBeTruthy();
    expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveProperty(
      'disabled',
      true,
    );
  });
  describe('what the saved shared list says about shared requests', () => {
    const on = [{ id: 'shared-task-agents', enabled: true }];
    const off = [{ id: 'shared-task-agents', enabled: false }];
    function row(project = 'scout') {
      render(
        <NavigationProvider>
          <AgentEditorForm
            {...baseProps({
              engineKind: 'model',
              form: createForm({
                project,
                execution: {
                  agentConnectionId: '',
                  modelConnectionId: 'local',
                  runtimeOptions: {},
                  sharedTurns: {
                    version: 'station.agent-shared-turns/v1',
                    mode: 'model-only',
                    allowedModelIds: ['writer:latest'],
                  },
                },
              }),
            })}
          />
        </NavigationProvider>,
      );
      const locked = screen.getByText(/Engine and model locked\./);
      return {
        text: locked.textContent?.replace(/\s+/g, ' ').trim(),
        links: [...locked.querySelectorAll('a')].map((link) => [
          link.textContent,
          link.getAttribute('href'),
        ]),
      };
    }

    test('a Station without the feature does not suggest turning it on', () => {
      Object.assign(sharing, { previews: [], issue: 'engine' });
      expect(row()).toEqual({
        text: "Shared requests aren't available on this Station. Engine and model locked.",
        links: [],
      });
    });

    test('turned off comes before any other problem', () => {
      Object.assign(sharing, { previews: off, issue: 'provider-off' });
      expect(row()).toEqual({
        text: 'Shared requests are off. Turn them on in Settings. Engine and model locked.',
        links: [
          [
            'Settings',
            '/settings?view=feature-previews&highlight=feature-previews',
          ],
        ],
      });
    });

    test('gives no advice from a remembered setting', () => {
      Object.assign(sharing, { previews: on, issue: 'engine', checked: false });
      try {
        expect(row()).toEqual({ text: 'Engine and model locked.', links: [] });
      } finally {
        sharing.checked = true;
      }
    });

    test('nothing wrong claims nothing more', () => {
      Object.assign(sharing, { previews: on, issue: undefined });
      expect(row()).toEqual({ text: 'Engine and model locked.', links: [] });
    });

    test.each([
      [
        'engine',
        "Shared requests can't run on this engine.",
        'Project settings',
      ],
      ['provider-off', "This agent's provider is turned off.", 'Providers'],
      [
        'provider-address',
        'Shared requests need the address http://localhost:11434.',
        'Providers',
      ],
      ['default-model', 'Only the default model can be used.', 'Providers'],
      ['a-later-code', "Shared requests can't run.", undefined],
    ])('%s names the problem and where to fix it', (issue, problem, link) => {
      Object.assign(sharing, { previews: on, issue });
      const shown = row();
      expect(shown.text?.startsWith(problem)).toBe(true);
      expect(shown.links.map(([label]) => label)).toEqual(link ? [link] : []);
    });

    test('says that turning shared requests off is final for this agent', () => {
      Object.assign(sharing, { previews: on, issue: 'engine' });
      expect(row().text).toContain(
        "Turn off shared requests in Project settings and set up a new agent. You can't turn them back on for this one.",
      );
    });

    test('an agent outside a Project is offered a copy instead', () => {
      Object.assign(sharing, { previews: on, issue: 'engine' });
      expect(row('')).toEqual({
        text: "Shared requests can't run on this engine. Duplicate this agent to use it without the list. Engine and model locked.",
        links: [],
      });
    });
  });

  test('Codex instructions stay editable through typing and clearing', () => {
    agentConnections = [
      {
        id: 'codex',
        kind: 'agent',
        type: 'codex',
        name: 'Codex',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: { engineId: 'codex' },
        status: 'ready',
      },
    ];
    function Editor() {
      const [form, setForm] = useState(
        createForm({
          execution: {
            agentConnectionId: 'codex',
            modelConnectionId: '',
            runtimeOptions: {},
          },
        }),
      );
      return (
        <AgentEditorForm
          {...baseProps({
            form,
            setForm,
            agentConnections,
            tab: 'instructions',
          })}
        />
      );
    }
    render(<Editor />);
    const instructions = screen.getByRole('textbox', {
      name: /Instructions/i,
    }) as HTMLTextAreaElement;
    fireEvent.change(instructions, { target: { value: 'Y' } });
    expect(instructions.disabled).toBe(false);
    fireEvent.change(instructions, {
      target: { value: 'You are a careful reviewer.' },
    });
    expect(instructions.value).toBe('You are a careful reviewer.');
    expect(screen.queryByText(/can't receive a system prompt/)).toBeNull();
    expect(screen.getByText(/sent with the first message/i)).toBeTruthy();
    fireEvent.change(instructions, { target: { value: '' } });
    expect(instructions.value).toBe('');
    expect(instructions.disabled).toBe(false);
  });

  test('the Advanced tab exposes the existing Agent ID read-only', () => {
    const { rerender } = render(<AgentEditorForm {...baseProps()} />);
    expect(screen.queryByLabelText('Agent ID')).toBeNull();
    rerender(<AgentEditorForm {...baseProps({ tab: 'advanced' })} />);
    const field = screen.getByLabelText('Agent ID') as HTMLInputElement;
    expect(field.value).toBe('agent-one');
    expect(field.readOnly).toBe(true);
  });

  test('codex-bound agent with authored skills says they are not looked up, and keeps the Skills tab open', () => {
    agentConnections = [
      {
        id: 'codex',
        kind: 'agent',
        type: 'codex',
        name: 'Codex',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: { executionClass: 'connected' },
        status: 'ready',
      },
    ];
    const form = createForm({
      execution: {
        agentConnectionId: 'codex',
        modelConnectionId: '',
        runtimeOptions: {},
      },
      skills: ['writing'],
    });

    render(
      <NavigationProvider>
        <AgentEditorForm
          {...baseProps({ form, agentConnections, tab: 'skills' })}
        />
      </NavigationProvider>,
    );

    expect(screen.getByText('writing')).toBeTruthy();
    // Codex can still call a skill with "/", so skills are added and removed
    // here as on any engine; the sentence says what does not happen.
    expect(screen.getByRole('button', { name: 'Add skill' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove writing' })).toBeTruthy();
    const banner = screen.getByRole('status');
    expect(banner.textContent).toBe(
      "Codex can't look up your skills by itself. You can still call one with /.",
    );
  });

  test('uses one Model field for an external engine with selectable catalog models', () => {
    agentConnections = [
      {
        id: 'codex',
        kind: 'agent',
        type: 'codex',
        name: 'Codex',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: { engineId: 'codex' },
        status: 'ready',
        runtimeCatalog: {
          models: [{ id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex' }],
        },
      },
    ];
    const form = createForm({
      execution: {
        agentConnectionId: 'codex',
        modelConnectionId: '',
        runtimeOptions: {},
      },
    });

    render(<AgentEditorForm {...baseProps({ form, agentConnections })} />);

    expect(screen.getAllByLabelText('Model', { exact: true })).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: 'Model options' })).toBeNull();
  });

  test('keeps unsupported authored model content visible read-only and names the engine and capability', () => {
    agentConnections = [
      {
        id: 'legacy-engine',
        kind: 'agent',
        type: 'legacy-engine',
        name: 'Legacy Engine',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: { engineId: 'legacy-engine' },
        status: 'ready',
      },
    ];
    const form = createForm({
      modelId: 'authored-model',
      execution: {
        agentConnectionId: 'legacy-engine',
        modelConnectionId: '',
        runtimeOptions: { effort: 'high' },
      },
    });

    render(<AgentEditorForm {...baseProps({ form, agentConnections })} />);

    expect(screen.getByText('Legacy Engine chooses its model.')).toBeTruthy();
    expect(screen.getByText('Saved model: authored-model')).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Model' })).toBeNull();
  });

  test('station-deliverable commands remain catalog-owned with no editor tab', () => {
    agentConnections = [];
    render(
      <AgentEditorForm
        {...baseProps({
          form: createForm({
            execution: {
              agentConnectionId: '',
              modelConnectionId: '',
              runtimeOptions: {},
            },
          }),
          authoredCommands: {
            review: { name: 'review', prompt: 'Review it.' },
          },
        })}
      />,
    );
    expect(screen.queryByRole('heading', { name: 'Commands' })).toBeNull();
  });

  test('Permissions More renders built-in and authored denials separately', () => {
    agentConnections = [
      {
        id: 'codex',
        kind: 'agent',
        type: 'codex',
        name: 'Codex',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: { executionClass: 'connected' },
        status: 'ready',
      },
    ];
    render(
      <AgentEditorForm
        {...baseProps({
          form: createForm({
            delegation: { blockedTools: ['filesystem_delete_*'] },
            execution: {
              agentConnectionId: 'codex',
              modelConnectionId: '',
              runtimeOptions: {},
            },
          }),
          agentConnections,
          tab: 'permissions',
          agent: { slug: agentId('agent-one'), name: 'Agent One' },
        })}
      />,
    );

    expect(screen.queryByText('Built-in denials')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByText('Built-in denials')).toBeTruthy();
    expect(screen.getByText('Operator-configured denials')).toBeTruthy();
    expect(screen.getByText('station-control_send_message')).toBeTruthy();
    expect(screen.getByText('filesystem_delete_*')).toBeTruthy();
    expect(
      screen.getByText(
        /Refuses a delegated child from sending messages through Station control\./,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        /Refuses a delegated child from using tools matching 'filesystem_delete_\*'/,
      ),
    ).toBeTruthy();
  });

  test('claude-bound agent keeps Skills editable and shows the engine-default hint when the connection provides skills', () => {
    agentConnections = [
      {
        id: 'claude',
        kind: 'agent',
        type: 'claude',
        name: 'Claude',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: { executionClass: 'connected', provideSkills: ['a', 'b'] },
        status: 'ready',
      },
    ];
    const agent = {
      slug: 'writer',
      name: 'Writer',
      execution: { agentConnectionId: 'claude' },
    };
    const view = (form: AgentFormData) => (
      <NavigationProvider>
        <AgentEditorForm
          {...baseProps({ form, agentConnections, tab: 'skills' })}
        />
      </NavigationProvider>
    );
    const { rerender } = render(view(formFromAgent(agent)));
    expect(screen.getByRole('button', { name: 'Add skill' })).toBeTruthy();
    expect(
      screen.getByText(/Inherits from the engine connection · a, b/),
    ).toBeTruthy();
    expect(screen.queryByText('No skills attached')).toBeNull();
    rerender(view(formFromAgent({ ...agent, skills: [] })));
    expect(screen.queryByText(/Inherits from/)).toBeNull();
    expect(screen.getByText('No skills attached')).toBeTruthy();
  });

  // DESIGN.md §3.2 Y2 — nothing on a CLI agent's page may contradict the
  // engine it runs on. The shipped defect was a "Station needs a ready Model
  // connection" banner rendered above a card reading "Claude Code — Ready",
  // and it was reachable because the banner's condition asked about STATION's
  // readiness on every agent's form. §3.3 is now the only place a model
  // connection is named at all, and it renders for one engine.
  test('a CLI-engine agent’s page never mentions a provider', () => {
    agentConnections = [
      {
        id: 'claude',
        kind: 'agent',
        type: 'claude',
        name: 'Claude Code',
        enabled: true,
        capabilities: ['agent-runtime'],
        config: { executionClass: 'connected' },
        status: 'ready',
      },
    ];
    const { container } = render(
      <AgentEditorForm
        {...baseProps({
          form: createForm({
            execution: {
              agentConnectionId: 'claude',
              modelConnectionId: '',
              runtimeOptions: {},
            },
          }),
          agentConnections,
          engineKind: 'cli' as const,
        })}
      />,
    );
    expect(screen.queryByRole('heading', { name: 'Model' })).toBeNull();
    expect(container.querySelector('#ae-model-connection')).toBeNull();
    // The engine cards name the two CHOICES; no other text on the page may
    // assert anything about a model connection for this agent.
    const assertions = Array.from(
      container.querySelectorAll('.agent-editor__capability-banner'),
    ).map((node) => node.textContent ?? '');
    expect(assertions.join(' ')).not.toMatch(/provider/i);
  });

  // The positive control for the pin above: the notice is not deleted, it is
  // scoped. An engine that genuinely needs a model connection still says so.
  test('a Station-engine agent with no ready provider says so', () => {
    agentConnections = [];
    render(
      <AgentEditorForm
        {...baseProps({
          form: createForm({
            execution: {
              agentConnectionId: '',
              modelConnectionId: '',
              runtimeOptions: {},
            },
          }),
          agentConnections,
          engineKind: 'model' as const,
        })}
      />,
    );
    expect(screen.getByLabelText('Provider', { exact: true })).toBeTruthy();
    expect(screen.getByText(/Station needs a ready provider/i)).toBeTruthy();
  });
});
