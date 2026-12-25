import { describe, expect, test } from 'vitest';
import {
  isSecretField,
  MAX_SANITIZED_ERROR_STACK_FRAMES,
  redactDeep,
  redactSecrets,
  sanitizeError,
  sanitizeFreeText,
} from '../redaction.js';

// Synthetic fixtures are concatenated at runtime so the repo's own
// pre-commit secret scanner never sees a literal secret-shaped string.
const FAKE_AKIA = `${'AKIA'}ABCDEFGHIJKLMNOP`;
const FAKE_ASIA = `${'ASIA'}ABCDEFGHIJKLMNOP`;

describe('redactSecrets', () => {
  test.each([',', '}', ']'])(
    'redacts JSON cut off after %s inside a quoted secret',
    (separator) => {
      const input =
        'prefix {"password":"first' + separator + 'last\\\nsafe=keep';
      expect(redactSecrets(input)).toBe(
        'prefix {"password":[REDACTED]\nsafe=keep',
      );
    },
  );

  test('scans the first key of nested JSON in otherwise plain text', () => {
    expect(
      redactSecrets(
        'prefix {"context":{"password":"first last","safe":"keep"}} suffix',
      ),
    ).toBe('prefix {"context":{"password":"[REDACTED]","safe":"keep"}} suffix');
  });
  test('masks an entire credential container in a log fragment', () => {
    const value = JSON.stringify({ user: 'first', nested: ['"}]', 'last'] });
    const text = 'note { "credentials": ' + value + ', "safe":"keep" }';
    const output = redactSecrets(text);
    expect(output).toBe('note { "credentials": [REDACTED], "safe":"keep" }');
    expect(redactSecrets(output)).toBe(output);
  });

  test('keeps truncated credential arrays private through the end of a capture', () => {
    expect(
      redactSecrets('note {"credentials":["first",\n{"value":"last"}'),
    ).toBe('note {"credentials":[REDACTED]');
  });

  test('keeps adjacent JSON metadata after a scalar secret with leading whitespace', () => {
    expect(redactSecrets('log { "password":"first", "safe":"keep"}')).toBe(
      'log { "password":"[REDACTED]", "safe":"keep"}',
    );
  });

  test('removes apostrophes within URL userinfo', () => {
    expect(redactSecrets("https://user:pass'word@example.test")).toBe(
      'https://[REDACTED]@example.test',
    );
  });

  test.each([
    [
      `bundle.js?port=43123&capability=${'C'.repeat(43)}:12:7`,
      'bundle.js?port=43123&capability=[REDACTED]:12:7',
    ],
    [`AWS key ${FAKE_AKIA}`, 'AWS key [REDACTED]'],
    [`AWS key ${FAKE_ASIA}`, 'AWS key [REDACTED]'],
    [`token ghp_${'a'.repeat(36)}`, 'token [REDACTED]'],
    [`token gho_${'a'.repeat(36)}`, 'token [REDACTED]'],
    [`token ghu_${'a'.repeat(36)}`, 'token [REDACTED]'],
    [`token ghs_${'a'.repeat(36)}`, 'token [REDACTED]'],
    [`token ghr_${'a'.repeat(36)}`, 'token [REDACTED]'],
    [`token github_pat_${'a_'.repeat(12)}`, 'token [REDACTED]'],
    [
      'Authorization: Bearer abc.def-ghi_jkl',
      'Authorization: Bearer [REDACTED]',
    ],
    [`OpenAI sk-${'a'.repeat(20)}`, 'OpenAI [REDACTED]'],
    [
      '{"password":"hunter2","status":"failed"}',
      '{"password":"[REDACTED]","status":"failed"}',
    ],
    [
      'AWS_SECRET_ACCESS_KEY=temporary-secret',
      'AWS_SECRET_ACCESS_KEY=[REDACTED]',
    ],
    ['Authorization: Basic dXNlcjpwYXNz', 'Authorization: Basic [REDACTED]'],
    ['privateKey: local-key-material', 'privateKey: [REDACTED]'],
    ["passphrase='correct horse'", "passphrase='[REDACTED]'"],
    ['cookie=session=abc123', 'cookie=[REDACTED]'],
    ['password=correct horse', 'password=[REDACTED]'],
    ['"access token" = abc123', '"access token" = [REDACTED]'],
    ["'api key': abc123", "'api key': [REDACTED]"],
    [
      'connection failed: postgres://dbuser:sup3rSecret@db.internal:5432/station',
      'connection failed: postgres://[REDACTED]@db.internal:5432/station',
    ],
    [
      'mongodb+srv://root:hunter2@cluster0.example.net/app',
      'mongodb+srv://[REDACTED]@cluster0.example.net/app',
    ],
    // station#1896 review round 2, HIGH #3: a password containing an
    // unescaped `@` used to redact only up to the FIRST `@`, leaking the
    // password's tail (`ssw0rd@host`) in the output.
    [
      'connection failed: postgres://dbuser:p@ssw0rd@db.internal:5432/station',
      'connection failed: postgres://[REDACTED]@db.internal:5432/station',
    ],
    [
      'postgres://dbuser:p@ss@w@rd@host:5432/db',
      'postgres://[REDACTED]@host:5432/db',
    ],
    [
      'postgres://private-user:password:foo@host/db',
      'postgres://[REDACTED]@host/db',
    ],
    [
      'postgres://private-user:token:foo@host/db',
      'postgres://[REDACTED]@host/db',
    ],
  ])('redacts %s', (input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });

  test.each([
    '.',
    ',',
    ']',
    ')',
    '>',
    "'",
    '"',
    '。',
    '，',
    '！',
    '？',
    '；',
    '：',
    '、',
    '）',
    '》',
    '】',
    '」',
    '』',
    '〉',
    '〕',
    '］',
    '｝',
    '＞',
    '＇',
    '＂',
  ])(
    'preserves trailing punctuation %s after native asset URLs',
    (punctuation) => {
      for (const origin of [
        'station-plugin://localhost',
        'http://station-plugin.localhost',
      ]) {
        for (const coordinates of ['', ':12:7']) {
          const path = '/api/plugins/demo/bundle.js';
          const url = `${origin}${path}?port=43123&capability=${'C'.repeat(43)}#private${coordinates}`;
          expect(redactSecrets(`Failed at ${url}${punctuation} Retry`)).toBe(
            `Failed at ${path}${coordinates}${punctuation} Retry`,
          );
          if (punctuation !== '.') {
            expect(redactSecrets(`Failed at ${url}${punctuation}Retry`)).toBe(
              `Failed at ${path}${coordinates}${punctuation}Retry`,
            );
          }
        }
      }
    },
  );

  test('strips native asset queries even when they contain no credential', () => {
    expect(
      redactSecrets(
        'http://station-plugin.localhost/api/plugins/demo/bundle.css?port=43123&mode=debug#public',
      ),
    ).toBe('/api/plugins/demo/bundle.css');
  });

  test('the connection-string credential pattern has no catastrophic backtracking (station#1896 review round 2, HIGH #3)', () => {
    // A "near miss" designed to maximize backtracking: many scheme-like
    // prefixes each followed by a long run of colon-separated, non-matching
    // content with no terminating `@` — the greedy password group has to
    // walk all the way back to the start of each run before giving up.
    const nearMiss = Array.from(
      { length: 250 },
      (_, i) => `svc${i}://user:${'x:'.repeat(300)}end`,
    ).join(' ');
    expect(nearMiss.length).toBeGreaterThan(100_000);

    const start = performance.now();
    redactSecrets(nearMiss);
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(100);
  });

  test.each([
    'v1.24.3',
    '550e8400-e29b-41d4-a716-446655440000',
    '/Users/example/project/config.json',
    'https://example.com/path?mode=doctor',
    '0123456789abcdef0123456789abcdef01234567',
    'postgres://db.internal:5432/station',
  ])('preserves non-secret fixture %s', (input) => {
    expect(redactSecrets(input)).toBe(input);
  });
});

