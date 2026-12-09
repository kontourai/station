import { expect, test, vi } from 'vitest';
import { toolServerConfigIssue } from '../tool.js';
import {
  classifyToolServerLaunch,
  expandSecureArgumentReferences,
  HIDDEN_ARGUMENT,
  hideRefusedArguments,
  secureReferenceNames,
  toolServerArgumentSuggestions,
} from '../tool-server-arguments.js';
import {
  acceptedArguments,
  argumentRefusals,
  fixtureArgumentSecret,
  unparsedFixtureUrlArgument,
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

test('classifies arbitrary strings without throwing in writes, reads or suggestions', () => {
  const samples = [
    '',
    unparsedFixtureUrlArgument,
    'https://exa mple.test',
    'mongodb://h1:1,h2:2 x',
    'https://[?x=%ZZ',
    ' https://列.example/?雪 ',
    'x+odd://[:::]',
    '--endpoint=https://example.test\u00a0--x',
  ];
  const fragments = [
    ' ',
    '\t',
    '\u0000',
    '\u200b',
    '\ud800',
    '雪',
    '😀',
    '/',
    '?',
    '%E0%A4',
    '[]',
    '#',
    ':"',
    '@',
    'a1',
    '$' + '{KEY}',
  ];
  const prefixes = ['', 'https://', 'mongodb://', 'x+odd:', '--endpoint='];
  let seed = 7127;
  for (let sample = 0; sample < 512; sample++) {
    let value = prefixes[sample % prefixes.length];
    for (let i = 0; i < sample % 20; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      value += fragments[seed >>> 28];
    }
    samples.push(sample % 3 === 0 ? JSON.stringify({ url: value }) : value);
  }

  for (const value of samples) {
    expect(() => classifyToolServerLaunch({ command: value })).not.toThrow();
    expect(() => classifyToolServerLaunch({ args: [value] })).not.toThrow();
    expect(() => hideRefusedArguments([value], [])).not.toThrow();
    expect(() => toolServerArgumentSuggestions([value], [])).not.toThrow();
  }
});

test('unexpected classifier failures return no finding and log only a fixed warning', () => {
  const parser = vi.spyOn(URLSearchParams.prototype, Symbol.iterator);
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    parser.mockImplementationOnce(() => {
      throw new Error(fixtureArgumentSecret);
    });
    expect(
      classifyToolServerLaunch({ args: ['https://example.test?x=1'] }).refusal,
    ).toBeUndefined();
    expect(warning.mock.calls).toEqual([
      ['Could not classify tool server arguments.'],
    ]);
  } finally {
    parser.mockRestore();
    warning.mockRestore();
  }
});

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
