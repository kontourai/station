// @vitest-environment jsdom

import {
  agentId,
  engineConnectionId,
} from '@kontourai/station-contracts/agent-identity';
import type { AgentConnectionView } from '@kontourai/station-contracts/tool';
import type { IntegrationViewModel } from '@kontourai/station-sdk';
import { expect, test } from 'vitest';
import type { AgentData } from '../../../contexts/AgentsContext';
import { agentRunsOn } from '../../../lib/agentRunsOn';
import type { ProviderConnection } from '../../provider-settings/types';
import { agentToolProblem, buildAgentList } from '../agentListModel';

type Probe = NonNullable<IntegrationViewModel['probe']>;
type Authorization = NonNullable<Probe['authorization']>['state'];

function tool(
  id: string,
  displayName: string,
  state: Authorization,
): IntegrationViewModel {
  return {
    id,
    displayName,
    enabled: true,
    probe: { ok: false, authorization: { state } },
  } as IntegrationViewModel;
}

test('an agent whose tool server needs sign-in says so under its name, derived from tool server status fixtures', () => {
  const linear = tool('linear', 'Linear', 'never-authorized');
  const github = tool('github', 'GitHub', 'token-expired-refresh-failed');
  const drive = tool('drive', 'Drive', 'client-id-required');
  const slack = {
    ...tool('slack', 'Slack', 'never-authorized'),
    enabled: false,
  };
  const calendar = tool('calendar', 'Calendar', 'awaiting-operator-consent');
  const catalog = [linear, github, drive, slack, calendar];
  const line = (...mcpServers: string[]) =>
    agentToolProblem({ toolsConfig: { mcpServers } }, catalog);
  expect(line('linear')).toBe('Linear needs sign-in');
  expect(line('github')).toBe('GitHub needs sign-in');
  expect(line('slack', 'drive', 'linear', 'github')).toBe(
    'Linear and GitHub need sign-in',
  );
  expect(line('linear', 'github', 'calendar')).toBe(
    '3 tool servers need sign-in',
  );
  expect(line('slack', 'drive')).toBe('Drive needs setup');
  expect(line('slack')).toBe('Slack is turned off');
  expect(line('missing')).toBeUndefined();
});

test('a ready-made engine reads the same status as its Engines row, and Station Assistant reads Ready with its route', () => {
  const claude: AgentConnectionView = {
    kind: 'agent',
    id: engineConnectionId('claude'),
    name: 'Claude Code',
    type: 'claude',
    status: 'ready',
    enabled: true,
    capabilities: ['agent-runtime'],
    prerequisites: [],
    config: { engineId: 'claude' },
    setup: { state: 'ready', configured: true, detected: true },
  };
  const found: AgentConnectionView = {
    ...claude,
    id: engineConnectionId('found'),
    setup: { state: 'available', configured: false, detected: true },
  };
  const provider: ProviderConnection = {
    kind: 'model',
    id: 'provider',
    name: 'Fixture provider',
    type: 'openai-compat',
    status: 'ready',
    enabled: true,
    capabilities: ['llm'],
    prerequisites: [],
    config: {},
  };
  const station: AgentData = {
    slug: agentId('station'),
    name: 'Station Assistant',
    available: true,
    model: 'Fixture model',
    execution: { modelConnectionId: provider.id },
  };
  const blocked: AgentData = {
    slug: agentId('blocked'),
    name: 'Blocked',
    available: false,
    unavailableReason: 'The engine needs attention.',
  };
  const list = buildAgentList({
    agents: [station, blocked],
    engines: [found, claude],
    providers: [provider],
    unconnected: [],
    readinessKnown: true,
    managedStateFor: () => undefined,
  });
  expect(
    list.readyMade.map(({ engine }) => [engine.id, engine.status.label]),
  ).toEqual([['claude', 'Not checked']]);
  expect(list.station?.status?.label).toBe('Ready');
  expect(agentRunsOn(station, [claude], [provider]).text).toBe(
    'Station · Fixture provider · Fixture model',
  );
  expect(list.authored[0]?.status).toEqual({
    label: "Can't start",
    tone: 'caution',
    reason: 'The engine needs attention.',
  });
});