describe('shared free-text and Error sanitization', () => {
  const unsafeUrl = `https://${'provider'}.example.test/private/path?${'token'}=secret-value#fragment`;

  test('removes complete external URLs rather than retaining their path or query', () => {
    const sanitized = sanitizeFreeText(`engine stderr: ${unsafeUrl}`);
    for (const fragment of [
      'provider',
      'private/path',
      'token',
      'secret-value',
      'fragment',
    ]) {
      expect(sanitized).not.toContain(fragment);
    }
    expect(sanitized).toContain('[REDACTED_URL]');
  });

  test('removes quoted Node ENOENT and module-load paths without touching delimiters', () => {
    const sanitized = sanitizeFreeText(
      'ENOENT: no such file or directory, open \'/Users/me/station/private/config.json\'; Cannot find module "C:\\Station Data\\private\\module.js"',
    );

    expect(sanitized).toContain("open '[REDACTED_PATH]'");
    expect(sanitized).toContain('module "[REDACTED_PATH]"');
    expect(sanitized).not.toContain('/Users/me');
    expect(sanitized).not.toContain('C:\\Station Data');
    expect(sanitized).not.toContain('private\\module.js');
  });

  test('removes unquoted V8 source locations with spaces without swallowing labels', () => {
    const sanitized = sanitizeFreeText(
      'at loadProvider (/Users/me/Station Data/private/provider.ts:42:7)\n' +
        'at executeEngine (C:\\Station Data\\private\\engine.ts:19:2)\n' +
        'at nextFrame (node:internal/process/task_queues:95:5)',
    );

    expect(sanitized).toContain('at loadProvider ([REDACTED_PATH])');
    expect(sanitized).toContain('at executeEngine ([REDACTED_PATH])');
    expect(sanitized).toContain(
      'at nextFrame (node:internal/process/task_queues:95:5)',
    );
    expect(sanitized).not.toContain('/Users/me/Station Data');
    expect(sanitized).not.toContain('C:\\Station Data\\private\\engine.ts');
  });

  test('bounds Error stacks and rejects unknown throw shapes', () => {
    const error = new Error(`engine stderr: ${unsafeUrl}`);
    error.stack = [
      error.message,
      ...Array.from(
        { length: MAX_SANITIZED_ERROR_STACK_FRAMES + 10 },
        (_, index) => `at ${unsafeUrl}:${index}`,
      ),
    ].join('\n');
    const sanitized = sanitizeError(error);

    expect(sanitized.stack?.split('\n')).toHaveLength(
      MAX_SANITIZED_ERROR_STACK_FRAMES + 1,
    );
    expect(JSON.stringify(sanitized)).not.toContain('provider');
    expect(() => sanitizeError({ message: 'foreign shape' })).toThrow(
      'Error instance',
    );
  });

  test('keeps the system error code behind a wrapped failure, and nothing that only looks like one', () => {
    const full = Object.assign(new Error('write /private/path'), {
      code: 'ENOSPC',
    });
    const wrapped = new Error('Storage is unavailable', { cause: full });
    expect(sanitizeError(wrapped)).toMatchObject({
      message: 'Storage is unavailable',
      code: 'ENOSPC',
    });
    expect(JSON.stringify(sanitizeError(wrapped))).not.toContain('private');
    for (const code of ['file_storage_unavailable', 'Every /private/path', 7])
      expect(
        sanitizeError(Object.assign(new Error('other'), { code })),
      ).not.toHaveProperty('code');
    const loop = new Error('loop');
    loop.cause = loop;
    expect(sanitizeError(loop)).not.toHaveProperty('code');
  });

  test('removes unquoted POSIX and Windows stack paths while retaining function labels', () => {
    const error = new Error('engine failed');
    error.stack = [
      'Error: engine failed',
      '    at loadProvider (/Users/me/Station Data/private/provider.ts:42:7)',
      '    at executeEngine (C:\\Station Data\\private\\engine.ts:19:2)',
    ].join('\n');

    const sanitized = sanitizeError(error);

    expect(sanitized.stack).toContain('loadProvider');
    expect(sanitized.stack).toContain('executeEngine');
    expect(sanitized.stack).not.toContain('/Users/me');
    expect(sanitized.stack).not.toContain('C:\\Station Data');
    expect(sanitized.stack).toContain('[REDACTED_PATH]');
  });

  test('enforces an exact UTF-16 code-unit output cap including truncation', () => {
    const capped = sanitizeFreeText('x'.repeat(100), 16);

    expect(capped).toBe('xxxx…[TRUNCATED]');
    expect(capped).toHaveLength(16);
    expect(sanitizeFreeText('x'.repeat(100), 4)).toHaveLength(4);
  });
});

