import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire, findPackageJSON } from 'node:module';
import { pathToFileURL } from 'node:url';
import { gte, satisfies } from 'semver';
import { expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const ajvRequire = createRequire(require.resolve('ajv'));
const uri: typeof import('fast-uri') = ajvRequire('fast-uri');

const fromCycloneDX = createRequire(
  require.resolve('@cyclonedx/cyclonedx-npm'),
);
for (const [caller, resolveFrom] of [
  ['Station', require],
  ['libxmljs2', createRequire(fromCycloneDX.resolve('libxmljs2'))],
] as const) {
  test(`${caller} resolves a node-gyp with patched tar for header extraction`, () => {
    const fromGyp = createRequire(resolveFrom.resolve('node-gyp'));
    const { version } = fromGyp('tar/package.json');
    expect(gte(version, '8.0.2'), `node-gyp resolves tar ${version}`).toBe(
      true,
    );
  });
}

const fromRuntime = createRequire(
  new URL('../../packages/agent-runtime/package.json', import.meta.url),
);
const voltAgentCallers = [
  ['Station core', createRequire(require.resolve('@voltagent/core'))],
  ['runtime core', createRequire(fromRuntime.resolve('@voltagent/core'))],
] as const;

for (const [name, fromCaller] of [
  ...voltAgentCallers,
  ['CLI', createRequire(require.resolve('@voltagent/cli'))],
] as const) {
  test(`VoltAgent ${name} resolves patched uuid with the v4 API`, () => {
    const uuid: { v4(): string; version(id: string): number } =
      fromCaller('uuid');
    const { version } = fromCaller('uuid/package.json');
    // GHSA-w5hq-g745-h8pq also affects the initial 12 and 13 releases.
    expect(satisfies(version, '^11.1.1 || ^12.0.1 || >=13.0.1'), version).toBe(
      true,
    );
    expect(uuid.version(uuid.v4())).toBe(4);
  });
}

const logSdk = '@opentelemetry/sdk-logs';
for (const [name, fromCaller] of [
  ...voltAgentCallers,
  ['logger', createRequire(require.resolve('@voltagent/logger'))],
] as const) {
  const dependencies =
    name === 'logger'
      ? [logSdk]
      : [
          logSdk,
          '@opentelemetry/exporter-logs-otlp-http',
          '@opentelemetry/exporter-trace-otlp-http',
          '@opentelemetry/otlp-transformer',
        ];
  for (const dependency of dependencies) {
    test(`VoltAgent ${name} resolves patched OpenTelemetry core through ${dependency}`, () => {
      const fromDependency = createRequire(fromCaller.resolve(dependency));
      const { version } = fromDependency('@opentelemetry/core/package.json');
      expect(gte(version, '2.8.0'), version).toBe(true);
    });
  }
}

const fromCli = createRequire(require.resolve('@voltagent/cli'));
const fromEvals = createRequire(fromCli.resolve('@voltagent/evals'));
const fromScorers = createRequire(fromEvals.resolve('@voltagent/scorers'));

for (const [name, fromCore] of voltAgentCallers) {
  test(`${name} GitLab SDKs parse structured responses with the installed schemas`, () => {
    const fromProvider = createRequire(
      fromCore.resolve('@gitlab/gitlab-ai-provider'),
    );
    const { z }: typeof import('zod') = fromProvider('zod');
    const schema = z.object({ items: z.array(z.string()).max(2) });
    const { betaZodOutputFormat } = fromProvider(
      '@anthropic-ai/sdk/helpers/beta/zod',
    );
    const { zodResponseFormat } = fromProvider('openai/helpers/zod');
    for (const parse of [
      betaZodOutputFormat(schema).parse,
      zodResponseFormat(schema, 'answer').$parseRaw,
    ]) {
      expect(parse('{"items":["a"]}')).toEqual({ items: ['a'] });
      expect(() => parse('{"items":["a","b","c"]}')).toThrow(/too_big/);
    }
  });

  test(`${name} validates GitLab direct access responses with patched Zod`, async () => {
    const provider = '@gitlab/gitlab-ai-provider';
    const fromProvider = createRequire(fromCore.resolve(provider));
    const { GitLabDirectAccessClient } = fromCore(provider);
    const response = { token: 'fixture', headers: { 'x-test': 'value' } };
    const readToken = (body: unknown) =>
      new GitLabDirectAccessClient({
        instanceUrl: 'https://gitlab.invalid',
        getHeaders: () => ({}),
        fetch: async () => Response.json(body),
      }).getDirectAccessToken();
    await expect(readToken({ ...response, extra: true })).resolves.toEqual(
      response,
    );
    for (const invalid of [{ headers: { 'x-test': 1 } }, { token: null }]) {
      await expect(
        readToken({ ...response, ...invalid }),
      ).rejects.toMatchObject({
        cause: { name: 'ZodError' },
      });
    }
    expect(gte(fromProvider('zod/package.json').version, '4.6.6')).toBe(true);
  });
}

for (const [name, fromCaller] of voltAgentCallers) {
  test(`${name} loads both converter names and enforces bounded array schemas with Zod 4`, () => {
    const { z }: typeof import('zod') = fromCaller('zod');
    expect(z.toJSONSchema).toBeTypeOf('function');
    for (const dependency of [
      'zod-from-json-schema',
      'zod-from-json-schema-v3',
    ]) {
      const converter = createRequire(fromCaller.resolve(dependency));
      const schema = fromCaller(dependency).convertJsonSchemaToZod({
        type: 'array',
        items: { type: 'string' },
        maxItems: 2,
      });
      expect(schema.safeParse(['a', 'b']).success).toBe(true);
      expect(schema.safeParse([1]).success).toBe(false);
      const oversized = ['a', 'b', 'c'];
      Object.defineProperty(oversized, '0', {
        get() {
          throw new Error('visited an element before enforcing maxItems');
        },
      });
      expect(schema.safeParse(oversized)).toMatchObject({
        success: false,
        error: { issues: [{ code: 'too_big', maximum: 2 }] },
      });
      expect(gte(converter('zod/package.json').version, '4.6.6')).toBe(true);
    }
  });
}

test('VoltAgent retains all five local scorers on the Zod 4 compatible autoevals release', async () => {
  const scorers = fromEvals('@voltagent/scorers');
  for (const [name, expected, output, score] of [
    ['ExactMatch', 'x', 'y', 0],
    ['JSONDiff', { x: 1 }, { x: 1 }, 1],
    ['Levenshtein', 'aaaa', 'abaa', 0.75],
    ['ListContains', ['a'], ['a', 'b'], 0.5],
    ['NumericDiff', 2, 4, 2 / 3],
  ] as const) {
    const result = await scorers[name]({ expected, output });
    expect(result.name).toBe(name);
    expect(result.score).toBeCloseTo(score);
  }
  const fromAutoevals = createRequire(fromScorers.resolve('autoevals'));
  expect(gte(fromAutoevals('zod/package.json').version, '4.6.6')).toBe(true);
});

test('the GitLab provider’s Engine.IO transport resolves ws patched for GHSA-37g9-w4hg-h9qr', () => {
  // A patched root ws can coexist with an older copy under Engine.IO.
  const fromVoltAgent = createRequire(require.resolve('@voltagent/core'));
  const fromGitLab = createRequire(
    fromVoltAgent.resolve('@gitlab/gitlab-ai-provider'),
  );
  const fromSocketIO = createRequire(fromGitLab.resolve('socket.io-client'));
  const fromEngineIO = createRequire(fromSocketIO.resolve('engine.io-client'));
  const { version } = fromEngineIO('ws/package.json');
  expect(gte(version, '8.23.0'), `Engine.IO resolves ws ${version}`).toBe(true);
});

for (const caller of ['@kontourai/fieldwork', '@kontourai/survey']) {
  test(`${caller} constrained array rejects excess elements before visiting them`, () => {
    const fromCaller = createRequire(import.meta.resolve(caller));
    const { z }: typeof import('zod') = fromCaller('zod');
    let visits = 0;
    const schema = z
      .array(
        z.string().superRefine(() => {
          visits++;
        }),
      )
      .max(4);
    const oversized = schema.safeParse(['a', 'b', 'c', 'd', 'e']);
    expect(oversized.success).toBe(false);
    if (oversized.success) throw Error('oversized collection was accepted');
    expect(oversized.error.issues).toMatchObject([
      { code: 'too_big', maximum: 4, path: [] },
    ]);
    expect(visits).toBe(0);
    expect(schema.safeParse(['a', 'b']).success).toBe(true);
    expect(visits).toBe(2);
    expect(schema.safeParse([42]).success).toBe(false);
  });
}

test('Ajv URI normalization never turns an encoded scheme into an executable scheme', () => {
  expect(uri.normalize('https://EXAMPLE.test/a')).toBe(
    'https://example.test/a',
  );
  for (const input of ['%6Aavascript:alert(1)', '%u006Aavascript:alert(1)']) {
    expect(uri.parse(input).scheme).not.toBe('javascript');
    expect(uri.normalize(input)).not.toBe('javascript:alert(1)');
    expect(() => uri.resolve('https://example.test/', input)).toThrow(
      'URI scheme is malformed.',
    );
  }
  expect(uri.equal('%68ttp://example.test/', 'http://example.test/')).toBe(
    false,
  );
});

test('Ajv URI normalization preserves leading parent segments in relative references', () => {
  expect(uri.normalize('../x')).toBe('../x');
  expect(uri.normalize('a/../b')).toBe('b');
  const base = 'https://example.test/one/two/';
  expect(uri.resolve(base, uri.normalize('../x'))).toBe(
    uri.resolve(base, '../x'),
  );
  expect(uri.equal('../x', 'x')).toBe(false);
});

test('Ajv URI parsing refuses ambiguous or whitespace-smuggled HTTP hosts', () => {
  expect(uri.parse('https://example.test/a').error).toBeUndefined();
  for (const input of [
    'http://a@b@evil.example/',
    'http://ex\tample.test/',
    'http://ex\nample.test/',
    'http://ex\rample.test/',
  ]) {
    expect(uri.parse(input).error).toEqual(expect.any(String));
  }
});

test('Ajv suffix serialization escapes a first-segment colon instead of creating a scheme', () => {
  const options = { reference: 'suffix' as const, scheme: 'x' };
  expect(uri.normalize('one/two', options)).toBe('one/two');
  const normalized = uri.normalize('javascript:alert(1)', {
    ...options,
  });
  expect(normalized).not.toBe('javascript:alert(1)');
  expect(uri.parse(normalized).scheme).toBeUndefined();
});

for (const algorithm of ['sha256', 'SHA256', 'Sha256']) {
  test(`jsdom transport verifies ${algorithm} integrity before returning response bytes`, async () => {
    const fromJsdom = createRequire(require.resolve('jsdom'));
    const undici: typeof import('undici') = fromJsdom('undici');
    const dispatcher = new undici.MockAgent();
    dispatcher.disableNetConnect();
    const origin = 'https://dependency-integrity.invalid';
    const pool = dispatcher.get(origin);
    const digest = createHash('sha256').update('authentic').digest('base64');
    const integrity = `${algorithm}-${digest}`;
    pool.intercept({ path: '/tampered', method: 'GET' }).reply(200, 'tampered');
    pool
      .intercept({ path: '/matching', method: 'GET' })
      .reply(200, 'authentic');
    try {
      await expect(
        undici.fetch(`${origin}/tampered`, { dispatcher, integrity }),
      ).rejects.toThrow();
      const matching = await undici.fetch(`${origin}/matching`, {
        dispatcher,
        integrity,
      });
      expect(await matching.text()).toBe('authentic');
      dispatcher.assertNoPendingInterceptors();
    } finally {
      await dispatcher.close();
    }
  });
}

// The override moves linkedom past the htmlparser2 10 it declares, because
// that line pins domutils 3, which has no fix for GHSA-42h4-gpjh-8xhf.
test('linkedom parses and queries pages with a patched domutils', async () => {
  const fromLinkedom = createRequire(require.resolve('linkedom'));
  for (const caller of ['htmlparser2', 'css-select']) {
    const fromCaller = createRequire(fromLinkedom.resolve(caller));
    const manifest = findPackageJSON(
      pathToFileURL(fromCaller.resolve('domutils')),
    );
    const { version } = JSON.parse(readFileSync(manifest!, 'utf8'));
    expect(gte(version, '4.1.0'), `${caller} resolves ${version}`).toBe(true);
  }
  const { DOMParser } = await import('linkedom');
  const parser = new DOMParser();
  const document = parser.parseFromString(
    '<!doctype html><html><head><title>A &amp; B</title></head><body><main id="a"><p class="q">one<br>two</p><script>if(a<b){}</script></main></body></html>',
    'text/html',
  );
  expect(document.title).toBe('A & B');
  expect(document.querySelector('#a > .q')?.textContent).toBe('onetwo');
  expect(document.querySelector('script')?.textContent).toBe('if(a<b){}');
  const deep = parser.parseFromString(
    `<html><body>${'<b>'.repeat(2000)}x${'</b>'.repeat(2000)}</body></html>`,
    'text/html',
  );
  expect(deep.querySelectorAll('b')).toHaveLength(2000);
});
