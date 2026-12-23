import type { AgentSpec } from '@kontourai/station-contracts/agent';
import { engineConnectionId } from '@kontourai/station-contracts/agent-identity';
import type { AgentSharedRequestsIssue } from '@kontourai/station-contracts/enriched-agent';
import type { ProviderConnectionConfig } from '@kontourai/station-contracts/tool';
import { expect, test } from 'vitest';
import {
  sharedModelProvider,
  sharedRequestsIssue,
} from '../task-room-shared-agent.js';

const model = 'writer:7b';
const row: ProviderConnectionConfig = {
  id: 'local',
  name: 'Office machine',
  type: 'ollama',
  enabled: true,
  capabilities: ['llm'],
  config: {},
};
const execution = { modelConnectionId: 'local' };

interface Case {
  name: string;
  agent?: Partial<AgentSpec>;
  execution?: AgentSpec['execution'];
  connection?: Partial<ProviderConnectionConfig>;
  rows?: ProviderConnectionConfig[];
  models?: string[];
  /** Written by hand: the reason, or null when shared requests can run. */
  issue: AgentSharedRequestsIssue | null;
}

const cases: Case[] = [
  { name: 'an enabled local Ollama connection', issue: null },
  {
    name: 'the standard address written out',
    connection: { config: { baseUrl: 'http://localhost:11434' } },
    issue: null,
  },
  {
    name: 'a default that is the saved model',
    connection: { config: { defaultModel: model } },
    issue: null,
  },
  {
    name: 'an external engine, even with a good connection saved',
    execution: { ...execution, agentConnectionId: engineConnectionId('codex') },
    issue: 'engine',
  },
  {
    name: 'its own account',
    execution: { ...execution, credentialProfileRef: 'personal' },
    issue: 'agent-options',
  },
  {
    name: 'model options',
    execution: { ...execution, modelOptions: { temperature: 0.9 } },
    issue: 'agent-options',
  },
  {
    name: 'blank instructions',
    agent: { prompt: '  ' },
    issue: 'instructions',
  },
  {
    name: 'instructions over the limit',
    agent: { prompt: 'a'.repeat(32 * 1024 + 1) },
    issue: 'instructions',
  },
  { name: 'no saved connection', execution: {}, issue: 'provider-missing' },
  { name: 'a deleted connection', rows: [], issue: 'provider-missing' },
  {
    name: 'two connections with one id',
    rows: [row, row],
    issue: 'provider-duplicate',
  },
  {
    name: 'another kind of provider that is also off',
    connection: { type: 'openai-compat', enabled: false },
    issue: 'provider-type',
  },
  {
    name: 'a connection that is off',
    connection: { enabled: false },
    issue: 'provider-off',
  },
  {
    name: 'a connection for embeddings only',
    connection: { capabilities: ['embedding'] },
    issue: 'provider-capability',
  },
  {
    name: 'another port',
    connection: { config: { baseUrl: 'http://localhost:12345' } },
    issue: 'provider-address',
  },
  {
    name: 'the same machine by number',
    connection: { config: { baseUrl: 'http://127.0.0.1:11434' } },
    issue: 'provider-address',
  },
  {
    name: 'a saved key',
    connection: { config: { apiKey: 'private' } },
    issue: 'provider-settings',
  },
  {
    name: 'an unknown setting',
    connection: { config: { unknown: true } },
    issue: 'provider-settings',
  },
  {
    name: 'a default that is another model',
    connection: { config: { defaultModel: 'editor:7b' } },
    issue: 'default-model',
  },
  {
    name: 'a cloud model',
    models: ['writer:cloud'],
    issue: 'model-name',
  },
  { name: 'an empty list', models: [], issue: 'model-name' },
  {
    name: 'engine options',
    execution: { ...execution, runtimeOptions: { effort: 'high' } },
    issue: 'agent-options',
  },
  {
    name: 'malformed text in the instructions',
    agent: { prompt: 'Answer \ud800' },
    issue: 'instructions',
  },
  {
    name: 'a connection id with a space',
    execution: { modelConnectionId: ' local' },
    issue: 'provider-missing',
  },
  {
    name: 'a cloud model, then one the default rules out',
    connection: { config: { defaultModel: 'editor:7b' } },
    models: ['writer:cloud', model],
    issue: 'default-model',
  },
  {
    name: 'the same two in the other order',
    connection: { config: { defaultModel: 'editor:7b' } },
    models: [model, 'writer:cloud'],
    issue: 'default-model',
  },
  // When several things are wrong, name the one to fix first.
  {
    name: 'an external engine with model options',
    execution: {
      ...execution,
      agentConnectionId: engineConnectionId('codex'),
      modelOptions: { temperature: 0.9 },
    },
    issue: 'engine',
  },
  {
    name: 'model options and blank instructions',
    agent: { prompt: '' },
    execution: { ...execution, modelOptions: { temperature: 0.9 } },
    issue: 'agent-options',
  },
  {
    name: 'blank instructions and a deleted connection',
    agent: { prompt: '' },
    rows: [],
    issue: 'instructions',
  },
  {
    name: 'a connection that is off at another address',
    connection: {
      enabled: false,
      config: { baseUrl: 'http://localhost:12345' },
    },
    issue: 'provider-off',
  },
];

test.each(cases)('$name: $issue', (entry) => {
  const models = entry.models ?? [model];
  const spec: AgentSpec = {
    name: 'Writer',
    prompt: 'Answer briefly.',
    ...entry.agent,
    execution: {
      ...(entry.execution ?? execution),
      sharedTurns: {
        version: 'station.agent-shared-turns/v1',
        mode: 'model-only',
        allowedModelIds: models,
      },
    },
  };
  const rows = entry.rows ?? [{ ...row, ...entry.connection }];
  const providers = { listProviderConnections: () => rows };
  expect(sharedRequestsIssue(rows, spec) ?? null).toBe(entry.issue);
  // What the operator is told and what a request gets are the same answer.
  expect(sharedModelProvider(providers, spec, models) !== undefined).toBe(
    entry.issue === null,
  );
});

test('one working model means the list has no issue, while a request for the other is still refused', () => {
  const rows = [{ ...row, config: { defaultModel: model } }];
  const providers = { listProviderConnections: () => rows };
  const spec: AgentSpec = {
    name: 'Writer',
    prompt: 'Answer briefly.',
    execution: {
      ...execution,
      sharedTurns: {
        version: 'station.agent-shared-turns/v1',
        mode: 'model-only',
        allowedModelIds: ['editor:7b', model],
      },
    },
  };
  expect(sharedRequestsIssue(rows, spec)).toBeUndefined();
  expect(sharedModelProvider(providers, spec, [model])).toBeDefined();
  expect(sharedModelProvider(providers, spec, ['editor:7b'])).toBeUndefined();
  // Saving both at once stays refused, as before.
  expect(
    sharedModelProvider(providers, spec, ['editor:7b', model]),
  ).toBeUndefined();
});

test('unreadable connections are reported as unknown, only for an Agent with a saved list', () => {
  const personal: AgentSpec = { name: 'Writer', prompt: 'Answer briefly.' };
  expect(sharedRequestsIssue([], personal)).toBeUndefined();
  expect(sharedRequestsIssue(null, personal)).toBeUndefined();
  expect(
    sharedRequestsIssue(null, {
      ...personal,
      execution: {
        ...execution,
        sharedTurns: {
          version: 'station.agent-shared-turns/v1',
          mode: 'model-only',
          allowedModelIds: [model],
        },
      },
    }),
  ).toBe('provider-unreadable');
});
