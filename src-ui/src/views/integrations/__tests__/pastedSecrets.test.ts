import { expect, test } from 'vitest';
import { CONFIG_MESSAGES, extractPastedSecrets } from '../pastedSecrets';

test.each([
  [
    'arbitrary header',
    {
      url: 'https://reports.example/mcp',
      headers: { 'X-Trace': 'header-sentinel' },
    },
    'headers',
  ],
  [
    'authorization header',
    {
      url: 'https://reports.example/mcp',
      headers: { Authorization: 'header-sentinel' },
    },
    'headers',
  ],
  [
    'inline flag',
    { command: 'fixture-tool', args: ['--api-key=argument-sentinel'] },
    'argument 1',
  ],
  [
    'separate flag',
    { command: 'fixture-tool', args: ['--password', 'argument-sentinel'] },
    'argument 2',
  ],
  [
    'URL userinfo',
    { url: 'https://person:password-sentinel@reports.example/mcp' },
    'address',
  ],
  [
    'URL query',
    { url: 'https://reports.example/mcp?token=query-sentinel' },
    'address',
  ],
  [
    'URL fragment',
    { url: 'https://reports.example/mcp#fragment-sentinel' },
    'address',
  ],
  [
    'credential-shaped URL path',
    { url: 'https://reports.example/mcp/ghp_fakePathSentinel' },
    'address',
  ],
] as const)(
  'refuses %s without returning the pasted value',
  (_name, definition, issue) => {
    const result = extractPastedSecrets(
      JSON.stringify({
        mcpServers: { safe: { command: 'fixture-tool' }, refused: definition },
      }),
    );
    const messages = {
      ...CONFIG_MESSAGES,
      'argument 1':
        'Station can’t keep a secret in argument 1. Put it in a secure field and write ${NAME} in its place.',
      'argument 2':
        'Station can’t keep a secret in argument 2. Put it in a secure field and write ${NAME} in its place.',
    };
    expect(result).toEqual({ error: messages[issue] });
    expect(JSON.stringify(result)).not.toContain('sentinel');
  },
);

test('a pasted server named status is refused with the reserved-id message (#6655)', () => {
  expect(
    extractPastedSecrets(
      JSON.stringify({ mcpServers: { status: { command: 'fixture-tool' } } }),
    ),
  ).toEqual({
    error:
      "The id 'status' is reserved for a Station route. Choose another id for this tool server.",
  });
  expect(
    extractPastedSecrets(
      JSON.stringify({
        mcpServers: { 'status-board': { command: 'fixture-tool' } },
      }),
    ),
  ).toHaveProperty('candidates');
});
