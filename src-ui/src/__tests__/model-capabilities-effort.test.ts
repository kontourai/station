import { expect, test } from 'vitest';
import {
  requestedEffortLabel,
  resolveModelChoice,
} from '../utils/modelCapabilities';

const opus = {
  id: 'claude-opus',
  name: 'Opus',
  capabilities: {
    supportsEffort: true,
    supportedEffortLevels: ['low', 'high', 'xhigh'],
  },
};

test('names only a requested effort the model reports', () => {
  expect(requestedEffortLabel(opus.capabilities, { effort: 'high' })).toBe(
    'High',
  );
  expect(
    requestedEffortLabel(opus.capabilities, { reasoningEffort: 'xhigh' }),
  ).toBe('Highest');
  expect(requestedEffortLabel(opus.capabilities, {})).toBeUndefined();
  expect(
    requestedEffortLabel(opus.capabilities, { effort: 'medium' }),
  ).toBeUndefined();
  expect(requestedEffortLabel(undefined, { effort: 'high' })).toBeUndefined();
});

test('a start resolves effort against the default model when no model was picked', () => {
  const effective = {
    id: 'claude-opus',
    label: 'Opus',
    source: 'agent default' as const,
  };
  expect(
    resolveModelChoice({ providerOptions: { effort: 'low' } }, effective, [
      opus,
    ]).effortLabel,
  ).toBe('Low');
  expect(
    resolveModelChoice(undefined, effective, [opus]).effortLabel,
  ).toBeUndefined();
});

test('a default and its resolved name belong to the same provider as its effort', () => {
  const effective = {
    id: 'default',
    label: 'Default (recommended)',
    source: 'connection default' as const,
    providerId: 'own',
  };
  const alias = {
    id: 'default',
    name: 'Default (recommended)',
    resolvedModel: opus.id,
  };
  const models = [
    { ...alias, providerId: 'other', capabilities: opus.capabilities },
    { ...opus, providerId: 'other', name: 'Other account' },
    { ...alias, providerId: 'own' },
    { ...opus, providerId: 'own' },
  ];
  const providerOptions = { effort: 'high' };
  expect(
    resolveModelChoice({ providerOptions }, effective, models),
  ).toMatchObject({
    id: 'default',
    label: 'Opus',
    effortLabel: undefined,
  });
  expect(
    resolveModelChoice(
      { modelId: 'default', providerOptions },
      effective,
      models,
    ),
  ).toMatchObject({ label: 'Opus', effortLabel: undefined });
  expect(
    resolveModelChoice(
      { modelId: 'default', providerId: 'other', providerOptions },
      effective,
      models,
    ),
  ).toMatchObject({
    id: 'default',
    label: 'Other account',
    effortLabel: 'High',
  });
});

test('a missing choice borrows neither a name nor effort from another binding', () => {
  expect(
    resolveModelChoice(
      {
        modelId: opus.id,
        providerId: 'gone',
        providerOptions: { effort: 'high' },
      },
      { id: opus.id, label: 'Opus', source: 'agent default' },
      [{ ...opus, providerId: 'other' }],
    ),
  ).toMatchObject({
    id: opus.id,
    label: 'Claude Opus',
    effortLabel: undefined,
  });
});

test('the selected Station and execution Agent scope a shared model id', () => {
  const binding = { executionAgentId: 'writer', environmentId: 'remote' };
  const selected = { ...binding, id: opus.id, name: 'Remote Opus' };
  expect(
    resolveModelChoice(
      { ...binding, modelId: opus.id, providerOptions: { effort: 'high' } },
      { id: opus.id, label: 'Local Opus', source: 'agent default' },
      [
        { ...opus, executionAgentId: 'writer' },
        { ...opus, environmentId: 'remote', executionAgentId: 'reviewer' },
        selected,
      ],
    ),
  ).toMatchObject({ label: selected.name, effortLabel: undefined });
});
