import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import { environmentId } from '@kontourai/station-contracts/execution-target';
import { resolveModelLaunchPlan } from '@kontourai/station-contracts/provider';
import type { ConnectionConfig } from '@kontourai/station-contracts/tool';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import type { ProviderAdapterShape } from '../../../providers/adapter-shape.js';
import { BedrockAdapter } from '../../../providers/adapters/bedrock-adapter.js';
import { MuseAdapter } from '../../../providers/adapters/muse-adapter.js';
import { OllamaAdapter } from '../../../providers/adapters/ollama-adapter.js';
import { OpenCodeAdapter } from '../../../providers/adapters/opencode-adapter.js';
import { CREDENTIAL_REFUSAL_TEXT } from '../../../providers/app-home/credential-expectation.js';
import {
  type EnvironmentAccess,
  type ExecutionTargetResolverDependencies,
  resolveExecutionTarget,
} from '../execution-target-resolver.js';

const access: EnvironmentAccess = {
  apiBase: 'http://127.0.0.1:43141',
  environmentId: 'environment-kontour',
  environmentName: 'Kontour',
  kind: 'current',
  requestOptions: { headers: { Authorization: 'Bearer secret' } },
};

const defaultModelLaunchAdapter = {
  provider: 'default',
  metadata: {
    modelLaunch: {
      defaultAtStart: 'engine-selected',
      omissionAtResume: 'engine-selected',
      omissionPerTurn: 'engine-selected',
      overrideAtStart: true,
      overrideAtResume: true,
      overridePerTurn: true,
    },
  },
} as ProviderAdapterShape;

function connection(id: string, provider = 'codex'): ConnectionConfig {
  return {
    id,
    name: id,
    kind: 'agent',
    type: provider,
    enabled: true,
    status: 'ready',
    capabilities: ['agent-runtime'],
    config: { provider },
    prerequisites: [],
  };
}

function dependencies(
  overrides: Partial<ExecutionTargetResolverDependencies> = {},
): ExecutionTargetResolverDependencies {
  return {
    resolveEnvironmentAccess: vi.fn(async () => access),
    getAgent: vi.fn(async () => ({ slug: 'station', available: true })),
    getConnection: vi.fn(async (_access, id) => connection(id)),
    getProject: vi.fn(async () => ({ workingDirectory: '/work/station' })),
    getProviderAdapter: vi.fn((provider) => {
      if (provider === 'muse') return new MuseAdapter();
      if (provider === 'acp') return undefined;
      return defaultModelLaunchAdapter;
    }),
    now: () => new Date('2026-08-01T12:00:00.000Z'),
    ...overrides,
  };
}

