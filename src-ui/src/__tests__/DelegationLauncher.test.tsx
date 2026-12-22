// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DelegationLauncher } from '../components/chat-dock/DelegationLauncher';
import { StartComposer } from '../components/chat-start/StartComposer';

const compare = vi.hoisted(() => vi.fn());
let canEnroll = true;
let fleet = false;
vi.mock('@kontourai/station-sdk/project-task-connections', () => ({
  useTaskConnectionOwner: () => ({ isSuccess: true, data: true }),
}));

vi.mock('../hooks/useTaskConnectionAccess', () => ({
  useTaskConnectionAccess: () => ({ canEnroll }),
}));
const mutateAsync = vi.fn();
const reset = vi.fn();
const retryDiscovery = vi.fn();
let discoveryFailure: Error | null = null;
let mutationError: Error | null = null;
let projectDefaultEnvironment: { kind: 'saved'; id: string } | undefined;
let environmentsFailure = false;
let environmentsLoading = false;
let sshIds = ['media'];
let sshPath: string;
function sshInventory() {
  return {
    data:
      environmentsFailure || environmentsLoading
        ? undefined
        : sshIds.map((id) => ({
            profile: {
              id,
              name: 'Home Media',
              environmentId: 'env-media',
              verifiedProjectPath: sshPath,
            },
            state: { phase: 'disconnected' },
          })),
    isSuccess: !environmentsFailure && !environmentsLoading,
    isError: environmentsFailure,
  };
}

let projectLoading = false;
let projectFailure = false;
// The selected Project record's LOCAL incarnation id (#480 identity
// lifetime). Matches the identity fixture's association by default; the
// stale-incarnation tests replace it to model a same-slug delete/recreate.
let projectId: string | undefined = 'project:station';
let staleDiscoveryEnvironment: string | undefined;
const retryProject = vi.fn();
const retryIdentity = vi.fn();
const discoveryInputs = vi.fn();
interface MockIdentityRepo {
  kind: 'git';
  id: string;
  canonicalRemote: string;
  label?: string;
}
let projectIdentity:
  | {
      identity: {
        id: string;
        repos: MockIdentityRepo[];
        executionRoot?: { repoId: string; path: string };
      };
      association: {
        portableProjectId: string;
        localProjectId: string;
        localProjectSlug: string;
      };
    }
  | undefined;
let identityLoading = false;
let identityFailure = false;
let identityError: unknown = Object.assign(
  new Error(
    'Project identity was not found. An existing Project may need explicit identity preparation.',
  ),
  { status: 404 },
);
let scopeStale = false;
let overrideFixture = false;
const overrideFingerprint = `sha256:${'a'.repeat(64)}`;

// Per-invocation authority the launcher must freeze into every dispatch:
// the mocked `useHostRequestAuthorityScope` above always reports Home
// `http://station.test` under this key.
const INVOCATION_API_BASE = 'http://station.test';
const INVOCATION_SCOPE = {
  apiBase: 'http://station.test',
  authorityKey: 'ui-scope-test-authority',
};

function singleRepoIdentity() {
  return {
    identity: {
      id: 'portable:station',
      repos: [
        {
          kind: 'git' as const,
          id: 'https://git.example.test/station.git',
          canonicalRemote: 'https://git.example.test/station.git',
          label: 'station',
        },
      ],
      executionRoot: {
        repoId: 'https://git.example.test/station.git',
        path: '.',
      },
    },
    association: {
      portableProjectId: 'portable:station',
      localProjectId: 'project:station',
      localProjectSlug: 'station',
    },
  };
}
let peerCredentials:
  | Array<{
      environmentId: string;
      apiBase: string;
      scope: string;
      label: string | null;
      createdAt: number;
      updatedAt: number;
    }>
  | undefined;

vi.mock('../contexts/NavigationContext', () => ({
  useNavigation: () => ({ navigate: vi.fn() }),
}));
vi.mock('../contexts/ApiBaseContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHostRequestAuthorityScope: () => ({
    apiBase: 'http://station.test',
    authorityKey: 'ui-scope-test-authority',
    isCurrent: () => !scopeStale,
  }),
}));

vi.mock('@kontourai/station-sdk', async (importOriginal) => {
  // Bind the REAL failure classifier and scope guard: the states under test
  // are the production branching, not a re-implementation of it.
  const real = await importOriginal<typeof import('@kontourai/station-sdk')>();
  return {
    StationHttpError: real.StationHttpError,
    checkFleetPlacement: compare,
    useFeaturePreviewsQuery: () => ({
      data: [{ id: 'station-fleet-dashboard', enabled: fleet }],
    }),
    isApiRequestScope: real.isApiRequestScope,
    projectIdentityReadFailure: real.projectIdentityReadFailure,
    useProjectQuery: () => ({
      data: projectLoading
        ? undefined
        : projectDefaultEnvironment
          ? { id: projectId, defaultEnvironment: projectDefaultEnvironment }
          : { id: projectId },
      isSuccess: !projectLoading && !projectFailure,
      isError: projectFailure,
      refetch: retryProject,
    }),
    useProjectIdentityQuery: () => ({
      data: identityLoading ? undefined : projectIdentity,
      isSuccess:
        !identityLoading && !identityFailure && projectIdentity !== undefined,
      isError: identityFailure,
      error: identityFailure ? identityError : null,
      refetch: retryIdentity,
    }),
    useDelegationOptionsQuery: (
      input: { environmentId?: string },
      _apiBase: string,
      options: { enabled: boolean },
    ) => {
      if (options.enabled) discoveryInputs(input);
      const error =
        discoveryFailure ??
        (input.environmentId === 'deleted-environment'
          ? new Error('Selected environment is missing')
          : null);
      return {
        data: error
          ? undefined
          : {
              environment: input.environmentId
                ? {
                    id: staleDiscoveryEnvironment ?? input.environmentId,
                    name: 'Home Media',
                    kind: 'ssh',
                  }
                : {
                    id: 'env-current',
                    name: 'Current environment',
                    kind: 'current',
                  },
              targets: [
                {
                  id: 'codex',
                  kind: 'agent',
                  name: input.environmentId ? 'Remote Codex' : 'Codex',
                  ready: true,
                  defaultModel: 'gpt-5.6-sol',
                  executionDefault: true,
                  executionReady: true,
                  models: [
                    {
                      id: 'gpt-5.6-sol',
                      name: 'GPT-5.6 Sol',
                      originalId: 'gpt-5.6-sol',
                    },
                  ],
                  capabilities: {
                    resume: true,
                    interrupt: true,
                    approvals: true,
                    modelSelection: true,
                  },
                },
                {
                  id: 'reviewer',
                  kind: 'agent',
                  name: 'Reviewer',
                  ...(overrideFixture
                    ? {
                        defaultModel: 'reviewer-default',
                        definitionFingerprint: overrideFingerprint,
                      }
                    : {}),
                  ready: true,
                  models: [],
                  capabilities: {
                    resume: true,
                    interrupt: true,
                    approvals: false,
                    modelSelection: false,
                  },
                },
                ...(input.environmentId
                  ? [
                      {
                        id: 'claude',
                        kind: 'agent',
                        name: 'Claude Code',
                        ready: false,
                        unavailableReason:
                          'Install the required runtime first.',
                        models: [],
                        capabilities: {
                          resume: false,
                          interrupt: false,
                          approvals: false,
                          modelSelection: false,
                        },
                      },
                    ]
                  : []),
              ],
            },
        error,
        isFetching: false,
        refetch: retryDiscovery,
      };
    },
    useSshEnvironmentsQuery: () => ({
      ...sshInventory(),
      refetch: async () => sshInventory(),
    }),
    // #790: an `access:manage`-gated read — undefined data models the 403 a
    // non-operator browser session receives.
    usePeerCredentialsQuery: () => ({
      data: peerCredentials,
      refetch: vi.fn(),
      isSuccess: peerCredentials !== undefined,
      isError: peerCredentials === undefined,
    }),
    useDelegateOrchestrationTaskMutation: () => ({
      mutateAsync,
      reset,
      isPending: false,
      error: mutationError,
    }),
  };
});

