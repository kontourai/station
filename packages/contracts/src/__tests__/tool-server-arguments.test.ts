import { expect, test } from 'vitest';
import {
  classifyToolServerLaunch,
  expandSecureArgumentReferences,
  HIDDEN_ARGUMENT,
  hideRefusedArguments,
  secureReferenceNames,
  toolServerArgumentSuggestions,
} from '../tool-server-arguments.js';
import { toolServerConfigIssue } from '../tool.js';
import {
  acceptedArguments,
  argumentRefusals,
  fixtureArgumentSecret,
} from './tool-server-arguments.fixture.js';

test.each(argumentRefusals)(
  '$rule refuses $shape at its value index',
  (input) => {
    expect(classifyToolServerLaunch(input)).toEqual({
      refusal: { rule: input.rule, index: input.index },
    });
  },
);

test.each(acceptedArguments)(
  'keeps legitimate settings verbatim $args',
  (input) => {
    expect(classifyToolServerLaunch(input).refusal).toBeUndefined();
    expect(
      hideRefusedArguments(input.args, input.secureEnvNames ?? []),
    ).toEqual({
      args: input.args,
      hiddenIndexes: [],
    });
    if (input.secureEnvNames)
      expect(
        toolServerArgumentSuggestions(input.args, input.secureEnvNames),
      ).toEqual([]);
  },
);

test.each([
  { args: ['--key', 'plain'], kind: 'flag', index: 1 },
  { args: ['--auth=none'], kind: 'flag', index: 0 },
  { args: ['--pass', 'phrase'], kind: 'flag', index: 1 },
  { args: ['alice:pass-word'], kind: 'positional', index: 0 },
  {
    args: ['--header', 'X-Custom: abcdefghijklmnopqrstuvwxyz'],
    kind: 'header',
    index: 1,
  },
  {
    args: ['Aa11abcdefghijklmnopqrstuvwxyz23456789'],
    kind: 'opaque',
    index: 0,
  },
  { args: ['prefix-${HOME}'], kind: 'unbacked-reference', index: 0 },
])(
  'advises without refusing $kind at argument $index',
  ({ args, ...suggestion }) => {
    expect(classifyToolServerLaunch({ args }).refusal).toBeUndefined();
    expect(toolServerArgumentSuggestions(args, [])).toEqual([suggestion]);
  },
);

test('expands whole and embedded child references once, leaving ambient references and input unchanged', () => {
  const args = Object.freeze(['${T}', 'Before ${T} after ${X}', '${HOME}']);
  expect(secureReferenceNames(args)).toEqual(['T', 'X', 'HOME']);
  expect(
    expandSecureArgumentReferences(
      args,
      { T: 'v-${X}', X: fixtureArgumentSecret, HOME: 'ambient-value' },
      ['T', 'X'],
    ),
  ).toEqual([
    'v-${X}',
    'Before v-${X} after ' + fixtureArgumentSecret,
    '${HOME}',
  ]);
  expect(args).toEqual(['${T}', 'Before ${T} after ${X}', '${HOME}']);
});

test('hides only the refused argument and refuses to persist the read marker', () => {
  const args = ['first', 'X-API-Key: ' + fixtureArgumentSecret, 'last'];
  expect(hideRefusedArguments(args, [])).toEqual({
    args: ['first', HIDDEN_ARGUMENT, 'last'],
    hiddenIndexes: [1],
  });
  expect(
    toolServerConfigIssue({ command: 'fixture', args: [HIDDEN_ARGUMENT] }),
  ).toBe('definition');
});