describe('redactDeep', () => {
  test('clones nested values and redacts secret-shaped fields and strings', () => {
    const input = {
      apiKey: 'short-value',
      openaiApiKey: 'provider-value',
      nested: {
        password: 'hunter2',
        description: `uses ghp_${'z'.repeat(36)}`,
      },
      values: [{ access_token: 'A'.repeat(32) }],
      version: '1.2.3',
      outputToken: 'output-secret',
      input_token: 'input-secret',
      maxAccessToken: 'max-access-secret',
      refreshToken: 'refresh-secret',
      accessToken: 'access-secret',
      apiToken: 'api-secret',
      maxTokens: 8192,
      defaultMaxOutputTokens: 4096,
      promptTokens: 2048,
      tokenizerVersion: '2.0',
      contextTokenLimit: 128_000,
      accessTokenExpiry: 3600,
    };

    expect(redactDeep(input)).toEqual({
      apiKey: '[REDACTED]',
      openaiApiKey: '[REDACTED]',
      nested: {
        password: '[REDACTED]',
        description: 'uses [REDACTED]',
      },
      values: [{ access_token: '[REDACTED]' }],
      version: '1.2.3',
      outputToken: '[REDACTED]',
      input_token: '[REDACTED]',
      maxAccessToken: '[REDACTED]',
      refreshToken: '[REDACTED]',
      accessToken: '[REDACTED]',
      apiToken: '[REDACTED]',
      maxTokens: 8192,
      defaultMaxOutputTokens: 4096,
      promptTokens: 2048,
      tokenizerVersion: '2.0',
      contextTokenLimit: 128_000,
      accessTokenExpiry: 3600,
    });
    expect(input.apiKey).toBe('short-value');
  });

  test('redacts recursively inside JSON-encoded string values', () => {
    expect(redactDeep({ metadata: '{"password":"hunter2"}' })).toEqual({
      metadata: '{"password":"[REDACTED]"}',
    });
  });

  test('redacts JSON strings nested through multiple encoding layers', () => {
    const input = JSON.stringify(JSON.stringify({ password: 'hunter2' }));
    const redacted = redactDeep(input);

    expect(redacted).not.toContain('hunter2');
    expect(JSON.parse(JSON.parse(redacted))).toEqual({
      password: '[REDACTED]',
    });
  });

  test('fails closed when JSON encoding exceeds the recursion cap', () => {
    const depthValue = ['depth', 'secret'].join('-');
    let input = JSON.stringify({ password: depthValue });
    for (let layer = 0; layer < 8; layer += 1) {
      input = JSON.stringify(input);
    }

    const redacted = redactDeep({ metadata: input }) as { metadata: string };
    expect(redacted.metadata).not.toContain(depthValue);
  });

  test('preserves an embedded Error as a bounded structured shape', () => {
    const err = new Error('kaboom');
    const redacted = redactDeep({ err, password: 'hunter2' }) as unknown as {
      err: { message: string; type: string; stack?: string };
      password: string;
    };
    expect(redacted.err).not.toBe(err);
    expect(redacted.err.message).toBe('kaboom');
    expect(redacted.err.type).toBe('Error');
    expect(typeof redacted.err.stack).toBe('string');
    expect(redacted.password).toBe('[REDACTED]');
  });
});

