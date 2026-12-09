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
