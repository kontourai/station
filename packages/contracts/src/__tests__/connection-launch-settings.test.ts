import { expect, test } from 'vitest';
import {
  isInertCredentialEnvName,
  isRoutingConnectionEnvName,
  sanitizeConnectionBinaryPath,
} from '../connection.js';

test.each([
  [' /usr/local/bin/claude  ', '/usr/local/bin/claude'],
  ['~/bin/claude', '~/bin/claude'],
  ['C:\\Tools\\claude.exe', 'C:\\Tools\\claude.exe'],
  ['\\\\server\\share\\claude.exe', '\\\\server\\share\\claude.exe'],
  ['claude', undefined],
  ['C:claude.exe', undefined],
  ['\\claude.exe', undefined],
  ['/bin/cl\0aude', undefined],
  ['/bin/claude\r', undefined],
  ['/bin/claude\n', undefined],
  [`/${'x'.repeat(4096)}`, undefined],
])(
  'validates the binary path at the contract boundary (%j)',
  (input, expected) => {
    expect(sanitizeConnectionBinaryPath(input)).toBe(expected);
  },
);

test('accepts a Windows home path with a backslash, but not on a POSIX host', () => {
  expect(sanitizeConnectionBinaryPath('~\\bin\\claude.exe')).toBe(
    '~\\bin\\claude.exe',
  );
  expect(sanitizeConnectionBinaryPath('~\\bin\\claude.exe', 'win32')).toBe(
    '~\\bin\\claude.exe',
  );
  // On POSIX `~\bin` is an ordinary relative file name, not a home path.
  expect(
    sanitizeConnectionBinaryPath('~\\bin\\claude', 'posix'),
  ).toBeUndefined();
  expect(sanitizeConnectionBinaryPath('~/bin/claude', 'posix')).toBe(
    '~/bin/claude',
  );
});

test.each(['&', '|', '<', '>', '^', '%', '"'])(
  'refuses %s in Windows paths, including a path under home',
  (character) => {
    expect(
      sanitizeConnectionBinaryPath(`C:\\tools\\a${character}b.cmd`),
    ).toBeUndefined();
    expect(
      sanitizeConnectionBinaryPath(`~/a${character}b.cmd`, 'win32'),
    ).toBeUndefined();
  },
);

test.each([
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'GITHUB_PAT',
  'provider_access_Tokens',
  'SECRET',
  'MY_PASSWD',
  'SERVICE_CREDENTIALS',
])('%s identifies a credential alone', (name) => {
  expect(isInertCredentialEnvName(name)).toBe(true);
});

test.each([
  'NODE_OPTIONS',
  'ANTHROPIC_BASE_URL',
  'HTTPS_PROXY',
  'NODE_EXTRA_CA_CERTS',
  'CLAUDE_CODE_USE_BEDROCK',
  'HOME',
  'GOOGLE_APPLICATION_CREDENTIALS_FILE',
  'ANTHROPIC_CUSTOM_HEADERS',
  'HTTPS_PROXY_TOKEN',
  'node_options_KEY',
  'BASE_URL_SECRET',
  'OPENAI_API_KEY ',
  'ОPENAI_API_KEY',
  'OPENAI_API_KEY\n',
])(
  '%s is not an inert credential name, and is classed as a routing or execution name',
  (name) => {
    expect(isInertCredentialEnvName(name)).toBe(false);
    expect(isRoutingConnectionEnvName(name)).toBe(true);
  },
);