describe('#1545: credential vocabulary reachable from a tool-call preview', () => {
  // A tool-call approval preview renders a shell command, so the credential
  // shapes that matter are the ones a command line actually carries — a
  // `--flag=` key and the whole-name env vars. Neither was contextually
  // redacted before.
  test.each([
    ['--password=hunter2', '--password=[REDACTED]'],
    ['mysql --password=hunter2', 'mysql --password=[REDACTED]'],
    ['-password=hunter2', '-password=[REDACTED]'],
    ['--creds=abc123', '--creds=[REDACTED]'],
    ['--api-key=abc123', '--api-key=[REDACTED]'],
    ['PGPASSWORD=hunter2', 'PGPASSWORD=[REDACTED]'],
    ['MYSQL_PWD=hunter2', 'MYSQL_PWD=[REDACTED]'],
    ['env MYSQL_PWD=hunter2', 'env MYSQL_PWD=[REDACTED]'],
  ])('redacts %j', (input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });

  test.each([
    [
      'mysql --user=root --password=hunter2 -h db',
      'mysql --user=root --password=[REDACTED] -h db',
    ],
    [
      'Error: login failed password=hunter2',
      'Error: login failed password=[REDACTED]',
    ],
    ['E_AUTH: bad api_key=synthetic-secret', 'E_AUTH: bad api_key=[REDACTED]'],
    ['Error:password=hunter2', 'Error:password=[REDACTED]'],
    ['password="abc"def', 'password=[REDACTED]'],
    ["password='abc'def", 'password=[REDACTED]'],
    ['password=[REDACTED]tail', 'password=[REDACTED]'],
    [
      'status=failed token: synthetic-secret',
      'status=failed token: [REDACTED]',
    ],
    [
      'Error: login failed password=correct horse',
      'Error: login failed password=[REDACTED]',
    ],
    [
      'password=correct horse status=failed',
      'password=[REDACTED] status=failed',
    ],
    [
      'Error: bad password="correct horse" status=failed',
      'Error: bad password="[REDACTED]" status=failed',
    ],
    [
      'Error: bad password=hunter2 token=second-secret',
      'Error: bad password=[REDACTED] token=[REDACTED]',
    ],
    [
      `Error:${' '.repeat(100_000)}password=hunter2`,
      `Error:${' '.repeat(100_000)}password=[REDACTED]`,
    ],
    [
      'curl --header=x -d a=1 --password=p2',
      'curl --header=x -d a=1 --password=[REDACTED]',
    ],
    [
      '--config=/etc/app.conf --password=hunter2 --verbose',
      '--config=/etc/app.conf --password=[REDACTED] --verbose',
    ],
    [
      'llm --max-tokens=100 --auth-token=abc123',
      'llm --max-tokens=100 --auth-token=[REDACTED]',
    ],
  ])(
    'examines a secret pair that follows a non-secret one: %j',
    (input, expected) => {
      expect(redactSecrets(input)).toBe(expected);
      expect(redactSecrets(expected)).toBe(expected);
    },
  );

  test('a quoted value still spans spaces and dashes, so it is not cut at a word that looks like a flag', () => {
    // `-m 'password=hunter2'` is one argument. The quoted-value alternative must
    // keep matching across the whole quoted run, and this string is a commit
    // message rather than a credential assignment, so nothing is redacted.
    expect(redactSecrets("git commit -m 'password=hunter2' --no-verify")).toBe(
      "git commit -m 'password=hunter2' --no-verify",
    );
  });

  test('leaves a non-secret flag alone, dashes and all', () => {
    expect(redactSecrets('--host=db --port=5432')).toBe(
      '--host=db --port=5432',
    );
  });

  test('does not touch the attached single-letter password flag, deliberately', () => {
    // `-p<value>` is mysql's password flag, and also `-p` for a hundred other
    // things. With no separator to anchor on there is nothing to distinguish a
    // secret from a port number, so this is left alone on purpose rather than
    // guessed at. Documented in `redactContextualFields`.
    expect(redactSecrets('mysql -phunter2')).toBe('mysql -phunter2');
    expect(redactSecrets('mysql -p hunter2')).toBe('mysql -p hunter2');
  });

  test.each([
    ['PGPASSWORD', true],
    ['MYSQL_PWD', true],
    ['mysql-pwd', true],
    ['mysqlPwd', true],
    ['creds', true],
    ['AWS_CREDS', true],
    // The segments these whole names decompose into must stay non-secret on
    // their own: `pwd` is also "print working directory", `mysql` is a program.
    ['pwd', false],
    ['mysql', false],
    ['host', false],
    // Station's pairing and chat-link codes; a bare `code` stays readable.
    ['manualCode', true],
    ['pairing_code', true],
    ['chatLinkCode', true],
    ['code', false],
    ['errorCode', false],
    ['confirmationCode', false],
  ])('isSecretField(%j) is %s', (key, expected) => {
    expect(isSecretField(key)).toBe(expected);
  });
});

test('a pairing code in key=value text is redacted', () => {
  expect(redactSecrets('pairing failed manualCode=23456789AB')).not.toContain(
    '23456789AB',
  );
});
