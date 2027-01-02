import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AGENT_AUDIENCE_VERSION,
  AGENT_SHARED_TURNS_VERSION,
  type AgentSpec,
} from '@kontourai/station-contracts/agent';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import { DEPLOYMENT_AUTHENTICATION_VERSION } from '@kontourai/station-contracts/deployment-authentication';
import { humanPrincipal } from '@kontourai/station-contracts/principal';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { afterEach, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import { DEFAULT_OLLAMA_BASE_URL } from '../../../constants.js';
import { ConfigLoader } from '../../../domain/config-loader.js';
import { FileStorageAdapter } from '../../../domain/file-storage-adapter.js';
import {
  createTaskMemberAdmission,
  taskRoomMemberAction,
} from '../../../runtime/routes/task-member-admission.js';
import { AgentService } from '../../agents/agent-service.js';
import {
  DeploymentAuthenticationService,
  deploymentAccountPrincipal,
} from '../../identity/deployment-authentication-service.js';
import { EventStore } from '../../orchestration/event-store.js';
import { ProjectMembershipStore } from '../project-membership-store.js';
import { ProjectSharedTaskStore } from '../project-shared-task-store.js';
import {
  resolveSharedAgentConfiguration,
  type SharedAgentSelection,
} from '../task-room-shared-agent.js';

const temp = trackTempDirs();
const databases: (DatabaseSync | EventStore)[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
const scope = {
  stationId: 'station-one',
  localProjectId: 'local-one',
  localProjectSlug: 'support',
  portableProjectId: 'prj_shared',
};
const owner = humanPrincipal('deployment', 'owner', 'Owner');
const issuer = 'https://identity.example.test';
const guest = deploymentAccountPrincipal(issuer, 'guest', 'Guest');
const modelId = 'writer:local';
const policy = {
  version: AGENT_SHARED_TURNS_VERSION,
  mode: 'model-only',
  allowedModelIds: [modelId, 'other:local'],
} as const;
const provider: ProviderConnectionConfig = {
  id: 'private-compute',
  name: 'Office machine',
  type: 'ollama',
  enabled: true,
  capabilities: ['llm'],
  config: { baseUrl: DEFAULT_OLLAMA_BASE_URL },
};

async function fixture() {
  const home = temp('station-shared-configuration-');
  const project = {
    id: scope.localProjectId,
    slug: scope.localProjectSlug,
    name: 'Support',
  };
  const directory = join(home, 'projects', project.slug);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'project.json'), JSON.stringify(project));
  const events = new EventStore(join(home, 'orchestration.sqlite'));
  databases.push(events);
  const generations = events.sharedComputeGenerations();
  const loader = new ConfigLoader({
    projectHomeDir: home,
    sharedComputePublication: generations,
  });
  const providers = new FileStorageAdapter(home, undefined, generations);
  const agents = new AgentService(
    loader,
    providers,
    new Map(),
    new Map(),
    new Map(),
    {},
  );
  await providers.saveProviderConnection(provider);
  const spec: AgentSpec = {
    name: 'Writer',
    project: project.slug,
    prompt: 'Private instruction',
    audience: {
      version: AGENT_AUDIENCE_VERSION,
      kind: 'project-permission',
      permission: 'view',
    },
    execution: { sharedTurns: policy, modelConnectionId: provider.id },
  };
  const { slug } = await loader.createAgent(spec);
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  const members = new ProjectMembershipStore(db, scope.stationId);
  members.enable(scope, owner);
  const invitation = members.invite(scope, owner, {
    email: null,
    role: 'contributor',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  members.accept(invitation.token, guest, []);
  const shares = new ProjectSharedTaskStore(db);
  const task = {
    taskId: 'checklist',
    taskCreatedAt: '2026-12-12T04:00:00.000Z',
    scope,
    sharedBy: owner.id,
  };
  const { shareId } = shares.share(task);
  const principal = vi.fn(() => guest.id);
  const access = createTaskMemberAdmission({
    task: (id) =>
      id === task.taskId
        ? { projectId: project.id, createdAt: task.taskCreatedAt }
        : null,
    share: (id) => shares.admission(id),
    projects: () => [project],
    portableId: () => scope.portableProjectId,
    admissions: (id) => members.readableProjectAdmissionsForPrincipalId(id),
    principalId: principal,
  });
  const selection = {
    expectedActorId: guest.id,
    scope,
    taskId: task.taskId,
    taskCreatedAt: task.taskCreatedAt,
    shareId,
    agentId: slug,
    modelId,
  };
  const request = new Request('http://station.test/');
  const current = vi.fn(() => true);
  const captureStanding = vi.fn<
    Parameters<typeof access.inspectSharedAgent>[1]['captureStanding']
  >(() => ({
    kind: 'local-account-device',
    principalId: guest.id,
    current,
  }));
  const inspect = (changes: Partial<SharedAgentSelection> = {}) =>
    access.inspectSharedAgent(
      request,
      { agents, providers, generations, captureStanding },
      { ...selection, ...changes },
    );
  const edit = (changes: Partial<AgentSpec>) =>
    loader.updateAgent(slug, changes);
  return {
    access,
    current,
    captureStanding,
    request,
    inspect,
    generations,
    members,
    shares,
    task,
    principal,
    edit,
    providers,
    agents,
    spec,
    shareId,
    slug,
  };
}

test('the Task reader refuses misbound share and membership rows', async () => {
  const f = await fixture();
  const read = () => f.access.admit(f.request, f.task.taskId, 'view');
  const publication = f.shares.admission(f.task.taskId);
  if (!publication) throw new Error('Expected a published Task');
  expect(read()?.member.principal.id).toBe(guest.id);
  expect(
    f.access.admit(f.request, f.task.taskId, taskRoomMemberAction('other')),
  ).toBeUndefined();
  vi.spyOn(f.shares, 'admission').mockReturnValueOnce({
    ...publication,
    taskId: 'other',
  });
  expect(read()).toBeUndefined();
  vi.spyOn(
    f.members,
    'readableProjectAdmissionsForPrincipalId',
  ).mockReturnValueOnce(f.members.readableProjectAdmissions(owner));
  expect(read()).toBeUndefined();
  expect(read()?.member.principal.id).toBe(guest.id);
});

test('a member needs execute independently of being in the audience and able to discuss', async () => {
  const f = await fixture();
  expect(await f.inspect()).toBeDefined();
  f.members.changeMember(scope, owner, guest.id, 1, {
    role: 'commenter',
    status: 'active',
  });
  expect(
    f.access.admit(
      f.request,
      f.task.taskId,
      taskRoomMemberAction('message-write'),
    )?.member.role,
  ).toBe('commenter');
  expect(await f.inspect()).toBeUndefined();
  f.members.changeMember(scope, owner, guest.id, 2, {
    role: 'viewer',
    status: 'active',
  });
  expect(await f.inspect()).toBeUndefined();
  f.members.changeMember(scope, owner, guest.id, 3, {
    role: 'contributor',
    status: 'revoked',
  });
  expect(await f.inspect()).toBeUndefined();
});

test('the request principal, exact publication and Agent audience must all agree', async () => {
  const f = await fixture();
  expect(await f.inspect()).toBeDefined();
  expect(await f.inspect({ expectedActorId: owner.id })).toBeUndefined();
  expect(await f.inspect({ shareId: 'successor' })).toBeUndefined();
  expect(
    await f.inspect({ taskCreatedAt: '2026-12-12T05:00:00.000Z' }),
  ).toBeUndefined();
  expect(
    await f.inspect({ scope: { ...scope, portableProjectId: 'other' } }),
  ).toBeUndefined();
  await f.edit({
    audience: {
      version: AGENT_AUDIENCE_VERSION,
      kind: 'project-roles',
      roles: ['admin'],
    },
  });
  expect(await f.inspect()).toBeUndefined();
});

test('requires current standing from a supported authentication owner before and after loading', async () => {
  const f = await fixture();
  const read = vi.spyOn(f.agents, 'findAgent');
  f.captureStanding.mockImplementationOnce(() => {
    throw new Error('Authentication unavailable');
  });
  await expect(f.inspect()).resolves.toBeUndefined();
  f.captureStanding
    .mockReturnValueOnce(undefined)
    .mockReturnValueOnce({
      kind: 'application-continuation',
      principalId: guest.id,
      current: f.current,
    })
    .mockReturnValueOnce({
      kind: 'provider-session',
      principalId: owner.id,
      current: f.current,
    });
  expect(await f.inspect()).toBeUndefined();
  expect(await f.inspect()).toBeUndefined();
  expect(await f.inspect()).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  f.current.mockReturnValueOnce(true).mockReturnValueOnce(false);
  expect(await f.inspect()).toBeUndefined();
  expect(read).toHaveBeenCalledOnce();
  f.captureStanding.mockReturnValueOnce({
    kind: 'provider-session',
    principalId: guest.id,
    current: f.current,
  });
  expect(await f.inspect()).toBeDefined();
});

test.each(['membership', 'publication', 'actor'])(
  'rejects replacement of the %s while the Agent loads',
  async (change) => {
    const f = await fixture();
    const read = f.agents.findAgent.bind(f.agents);
    const lookup = vi
      .spyOn(f.agents, 'findAgent')
      .mockImplementationOnce(async (slug) => {
        const spec = await read(slug);
        if (change === 'membership') {
          f.members.changeMember(scope, owner, guest.id, 1, {
            role: 'commenter',
            status: 'active',
          });
          f.members.changeMember(scope, owner, guest.id, 2, {
            role: 'contributor',
            status: 'active',
          });
        } else if (change === 'publication') {
          f.shares.unshare(f.task.taskId, f.shareId);
          f.shares.share(f.task);
        } else f.principal.mockReturnValue(owner.id);
        return spec;
      });
    expect(await f.inspect()).toBeUndefined();
    expect(lookup).toHaveBeenCalledOnce();
  },
);

test('binds authored instructions separately from the exact approved models and provider', async () => {
  const f = await fixture();
  const configured = async (changes?: Partial<SharedAgentSelection>) => {
    const result = await f.inspect(changes);
    if (!result) throw new Error('Expected a configured selection');
    return result;
  };
  const first = await configured();
  expect(first).toEqual({
    memberRevision: 1,
    agent: expect.objectContaining({
      kind: 'agent',
      subject: 'writer',
      generation: 1,
    }),
    compute: expect.objectContaining({
      kind: 'provider',
      subject: provider.id,
      generation: 1,
    }),
    definitionFingerprint: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
    computeDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect((await configured({ modelId: 'other:local' })).computeDigest).not.toBe(
    first.computeDigest,
  );
  expect(await f.inspect({ modelId: 'writer' })).toBeUndefined();
  await f.edit({ prompt: 'Revised instructions' });
  const next = await configured();
  expect(next.definitionFingerprint).not.toBe(first.definitionFingerprint);
  expect(next.computeDigest).toBe(first.computeDigest);
  await f.edit({
    execution: {
      ...f.spec.execution,
      sharedTurns: { ...policy, allowedModelIds: [modelId] },
    },
  });
  const narrowed = await configured();
  expect(narrowed.definitionFingerprint).toBe(next.definitionFingerprint);
  expect(narrowed.computeDigest).not.toBe(next.computeDigest);
  expect(await f.inspect({ modelId: 'other:local' })).toBeUndefined();
  await f.providers.saveProviderConnection({ ...provider, config: {} });
  expect((await configured()).computeDigest).not.toBe(narrowed.computeDigest);
});

test('an unavailable or newly plugin-owned Agent cannot use the saved selection', async () => {
  const f = await fixture();
  expect(await f.inspect()).toBeDefined();
  const read = vi.spyOn(f.agents, 'findAgent');
  expect(await f.inspect({ agentId: '../writer' })).toBeUndefined();
  expect(await f.inspect({ agentId: 'station' })).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  expect(await f.inspect({ agentId: 'missing' })).toBeUndefined();
  vi.spyOn(f.agents, 'isPluginOwnedAgent')
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);
  expect(await f.inspect()).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(2);
  vi.spyOn(f.providers, 'listProviderConnections').mockImplementationOnce(
    () => {
      throw new Error('Unreadable providers');
    },
  );
  expect(await f.inspect()).toBeUndefined();
});

test('neither a sole provider nor an external engine or profile supplies compute consent', async () => {
  const f = await fixture();
  for (const execution of [
    { modelConnectionId: provider.id },
    { sharedTurns: policy },
    { ...f.spec.execution, modelConnectionId: 'missing' },
    { ...f.spec.execution, agentConnectionId: engineConnectionId('external') },
    { ...f.spec.execution, credentialProfileRef: 'personal' },
    { ...f.spec.execution, modelOptions: { temperature: 0.9 } },
    {
      ...f.spec.execution,
      sharedTurns: { ...policy, allowedModelIds: ['writer:cloud'] },
    },
  ]) {
    await f.edit({ execution });
    expect(
      await f.inspect({
        modelId: execution.sharedTurns?.allowedModelIds[0] ?? modelId,
      }),
    ).toBeUndefined();
  }
});

test('a saved Ollama default can confirm only the explicitly selected approved model', async () => {
  const f = await fixture();
  const original = await f.inspect();
  expect(original).toBeDefined();
  await f.providers.saveProviderConnection({
    ...provider,
    config: { ...provider.config, defaultModel: modelId },
  });
  const saved = await f.inspect();
  expect(saved).toBeDefined();
  expect(saved?.computeDigest).not.toBe(original?.computeDigest);
  expect(await f.inspect({ modelId: 'other:local' })).toBeUndefined();
  expect(await f.inspect({ modelId: '' })).toBeUndefined();
  await f.edit({ execution: { modelConnectionId: provider.id } });
  expect(await f.inspect()).toBeUndefined();
});

test('rejects disabled, ambiguous, remote and custom provider settings', async () => {
  const f = await fixture();
  const invalidProviders: Partial<ProviderConnectionConfig>[] = [
    { enabled: false },
    { type: 'openai-compat' },
    { capabilities: ['embedding'] },
    { config: { baseUrl: 'http://localhost:12345' } },
    { config: { apiKey: 'private' } },
    { config: { headers: {} } },
    { config: { requestDefaults: {} } },
    { config: { unknown: true } },
  ];
  for (const invalid of invalidProviders) {
    await f.providers.saveProviderConnection({ ...provider, ...invalid });
    expect(await f.inspect()).toBeUndefined();
  }
  vi.spyOn(f.providers, 'listProviderConnections').mockReturnValue([
    provider,
    provider,
  ]);
  expect(await f.inspect()).toBeUndefined();
});

test('the authentication owner can withdraw a verified provider session while the Agent loads', async () => {
  const f = await fixture();
  const login = {
    kind: 'authenticated' as const,
    session: {
      sessionId: 'original-account-session',
      subject: 'guest',
      displayName: 'Guest',
      contacts: [],
      authenticatedAt: '2026-12-12T04:00:00.000Z',
      expiresAt: '2026-12-12T06:00:00.000Z',
    },
  };
  let active = true;
  const authentication = new DeploymentAuthenticationService(
    {
      version: DEPLOYMENT_AUTHENTICATION_VERSION,
      issuer,
      displayName: 'Example',
      sessionCookies: ['account'],
      endpoints: [{ path: '/logout', methods: ['POST'], operation: 'logout' }],
      handle: vi.fn(),
      authenticate: async () => login,
      isVerifiedSessionCurrent: () => active,
      sessionReferences: {
        verify: async () => login,
        revoke: async () => {
          active = false;
        },
      },
    },
    () => Date.parse('2026-12-12T05:00:00.000Z'),
  );
  f.request.headers.set('Cookie', 'account=fixture');
  expect((await authentication.authenticate(f.request)).kind).toBe(
    'authenticated',
  );
  f.captureStanding.mockImplementation((request) =>
    authentication.captureSharedTaskSession(request),
  );
  expect(await f.inspect()).toBeDefined();
  const read = f.agents.findAgent.bind(f.agents);
  const lookup = vi
    .spyOn(f.agents, 'findAgent')
    .mockImplementationOnce(async (slug) => {
      const spec = await read(slug);
      await authentication.revokeSessionReference(
        login.session.sessionId,
        f.request.signal,
      );
      return spec;
    });
  expect(await f.inspect()).toBeUndefined();
  expect(lookup).toHaveBeenCalledOnce();
  expect(active).toBe(false);
  await authentication.close();
});

test('identical settings after withdrawal cannot satisfy the original retained consent', async () => {
  const f = await fixture();
  const original = await f.inspect();
  if (!original) throw new Error('Expected the original selection');
  expect(f.generations.current(original.agent)).toBe(true);
  expect(f.generations.current(original.compute)).toBe(true);
  await f.providers.deleteProviderConnection(provider.id);
  expect(await f.inspect()).toBeUndefined();
  await f.providers.saveProviderConnection(provider);
  await f.edit({ prompt: 'Temporarily changed' });
  await f.edit({ prompt: f.spec.prompt });
  expect(await f.inspect()).toMatchObject({
    definitionFingerprint: original.definitionFingerprint,
    computeDigest: original.computeDigest,
    agent: { generation: 3 },
    compute: { generation: 3 },
  });
  expect(f.generations.current(original.agent)).toBe(false);
  expect(f.generations.current(original.compute)).toBe(false);
  f.generations.begin('provider', provider.id);
  expect(await f.inspect()).toBeUndefined();
});

test('v2 (RD-7): any person member reaches the shared Agent by the same rule, however they signed in', async () => {
  const f = await fixture();
  // A Tailscale person added to the Project as a contributor, beside the
  // deployment-account guest. Before the fix only an account member could
  // use the shared Agent.
  const pat = humanPrincipal('tailscale-serve', 'pat@example.test', 'Pat');
  const invitation = f.members.invite(scope, owner, {
    email: null,
    role: 'contributor',
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  f.members.accept(invitation.token, pat, []);
  const resolve = (
    member: () =>
      | ReturnType<
          typeof f.members.readableProjectAdmissionsForPrincipalId
        >[number]['member']
      | undefined,
    expectedActorId: string,
  ) =>
    resolveSharedAgentConfiguration(
      { agents: f.agents, providers: f.providers, generations: f.generations },
      {
        expectedActorId,
        scope,
        taskId: f.task.taskId,
        taskCreatedAt: f.task.taskCreatedAt,
        shareId: f.shareId,
        agentId: f.slug,
        modelId,
      },
      member,
    );
  const memberOf = (principalId: string) => () =>
    f.members.readableProjectAdmissionsForPrincipalId(principalId)[0]?.member;
  expect(await resolve(memberOf(pat.id), pat.id)).toMatchObject({
    instructions: 'Private instruction',
  });
  expect(await resolve(memberOf(guest.id), guest.id)).toBeDefined();
  // Another Station is never a member, whatever a row names.
  const peerRow = () => {
    const row = memberOf(pat.id)();
    return row
      ? {
          ...row,
          principal: {
            id: 'station:peer',
            kind: 'station' as const,
            display: 'Peer',
          },
        }
      : undefined;
  };
  expect(await resolve(peerRow, 'station:peer')).toBeUndefined();
});