test('managed Runs on prefers the selected provider default over the Station default', () => {
  const provider: ProviderConnection = {
    kind: 'model',
    id: 'provider',
    name: 'Fixture provider',
    type: 'openai-compat',
    status: 'ready',
    enabled: true,
    capabilities: ['llm'],
    prerequisites: [],
    config: { defaultModel: 'Provider model' },
  };
  const defaults = { providerId: provider.id, model: 'Station model' };
  expect(
    agentRunsOn(
      { execution: { modelConnectionId: provider.id } },
      [],
      [provider],
      defaults,
    ).model,
  ).toBe('Provider model');
  expect(
    agentRunsOn(
      {
        execution: { modelConnectionId: provider.id, modelId: 'Chosen model' },
        model: 'Legacy model',
      },
      [],
      [provider],
      defaults,
    ).model,
  ).toBe('Chosen model');
  expect(
    agentRunsOn(
      { execution: { modelConnectionId: provider.id }, model: 'Legacy model' },
      [],
      [provider],
      defaults,
    ).model,
  ).toBe('Legacy model');
  expect(
    agentRunsOn(
      { execution: { modelConnectionId: 'missing' } },
      [],
      [provider],
      defaults,
    ).model,
  ).toBeUndefined();
});

test('Runs on shows active and pinned subscriptions, and uses a connected proxy instead of the subscription', () => {
  const engine: AgentConnectionView = {
    kind: 'agent',
    id: engineConnectionId('claude-fixture'),
    name: 'Fixture engine',
    type: 'claude',
    status: 'ready',
    enabled: true,
    capabilities: ['agent-runtime'],
    prerequisites: [],
    config: { engineId: 'claude' },
    setup: { state: 'ready', configured: true, detected: true },
  };
  const proxy: ProviderConnection = {
    kind: 'model',
    id: 'proxy',
    name: 'Fixture proxy',
    type: 'openai-compat',
    status: 'ready',
    enabled: true,
    capabilities: ['llm'],
    prerequisites: [],
    config: { defaultModel: 'Proxy default' },
  };
  const accounts = {
    engine: 'claude',
    activeProfileRef: 'active',
    accounts: [
      {
        ref: 'active',
        label: 'Active account',
        authState: 'authenticated',
        login: 'browser-code',
      },
      {
        ref: 'pinned',
        label: 'Pinned account',
        authState: 'authenticated',
        login: 'browser-code',
      },
    ],
  } as const;
  const active = { ...accounts, accounts: [...accounts.accounts] };
  const route = {
    execution: { agentConnectionId: engine.id, modelId: 'Chosen model' },
  };
  expect(agentRunsOn(route, [engine], [], { accounts: active })).toMatchObject({
    provider: 'Claude subscription',
    account: 'Active account',
    model: 'Chosen model',
  });
  expect(
    agentRunsOn(
      {
        execution: { ...route.execution, credentialProfileRef: 'pinned' },
      },
      [engine],
      [],
      { accounts: active },
    ).account,
  ).toBe('Pinned account');
  expect(
    agentRunsOn(
      route,
      [
        {
          ...engine,
          config: { ...engine.config, proxyConnectionId: proxy.id },
        },
      ],
      [proxy],
      { accounts: active },
    ),
  ).toMatchObject({
    provider: 'Fixture proxy',
    account: undefined,
    model: 'Chosen model',
  });
  expect(
    agentRunsOn(route, [], [proxy], {
      providerId: proxy.id,
      model: 'Station default',
    }),
  ).toMatchObject({
    engine: 'Engine unavailable',
    model: undefined,
    provider: undefined,
  });
  const remote = {
    ...engine,
    id: engineConnectionId('remote-fixture'),
    name: 'Fixture remote',
    type: 'acp',
    config: { engineId: 'acp' },
  };
  expect(
    agentRunsOn({ execution: { agentConnectionId: remote.id } }, [remote], [], {
      model: 'Station default',
    }),
  ).toMatchObject({
    engine: 'Fixture remote',
    engineId: 'acp',
    model: undefined,
    provider: undefined,
  });
  const custom = {
    ...remote,
    type: 'custom',
    config: { engineId: 'fixture-custom' },
  };
  expect(
    agentRunsOn(
      {
        execution: {
          agentConnectionId: custom.id,
          modelId: 'Unsupported model',
        },
      },
      [custom],
    ).model,
  ).toBeUndefined();
});
