import { expect, test } from 'vitest';
import { toolServerConfigIssue } from '../tool.js';

const literalHeaders = [
  ['--header', 'Authorization: Bearer fixture-opaque-value'],
  ['--header=Authorization: Bearer fixture-opaque-value'],
  ['-H', 'X-API-Key: fixture-opaque-value'],
  ['--headers', 'Cookie: fixture-opaque-value'],
  ['-HProxy-Authorization: Basic fixture-opaque-value'],
  ['--header', 'X-Custom: fixture-opaque-value'],
  ['Bearer fixture-opaque-value'],
];

test.each(literalHeaders.map((args) => ({ args })))(
  'refuses literal header arguments $args',
  ({ args }) => {
    expect(toolServerConfigIssue({ command: 'fixture-bridge', args })).toBe(
      'arguments',
    );
  },
);

test('requires a whole header-value placeholder backed by a secure field', () => {
  const input = {
    command: 'fixture-bridge',
    args: ['--header', 'Authorization: ${REPORT_TOKEN}'],
  };
  const secureFields = { ...input, secureEnvNames: ['REPORT_TOKEN'] };
  expect(toolServerConfigIssue(input)).toBe('arguments');
  expect(toolServerConfigIssue(secureFields)).toBeUndefined();
  expect(
    toolServerConfigIssue({
      ...secureFields,
      args: ['-H', 'Authorization: Bearer ${REPORT_TOKEN}'],
    }),
  ).toBe('arguments');
  expect(
    toolServerConfigIssue({
      ...secureFields,
      args: [
        '--header=Authorization: ${REPORT_TOKEN}',
        '--profile',
        'report:summary',
      ],
    }),
  ).toBeUndefined();
});

const secretArguments = [
  {
    shape: 'split OAuth bearer flag',
    args: ['--oauth2Bearer', 'opaque-fixture-value'],
  },
  {
    shape: 'inline OAuth bearer flag',
    args: ['--oauth2Bearer=opaque-fixture-value'],
  },
  {
    shape: 'inline auth with a scheme',
    args: ['--auth=Bearer opaque-fixture-value'],
  },
  {
    shape: 'split auth token flag',
    args: ['--auth-token', 'opaque-fixture-value'],
  },
  {
    shape: 'inline provider token flag',
    args: ['--github-token=opaque-fixture-value'],
  },
  {
    shape: 'JSON config with authorization',
    args: [
      '--config',
      '{"headers":{"Authorization":"Bearer opaque-fixture-value"}}',
    ],
  },
  {
    shape: 'embedded Basic value',
    args: ['--note=Basic opaque-fixture-value'],
  },
  {
    shape: 'JSON credential header without a scheme',
    args: ['--config', '{"headers":{"X-API-Key":"opaque-fixture-value"}}'],
  },
  {
    shape: 'nested JSON Cookie header',
    args: [
      '--config',
      '[{"request":{"headers":{"Cookie":"opaque-fixture-value"}}}]',
    ],
  },
  { shape: 'secret file flag', args: ['--secret-file', './path'] },
];

test.each(secretArguments)('refuses $shape in plain arguments', ({ args }) => {
  expect(toolServerConfigIssue({ command: 'fixture-bridge', args })).toBe(
    'arguments',
  );
});

test.each([
  { args: ['--author', 'Fixture author'] },
  { args: ['--keyboard=standard'] },
  { args: ['--monkey', 'standard'] },
  { args: ['--auth-type', 'basic'] },
  { args: ['--auth-type=bearer'] },
  { args: ['--profile', 'report:summary', '--config', './path'] },
  {
    args: [
      '--config',
      '{"headers":{"Accept":"application/json"},"mode":"basic"}',
    ],
  },
])('accepts ordinary arguments $args', ({ args }) => {
  expect(
    toolServerConfigIssue({ command: 'fixture-bridge', args }),
  ).toBeUndefined();
});

test.each([
  { args: ['--oauth2Bearer', '${REPORT_TOKEN}'] },
  { args: ['--github-token=${REPORT_TOKEN}'] },
  { args: ['--config', '{"headers":{"Authorization":"${REPORT_TOKEN}"}}'] },
])(
  'requires a secure field for a credential placeholder in $args',
  ({ args }) => {
    const input = { command: 'fixture-bridge', args };
    expect(toolServerConfigIssue(input)).toBe('arguments');
    expect(
      toolServerConfigIssue({ ...input, secureEnvNames: ['REPORT_TOKEN'] }),
    ).toBeUndefined();
  },
);

test('refuses a composed scheme value even when its placeholder names a secure field', () => {
  const input = {
    command: 'fixture-bridge',
    args: ['--auth=Bearer ${REPORT_TOKEN}'],
    secureEnvNames: ['REPORT_TOKEN'],
  };
  expect(toolServerConfigIssue(input)).toBe('arguments');
});
