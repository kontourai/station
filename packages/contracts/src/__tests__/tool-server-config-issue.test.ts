import { expect, test } from 'vitest';
import { toolServerConfigIssue } from '../tool.js';
import { HIDDEN_ARGUMENT } from '../tool-server-arguments.js';

test('keeps the remote fields and the local launch guard at the config boundary', () => {
  expect(
    toolServerConfigIssue({
      endpoint: 'https://example.test/mcp',
      headers: { Accept: 'application/json' },
    }),
  ).toBe('headers');
  expect(
    toolServerConfigIssue({
      endpoint: 'https://example.test/mcp?transport=sse',
    }),
  ).toBe('address');
  expect(
    toolServerConfigIssue({
      command: 'fixture',
      args: ['--header', 'Cookie: inline-credential'],
    }),
  ).toBe('arguments');
  expect(
    toolServerConfigIssue({
      command: 'fixture',
      args: [HIDDEN_ARGUMENT],
    }),
  ).toBe('definition');
});
