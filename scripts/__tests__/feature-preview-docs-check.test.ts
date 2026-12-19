import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { spawnSyncBounded } from '../lib/bounded-capture.mjs';

const root = resolve(import.meta.dirname, '../..');
const script = join(root, 'scripts/feature-preview-docs-check.mjs');
const registry =
  'src-server/services/feature-previews/feature-preview-registry.ts';
const makeTempDir = trackTempDirs();
const registryFixture = `export class FeaturePreviewRegistry {
  constructor(home: string, logger: unknown) {}
  bind(definition: { id: string; label: string; description: string }) {}
}`;

// A fixed date keeps the lifecycle rules independent of the ambient clock.
const today = '2026-12-20';

function run(directory: string, args: string[] = [`--today=${today}`]) {
  const result = spawnSyncBounded(
    process.execPath,
    [script, ...args, directory],
    {
      cwd: directory,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30_000,
    },
  );
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  return { status: result.status, output: result.stdout + result.stderr };
}

type LifecycleRecord = Record<string, unknown>;

function lifecycle(overrides: LifecycleRecord = {}): LifecycleRecord {
  return {
    owner: '@octocat',
    introducedAt: '2026-12-01',
    reviewBy: '2027-01-15',
    promotionCriteria: 'Tested disabled path and 30 days without a fix.',
    extensions: [],
    ...overrides,
  };
}

function writeLifecycle(
  directory: string,
  id: string,
  record: LifecycleRecord = lifecycle(),
) {
  mkdirSync(join(directory, 'config/feature-previews'), { recursive: true });
  writeFileSync(
    join(directory, `config/feature-previews/${id}.json`),
    `${JSON.stringify(record, null, 2)}\n`,
  );
}

function fixture(
  source: string,
  ids = ['example-preview'],
  registrySource = registryFixture,
  lifecycleIds = ids,
) {
  const directory = makeTempDir('station-preview-docs-');
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), content);
  };
  write(registry, registrySource);
  write('src-server/consumer.ts', source);
  write(
    'docs/user/settings.md',
    [
      '## Feature previews',
      '',
      '| ID | Name | What turning it on does | Notable cost/risk |',
      '| --- | --- | --- | --- |',
      ...ids.map(
        (id) =>
          `| \`${id}\` | Example | Enables work. | May spend resources. |`,
      ),
      '',
      '## Other settings',
      '| `outside-section` | Other | Other | Other |',
    ].join('\n'),
  );
  for (const id of lifecycleIds) writeLifecycle(directory, id);
  return directory;
}

const importRegistry = `import { FeaturePreviewRegistry as Registry } from './services/feature-previews/feature-preview-registry.js';`;
const binding = `${importRegistry}
const featurePreviews = new Registry('/unused', {} as never);
featurePreviews.bind({ id: 'example-preview', label: 'Example', description: 'Example' });`;

