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
    'arguments',
  ],
  [
    'separate flag',
    { command: 'fixture-tool', args: ['--password', 'argument-sentinel'] },
    'arguments',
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
    expect(result).toEqual({ error: CONFIG_MESSAGES[issue] });
  },
);