describe('DelegationLauncher', () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    fleet = false;
    canEnroll = true;
    compare.mockReset();
    mutateAsync.mockReset();
    reset.mockReset();
    retryDiscovery.mockReset();
    discoveryFailure = null;
    mutationError = null;
    environmentsFailure = false;
    environmentsLoading = false;
    sshIds = ['media'];
    sshPath = '/home/user/dev/github/kontourai/station';
    projectLoading = false;
    projectFailure = false;
    projectId = 'project:station';
    staleDiscoveryEnvironment = undefined;
    retryProject.mockReset();
    retryIdentity.mockReset();
    discoveryInputs.mockReset();
    projectDefaultEnvironment = undefined;
    projectIdentity = singleRepoIdentity();
    identityLoading = false;
    identityFailure = false;
    identityError = Object.assign(
      new Error(
        'Project identity was not found. An existing Project may need explicit identity preparation.',
      ),
      { status: 404 },
    );
    scopeStale = false;
    overrideFixture = false;
    peerCredentials = undefined;
    mutateAsync.mockResolvedValue({
      taskId: 'task:1',
      sessionId: 'task:1',
      status: 'dispatched',
      environment: { id: 'env-media', name: 'Home Media', kind: 'ssh' },
      target: { kind: 'agent', id: 'codex' },
      resumable: true,
    });
  });

  test('clearing an override model shows the execution binding default and sends inherited model intent', async () => {
    overrideFixture = true;
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        currentAgentId="reviewer"
        executionAgentId="codex"
        expectedDefinitionFingerprint={overrideFingerprint}
        initialEnvironmentId="current"
        currentModel="explicit-model"
        initialPrompt="Review this change"
        routingExpanded
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByRole('combobox', { name: 'Model' }), {
      target: { value: '' },
    });
    expect(screen.getByText('Resolved model: GPT-5.6 Sol')).toBeTruthy();
    expect(screen.queryByText(/reviewer-default/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledOnce());
    const target = mutateAsync.mock.calls[0][0].input.target;
    expect(target.agent).toEqual({
      kind: 'agent-execution-override',
      agent: 'reviewer',
      executionAgent: 'codex',
      expectedDefinitionFingerprint: overrideFingerprint,
    });
    expect(target).not.toHaveProperty('model');
  });

  test('keeps the common path task-first and summarizes resolved routing', () => {
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        projectName="Station"
        currentAgentId="codex"
        currentModel="gpt-5.6-sol"
        initialPrompt="Run the bounded task"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );

    expect(screen.getByText('Codex')).toBeTruthy();
    expect(screen.getByText(/GPT-5.6 Sol/)).toBeTruthy();
    expect(screen.getAllByText(/This Station/).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText('Run with')).toBeNull();
    expect(screen.queryByLabelText('Run on')).toBeNull();
    expect(screen.queryByText('Default Model')).toBeNull();
    expect(
      screen
        .getByRole('button', { name: 'Change routing' })
        .getAttribute('aria-expanded'),
    ).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));

    expect(screen.getByLabelText('Worker')).toBeTruthy();
    expect(screen.getByLabelText('Station')).toBeTruthy();
    expect(screen.getByLabelText('Model')).toBeTruthy();
    expect(
      screen
        .getByRole('button', { name: 'Hide routing' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
  });

  test('opens a local delegation through its own child Session', async () => {
    const onDelegated = vi.fn();
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        currentAgentId="codex"
        initialPrompt="Run a local task"
        onClose={vi.fn()}
        onDelegated={onDelegated}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    await waitFor(() =>
      expect(onDelegated).toHaveBeenCalledWith(
        expect.objectContaining({ activityThreadId: 'task:1' }),
        expect.any(String),
        expect.objectContaining({ stationName: 'This Station' }),
      ),
    );
  });

  test('shows Agent-only targets and delegates to a saved SSH environment without a Project', async () => {
    const onDelegated = vi.fn();
    const localStart = vi.fn();
    const onDraftChange = vi.fn();
    render(
      <StartComposer
        prompt="Local draft"
        onPromptChange={vi.fn()}
        agent={{ status: 'ready', needsSetup: false }}
        project={{ status: 'ready', label: 'No workspace', isGlobal: true }}
        onOpenAgents={vi.fn()}
        onOpenProject={vi.fn()}
        canStart
        pending={false}
        onStart={localStart}
      >
        <DelegationLauncher
          isOpen
          apiBase="http://station.test"
          currentAgentId="codex"
          currentModel="gpt-5.6-sol"
          parentTaskId="codex:1721355900000"
          parentTaskLabel="Fix delegation controls"
          initialPrompt="Fix the mobile task controls"
          onClose={vi.fn()}
          onDraftChange={onDraftChange}
          onDelegated={onDelegated}
        />
      </StartComposer>,
    );

    fireEvent.change(screen.getByLabelText('Task'), {
      target: { value: 'Revised remote draft' },
    });
    expect(onDraftChange).toHaveBeenLastCalledWith('Revised remote draft');
    fireEvent.change(screen.getByLabelText('Task'), {
      target: { value: 'Fix the mobile task controls' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    expect(screen.getByRole('option', { name: 'Codex — Agent' })).toBeTruthy();
    expect(
      screen.getByRole('option', {
        name: 'Reviewer — Agent',
      }),
    ).toBeTruthy();
    expect((screen.getByLabelText('Worker') as HTMLSelectElement).value).toBe(
      'agent:codex',
    );
    expect(screen.getByText('Child worker of')).toBeTruthy();
    expect(screen.getByText('Fix delegation controls')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-media' },
    });
    await waitFor(() =>
      expect((screen.getByLabelText('Worker') as HTMLSelectElement).value).toBe(
        'agent:codex',
      ),
    );
    expect(
      (
        screen.getByRole('option', {
          name: 'Claude Code — Agent (unavailable)',
        }) as HTMLOptionElement
      ).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByText('1 unavailable on Home Media'));
    expect(screen.getByText(/Install the required runtime first/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Model'), {
      target: { value: 'gpt-5.6-sol' },
    });
    expect(screen.getAllByText(/GPT-5.6 Sol/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));

    expect(localStart).not.toHaveBeenCalled();

    // No-Project SSH delegation keeps its explicit semantics: no workspace,
    // no Project substitution — and no SSH repair notice either.
    expect(
      screen.queryByText(/can\u2019t be placed on an SSH Station/),
    ).toBeNull();
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({
        input: {
          prompt: 'Fix the mobile task controls',
          expectedSshProfileId: 'media',
          target: {
            environment: { kind: 'saved', id: 'env-media' },
            agent: 'codex',
            model: { override: 'gpt-5.6-sol' },
          },
          parentTaskId: 'codex:1721355900000',
        },
        apiBase: INVOCATION_API_BASE,
        requestScope: INVOCATION_SCOPE,
      }),
    );
    expect(onDelegated.mock.calls[0][0].activityThreadId).toBeUndefined();
    expect(onDelegated).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'task:1' }),
      'Remote Codex',
      { stationName: 'Home Media', prompt: 'Fix the mobile task controls' },
    );
  });

  test('preselects the project default while an explicit choice still wins', async () => {
    projectDefaultEnvironment = { kind: 'saved', id: 'env-media' };
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        initialPrompt="Use the project environment"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    expect((screen.getByLabelText('Station') as HTMLSelectElement).value).toBe(
      'env-media',
    );
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'current' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));

    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({
            target: expect.objectContaining({
              environment: { kind: 'current' },
            }),
          }),
          apiBase: INVOCATION_API_BASE,
          requestScope: INVOCATION_SCOPE,
        }),
      ),
    );
  });

  test('preserves a missing project environment and never delegates locally without an explicit choice', async () => {
    projectDefaultEnvironment = { kind: 'saved', id: 'deleted-environment' };
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        initialPrompt="Do not hide the missing environment"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    expect(screen.getByLabelText('Station')).toHaveProperty(
      'value',
      'deleted-environment',
    );
    expect(screen.getByRole('button', { name: 'Delegate' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'current' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          target: expect.objectContaining({
            environment: { kind: 'current' },
          }),
        }),
        apiBase: INVOCATION_API_BASE,
        requestScope: INVOCATION_SCOPE,
      }),
    );
  });

  test('clears the missing default warning when the user chooses a different Station', () => {
    projectDefaultEnvironment = { kind: 'saved', id: 'deleted-environment' };
    peerCredentials = [];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        initialPrompt="Keep this draft"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    const warning = /Your saved Station is still selected but unavailable/;
    expect(screen.getByText(warning)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    const station = screen.getByLabelText('Station');
    fireEvent.change(station, { target: { value: 'current' } });
    expect(station).toHaveProperty('value', 'current');
    expect(screen.queryByText(warning)).toBeNull();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  test('keeps the configured remote while inventory loads', async () => {
    projectDefaultEnvironment = { kind: 'saved', id: 'env-media' };
    environmentsLoading = true;
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        initialPrompt="Keep the selected machine"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    expect(screen.getByLabelText('Station')).toHaveProperty(
      'value',
      'env-media',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    // A saved ID alone cannot tell SSH from a portable peer. Neither
    // permits a receiver-local slug fallback for the selected Project.
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(screen.getByText('Checking the task connection…')).toBeTruthy();
    expect(discoveryInputs).toHaveBeenCalledWith({
      environmentId: 'env-media',
    });
    expect(
      discoveryInputs.mock.calls.every(
        ([input]) => input.environmentId === 'env-media',
      ),
    ).toBe(true);
  });

  test('waits for Project defaults before discovery or submission', async () => {
    projectLoading = true;
    const props = {
      isOpen: true,
      apiBase: 'http://station.test',
      projectSlug: 'station',
      initialPrompt: 'Wait for the actual default',
      onClose: vi.fn(),
      onDelegated: vi.fn(),
    };
    const { rerender } = render(<DelegationLauncher {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(discoveryInputs).not.toHaveBeenCalled();
    projectLoading = false;
    // The default resolves to This Station: local Project execution keeps
    // its explicit local semantics (an SSH default would now refuse, below).
    projectDefaultEnvironment = undefined;
    rerender(<DelegationLauncher {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          target: expect.objectContaining({
            environment: { kind: 'current' },
          }),
        }),
        apiBase: INVOCATION_API_BASE,
        requestScope: INVOCATION_SCOPE,
      }),
    );
  });

  test('reports unavailable inventory without claiming the project environment was deleted', () => {
    projectDefaultEnvironment = { kind: 'saved', id: 'env-unchecked' };
    environmentsFailure = true;
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        initialPrompt="Preserve the environment reference"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );

    expect(screen.getByRole('alert').textContent).toContain(
      'Saved environments are unavailable',
    );
    expect(screen.queryByText(/no longer exists/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    expect((screen.getByLabelText('Station') as HTMLSelectElement).value).toBe(
      'env-unchecked',
    );
  });

  test('offers retry and blocks default dispatch when Project loading fails', () => {
    projectFailure = true;
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        initialPrompt="Keep the draft"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(discoveryInputs).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain(
      "Couldn't load the Project's execution defaults",
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry Project' }));
    expect(retryProject).toHaveBeenCalledOnce();
  });

  test('rejects worker discovery from a different environment', () => {
    projectDefaultEnvironment = { kind: 'saved', id: 'env-media' };
    staleDiscoveryEnvironment = 'env-other';
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        initialPrompt="Use only the selected machine"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Delegate' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  test('keeps an explicit choice when Project defaults arrive later', () => {
    projectLoading = true;
    const props = {
      isOpen: true,
      apiBase: 'http://station.test',
      projectSlug: 'station',
      initialPrompt: 'Use my explicit choice',
      onClose: vi.fn(),
      onDelegated: vi.fn(),
    };
    const { rerender } = render(<DelegationLauncher {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'current' },
    });
    projectLoading = false;
    projectDefaultEnvironment = { kind: 'saved', id: 'env-media' };
    rerender(<DelegationLauncher {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          target: expect.objectContaining({
            environment: { kind: 'current' },
          }),
        }),
        apiBase: INVOCATION_API_BASE,
        requestScope: INVOCATION_SCOPE,
      }),
    );
  });

  test('keeps the draft and offers retry when capability discovery fails', () => {
    discoveryFailure = new Error('Home Media could not be reached');
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        projectName="Station"
        initialPrompt="Keep this task draft"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );

    expect(screen.getByRole('alert').textContent).toContain(
      'Try again in a moment.',
    );
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe(
      'Keep this task draft',
    );
    expect(
      (screen.getByRole('button', { name: 'Delegate' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retryDiscovery).toHaveBeenCalledOnce();
  });

  test('contains keyboard focus and closes on Escape for every caller', () => {
    const onClose = vi.fn();
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        initialPrompt="Run the bounded task"
        onClose={onClose}
        onDelegated={vi.fn()}
      />,
    );

    const close = screen.getByRole('button', { name: 'Close delegation' });
    const delegate = screen.getByRole('button', { name: 'Delegate' });
    expect(delegate).toHaveProperty('disabled', false);
    const dialog = screen.getByRole('dialog');
    const controls = dialog.querySelectorAll(
      'button, [href], input, select, textarea, [tabindex]',
    );
    expect(controls[0]).toBe(close);
    expect(controls[controls.length - 1]).toBe(delegate);
    delegate.focus();
    fireEvent.keyDown(delegate, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(delegate);

    fireEvent.keyDown(delegate, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  test('dismisses only an actual pointer press on the presentational backdrop', () => {
    const onClose = vi.fn();
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        initialPrompt="Run the bounded task"
        onClose={onClose}
        onDelegated={vi.fn()}
      />,
    );

    // #1180: portalled to `document.body` (out of any inert route frame), so
    // it is no longer a descendant of RTL's own render container.
    const dialog = screen.getByRole('dialog');
    const overlay = dialog.closest('.responsive-surface-overlay');
    expect(overlay?.getAttribute('role')).toBe('presentation');

    fireEvent.pointerDown(dialog);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.pointerDown(overlay!);
    expect(onClose).toHaveBeenCalledOnce();
  });

  test('compares only checked Stations without the prompt and rechecks the pinned worker before sending', async () => {
    canEnroll = false;
    fleet = true;
    peerCredentials = ['alpha', 'bravo'].map((id) => ({
      environmentId: id,
      apiBase: `https://${id}.test`,
      label: id,
      scope: 'orchestration:operate',
      createdAt: 1,
      updatedAt: 2,
    }));
    compare
      .mockResolvedValueOnce({
        recommendedId: 'bravo',
        candidates: [{ environmentId: 'bravo', outcome: 'available' }],
      })
      .mockResolvedValueOnce({
        recommendedId: null,
        candidates: [{ environmentId: 'bravo', outcome: 'full' }],
      })
      .mockResolvedValueOnce({
        recommendedId: 'bravo',
        candidates: [{ environmentId: 'bravo', outcome: 'available' }],
      });
    render(
      <DelegationLauncher
        isOpen
        apiBase={INVOCATION_API_BASE}
        projectSlug="station"
        initialPrompt="Private request"
        currentAgentId="reviewer"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    expect(screen.queryByText('Connect a Station for this task')).toBeNull();
    fireEvent.click(screen.getByText('Find an available Station'));
    fireEvent.click(screen.getByRole('checkbox', { name: /bravo/ }));
    fireEvent.click(screen.getByText('Check availability'));
    fireEvent.click(await screen.findByRole('button', { name: 'Use bravo' }));
    expect(compare.mock.calls[0][1]).toEqual({
      projectSlug: 'station',
      localProjectId: 'project:station',
      portableProjectId: 'portable:station',
      resourceId: 'https://git.example.test/station.git',
      agentId: 'reviewer',
      destinations: [{ environmentId: 'bravo', updatedAt: 2 }],
    });
    expect(mutateAsync).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    await screen.findByText(/destination could not be confirmed/);
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Private request')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(compare.mock.calls[2][1]).toEqual(compare.mock.calls[0][1]);
    expect(mutateAsync.mock.calls[0][0].input.target).toMatchObject({
      agent: 'reviewer',
      environment: { kind: 'saved', id: 'bravo' },
      workspace: {
        kind: 'project-portable',
        portableProjectId: 'portable:station',
      },
    });
  });

  test('lists a paired peer Station and delegates to it as a saved environment (#790)', async () => {
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        projectName="Station"
        initialPrompt="Run on the peer"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    expect(
      screen.getByRole('option', { name: 'box-b — Paired Station' }),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-peer-b' },
    });
    // The routing summary names the peer, not a generic placeholder.
    expect(screen.getAllByText(/box-b/).length).toBeGreaterThan(0);
    await waitFor(() =>
      expect((screen.getByLabelText('Worker') as HTMLSelectElement).value).toBe(
        'agent:codex',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));

    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({
        input: {
          prompt: 'Run on the peer',
          expectedPeerUpdatedAt: 1,
          target: {
            environment: { kind: 'saved', id: 'env-peer-b' },
            agent: 'codex',
            workspace: {
              kind: 'project-portable',
              portableProjectId: 'portable:station',
              resourceId: 'https://git.example.test/station.git',
            },
          },
        },
        apiBase: INVOCATION_API_BASE,
        requestScope: INVOCATION_SCOPE,
      }),
    );
    // Same local/remote slug mismatch still sends the portable id/resource —
    // never a receiver-local slug — and the public body carries no client
    // scope or functions.
    const sent = mutateAsync.mock.calls[0][0] as {
      input: { target: { workspace: Record<string, unknown> } };
    };
    expect(sent.input.target.workspace).not.toHaveProperty('projectSlug');
    expect(sent.input).not.toHaveProperty('requestScope');
    expect(sent.input).not.toHaveProperty('apiBase');
    expect(screen.getByText(/Offer not verified from here/)).toBeTruthy();
  });

  test.each(['removed', 'replaced', 'duplicate', 'failed', 'loading', 'peer'])(
    'an SSH task without a Project keeps its draft and blocks a %s destination despite cached workers',
    async (change) => {
      peerCredentials = [];
      const launcher = () => (
        <DelegationLauncher
          isOpen
          routingExpanded
          apiBase={INVOCATION_API_BASE}
          initialEnvironmentId="env-media"
          initialPrompt="Keep my draft"
          onClose={vi.fn()}
          onDelegated={vi.fn()}
        />
      );
      const view = render(launcher());
      const submit = screen.getByRole('button', { name: 'Delegate' });
      expect(submit).toHaveProperty('disabled', false);
      if (change === 'removed' || change === 'peer') sshIds = [];
      if (change === 'replaced') sshIds = ['replacement'];
      if (change === 'duplicate') sshIds.push('second-folder');
      environmentsFailure = change === 'failed';
      environmentsLoading = change === 'loading';
      if (change === 'peer')
        peerCredentials = [
          {
            environmentId: 'env-media',
            apiBase: 'https://replacement.test',
            scope: 'orchestration:operate',
            label: 'Replacement',
            createdAt: 1,
            updatedAt: 1,
          },
        ];
      view.rerender(launcher());
      expect(submit).toHaveProperty('disabled', true);
      fireEvent.submit(screen.getByLabelText('Task').closest('form')!);
      expect(mutateAsync).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Task')).toHaveProperty(
        'value',
        'Keep my draft',
      );
      expect(screen.getByLabelText('Station')).toHaveProperty(
        'value',
        'env-media',
      );
      if (change === 'failed' || change === 'loading') {
        environmentsLoading = false;
        environmentsFailure = false;
        view.rerender(launcher());
        fireEvent.click(submit);
        await waitFor(() => expect(mutateAsync).toHaveBeenCalledOnce());
        expect(mutateAsync.mock.calls[0][0].input.target.environment).toEqual({
          kind: 'saved',
          id: 'env-media',
        });
        return;
      }
      fireEvent.change(screen.getByLabelText('Station'), {
        target: { value: 'current' },
      });
      fireEvent.click(submit);
      expect(mutateAsync).toHaveBeenCalledOnce();
      expect(mutateAsync.mock.calls[0][0].input.target.environment).toEqual({
        kind: 'current',
      });
    },
  );

  test('rechecks the saved SSH folder at send time even without an inventory update in the browser', async () => {
    render(
      <DelegationLauncher
        isOpen
        apiBase={INVOCATION_API_BASE}
        initialEnvironmentId="env-media"
        initialPrompt="Review the intended checkout"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    const submit = screen.getByRole('button', { name: 'Delegate' });
    expect(submit).toHaveProperty('disabled', false);
    sshPath = '/home/user/dev/github/another/project';
    fireEvent.click(submit);
    await screen.findByText('This destination could not be confirmed.');
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Task')).toHaveProperty(
      'value',
      'Review the intended checkout',
    );
  });

  test.each(['SSH entry', 'paired peer'])(
    'a %s replaced after the last check keeps the draft and offers the same recovery',
    async (kind) => {
      if (kind === 'paired peer')
        peerCredentials = [
          {
            environmentId: 'env-peer-b',
            apiBase: 'https://box-b.example.test',
            scope: 'orchestration:operate',
            label: 'box-b',
            createdAt: 1,
            updatedAt: 1,
          },
        ];
      const onDelegated = vi.fn();
      const launcher = () => (
        <DelegationLauncher
          isOpen
          apiBase={INVOCATION_API_BASE}
          initialEnvironmentId={
            kind === 'paired peer' ? 'env-peer-b' : 'env-media'
          }
          initialPrompt="Review the intended checkout"
          onClose={vi.fn()}
          onDelegated={onDelegated}
        />
      );
      const refusal = Object.assign(
        new Error(
          'The task connection changed. Review the destination and try again.',
        ),
        { status: 403, code: 'receiver_execution_authority_changed' },
      );
      mutateAsync.mockRejectedValueOnce(refusal);
      const { rerender } = render(launcher());
      fireEvent.change(screen.getByLabelText('Task'), {
        target: { value: 'Edited after opening' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
      await waitFor(() => expect(mutateAsync).toHaveBeenCalledOnce());
      mutationError = refusal;
      rerender(launcher());

      expect(
        screen.getByText('This destination could not be confirmed.'),
      ).toBeTruthy();
      expect(screen.getByText(/Your draft is saved here/)).toBeTruthy();
      expect(screen.queryByText(/accept this message/)).toBeNull();
      expect(screen.getByLabelText('Task')).toHaveProperty(
        'value',
        'Edited after opening',
      );
      expect(mutateAsync).toHaveBeenCalledOnce();
      expect(onDelegated).not.toHaveBeenCalled();

      // The refusal was about that destination, so another one clears it.
      reset.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
      fireEvent.change(screen.getByLabelText('Station'), {
        target: { value: 'current' },
      });
      expect(reset).toHaveBeenCalledOnce();
    },
  );

  test('an edited task cannot follow a replaced saved peer, even after changing the model', () => {
    const peer = {
      environmentId: 'env-peer-b',
      apiBase: 'https://old.test',
      scope: 'orchestration:operate',
      label: 'Studio',
      createdAt: 1,
      updatedAt: 1,
    };
    peerCredentials = [peer];
    const launcher = () => (
      <DelegationLauncher
        isOpen
        routingExpanded
        apiBase={INVOCATION_API_BASE}
        initialEnvironmentId={peer.environmentId}
        initialPrompt="Private draft"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />
    );
    const view = render(launcher());
    expect(screen.getByRole('button', { name: 'Delegate' })).toHaveProperty(
      'disabled',
      false,
    );
    peerCredentials = [
      { ...peer, apiBase: 'https://replacement.test', updatedAt: 2 },
    ];
    view.rerender(launcher());
    fireEvent.change(screen.getByLabelText('Model'), {
      target: { value: 'changed' },
    });
    expect(screen.getByText(/destination could not be confirmed/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'current' },
    });
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: peer.environmentId },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync.mock.calls[0][0].input).toMatchObject({
      prompt: 'Private draft',
      expectedPeerUpdatedAt: 2,
    });
  });

  test('an unlabeled peer falls back to its endpoint for a name', () => {
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        initialPrompt="Run on the peer"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    expect(
      screen.getByRole('option', {
        name: 'https://box-b.example.test — Paired Station',
      }),
    ).toBeTruthy();
  });

  test('a paired Station whose credential cannot operate is not a destination', () => {
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        initialEnvironmentId="env-peer-b"
        initialPrompt="Run on the peer"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    const option = screen.getByRole('option', {
      name: 'box-b — Paired Station (can\u2019t start work)',
    }) as HTMLOptionElement;
    expect(option.disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toContain(
      'credential can\u2019t start work there',
    );
    expect(
      (screen.getByRole('button', { name: 'Delegate' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  test('a peer sharing an SSH environmentId is listed once, as its SSH entry', () => {
    // Server-side, `resolveTarget` tries SSH first and rides the peer
    // credential over that tunnel — a second option would dispatch
    // identically, so listing both would present one computer as two.
    peerCredentials = [
      {
        environmentId: 'env-media',
        apiBase: 'https://media.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'Home Media (peer)',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        initialPrompt="Run somewhere"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    expect(
      screen.queryByRole('option', {
        name: 'Home Media (peer) — Paired Station',
      }),
    ).toBeNull();
    expect(screen.getAllByRole('option', { name: /Home Media/ }).length).toBe(
      1,
    );
  });

  test('offers only This Station when the peer read is unavailable (403)', () => {
    peerCredentials = undefined;
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        initialPrompt="Run locally"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    expect(screen.queryByRole('option', { name: /Paired Station/ })).toBeNull();
    expect(screen.getByRole('option', { name: 'This Station' })).toBeTruthy();
  });

  test('a linked Project on an SSH Station is refused with no slug workspace dispatch', async () => {
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        projectName="Station"
        initialPrompt="Run over SSH"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-media' },
    });
    // Named repair state: choosing SSH is not consent to substitute a
    // different same-named Project — nothing may dispatch.
    expect(
      screen.getByText(/can\u2019t be placed on an SSH Station/),
    ).toBeTruthy();
    expect(screen.getByText(/Choose a paired Station/)).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByLabelText('Worker') as HTMLSelectElement).value).toBe(
        'agent:codex',
      ),
    );
    expect(screen.getByRole('button', { name: 'Delegate' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
    // Draft and Station choice survive the refusal.
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe(
      'Run over SSH',
    );
    expect((screen.getByLabelText('Station') as HTMLSelectElement).value).toBe(
      'env-media',
    );
  });

  test('multiple resources require an explicit choice and never guess', async () => {
    projectIdentity = {
      identity: {
        id: 'portable:station',
        repos: [
          {
            kind: 'git',
            id: 'https://git.example.test/station.git',
            canonicalRemote: 'https://git.example.test/station.git',
            label: 'station',
          },
          {
            kind: 'git',
            id: 'https://git.example.test/docs.git',
            canonicalRemote: 'https://git.example.test/docs.git',
            label: 'docs',
          },
        ],
      },
      association: {
        portableProjectId: 'portable:station',
        localProjectId: 'project:station',
        localProjectSlug: 'station',
      },
    };
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        projectName="Station"
        initialPrompt="Place on the peer"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-peer-b' },
    });
    expect(screen.getByLabelText('Project resource')).toBeTruthy();
    expect(screen.getByText(/Choose which Project resource/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delegate' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Project resource'), {
      target: { value: 'https://git.example.test/docs.git' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));

    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({
            target: expect.objectContaining({
              workspace: {
                kind: 'project-portable',
                portableProjectId: 'portable:station',
                resourceId: 'https://git.example.test/docs.git',
              },
            }),
          }),
          apiBase: INVOCATION_API_BASE,
          requestScope: INVOCATION_SCOPE,
        }),
      ),
    );
  });

  test('a removed explicit resource does not fall back to the remaining default', async () => {
    const removedResource = 'https://git.example.test/docs.git';
    projectIdentity = singleRepoIdentity();
    projectIdentity.identity.repos.push({
      kind: 'git',
      id: removedResource,
      canonicalRemote: removedResource,
      label: 'docs',
    });
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const props = {
      isOpen: true,
      apiBase: 'http://station.test',
      projectSlug: 'station',
      initialPrompt: 'Use the resource I selected',
      onClose: vi.fn(),
      onDelegated: vi.fn(),
    };
    const { rerender } = render(<DelegationLauncher {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-peer-b' },
    });
    fireEvent.change(screen.getByLabelText('Project resource'), {
      target: { value: removedResource },
    });
    projectIdentity = singleRepoIdentity();
    rerender(<DelegationLauncher {...props} />);
    expect(screen.getByRole('button', { name: 'Delegate' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(
      (screen.getByLabelText('Project resource') as HTMLSelectElement).value,
    ).toBe(removedResource);
    fireEvent.change(screen.getByLabelText('Project resource'), {
      target: { value: 'https://git.example.test/station.git' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledOnce());
    expect(mutateAsync.mock.calls[0][0].input.target.workspace.resourceId).toBe(
      'https://git.example.test/station.git',
    );
  });

  test('a declared execution-root resource is preselected for a peer', async () => {
    projectIdentity = {
      ...singleRepoIdentity(),
      identity: {
        ...singleRepoIdentity().identity,
        repos: [
          ...singleRepoIdentity().identity.repos,
          {
            kind: 'git',
            id: 'https://git.example.test/docs.git',
            canonicalRemote: 'https://git.example.test/docs.git',
            label: 'docs',
          },
        ],
      },
    };
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        projectName="Station"
        initialPrompt="Place the default resource"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-peer-b' },
    });
    // Declared default wins: no explicit choice required.
    expect(
      (screen.getByLabelText('Project resource') as HTMLSelectElement).value,
    ).toBe('https://git.example.test/station.git');
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));

    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({
            target: expect.objectContaining({
              workspace: {
                kind: 'project-portable',
                portableProjectId: 'portable:station',
                resourceId: 'https://git.example.test/station.git',
              },
            }),
          }),
          apiBase: INVOCATION_API_BASE,
          requestScope: INVOCATION_SCOPE,
        }),
      ),
    );
  });

  test('offers Project setup without abandoning the task draft when the Fleet preview is on', () => {
    fleet = true;
    identityFailure = true;
    projectIdentity = undefined;
    identityError = Object.assign(new Error('Missing'), {
      status: 404,
      code: 'project_identity_not_prepared',
    });
    peerCredentials = [
      {
        environmentId: 'studio',
        label: 'Studio',
        scope: 'orchestration:operate',
        apiBase: 'https://studio.test',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase={INVOCATION_API_BASE}
        projectSlug="station"
        initialEnvironmentId="studio"
        initialPrompt="Keep my draft"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    const link = screen.getByRole('link', {
      name: 'Set up this Project for remote tasks',
    });
    expect(link.getAttribute('href')).toBe(
      '/projects/station/settings?section=task-connections',
    );
    expect(link.getAttribute('target')).toBe('_blank');
    expect(screen.getByDisplayValue('Keep my draft')).toBeTruthy();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  test('a verified missing identity blocks peer placement with prepare guidance', () => {
    identityFailure = true;
    // Genuine missing: 404 WITH the discriminated wire code. The message is
    // deliberately unrelated — branching is by status+code, never by text.
    identityError = Object.assign(new Error('unrelated server sentence'), {
      status: 404,
      code: 'project_identity_not_prepared',
    });
    projectIdentity = undefined;
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        projectName="Station"
        initialPrompt="Keep this peer draft"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-peer-b' },
    });
    // Only the verified 404 missing state gets prepare guidance.
    expect(screen.getByText(/has no portable identity/)).toBeTruthy();
    expect(screen.getByText(/prepare-identity/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delegate' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
    // Selection and draft survive the refusal.
    expect((screen.getByLabelText('Station') as HTMLSelectElement).value).toBe(
      'env-peer-b',
    );
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe(
      'Keep this peer draft',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry Project identity' }),
    );
    expect(retryIdentity).toHaveBeenCalledOnce();
  });

  test('a removed Project 404 stays unavailable with retry only, never an absence or setup claim', () => {
    identityFailure = true;
    // Removed Project: a 404 carrying the GENERIC storage code — the same
    // status as genuine missing, a different verified fact. The absence
    // sentence is deliberately present: branching is by code, never by text.
    identityError = Object.assign(
      new Error('Project identity was not found.'),
      { status: 404, code: 'file_storage_not_found' },
    );
    projectIdentity = undefined;
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        projectName="Station"
        initialPrompt="Keep this removed draft"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-peer-b' },
    });
    expect(
      screen.getByText(/Couldn't load this Project's placement details/),
    ).toBeTruthy();
    // No absence claim...
    expect(screen.queryByText(/has no portable identity/)).toBeNull();
    // ...and no speculative setup help: an unverified 404 has no
    // established diagnosis, so only retry/access guidance is shown.
    expect(screen.queryByText(/prepare-identity/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Delegate' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe(
      'Keep this removed draft',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry Project identity' }),
    );
    expect(retryIdentity).toHaveBeenCalledOnce();
  });

  test('an unknown-endpoint 404 stays unavailable with retry only', () => {
    identityFailure = true;
    // Old Station without the identity endpoint, or a proxy 404 page: a 404
    // with no machine code at all.
    identityError = Object.assign(new Error('Request failed with HTTP 404'), {
      status: 404,
    });
    projectIdentity = undefined;
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        projectName="Station"
        initialPrompt="Keep this old-server draft"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-peer-b' },
    });
    expect(
      screen.getByText(/Couldn't load this Project's placement details/),
    ).toBeTruthy();
    expect(screen.queryByText(/has no portable identity/)).toBeNull();
    expect(screen.queryByText(/prepare-identity/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Delegate' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe(
      'Keep this old-server draft',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry Project identity' }),
    );
    expect(retryIdentity).toHaveBeenCalledOnce();
  });

  test('an authorization denial names access without inventing absence', () => {
    identityFailure = true;
    identityError = Object.assign(new Error('Forbidden'), { status: 403 });
    projectIdentity = undefined;
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        projectName="Station"
        initialPrompt="Denied peer draft"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-peer-b' },
    });
    expect(screen.getByText(/refused to share/)).toBeTruthy();
    // A denial is not absence: no prepare guidance, no readiness claim.
    expect(screen.queryByText(/prepare-identity/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Delegate' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe(
      'Denied peer draft',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry Project identity' }),
    );
    expect(retryIdentity).toHaveBeenCalledOnce();
  });

  test('a failed identity read names the outage without inventing absence', () => {
    identityFailure = true;
    identityError = new TypeError('fetch failed');
    projectIdentity = undefined;
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        projectName="Station"
        initialPrompt="Failed-read peer draft"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-peer-b' },
    });
    expect(
      screen.getByText(/Couldn't load this Project's placement details/),
    ).toBeTruthy();
    // A transport failure is not absence: no prepare guidance, not even the
    // conditional hint (nothing about a 404 was observed).
    expect(screen.queryByText(/prepare-identity/)).toBeNull();
    expect(screen.queryByText(/has no portable identity/)).toBeNull();
    expect(screen.queryByText(/never had an identity prepared/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Delegate' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe(
      'Failed-read peer draft',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry Project identity' }),
    );
    expect(retryIdentity).toHaveBeenCalledOnce();
  });

  test.each(['loading', 'failed', 'missing id'])(
    'blocks cached portable identity while the selected Project is %s',
    (state) => {
      projectLoading = state === 'loading';
      projectFailure = state === 'failed';
      if (state === 'missing id') projectId = undefined;
      peerCredentials = [
        {
          environmentId: 'env-peer-b',
          apiBase: 'https://box-b.example.test',
          scope: 'orchestration:read orchestration:operate',
          label: 'box-b',
          createdAt: 1,
          updatedAt: 1,
        },
      ];
      render(
        <DelegationLauncher
          isOpen
          apiBase="http://station.test"
          projectSlug="station"
          initialPrompt="Keep this draft"
          onClose={vi.fn()}
          onDelegated={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
      fireEvent.change(screen.getByLabelText('Station'), {
        target: { value: 'env-peer-b' },
      });
      expect(screen.getByRole('button', { name: 'Delegate' })).toHaveProperty(
        'disabled',
        true,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
      expect(mutateAsync).not.toHaveBeenCalled();
      expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe(
        'Keep this draft',
      );
    },
  );

  test('a same-slug recreated Project blocks dispatch on the stale incarnation and never sends the old portable id', () => {
    // Same Home, same slug, NEW local incarnation: the cached identity still
    // names the deleted Project. The selected Project record owns the
    // answer — mismatch is a named blocked state, no dispatch, no fallback.
    projectId = 'project:station-recreated';
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        projectName="Station"
        initialPrompt="Recreated draft"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-peer-b' },
    });
    expect(
      screen.getByText(/changed since its placement details loaded/),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delegate' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe(
      'Recreated draft',
    );
    expect((screen.getByLabelText('Station') as HTMLSelectElement).value).toBe(
      'env-peer-b',
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Retry Project identity' }),
    );
    expect(retryIdentity).toHaveBeenCalledOnce();
  });

  test('correct association on fresh data restores placement for the recreated Project', () => {
    projectId = 'project:station-recreated';
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const { rerender } = render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        projectName="Station"
        initialPrompt="Recreated draft"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-peer-b' },
    });
    expect(
      screen.getByText(/changed since its placement details loaded/),
    ).toBeTruthy();
    // The identity read resolves FRESH data whose association names the
    // recreated incarnation: the mismatch clears and placement works, with
    // the RECREATED Project's portable id — never the old one.
    projectIdentity = {
      ...singleRepoIdentity(),
      identity: {
        ...singleRepoIdentity().identity,
        id: 'portable:station-recreated',
      },
      association: {
        portableProjectId: 'portable:station-recreated',
        localProjectId: 'project:station-recreated',
        localProjectSlug: 'station',
      },
    };
    rerender(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        projectName="Station"
        initialPrompt="Recreated draft"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    expect(
      screen.queryByText(/changed since its placement details loaded/),
    ).toBeNull();
    const delegate = screen.getByRole('button', { name: 'Delegate' });
    expect(delegate).toHaveProperty('disabled', false);
    fireEvent.submit((delegate as HTMLButtonElement).form!);
    expect(mutateAsync).toHaveBeenCalledOnce();
    const envelope = mutateAsync.mock.calls[0]![0] as Record<string, any>;
    expect(envelope.input.target.workspace).toMatchObject({
      kind: 'project-portable',
      portableProjectId: 'portable:station-recreated',
    });
  });

  test('a loading identity blocks peer dispatch until it resolves', () => {
    identityLoading = true;
    projectIdentity = undefined;
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        initialPrompt="Wait for identity"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-peer-b' },
    });
    expect(
      screen.getByText(/Checking this Project’s portable identity/),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Delegate' })).toHaveProperty(
      'disabled',
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  test('a stale Home/authority before dispatch refuses without dispatching', () => {
    scopeStale = true;
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        initialPrompt="Do not send stale"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-peer-b' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(screen.getByText(/Station access changed/)).toBeTruthy();
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe(
      'Do not send stale',
    );
  });

  test('authority going stale across the await keeps the draft and skips the result', async () => {
    const onDelegated = vi.fn();
    mutateAsync.mockImplementation(async () => {
      scopeStale = true;
      return {
        taskId: 'task:1',
        sessionId: 'task:1',
        status: 'dispatched',
        environment: { id: 'env-media', name: 'Home Media', kind: 'ssh' },
        target: { kind: 'agent', id: 'codex' },
        resumable: true,
      };
    });
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        initialPrompt="Keep the late result out"
        onClose={vi.fn()}
        onDelegated={onDelegated}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-peer-b' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.getByText(/Station access changed/)).toBeTruthy(),
    );
    expect(onDelegated).not.toHaveBeenCalled();
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe(
      'Keep the late result out',
    );
    expect((screen.getByLabelText('Station') as HTMLSelectElement).value).toBe(
      'env-peer-b',
    );
  });

  test('a receiver refusal keeps the draft and machine choice with no redispatch', async () => {
    const props = {
      isOpen: true,
      apiBase: 'http://station.test',
      projectSlug: 'station',
      projectName: 'Station',
      initialPrompt: 'Keep this refused draft',
      onClose: vi.fn(),
      onDelegated: vi.fn(),
    };
    const { rerender } = render(<DelegationLauncher {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledOnce());
    mutationError = new Error(
      'This Station does not currently offer execution for the requested Project resource.',
    );
    rerender(<DelegationLauncher {...props} />);
    expect(screen.getByRole('alert').textContent).toContain(
      'Try again in a moment.',
    );
    expect((screen.getByLabelText('Task') as HTMLTextAreaElement).value).toBe(
      'Keep this refused draft',
    );
    // Explicit retry dispatches exactly once more — never automatically.
    fireEvent.click(screen.getByRole('button', { name: 'Delegate' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(2));
  });
  test('without randomUUID, connection setup returns to the same task draft and explicit Station without dispatching', async () => {
    vi.stubGlobal('crypto', {
      getRandomValues: crypto.getRandomValues.bind(crypto),
    });
    const { consumePendingConnectionsModal, CONNECTION_SETUP_RETURN_EVENT } =
      await import('../lib/connectionModalEvents');
    projectIdentity = singleRepoIdentity();
    const resource = 'https://git.example.test/docs.git';
    projectIdentity.identity.repos.push({
      kind: 'git',
      id: resource,
      canonicalRemote: resource,
      label: 'Docs',
    });
    peerCredentials = [
      {
        environmentId: 'env-peer-b',
        apiBase: 'https://box-b.example.test',
        scope: 'orchestration:read orchestration:operate',
        label: 'box-b',
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    render(
      <DelegationLauncher
        isOpen
        apiBase="http://station.test"
        projectSlug="station"
        projectName="Station"
        initialPrompt="Original task"
        onClose={vi.fn()}
        onDelegated={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText('Task'), {
      target: { value: 'Keep my edited draft' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Change routing' }));
    fireEvent.change(screen.getByLabelText('Station'), {
      target: { value: 'env-peer-b' },
    });
    fireEvent.change(screen.getByLabelText('Project resource'), {
      target: { value: resource },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Connect a Station for this task' }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    const request = consumePendingConnectionsModal();
    expect(request).toEqual(
      expect.objectContaining({
        mode: 'connect-station',
        peerOnly: true,
        projectName: 'Station',
      }),
    );
    expect(request?.setupRequestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    fireEvent(
      window,
      new CustomEvent(CONNECTION_SETUP_RETURN_EVENT, {
        detail: { setupRequestId: 'another-task' },
      }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent(
      window,
      new CustomEvent(CONNECTION_SETUP_RETURN_EVENT, {
        detail: { setupRequestId: request?.setupRequestId },
      }),
    );
    expect(screen.getByLabelText('Task')).toHaveProperty(
      'value',
      'Keep my edited draft',
    );
    expect(screen.getByLabelText('Station')).toHaveProperty(
      'value',
      'env-peer-b',
    );
    expect(screen.getByLabelText('Project resource')).toHaveProperty(
      'value',
      resource,
    );
    expect(mutateAsync).not.toHaveBeenCalled();
  });
});