describe('feature preview documentation CLI', () => {
  it('checks the actual server bindings against the user table', () => {
    const result = run(root);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toMatch(
      /Feature preview docs and lifecycle records match \d+ bound preview/,
    );
  });

  it('follows registry aliases and typed consumers, ignoring unrelated binds and test fixtures', () => {
    const directory = fixture(
      `${importRegistry}
      const renamed = new Registry('/unused', {} as never);
      const alias = renamed;
      alias /* multi-line binding */ .bind({
        description: 'Example', ['id']: "example-preview", label: 'Example',
      } satisfies Parameters<Registry['bind']>[0]);
      function compose(previews: Registry) {
        previews['bind'](({ id: 'second-preview', label: 'Example', description: 'Second' }));
      }
      function unrelated() {}
      unrelated.bind({ id: dynamicValue });
      const other = { bind(value: unknown) {} };
      other.bind({ id: 'unrelated-preview' });
      // renamed.bind({ id: 'comment-preview' });
      const text = "renamed.bind({ id: 'string-preview' })";
    `,
      ['example-preview', 'second-preview'],
    );
    writeFileSync(
      join(directory, 'src-server/example.test.ts'),
      binding.replace('example-preview', 'fixture-preview'),
    );
    const result = run(directory);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('match 2 bound preview(s)');
  });

  it('includes constructor consumers only when declared by the registry owner', () => {
    const directory = fixture(
      `${importRegistry}
      const unrelated = { rememberConsumer(value: unknown) {} };
      unrelated.rememberConsumer({ id: 'unrelated-preview' });`,
      ['built-in-preview'],
      `export class FeaturePreviewRegistry {
        constructor() {
          this.rememberConsumer({ id: 'built-in-preview', label: 'Example', description: 'Built in' });
        }
        bind(definition: unknown) { this.rememberConsumer(definition); }
        private rememberConsumer(definition: unknown) {}
      }`,
    );
    const result = run(directory);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('match 1 bound preview(s)');
  });

  it('rejects conflicting labels for the same preview across bindings', () => {
    const second =
      "featurePreviews.bind({ id: 'example-preview', label: 'Other', description: 'Example' });";
    const result = run(fixture(`${binding}\n${second}`));
    expect(result.status).toBe(1);
    expect(result.output).toContain("conflicting labels for 'example-preview'");
  });

  it('rejects a renamed preview even when its id still matches', () => {
    const result = run(
      fixture(binding.replace("label: 'Example'", "label: 'Renamed'")),
    );
    expect(result.status).toBe(1);
    expect(result.output).toContain("Stale preview name for 'example-preview'");
    expect(result.output).toContain("expected 'Renamed', found 'Example'");
  });

  it('checks labels supplied by a constant and flags unresolved names for review', () => {
    const source = binding.replace("label: 'Example'", 'label: displayName');
    const stale = run(fixture(`const displayName = 'Changed';\n${source}`));
    expect(stale.status).toBe(1);
    expect(stale.output).toContain("expected 'Changed'");
    const dynamic = run(
      fixture(`declare const displayName: string;\n${source}`),
    );
    expect(dynamic.status).toBe(0);
    expect(dynamic.output).toContain(
      "check the label for 'example-preview' manually",
    );
  });

  it.each([
    { ids: [], message: "Missing preview row 'example-preview'" },
    {
      ids: ['example-preview', 'retired-preview'],
      message: "Stale preview row 'retired-preview'",
    },
  ])('rejects documentation drift: $message', ({ ids, message }) => {
    const result = run(fixture(binding, ids));
    expect(result.status).toBe(1);
    expect(result.output).toContain(message);
    expect(result.output).toContain('docs/user/settings.md');
  });

  it.each([
    {
      definition: `{ label: 'Missing id' }`,
      message: 'id must be exactly one string literal',
    },
    {
      definition: `{ id: dynamicId }`,
      message: 'id must be exactly one string literal',
    },
    { definition: `{ id }`, message: 'id must be exactly one string literal' },
    {
      definition: `{ id: 'one', id: 'two' }`,
      message: 'id must be exactly one string literal',
    },
    {
      definition: `{ ...definition, id: 'example-preview' }`,
      message: 'cannot use spreads',
    },
    {
      definition: `{ id: 'example-preview', [dynamicKey]: 'override' }`,
      message: 'cannot use computed properties',
    },
    { definition: 'definition', message: 'must use an inline object' },
  ])('refuses uninspectable binding $definition', ({ definition, message }) => {
    const source = `${importRegistry}
      function compose(previews: Registry) { previews.bind(${definition}); }`;
    const result = run(fixture(source));
    expect(result.status).toBe(1);
    expect(result.output).toContain('src-server/consumer.ts:');
    expect(result.output).toContain(message);
  });

  it('fails closed on broken source syntax and a missing table', () => {
    const directory = fixture(`${binding}\nconst broken = (`);
    const broken = run(directory);
    expect(broken.status).toBe(1);
    expect(broken.output).toContain('src-server/consumer.ts:');
    expect(broken.output).toContain('Expression expected');
    writeFileSync(join(directory, 'src-server/consumer.ts'), binding);
    writeFileSync(
      join(directory, 'docs/user/settings.md'),
      '## Feature previews\nNo table.\n',
    );
    const missing = run(directory);
    expect(missing.status).toBe(1);
    expect(missing.output).toContain(
      'missing four-column offered previews table',
    );
  });

  it('accepts a complete lifecycle record and rejects a missing or stale one', () => {
    const passing = run(fixture(binding));
    expect(passing.status, passing.output).toBe(0);

    const missing = run(
      fixture(binding, ['example-preview'], registryFixture, []),
    );
    expect(missing.status).toBe(1);
    expect(missing.output).toContain(
      "Missing lifecycle record config/feature-previews/example-preview.json for bound preview 'example-preview'",
    );

    const stale = run(
      fixture(binding, ['example-preview'], registryFixture, [
        'example-preview',
        'retired-preview',
      ]),
    );
    expect(stale.status).toBe(1);
    expect(stale.output).toContain(
      'Stale lifecycle record config/feature-previews/retired-preview.json',
    );
  });

  it.each([
    {
      field: 'owner',
      value: 'octocat',
      message: 'owner must be a GitHub handle',
    },
    {
      field: 'introducedAt',
      value: '2026-13-01',
      message: 'introducedAt must be',
    },
    { field: 'reviewBy', value: undefined, message: 'reviewBy must be' },
    {
      field: 'promotionCriteria',
      value: 'two\nlines',
      message: 'promotionCriteria must be',
    },
    {
      field: 'extensions',
      value: undefined,
      message: 'extensions must be an array',
    },
    { field: 'note', value: 'extra', message: "unknown field 'note'" },
  ])(
    'rejects lifecycle metadata with a bad $field',
    ({ field, value, message }) => {
      const directory = fixture(binding);
      writeLifecycle(
        directory,
        'example-preview',
        lifecycle({ [field]: value }),
      );
      const result = run(directory);
      expect(result.status).toBe(1);
      expect(result.output).toContain(
        'config/feature-previews/example-preview.json',
      );
      expect(result.output).toContain(message);
    },
  );

  it('fails on the day after reviewBy and names the three outcomes', () => {
    const directory = fixture(binding);
    const onTheDay = run(directory, ['--today=2027-01-15']);
    expect(onTheDay.status, onTheDay.output).toBe(0);
    expect(onTheDay.output).toContain(
      'reach reviewBy within 14 days: example-preview (2027-01-15)',
    );

    const expired = run(directory, ['--today=2027-01-16']);
    expect(expired.status).toBe(1);
    expect(expired.output).toContain(
      "Feature preview 'example-preview' passed its reviewBy date 2027-01-15",
    );
    expect(expired.output).toContain(
      'promote it (remove the flag), remove it, or extend reviewBy',
    );
  });

  it('caps the first window and each extension at 60 days', () => {
    const directory = fixture(binding);
    writeLifecycle(
      directory,
      'example-preview',
      lifecycle({ introducedAt: '2026-12-15', reviewBy: '2027-02-15' }),
    );
    const firstWindow = run(directory);
    expect(firstWindow.status).toBe(1);
    expect(firstWindow.output).toContain(
      'first review window ends more than 60 days after introducedAt',
    );

    writeLifecycle(
      directory,
      'example-preview',
      lifecycle({
        reviewBy: '2027-04-01',
        extensions: [
          {
            grantedAt: '2027-01-10',
            from: '2027-01-15',
            to: '2027-04-01',
            reason: 'Waiting on the provider qualification run.',
          },
        ],
      }),
    );
    const extension = run(directory, ['--today=2027-01-20']);
    expect(extension.status).toBe(1);
    expect(extension.output).toContain(
      'extensions[0] extends more than 60 days past grantedAt',
    );
  });

  it('accepts a reasoned extension and refuses a third one', () => {
    const directory = fixture(binding);
    const extension = (from: string, to: string) => ({
      grantedAt: from,
      from,
      to,
      reason: 'Waiting on the provider qualification run.',
    });
    writeLifecycle(
      directory,
      'example-preview',
      lifecycle({
        reviewBy: '2027-02-10',
        extensions: [extension('2027-01-15', '2027-02-10')],
      }),
    );
    const extended = run(directory, ['--today=2027-01-20']);
    expect(extended.status, extended.output).toBe(0);

    writeLifecycle(
      directory,
      'example-preview',
      lifecycle({
        reviewBy: '2027-02-10',
        extensions: [
          { ...extension('2027-01-15', '2027-02-10'), reason: 'later' },
        ],
      }),
    );
    const unexplained = run(directory, ['--today=2027-01-20']);
    expect(unexplained.status).toBe(1);
    expect(unexplained.output).toContain(
      'extensions[0] needs a written reason',
    );

    writeLifecycle(
      directory,
      'example-preview',
      lifecycle({
        reviewBy: '2027-04-10',
        extensions: [
          extension('2027-01-15', '2027-02-10'),
          extension('2027-02-10', '2027-03-10'),
          extension('2027-03-10', '2027-04-10'),
        ],
      }),
    );
    const third = run(directory, ['--today=2027-03-20']);
    expect(third.status).toBe(1);
    expect(third.output).toContain(
      'has 3 extensions; at most 2 are allowed, so promote or remove it',
    );
  });

  it('lists every quoted consumer of a preview without checking the repository', () => {
    const result = run(root, ['--inventory=fleet-consumer-probes']);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain(
      "Feature preview inventory for 'fleet-consumer-probes'",
    );
    expect(result.output).toMatch(/Lifecycle: \{"owner":"@/);
    expect(result.output).toMatch(/^server runtime and services \(\d+\)/m);
    expect(result.output).toMatch(/^user docs row \(\d+\)/m);
    expect(result.output).toMatch(/^test \(\d+\)/m);

    const invalid = run(root, ['--inventory=Not_An_Id']);
    expect(invalid.status).toBe(1);
    expect(invalid.output).toContain('is not a kebab-case preview id');
  });
});