describe('resolveExecutionTarget', () => {
  test.each([false, true])(
    'explicit native binding preserves a native profile and rejects external transplantation (external=%s)',
    async (external) => {
      const resolve = resolveExecutionTarget(
        {
          environment: { kind: 'current' },
          agent: {
            kind: 'agent-execution-override',
            agent: agentId('writer'),
            executionAgent: agentId('station'),
            expectedDefinitionFingerprint: `sha256:${'a'.repeat(64)}`,
          },
        },
        dependencies({
          getAgent: async (_access, id) =>
            id === 'writer'
              ? {
                  slug: 'writer',
                  available: true,
                  definitionFingerprint: `sha256:${'a'.repeat(64)}`,
                  ...(external
                    ? {
                        execution: {
                          agentConnectionId: engineConnectionId('claude'),
                        },
                      }
                    : {}),
                }
              : { slug: 'station', available: true, executionDefault: true },
        }),
      );
      if (external)
        await expect(resolve).rejects.toThrow(
          'cannot deliver the selected Agent profile on the Station engine',
        );
      else
        expect((await resolve).receipt).toMatchObject({
          agentId: 'writer',
          executionAgentId: 'station',
          provider: 'station-agent',
          engine: { kind: 'station' },
        });
    },
  );

  test('execution defaults select their own model without changing the profile receipt identity', async () => {
    const result = await resolveExecutionTarget(
      {
        environment: { kind: 'current' },
        agent: {
          kind: 'agent-execution-override',
          agent: agentId('writer'),
          executionAgent: agentId('codex'),
        },
      },
      dependencies({
        getAgent: async (_access, id) =>
          id === 'writer'
            ? {
                slug: 'writer',
                available: true,
                execution: {
                  agentConnectionId: engineConnectionId('claude'),
                  modelId: 'claude-model',
                },
              }
            : {
                slug: 'codex',
                executionDefault: true,
                engineDefault: true,
                enable: { engineConnectionId: 'codex' },
                available: false,
                execution: {
                  agentConnectionId: engineConnectionId('codex'),
                  modelId: 'codex-model',
                },
              },
      }),
    );
    expect(result.receipt).toMatchObject({
      agentId: 'writer',
      executionAgentId: 'codex',
      provider: 'codex',
      engine: { kind: 'connection', connectionId: 'codex' },
    });
    expect(result.modelId).toBe('codex-model');
  });

  test('an unavailable execution connection refuses even when its registry default exists', async () => {
    await expect(
      resolveExecutionTarget(
        {
          environment: { kind: 'current' },
          agent: {
            kind: 'agent-execution-override',
            agent: agentId('writer'),
            executionAgent: agentId('codex'),
          },
        },
        dependencies({
          getAgent: async (_access, id) => ({
            slug: id,
            available: true,
            executionDefault: id === 'codex',
            execution: { agentConnectionId: engineConnectionId('codex') },
          }),
          getConnection: async () => ({
            ...connection('codex'),
            enabled: false,
          }),
        }),
      ),
    ).rejects.toMatchObject({ code: 'engine_not_ready' });
  });

  test.each([
    ['worktree', 'worktree'],
    ['shared', 'shared'],
  ] as const)(
    'uses the project default workspace isolation (%s) for a new project thread',
    async (defaultWorkspaceIsolation, expectedMode) => {
      const result = await resolveExecutionTarget(
        {
          environment: { kind: 'current' },
          agent: agentId('station'),
          workspace: { kind: 'project', projectSlug: 'station' },
        },
        dependencies({
          getProject: async () => ({
            workingDirectory: '/work/station',
            defaultWorkspaceIsolation,
          }),
        }),
      );

      expect(result.workspace).toMatchObject({
        kind: 'project',
        cwd: resolve('/work/station'),
        workspaceIsolation: { mode: expectedMode },
      });
    },
  );

  test('defaults an unset project workspace isolation to the current checkout', async () => {
    const result = await resolveExecutionTarget(
      {
        environment: { kind: 'current' },
        agent: agentId('station'),
        workspace: { kind: 'project', projectSlug: 'station' },
      },
      dependencies({
        getProject: async () => ({ workingDirectory: '/work/station' }),
      }),
    );

    expect(result.workspace).toMatchObject({
      workspaceIsolation: { mode: 'shared' },
    });
  });

  // #2144 slice 2: the fall-through is project -> Station -> shared.
  test('falls through to the Station default when the project names no workspace mode', async () => {
    const result = await resolveExecutionTarget(
      {
        environment: { kind: 'current' },
        agent: agentId('station'),
        workspace: { kind: 'project', projectSlug: 'station' },
      },
      dependencies({
        getProject: async () => ({ workingDirectory: '/work/station' }),
        getStationDefaultWorkspaceIsolation: async () => 'worktree',
      }),
    );

    expect(result.workspace).toMatchObject({
      workspaceIsolation: { mode: 'worktree' },
    });
  });

  test('a project workspace mode wins over the Station default', async () => {
    const result = await resolveExecutionTarget(
      {
        environment: { kind: 'current' },
        agent: agentId('station'),
        workspace: { kind: 'project', projectSlug: 'station' },
      },
      dependencies({
        getProject: async () => ({
          workingDirectory: '/work/station',
          defaultWorkspaceIsolation: 'shared',
        }),
        getStationDefaultWorkspaceIsolation: async () => 'worktree',
      }),
    );

    expect(result.workspace).toMatchObject({
      workspaceIsolation: { mode: 'shared' },
    });
  });

  test('an unset Station default leaves an unset project on the shared checkout', async () => {
    const result = await resolveExecutionTarget(
      {
        environment: { kind: 'current' },
        agent: agentId('station'),
        workspace: { kind: 'project', projectSlug: 'station' },
      },
      dependencies({
        getProject: async () => ({ workingDirectory: '/work/station' }),
        getStationDefaultWorkspaceIsolation: async () => undefined,
      }),
    );

    expect(result.workspace).toMatchObject({
      workspaceIsolation: { mode: 'shared' },
    });
  });

  // The Station default must not outrank a thread's explicit request, for the
  // same reason the project default does not: the caller named a mode.
  test('an explicit thread workspace mode wins over the Station default', async () => {
    const result = await resolveExecutionTarget(
      {
        environment: { kind: 'current' },
        agent: agentId('station'),
        workspace: {
          kind: 'project',
          projectSlug: 'station',
          workspaceIsolation: { mode: 'shared' },
        },
      },
      dependencies({
        getProject: async () => ({ workingDirectory: '/work/station' }),
        getStationDefaultWorkspaceIsolation: async () => 'worktree',
      }),
    );

    expect(result.workspace).toMatchObject({
      workspaceIsolation: { mode: 'shared' },
    });
  });

  test('keeps an explicit thread workspace isolation over the project default', async () => {
    const result = await resolveExecutionTarget(
      {
        environment: { kind: 'current' },
        agent: agentId('station'),
        workspace: {
          kind: 'project',
          projectSlug: 'station',
          workspaceIsolation: { mode: 'shared' },
        },
      },
      dependencies({
        getProject: async () => ({
          workingDirectory: '/work/station',
          defaultWorkspaceIsolation: 'worktree',
        }),
      }),
    );

    expect(result.workspace).toMatchObject({
      workspaceIsolation: { mode: 'shared' },
    });
  });

  test('resolves a Station Agent without exposing private Environment access in its receipt', async () => {
    const result = await resolveExecutionTarget(
      {
        environment: { kind: 'current' },
        agent: agentId('station'),
      },
      dependencies(),
    );

    expect(result).toMatchObject({
      agentId: 'station',
      engine: { kind: 'station' },
      provider: 'station-agent',
      modelLaunchPlan: {
        kind: 'engine-selected',
        evidence: 'adapter-declared',
      },
      receipt: {
        schemaVersion: 'station.execution-resolution/v1',
        resolvedAt: '2026-08-01T12:00:00.000Z',
        environmentId: 'environment-kontour',
        agentId: 'station',
        engine: { kind: 'station' },
        provider: 'station-agent',
      },
    });
    expect(result.receipt).not.toHaveProperty('apiBase');
    expect(result.receipt).not.toHaveProperty('requestOptions');
    expect(JSON.stringify(result.receipt)).not.toContain('secret');
  });

  test('resolves an external Agent through its target-local engine binding', async () => {
    const getConnection = vi.fn(async () => connection('codex', 'codex'));
    const result = await resolveExecutionTarget(
      {
        environment: {
          kind: 'saved',
          id: environmentId('environment-media'),
        },
        agent: agentId('reviewer'),
        model: { override: 'gpt-5.6', options: { effort: 'high' } },
        workspace: { kind: 'project', projectSlug: 'station' },
      },
      dependencies({
        resolveEnvironmentAccess: async () => ({
          ...access,
          environmentId: 'environment-media',
          kind: 'ssh',
          verifiedProjectPath: '/work/station',
        }),
        getAgent: async () => ({
          slug: 'reviewer',
          available: true,
          execution: { agentConnectionId: engineConnectionId('codex') },
        }),
        getConnection,
      }),
    );

    expect(getConnection).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: 'environment-media' }),
      'codex',
    );
    expect(result).toMatchObject({
      agentId: 'reviewer',
      engine: { kind: 'connection', connectionId: 'codex' },
      provider: 'codex',
      workspace: {
        kind: 'project',
        projectSlug: 'station',
        cwd: '/work/station',
      },
      receipt: {
        environmentId: 'environment-media',
        agentId: 'reviewer',
        engine: { kind: 'connection', connectionId: 'codex' },
        provider: 'codex',
      },
    });
  });

  describe('expectedEngine precondition', () => {
    const boundTo = (connectionId?: string) =>
      vi.fn(async () => ({
        slug: 'station',
        available: true,
        ...(connectionId
          ? {
              execution: {
                agentConnectionId: engineConnectionId(connectionId),
              },
            }
          : {}),
      }));

    test.each([
      ['an unbound Agent, expecting Station', undefined, { kind: 'station' }],
      [
        'a bound Agent, expecting that connection',
        'opencode',
        { kind: 'connection', connectionId: engineConnectionId('opencode') },
      ],
    ] as const)('holds for %s', async (_label, bound, expectedEngine) => {
      const result = await resolveExecutionTarget(
        {
          environment: { kind: 'current' },
          agent: agentId('station'),
          expectedEngine,
        },
        dependencies({ getAgent: boundTo(bound) }),
      );
      expect(result.engine).toEqual(
        bound
          ? { kind: 'connection', connectionId: bound }
          : { kind: 'station' },
      );
    });

    // The incident shape: the composer saw Station's own engine, the target
    // resolves the Agent to an external engine. Refused, with nothing read.
    test('refuses when the Agent now runs on an external engine, before reading its connection', async () => {
      const getConnection = vi.fn();
      const failure = await resolveExecutionTarget(
        {
          environment: { kind: 'current' },
          agent: agentId('station'),
          expectedEngine: { kind: 'station' },
        },
        dependencies({ getAgent: boundTo('opencode'), getConnection }),
      ).catch((error: unknown) => error);

      expect(failure).toMatchObject({
        name: 'ExecutionEngineChangedError',
        code: 'execution_engine_changed',
        expected: { kind: 'station' },
        actual: { kind: 'connection', connectionId: 'opencode' },
      });
      expect((failure as Error).message).toContain("'opencode'");
      expect(getConnection).not.toHaveBeenCalled();
    });

    test.each([
      [
        'the Agent was external and is now Station',
        undefined,
        { kind: 'connection', connectionId: engineConnectionId('opencode') },
      ],
      [
        'the Agent moved to another connection',
        'codex',
        { kind: 'connection', connectionId: engineConnectionId('opencode') },
      ],
    ] as const)('refuses when %s', async (_label, bound, expectedEngine) => {
      await expect(
        resolveExecutionTarget(
          {
            environment: { kind: 'current' },
            agent: agentId('station'),
            expectedEngine,
          },
          dependencies({ getAgent: boundTo(bound) }),
        ),
      ).rejects.toMatchObject({ code: 'execution_engine_changed' });
    });

    // A precondition can refuse but never choose: without a matching binding
    // the expectation changes nothing about where the work runs.
    test('absent expectation leaves resolution exactly as it was', async () => {
      const result = await resolveExecutionTarget(
        { environment: { kind: 'current' }, agent: agentId('station') },
        dependencies({ getAgent: boundTo('opencode') }),
      );
      expect(result.engine).toEqual({
        kind: 'connection',
        connectionId: 'opencode',
      });
    });
  });

  describe('expectedCredential precondition', () => {
    const NAMESPACE = 'ns-default-0001';
    const boundAgent = (credentialProfileRef?: string) =>
      vi.fn(async () => ({
        slug: 'codex',
        available: true,
        execution: {
          agentConnectionId: engineConnectionId('codex'),
          ...(credentialProfileRef ? { credentialProfileRef } : {}),
        },
      }));
    const resolveWith = (
      selection:
        | {
            activeProfileRef: string | null;
            namespace?: string;
            launch?: 'proxy' | 'override';
          }
        | undefined
        | 'throws',
      options: {
        agent?: ReturnType<typeof boundAgent>;
        expected?: { profileRef: string | null; namespace?: string };
        wired?: boolean;
      } = {},
    ) =>
      resolveExecutionTarget(
        {
          environment: { kind: 'current' },
          agent: agentId('codex'),
          expectedCredential: options.expected ?? {
            profileRef: null,
            namespace: NAMESPACE,
          },
        },
        dependencies({
          getAgent: options.agent ?? boundAgent(),
          ...(options.wired === false
            ? {}
            : {
                readCredentialSelection: vi.fn(async () => {
                  if (selection === 'throws') throw new Error('unreadable');
                  return selection;
                }),
              }),
        }),
      );

    test('holds, as the positive control, when the default account is selected in the namespace that was shown', async () => {
      const result = await resolveWith({
        activeProfileRef: null,
        namespace: NAMESPACE,
      });
      expect(result.engine).toEqual({
        kind: 'connection',
        connectionId: 'codex',
      });
    });

    test.each([
      [
        'a saved account became the one sessions run on after the sign-in',
        { activeProfileRef: 'work', namespace: undefined },
        undefined,
        CREDENTIAL_REFUSAL_TEXT['other-account'],
      ],
      [
        'the Agent selects a saved account of its own',
        { activeProfileRef: null, namespace: NAMESPACE },
        boundAgent('work'),
        CREDENTIAL_REFUSAL_TEXT['agent-account'],
      ],
      [
        'the connection was switched to another credential namespace',
        { activeProfileRef: null, namespace: 'ns-somewhere-else' },
        undefined,
        CREDENTIAL_REFUSAL_TEXT.namespace,
      ],
      [
        'the selection cannot be read',
        undefined,
        undefined,
        CREDENTIAL_REFUSAL_TEXT.unreadable,
      ],
      [
        'the read throws',
        'throws',
        undefined,
        CREDENTIAL_REFUSAL_TEXT.unreadable,
      ],
    ] as const)(
      'refuses before anything starts when %s',
      async (_what, selection, agent, sentence) => {
        const failure = await resolveWith(selection as never, {
          ...(agent ? { agent } : {}),
        }).catch((error: unknown) => error);
        expect(failure).toMatchObject({
          name: 'ExecutionCredentialChangedError',
          code: 'execution_credential_changed',
        });
        // The whole message is the reason's one sentence: no Agent slug, no
        // trailing action, and "Nothing was sent." once.
        expect((failure as Error).message).toBe(sentence);
        expect(
          (failure as Error).message.match(/Nothing was sent/g),
        ).toHaveLength(1);
        expect((failure as Error).message).not.toMatch(/Agent '/);
      },
    );

    test.each(['proxy', 'override'] as const)(
      'refuses before anything starts when the launch now authenticates with a %s instead of the account that was signed in, even for an expectation that named no namespace',
      async (launch) => {
        const failure = await resolveWith(
          { activeProfileRef: null, launch },
          { expected: { profileRef: null } },
        ).catch((error: unknown) => error);
        expect(failure).toMatchObject({
          name: 'ExecutionCredentialChangedError',
          code: 'execution_credential_changed',
        });
        expect((failure as Error).message).toBe(
          CREDENTIAL_REFUSAL_TEXT[launch],
        );
      },
    );

    test('a composition that cannot read the selection refuses an expectation it cannot honour', async () => {
      await expect(
        resolveWith(undefined, { wired: false }),
      ).rejects.toMatchObject({ code: 'execution_credential_changed' });
    });

    test('an expectation naming a saved account holds while that account is the one a start selects', async () => {
      const expected = { profileRef: 'work' };
      // No pin: the connection's active account is the one selected.
      await expect(
        resolveWith({ activeProfileRef: 'work' }, { expected }),
      ).resolves.toBeDefined();
      await expect(
        resolveWith({ activeProfileRef: 'other' }, { expected }),
      ).rejects.toMatchObject({ code: 'execution_credential_changed' });
      // The Agent's own saved account wins over the active one at start, so a
      // matching expectation is not refused for the active one disagreeing.
      await expect(
        resolveWith(
          { activeProfileRef: 'other' },
          { expected, agent: boundAgent('work') },
        ),
      ).resolves.toBeDefined();
      // ...and one naming a different account than the pin is.
      await expect(
        resolveWith(
          { activeProfileRef: 'work' },
          { expected, agent: boundAgent('other') },
        ),
      ).rejects.toMatchObject({ code: 'execution_credential_changed' });
    });

    test('the resolved target carries the expectation to the provider start, and an ordinary one carries none', async () => {
      const expected = { profileRef: null, namespace: NAMESPACE };
      const result = await resolveWith(
        { activeProfileRef: null, namespace: NAMESPACE },
        { expected },
      );
      expect(result.expectedCredential).toEqual(expected);
      expect(JSON.stringify(result.receipt)).not.toContain(NAMESPACE);
      const plain = await resolveExecutionTarget(
        { environment: { kind: 'current' }, agent: agentId('codex') },
        dependencies({ getAgent: boundAgent() }),
      );
      expect(plain).not.toHaveProperty('expectedCredential');
    });

    test('an absent expectation changes nothing and reads nothing', async () => {
      const read = vi.fn();
      const result = await resolveExecutionTarget(
        { environment: { kind: 'current' }, agent: agentId('codex') },
        dependencies({
          getAgent: boundAgent('work'),
          readCredentialSelection: read,
        }),
      );
      expect(result.engine).toMatchObject({ kind: 'connection' });
      expect(read).not.toHaveBeenCalled();
    });
  });

  test('rejects unavailable Agents before reading an engine connection', async () => {
    const getConnection = vi.fn();
    await expect(
      resolveExecutionTarget(
        {
          environment: { kind: 'current' },
          agent: agentId('codex'),
        },
        dependencies({
          getAgent: async () => ({
            slug: 'codex',
            available: false,
            unavailableReason: 'Codex is not authenticated.',
          }),
          getConnection,
        }),
      ),
    ).rejects.toThrow('Codex is not authenticated.');
    expect(getConnection).not.toHaveBeenCalled();
  });

  test('an engine that refused its sign-in may be tried again', async () => {
    const refused = (config: Record<string, unknown>) =>
      resolveExecutionTarget(
        {
          environment: { kind: 'current' },
          agent: agentId('codex'),
        },
        dependencies({
          getAgent: async () => ({
            slug: 'codex',
            available: true,
            execution: {
              agentConnectionId: engineConnectionId('codex'),
              modelId: 'codex-model',
            },
          }),
          getConnection: async () => ({
            ...connection('codex'),
            status: 'missing_prerequisites',
            config: { ...connection('codex').config, ...config },
          }),
        }),
      );
    expect((await refused({ signInRefused: true })).modelId).toBe(
      'codex-model',
    );
    await expect(refused({})).rejects.toMatchObject({
      code: 'engine_not_ready',
    });
  });

  test('starts nothing on the Assistant while no engine is found for it', async () => {
    const start = (agent: Record<string, unknown>) =>
      resolveExecutionTarget(
        {
          environment: { kind: 'current' },
          agent: agentId(String(agent.slug)),
        },
        dependencies({ getAgent: async () => agent as never }),
      );
    await expect(
      start({ slug: 'station', readiness: 'checking' }),
    ).rejects.toMatchObject({
      code: 'engine_no_answer',
      message:
        'Station is still looking for an engine for its Assistant, so try again in a moment. Nothing was sent.',
    });
    // An Agent of one's own on Station's engine has nothing to wait for.
    expect(
      (await start({ slug: 'reviewer', readiness: 'checking' })).engine,
    ).toEqual({ kind: 'station' });
    expect((await start({ slug: 'station', available: true })).engine).toEqual({
      kind: 'station',
    });
  });

  // #355: each refusal names its failed predicate and a remedy instead of
  // one reasonless "not ready" for every cause.
  test.each<{
    name: string;
    patch: Partial<ConnectionConfig>;
    message: string;
  }>([
    {
      name: 'a degraded status',
      patch: { status: 'degraded' },
      message:
        'codex is not ready. Check it in Customize → Engines or run `station connections test codex`. Nothing was sent.',
    },
    {
      name: 'an error status, without echoing its readiness evidence',
      patch: {
        status: 'error',
        readinessEvidence: {
          evidenceVersion: 1,
          level: 'catalog-ready',
          observedAt: '2026-08-01T11:59:00.000Z',
          freshness: 'fresh',
          summary: 'Smoke failed',
          smoke: {
            status: 'failed',
            freshness: 'fresh',
            reasonCode: 'turn-failed',
            reason: 'remote said: secret-token-abc',
            turnLimit: 1,
          },
        },
      },
      message:
        'codex is not ready. Check it in Customize → Engines or run `station connections test codex`. Nothing was sent.',
    },
    {
      name: 'a missing prerequisite',
      patch: {
        status: 'missing_prerequisites',
        prerequisites: [
          {
            id: 'codex-cli',
            name: 'Codex CLI',
            description: 'The Codex command-line engine',
            status: 'missing',
            category: 'required',
            installGuide: {
              steps: ['Install Codex'],
              commands: ['npm install -g @openai/codex'],
            },
          },
        ],
      },
      message:
        'codex is not ready. Codex CLI (codex-cli) is missing: Install Codex; run `npm install -g @openai/codex`. Nothing was sent.',
    },
    {
      name: 'an engine that has not answered',
      patch: { status: 'degraded', readiness: 'no-answer' },
      message:
        'codex has not answered yet. Station goes on asking, so try again in a moment. Nothing was sent.',
    },
    {
      name: 'an engine that is turned off',
      patch: { enabled: false, status: 'disabled' },
      message:
        'codex is turned off. Turn it on in Customize → Engines. Nothing was sent.',
    },
    {
      name: 'a missing agent-runtime capability on a ready connection',
      patch: { capabilities: ['acp'] },
      message:
        "Engine connection 'codex' does not advertise the agent-runtime capability, so it cannot run Agent sessions. Bind the Agent to an engine connection that provides an agent runtime",
    },
  ])(
    'rejects a target-local engine connection with $name',
    async ({ patch, message }) => {
      const refusal = resolveExecutionTarget(
        {
          environment: { kind: 'current' },
          agent: agentId('codex'),
        },
        dependencies({
          getAgent: async () => ({
            slug: 'codex',
            execution: { agentConnectionId: engineConnectionId('codex') },
          }),
          getConnection: async () => ({ ...connection('codex'), ...patch }),
        }),
      );
      await expect(refusal).rejects.toThrow(message);
      await expect(refusal).rejects.not.toThrow(/secret-token-abc/);
    },
  );

  test('rejects a project that disagrees with a verified SSH binding', async () => {
    await expect(
      resolveExecutionTarget(
        {
          environment: {
            kind: 'saved',
            id: environmentId('environment-media'),
          },
          agent: agentId('station'),
          workspace: { kind: 'project', projectSlug: 'other' },
        },
        dependencies({
          resolveEnvironmentAccess: async () => ({
            ...access,
            kind: 'ssh',
            verifiedProjectPath: '/verified/station',
          }),
          getProject: async () => ({ workingDirectory: '/wrong/project' }),
        }),
      ),
    ).rejects.toThrow('does not match the verified Environment workspace');
  });

  describe('remote verified workspace confinement', () => {
    const target = {
      environment: {
        kind: 'saved' as const,
        id: environmentId('environment-media'),
      },
      agent: agentId('station'),
      workspace: { kind: 'project' as const, projectSlug: 'workspace' },
    };

    test.each([
      ['~/work', '/srv/anything/work'],
      ['~/src', '/opt/vendor/src'],
      ['~/data', '/mnt/backup/data'],
      ['/home/user/work2', '/home/user/work'],
      ['/home/user/work', '/home/user/work2'],
      ['~/../work', '/home/user/work'],
      ['~/./work', '/home/user/work'],
      ['~//work', '/home/user/work'],
      ['~/Work', '/home/user/work'],
    ])(
      'rejects %s against %s',
      async (workingDirectory, verifiedProjectPath) => {
        await expect(
          resolveExecutionTarget(
            target,
            dependencies({
              resolveEnvironmentAccess: async () => ({
                ...access,
                kind: 'ssh',
                remoteHome: '/home/user',
                verifiedProjectPath,
              }),
              getProject: async () => ({ workingDirectory }),
            }),
          ),
        ).rejects.toThrow('does not match the verified Environment workspace');
      },
    );

    test('fails closed for a tilde path when a legacy profile lacks remote home', async () => {
      await expect(
        resolveExecutionTarget(
          target,
          dependencies({
            resolveEnvironmentAccess: async () => ({
              ...access,
              kind: 'ssh',
              verifiedProjectPath: '/home/anyone/dev/station',
            }),
            getProject: async () => ({ workingDirectory: '~/dev/station' }),
          }),
        ),
      ).rejects.toThrow('remote home unverified — re-verify the environment');
    });

    test.each([
      ['~/work', '/home/user/work'],
      ['/home/user/work', '/home/user/work/'],
      ['/home/user//work', '/home/user/work'],
    ])(
      'accepts exact remote identity %s and %s',
      async (workingDirectory, verifiedProjectPath) => {
        await expect(
          resolveExecutionTarget(
            target,
            dependencies({
              resolveEnvironmentAccess: async () => ({
                ...access,
                kind: 'ssh',
                remoteHome: '/home/user',
                verifiedProjectPath,
              }),
              getProject: async () => ({ workingDirectory }),
            }),
          ),
        ).resolves.toMatchObject({ workspace: { cwd: verifiedProjectPath } });
      },
    );

    test('rejects a relative verified path', async () => {
      await expect(
        resolveExecutionTarget(
          target,
          dependencies({
            resolveEnvironmentAccess: async () => ({
              ...access,
              kind: 'ssh',
              remoteHome: '/home/user',
              verifiedProjectPath: 'srv/work',
            }),
            getProject: async () => ({ workingDirectory: '/srv/work' }),
          }),
        ),
      ).rejects.toThrow('verified project path is invalid');
    });

    test('rejects a directory workspace outside the verified binding', async () => {
      await expect(
        resolveExecutionTarget(
          {
            ...target,
            workspace: { kind: 'directory', cwd: '/srv/secret' },
          },
          dependencies({
            resolveEnvironmentAccess: async () => ({
              ...access,
              kind: 'ssh',
              verifiedProjectPath: '/srv/station',
            }),
          }),
        ),
      ).rejects.toThrow('does not match the verified Environment workspace');
    });

    test('rejects a caller cwd override outside the verified binding', async () => {
      await expect(
        resolveExecutionTarget(
          {
            ...target,
            workspace: {
              kind: 'project',
              projectSlug: 'workspace',
              cwd: '/srv/secret',
            },
          },
          dependencies({
            resolveEnvironmentAccess: async () => ({
              ...access,
              kind: 'ssh',
              verifiedProjectPath: '/srv/station',
            }),
            getProject: async () => ({ workingDirectory: '/srv/station' }),
          }),
        ),
      ).rejects.toThrow('does not match the verified Environment workspace');
    });
  });

  test('admits a muse model override through its registered declaration', async () => {
    const result = await resolveExecutionTarget(
      {
        environment: { kind: 'current' },
        agent: agentId('muse'),
        model: { override: 'muse-spark-1.2-contributor' },
      },
      dependencies({
        getAgent: async () => ({
          slug: 'muse',
          execution: { agentConnectionId: engineConnectionId('muse') },
        }),
        getConnection: async () => connection('muse', 'muse'),
      }),
    );
    expect(result.provider).toBe('muse');
    expect(result.modelLaunchPlan).toEqual({
      kind: 'engine-selected',
      evidence: 'adapter-declared',
    });
  });

  // #2266, caller level: the resolution a Muse target gets (with an empty
  // catalog, as live) carries the selector and effort through to the exact
  // frames the serve adapter writes, and a selector muse does not know is
  // still refused by muse, never silently dropped.
  test('a muse override resolved with an empty catalog reaches session/start and turn/start; an unknown one is refused by muse', async () => {
    const { FakeMuseServeHost, loadMuseServeCapture, replayMuseServeCapture } =
      await import('../../../providers/__tests__/muse-serve-replay.js');
    const hosts: InstanceType<typeof FakeMuseServeHost>[] = [];
    const muse = new MuseAdapter({
      serve: {
        spawnHost: () => {
          const host = new FakeMuseServeHost(['serve']);
          hosts.push(host);
          return { process: host };
        },
        terminateHost: async (spawned) => {
          (spawned.process as InstanceType<typeof FakeMuseServeHost>).exit(0);
        },
        handshakeTimeoutMs: 2_000,
        requestTimeoutMs: 2_000,
      },
      processFactory: () => {
        throw new Error('this chain runs on serve');
      },
      logger: { warn: () => {}, info: () => {} },
    });
    try {
      const resolved = await resolveExecutionTarget(
        {
          environment: { kind: 'current' },
          agent: agentId('muse'),
          model: {
            override: 'muse-spark-1.3-contributor',
            options: { effort: 'high' },
          },
        },
        dependencies({
          getAgent: async () => ({
            slug: 'muse',
            execution: { agentConnectionId: engineConnectionId('muse') },
          }),
          getConnection: async () => connection('muse', 'muse'),
          getProviderAdapter: () => muse,
        }),
      );
      expect(resolved.modelLaunchPlan).toEqual({
        kind: 'engine-selected',
        evidence: 'adapter-declared',
      });
      expect(resolved.modelId).toBe('muse-spark-1.3-contributor');

      const frames = loadMuseServeCapture('steer');
      const starting = muse.startSession({
        provider: 'muse',
        threadId: 'thread-chain',
        cwd: '/workspace/probe/repo',
        modelId: resolved.modelId,
        modelOptions: resolved.modelOptions,
      });
      for (let i = 0; i < 200 && !hosts[0]; i += 1)
        await new Promise((r) => setImmediate(r));
      let sent: Promise<unknown> | undefined;
      await replayMuseServeCapture(hosts[0]!, frames, {
        stopAt: frames.findIndex((frame) => frame.msg.method === 'turn/steer'),
        onDrivenRequest: (method) => {
          if (method !== 'turn/start') return undefined;
          sent = (async () => {
            await starting;
            return muse.sendTurn({ threadId: 'thread-chain', input: 'go' });
          })();
          return sent;
        },
      });
      await sent;
      const wire = hosts[0]!.sent;
      expect(
        wire.find((frame) => frame.method === 'session/start')?.params,
      ).toMatchObject({ modelId: 'muse-spark-1.3-contributor' });
      expect(
        wire.find((frame) => frame.method === 'turn/start')?.params,
      ).toMatchObject({ reasoningEffort: 'high' });
      // The capture's turn ends; a later turn names a model muse lacks.
      const turnStart = frames.find(
        (frame) => frame.dir === 's2c' && frame.msg.method === 'turn/started',
      )!.msg.params as Record<string, unknown>;
      hosts[0]!.writeFrame({
        jsonrpc: '2.0',
        method: 'turn/completed',
        params: {
          sessionId: turnStart.sessionId,
          turnId: turnStart.turnId,
          terminal: 'completed',
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      const refused = muse.sendTurn({
        threadId: 'thread-chain',
        input: 'again',
        modelId: 'muse-nonexistent',
      });
      const setModel = await hosts[0]!.nextRequest(
        'session/setModel',
        new Set(),
      );
      expect(setModel.params).toMatchObject({
        model: { modelId: 'muse-nonexistent' },
      });
      hosts[0]!.writeFrame({
        jsonrpc: '2.0',
        id: setModel.id,
        error: {
          code: -32030,
          message: 'model `muse-nonexistent` is not in the catalog',
        },
      });
      await expect(refused).rejects.toThrow(/not in the catalog/);
      expect(
        hosts[0]!.sent.filter((frame) => frame.method === 'turn/start'),
      ).toHaveLength(1);
    } finally {
      await muse.stopAll();
    }
  });

  test.each([
    ['bedrock', new BedrockAdapter()],
    ['ollama', new OllamaAdapter('http://127.0.0.1:11434')],
  ] as const)(
    'refuses a %s model override without a provider',
    async (provider, adapter) => {
      await expect(
        resolveExecutionTarget(
          {
            environment: { kind: 'current' },
            agent: agentId(provider),
            model: { override: 'declared-model' },
          },
          dependencies({
            getAgent: async () => ({
              slug: provider,
              execution: { agentConnectionId: engineConnectionId(provider) },
            }),
            getConnection: async () => connection(provider, provider),
            getProviderAdapter: (registeredProvider) =>
              registeredProvider === provider ? adapter : undefined,
          }),
        ),
      ).rejects.toThrow('model-required');
    },
  );

  test('does not mislabel a resume-only declaration as start-only unsupported', async () => {
    const resumeOnly = {
      provider: 'resume-only',
      metadata: {
        modelLaunch: {
          defaultAtStart: 'engine-selected',
          omissionAtResume: 'engine-selected',
          omissionPerTurn: 'engine-selected',
          overrideAtStart: false,
          overrideAtResume: true,
          overridePerTurn: false,
        },
      },
    } as ProviderAdapterShape;
    const result = await resolveExecutionTarget(
      {
        environment: { kind: 'current' },
        agent: agentId('resume-only'),
        model: { override: 'declared-model' },
      },
      dependencies({
        getAgent: async () => ({
          slug: 'resume-only',
          execution: { agentConnectionId: engineConnectionId('resume-only') },
        }),
        getConnection: async () => connection('resume-only', 'resume-only'),
        getProviderAdapter: (provider) =>
          provider === 'resume-only' ? resumeOnly : undefined,
      }),
    );

    expect(result.modelLaunchPlan).toEqual({
      kind: 'engine-selected',
      evidence: 'adapter-declared',
    });
  });

  test('refuses an override when the registered adapter declares no model launch capability', async () => {
    const declarationless = {
      provider: 'declarationless',
      metadata: {},
    } as ProviderAdapterShape;
    await expect(
      resolveExecutionTarget(
        {
          environment: { kind: 'current' },
          agent: agentId('declarationless'),
          model: { override: 'other' },
        },
        dependencies({
          getAgent: async () => ({
            slug: 'declarationless',
            execution: {
              agentConnectionId: engineConnectionId('declarationless'),
            },
          }),
          getConnection: async () =>
            connection('declarationless', 'declarationless'),
          getProviderAdapter: (provider) =>
            provider === 'declarationless' ? declarationless : undefined,
        }),
      ),
    ).rejects.toThrow('override-unsupported');
  });

  // Absent from `PROVIDER_MODEL_OPTION_SUPPORT`, muse's `modelOptions` were
  // accepted here and then read by nothing. `effort` is read now (the
  // turn's reasoning tier); `serviceTier` still is not.
  test('rejects modelOptions muse cannot apply', async () => {
    await expect(
      resolveExecutionTarget(
        {
          environment: { kind: 'current' },
          agent: agentId('muse'),
          model: {
            override: 'muse-spark-1.2-contributor',
            options: {
              serviceTier: 'fast',
            },
          },
        },
        dependencies({
          getAgent: async () => ({
            slug: 'muse',
            execution: { agentConnectionId: engineConnectionId('muse') },
          }),
          getConnection: async () => connection('muse', 'muse'),
        }),
      ),
    ).rejects.toThrow('serviceTier');
  });

  test('rejects direct ACP model overrides from the shared resolver', async () => {
    await expect(
      resolveExecutionTarget(
        {
          environment: { kind: 'current' },
          agent: agentId('kiro'),
          model: { override: 'other' },
        },
        dependencies({
          getAgent: async () => ({
            slug: 'kiro',
            execution: { agentConnectionId: engineConnectionId('kiro') },
          }),
          getConnection: async () => connection('kiro', 'acp'),
        }),
      ),
    ).rejects.toThrow('override-unsupported');
  });

  // #3290: an ACP Agent takes a per-invocation approval mode only where
  // Station answers the connection's approvals. The expected outcomes are
  // literals, not derived from the resolver.
  const acpApprovalTable: ReadonlyArray<
    readonly [
      control: 'station' | 'requests' | 'engine' | undefined,
      mode: string,
      accepted: boolean,
    ]
  > = [
    ['station', 'ask', true],
    ['station', 'auto', true],
    ['station', 'never', true],
    ['station', 'connection-default', true],
    ['requests', 'ask', true],
    ['requests', 'auto', true],
    ['requests', 'never', true],
    ['requests', 'connection-default', true],
    ['engine', 'ask', false],
    ['engine', 'auto', false],
    ['engine', 'never', false],
    ['engine', 'connection-default', false],
    [undefined, 'ask', false],
    [undefined, 'auto', false],
    [undefined, 'never', false],
    [undefined, 'connection-default', false],
  ];
  test.each(acpApprovalTable)(
    'an ACP connection with acpApprovalControl %s and approvalMode %s is accepted: %s',
    async (control, mode, accepted) => {
      const resolve = resolveExecutionTarget(
        {
          environment: { kind: 'current' },
          agent: agentId('kiro'),
          model: { options: { approvalMode: mode } },
        },
        dependencies({
          getAgent: async () => ({
            slug: 'kiro',
            execution: { agentConnectionId: engineConnectionId('kiro') },
          }),
          getConnection: async () => connection('kiro', 'acp'),
          acpApprovalControl: (connectionId) =>
            connectionId === 'kiro' ? control : undefined,
        }),
      );
      if (accepted) await expect(resolve).resolves.toBeDefined();
      else await expect(resolve).rejects.toThrow('approvalMode');
    },
  );
});

// archive#3406: an Agent that declares `execution.modelId` had that model
// dropped -- only a per-turn override ever reached the adapter, so the turn ran
// on the engine's default and nothing said so. Worse for ACP: the adapter's
// apply-and-verify block is reached ONLY when a model is requested, so the
// engine's own verification was skipped too.
describe('the model a turn launches with', () => {
  const agentWithModel = {
    slug: agentId('glm-delegate'),
    available: true,
    execution: {
      agentConnectionId: engineConnectionId('opencode-glm'),
      modelId: 'zai-coding-plan/glm-5.3',
    },
  };

  test("uses the Agent's declared model when the caller sends no override", async () => {
    const resolved = await resolveExecutionTarget(
      { agent: agentId('glm-delegate'), environment: { kind: 'current' } },
      dependencies({ getAgent: vi.fn(async () => agentWithModel) }),
    );

    expect(resolved.modelId).toBe('zai-coding-plan/glm-5.3');
  });

  test('a per-turn override wins over the Agent’s declared model', async () => {
    const resolved = await resolveExecutionTarget(
      {
        agent: agentId('glm-delegate'),
        environment: { kind: 'current' },
        model: { override: 'zai-coding-plan/glm-5.2' },
      },
      dependencies({ getAgent: vi.fn(async () => agentWithModel) }),
    );

    expect(resolved.modelId).toBe('zai-coding-plan/glm-5.2');
  });

  test('an Agent with no declared model leaves the engine to choose', async () => {
    const resolved = await resolveExecutionTarget(
      { agent: agentId('station'), environment: { kind: 'current' } },
      dependencies({
        getAgent: vi.fn(async () => ({
          slug: agentId('station'),
          available: true,
          execution: { agentConnectionId: engineConnectionId('opencode-glm') },
        })),
      }),
    );

    // Absent, not an empty string: an adapter must be able to tell "no model
    // stated" from "a model whose id is ''".
    expect(resolved.modelId).toBeUndefined();
  });

  // An engine that can apply a model only at session start is the shape ACP
  // actually declares (overrideAtStart true, resume and per-turn false, with
  // omission at both described as engine-selected). The permissive fixture the
  // other tests use would never notice a regression here.
  const startOnlyOverrideAdapter = {
    provider: 'acp',
    metadata: {
      modelLaunch: {
        defaultAtStart: 'engine-selected',
        omissionAtResume: 'engine-selected',
        omissionPerTurn: 'engine-selected',
        overrideAtStart: true,
        overrideAtResume: false,
        overridePerTurn: false,
      },
    },
  } as ProviderAdapterShape;

  test("resolves an Agent's model for an engine that can only apply one at start", async () => {
    const resolved = await resolveExecutionTarget(
      { agent: agentId('glm-delegate'), environment: { kind: 'current' } },
      dependencies({
        getAgent: vi.fn(async () => agentWithModel),
        getConnection: vi.fn(async (_access, id) => connection(id, 'acp')),
        getProviderAdapter: vi.fn(() => startOnlyOverrideAdapter),
      }),
    );

    // It must resolve rather than throwing `cannot use the requested model`:
    // the model is applied at start, which this engine supports. The dispatch
    // layer is what keeps it off resume/per-turn.
    expect(resolved.modelId).toBe('zai-coding-plan/glm-5.3');
    expect(resolved.modelLaunchPlan.kind).not.toBe('unavailable');
  });

  // The composer names the selected model on every new chat, so an engine
  // with no `modelLaunch` refuses every one (`override-unsupported`). The
  // OpenCode engine is bound by the real adapter here, not a stand-in.
  test('an OpenCode-engine chat that names its model resolves', async () => {
    const opencode = new OpenCodeAdapter({
      getConnections: async () => [],
      acp: {} as never,
      createAcpAdapter: () => ({}) as ProviderAdapterShape,
      pool: {} as never,
    });
    const resolved = await resolveExecutionTarget(
      {
        agent: agentId('station'),
        environment: { kind: 'current' },
        model: { override: 'zai-coding-plan/glm-5.3-flash' },
      },
      dependencies({
        getAgent: vi.fn(async () => ({
          slug: agentId('station'),
          available: true,
          execution: { agentConnectionId: engineConnectionId('opencode') },
        })),
        getConnection: vi.fn(async (_access, id) => connection(id, 'opencode')),
        getProviderAdapter: vi.fn((provider) =>
          provider === 'opencode' ? opencode : undefined,
        ),
      }),
    );

    expect(resolved.provider).toBe('opencode');
    expect(resolved.modelId).toBe('zai-coding-plan/glm-5.3-flash');
    expect(resolved.modelLaunchPlan.kind).not.toBe('unavailable');

    // The resolver only asks whether an override is accepted somewhere; the
    // orchestrator's start, resume and turn gates read the declaration as is
    // (`assertAcceptedModelLaunchPlan`).
    const plan = (
      lifecycle: 'start' | 'resume' | 'turn',
      requestedModelId: string,
      retainedModelId?: string,
    ) =>
      resolveModelLaunchPlan(opencode.metadata.modelLaunch, {
        lifecycle,
        requestedModelId,
        retainedModelId,
      });
    expect(plan('start', 'zai-coding-plan/glm-5.3-flash').kind).not.toBe(
      'unavailable',
    );
    expect(plan('resume', 'a/b', 'a/b').kind).not.toBe('unavailable');
    expect(plan('resume', 'a/c', 'a/b')).toEqual({
      kind: 'unavailable',
      reason: 'resume-override-unsupported',
    });
    expect(plan('turn', 'a/c', 'a/b').kind).not.toBe('unavailable');
  });

  test('a blank declared model is treated as unstated, never sent as an empty id', async () => {
    const resolved = await resolveExecutionTarget(
      { agent: agentId('glm-delegate'), environment: { kind: 'current' } },
      dependencies({
        getAgent: vi.fn(async () => ({
          slug: agentId('glm-delegate'),
          available: true,
          execution: {
            agentConnectionId: engineConnectionId('opencode-glm'),
            modelId: '   ',
          },
        })),
      }),
    );

    expect(resolved.modelId).toBeUndefined();
  });

  // #484 receiver placement: the portable intent resolves its workspace from
  // the receiver-owned admission — the admitted policy, never a caller guess.
  const portableTarget = {
    environment: { kind: 'current' as const },
    agent: agentId('station'),
    workspace: {
      kind: 'project-portable' as const,
      portableProjectId: 'prj_shared',
      resourceId: 'git.example/acme/repo',
    },
  };

  test('a portable intent honors the admitted project workspace-isolation policy', async () => {
    const resolved = await resolveExecutionTarget(
      portableTarget,
      dependencies({
        getPortableProject: async () => ({
          slug: 'local',
          workingDirectory: '/fixture/checkout',
          resourcePath: '/fixture/bound-repo',
          defaultWorkspaceIsolation: 'worktree',
        }),
      }),
    );

    // The admitted resource path (not the compat default) is the execution
    // directory, under the receiver operator's worktree policy — never
    // silently downgraded to the shared checkout.
    expect(resolved.workspace).toMatchObject({
      kind: 'project',
      projectSlug: 'local',
      cwd: resolve('/fixture/bound-repo'),
      workspaceIsolation: { mode: 'worktree' },
    });
  });

  test('a portable intent without an admitted policy lands on the shared checkout', async () => {
    const resolved = await resolveExecutionTarget(
      portableTarget,
      dependencies({
        getPortableProject: async () => ({
          slug: 'local',
          workingDirectory: '/fixture/checkout',
          resourcePath: '/fixture/bound-repo',
        }),
        getStationDefaultWorkspaceIsolation: async () => undefined,
      }),
    );

    expect(resolved.workspace).toMatchObject({
      kind: 'project',
      projectSlug: 'local',
      cwd: resolve('/fixture/bound-repo'),
      workspaceIsolation: { mode: 'shared' },
    });
  });

  test('a portable intent without compat workingDirectory resolves from the admitted resource path', async () => {
    const resolved = await resolveExecutionTarget(
      portableTarget,
      dependencies({
        getPortableProject: async () => ({
          slug: 'local',
          resourcePath: '/bindings/repo-checkout',
        }),
        getStationDefaultWorkspaceIsolation: async () => undefined,
      }),
    );

    expect(resolved.workspace).toMatchObject({
      kind: 'project',
      projectSlug: 'local',
      cwd: resolve('/bindings/repo-checkout'),
      workspaceIsolation: { mode: 'shared' },
    });
  });
});

// #2377 slice C2a (review A1): a Project workspace's `cwd` must lie inside
// that Project, on canonical paths, for every caller, before anything runs.
describe('a Project workspace cwd stays inside its Project', () => {
  const makeTempDir = trackTempDirs();
  function projects() {
    const root = realpathSync(makeTempDir('resolver-project-cwd-'));
    const a = join(root, 'a');
    const b = join(root, 'b');
    for (const dir of [join(a, 'sub'), b]) mkdirSync(dir, { recursive: true });
    symlinkSync(b, join(a, 'link-to-b'));
    symlinkSync(join(a, 'sub'), join(root, 'link-into-a'));
    return { root, a, b };
  }
  const resolveIn = (projectDirectory: string, cwd: string) =>
    resolveExecutionTarget(
      {
        environment: { kind: 'current' },
        agent: agentId('station'),
        workspace: { kind: 'project', projectSlug: 'a', cwd },
      },
      dependencies({
        getProject: async () => ({ workingDirectory: projectDirectory }),
      }),
    );

  test('inside the Project resolves; another Project’s folder is refused with a typed code', async () => {
    const { root, a, b } = projects();
    await expect(resolveIn(a, join(a, 'sub'))).resolves.toMatchObject({
      workspace: { kind: 'project', cwd: join(a, 'sub') },
    });
    await expect(resolveIn(`${a}/`, a)).resolves.toMatchObject({
      workspace: { cwd: a },
    });
    // A link from outside into the Project is the Project's.
    await expect(
      resolveIn(a, join(root, 'link-into-a')),
    ).resolves.toBeDefined();
    for (const cwd of [b, join(a, 'link-to-b'), join(a, 'missing')])
      await expect(resolveIn(a, cwd)).rejects.toMatchObject({
        code: 'execution_workspace_outside_project',
      });
  });
});
