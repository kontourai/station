import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { scaleLivenessMs } from '../lib/liveness-scale.mjs';
import { spawnSync } from './helpers/test-process.js';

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
  const result = spawnSync(process.execPath, [script, ...args, directory], {
    cwd: directory,
    encoding: 'utf8',
    windowsHide: true,
    timeout: scaleLivenessMs(30_000),
  });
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
  writeFixture(directory, source, ids, registrySource, lifecycleIds);
  return directory;
}

function writeFixture(
  directory: string,
  source: string,
  ids: string[],
  registrySource = registryFixture,
  lifecycleIds = ids,
) {
  rmSync(join(directory, 'config/feature-previews'), {
    recursive: true,
    force: true,
  });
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
    const result = run(root, ['--inventory=chat-workspace']);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain(
      "Feature preview inventory for 'chat-workspace'",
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

describe('feature preview budget', () => {
  const previewIds = (count: number, prefix = 'budget') =>
    Array.from({ length: count }, (_, i) => `${prefix}-preview-${i + 1}`);
  const bindings = (ids: string[]) =>
    [
      importRegistry,
      "const featurePreviews = new Registry('/unused', {} as never);",
      ...ids.map(
        (id) =>
          `featurePreviews.bind({ id: '${id}', label: 'Example', description: 'Example' });`,
      ),
    ].join('\n');

  function git(directory: string, args: string[]) {
    const result = spawnSync(
      'git',
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: directory, encoding: 'utf8', windowsHide: true },
    );
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  }

  /** Commits `ids` as origin/main, the merge base of the working tree. */
  function mainWith(ids: string[]) {
    const directory = fixture(bindings(ids), ids);
    git(directory, ['init', '-q', '-b', 'work']);
    git(directory, ['add', '-A']);
    git(directory, ['commit', '-q', '-m', 'main']);
    git(directory, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    return directory;
  }

  const offer = (directory: string, ids: string[]) =>
    writeFixture(directory, bindings(ids), ids);

  it('above the cap, an added preview fails until the same change retires one', () => {
    const base = previewIds(16);
    const directory = mainWith(base);
    const unchanged = run(directory);
    expect(unchanged.status, unchanged.output).toBe(0);
    expect(unchanged.output).toContain('Preview budget: 16 offered');

    offer(directory, [...base, 'new-preview']);
    const added = run(directory);
    expect(added.status).toBe(1);
    expect(added.output).toContain('17 previews are offered, 1 more than at');
    expect(added.output).toContain('must retire one in the same change');

    offer(directory, [...base.slice(1), 'new-preview']);
    const swapped = run(directory);
    expect(swapped.status, swapped.output).toBe(0);

    offer(directory, base.slice(2));
    const retired = run(directory);
    expect(retired.status, retired.output).toBe(0);
  });

  it('allows additions up to the cap and refuses one past it', () => {
    const directory = mainWith(previewIds(14));
    offer(directory, previewIds(15));
    const atCap = run(directory);
    expect(atCap.status, atCap.output).toBe(0);
    expect(atCap.output).toContain('Preview budget: 15 of 15 offered.');

    git(directory, ['add', '-A']);
    git(directory, ['commit', '-q', '-m', 'at the cap']);
    git(directory, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    offer(directory, previewIds(16));
    const pastCap = run(directory);
    expect(pastCap.status).toBe(1);
    expect(pastCap.output).toContain('over the cap of 15');
  });

  it('compares against the merge base, so a retirement on main after the branch was cut reads as no addition', () => {
    const base = previewIds(16);
    const directory = mainWith(base);
    // main retires a preview after this branch was cut.
    git(directory, ['checkout', '-q', '-b', 'main-tip']);
    offer(directory, base.slice(1));
    git(directory, ['add', '-A']);
    git(directory, ['commit', '-q', '-m', 'retire one']);
    git(directory, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    git(directory, ['checkout', '-q', 'work']);
    const branch = run(directory);
    expect(branch.status, branch.output).toBe(0);

    offer(directory, [...base, 'new-preview']);
    const added = run(directory);
    expect(added.status).toBe(1);
    expect(added.output).toContain('1 more than at');
  });

  it('fails closed above the cap when there is no merge base to compare against', () => {
    const ids = previewIds(16);
    const result = run(fixture(bindings(ids), ids));
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      'the merge base with origin/main cannot be found',
    );
  });
});

/**
 * A retired preview that source still reads (2026-12-24): the class of the
 * breaks a text-clean merge of main hid. Each case starts from a passing
 * fixture with `old-preview` retired.
 */
describe('retired preview reads', () => {
  function withRetired(files: Record<string, string>) {
    const directory = fixture(binding);
    const write = (path: string, content: string) => {
      mkdirSync(dirname(join(directory, path)), { recursive: true });
      writeFileSync(join(directory, path), content);
    };
    write(
      'config/retired-feature-previews.json',
      `${JSON.stringify({
        retiredOn: '2026-12-21',
        previews: [{ id: 'old-preview', selector: 'oldPreview' }],
      })}\n`,
    );
    for (const [path, content] of Object.entries(files)) write(path, content);
    return run(directory);
  }

  it('passes when nothing reads a retired preview', () => {
    const result = withRetired({
      'src-ui/src/agent-slug.ts': "export const agent = 'old-preview';",
    });
    expect(result.status, result.output).toBe(0);
  });

  it('fails on a source read of a retired preview, which reads as off', () => {
    const result = withRetired({
      'src-ui/src/reader.ts':
        "export const on = (flags: Set<string>) => flags.has('old-preview');",
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      "src-ui/src/reader.ts:1 reads the retired preview 'old-preview' (has(…)), which the catalog no longer lists",
    );
    // Each failure says what to read instead.
    expect(result.output).toContain(
      "If it became a setting, read the setting (booleanSettingSwitch(config, '<key>')). If only some hosts serve it, read a capability flag from src-server/capabilities/station-capability-flags.ts. If it is on everywhere, delete the check and keep the feature. See docs/guides/feature-previews.md#retired-previews.",
    );
  });

  it('names the setting a retired preview became, including one it absorbed', () => {
    const lift = `export const RETIRED_PREVIEW_SETTINGS = [
  { previewId: 'other-preview', settingKey: 'oldSetting', absorbs: ['old-preview'] },
];`;
    const result = withRetired({
      'src-server/services/feature-previews/retired-preview-choices.ts': lift,
      'src-server/runtime/wire.ts':
        'export const wire = (context: { featurePreviews: Record<string, unknown> }) => context.featurePreviews.oldPreview;',
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      "src-server/runtime/wire.ts:1 reads featurePreviews.oldPreview, the selector of the retired preview 'old-preview', which the registry no longer has. It became the `oldSetting` setting: read the setting instead (booleanSettingSwitch(config, 'oldSetting') on the server). See docs/guides/feature-previews.md#retired-previews.",
    );
  });

  it('follows an exported constant to the retired id', () => {
    const result = withRetired({
      'src-ui/src/ids.ts': "export const OLD_PREVIEW = 'old-preview';",
      'src-ui/src/reader.ts': `import { OLD_PREVIEW } from './ids';
export const on = (previews: { id: string; enabled: boolean }[]) =>
  previews.some((preview) => preview.id === OLD_PREVIEW && preview.enabled);`,
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      "src-ui/src/reader.ts:3 reads the retired preview 'old-preview' (.id comparison)",
    );
  });

  it('passes the same read in an allowlisted file', () => {
    const result = withRetired({
      'src-server/services/feature-previews/retired-preview-choices.ts':
        "export const on = (flags: Set<string>) => flags.has('old-preview');",
    });
    expect(result.status, result.output).toBe(0);
  });

  it('passes a read of a retired preview the catalog still serves', () => {
    const result = withRetired({
      'src-server/runtime/serve.ts': `export function serve(previews: { keepGraduated(entry: object): void }) {
  previews.keepGraduated({ id: 'old-preview', label: 'Old', description: 'Served here.' });
}`,
      'src-ui/src/reader.ts':
        "export const on = (flags: Set<string>) => flags.has('old-preview');",
    });
    expect(result.status, result.output).toBe(0);
  });

  it('fails on a featurePreviews selector of a retired preview', () => {
    const result = withRetired({
      'src-server/runtime/wire.ts':
        'export const wire = (context: { featurePreviews: Record<string, unknown> }) => context.featurePreviews.oldPreview;',
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      "src-server/runtime/wire.ts:1 reads featurePreviews.oldPreview, the selector of the retired preview 'old-preview'",
    );
  });

  it('fails on changing a retired preview, unless a test expects the refusal', () => {
    const changed = withRetired({
      'src-server/runtime/knob.test.ts':
        "export const knob = (registry: { setEnabled(id: string, on: boolean): Promise<unknown> }) => registry.setEnabled('old-preview', true);",
    });
    expect(changed.status).toBe(1);
    expect(changed.output).toContain(
      "src-server/runtime/knob.test.ts:1 changes the retired preview 'old-preview' (setEnabled(…))",
    );
    const refused = withRetired({
      'src-server/runtime/refusal.test.ts': `declare const expect: (value: unknown) => { rejects: { toThrow(): Promise<void> } };
export const refusal = (registry: { setEnabled(id: string, on: boolean): Promise<unknown> }) =>
  expect(registry.setEnabled('old-preview', true)).rejects.toThrow();`,
    });
    expect(refused.status, refused.output).toBe(0);
  });

  it('fails on binding a retired preview with the registry entry shape', () => {
    const result = withRetired({
      'src-server/runtime/bind.ts': `export function wire(registry: { bind(entry: object): void }) {
  registry.bind({ id: 'old-preview', label: 'Old', description: 'Bound again.' });
}`,
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      "src-server/runtime/bind.ts:2 changes the retired preview 'old-preview' (bind({ id }))",
    );
  });

  it("passes a test's older build that binds and saves a retired choice, but not either alone", () => {
    const olderBuild = `export async function savedHome(older: {
  bind(entry: object): void;
  setEnabled(id: string, on: boolean): Promise<unknown>;
}) {
  older.bind({ id: 'old-preview', label: 'Old', description: 'Before it retired.' });
  await older.setEnabled('old-preview', true);
}`;
    const saved = withRetired({
      'src-server/services/__tests__/saved-home.test.ts': olderBuild,
    });
    expect(saved.status, saved.output).toBe(0);
    // The same pair outside a test binds the real registry.
    const source = withRetired({
      'src-server/services/saved-home.ts': olderBuild,
    });
    expect(source.status).toBe(1);
    expect(source.output).toContain(
      "src-server/services/saved-home.ts:5 changes the retired preview 'old-preview' (bind({ id }))",
    );
    // A set on a registry the test did not bind is still a change.
    const unbound = withRetired({
      'src-server/services/__tests__/unbound.test.ts': `export async function savedHome(
  older: { bind(entry: object): void },
  real: { setEnabled(id: string, on: boolean): Promise<unknown> },
) {
  older.bind({ id: 'old-preview', label: 'Old', description: 'Before it retired.' });
  await real.setEnabled('old-preview', true);
}`,
    });
    expect(unbound.status).toBe(1);
    expect(unbound.output).toContain(
      "src-server/services/__tests__/unbound.test.ts:6 changes the retired preview 'old-preview' (setEnabled(…))",
    );
  });

  it('fails on a catalog entry that lists a retired preview as on everywhere', () => {
    const result = withRetired({
      'src-server/routes/system/feature-previews.ts': `const GRADUATED_PREVIEWS = [
  { id: 'old-preview', label: 'Old', description: 'On for everyone.' },
];
export const catalog = GRADUATED_PREVIEWS;`,
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      "lists the retired preview 'old-preview' as on everywhere. Delete the entry, and delete every check that reads it so the feature stays on (owner rule 15).",
    );
  });

  it('fails closed on a catalog id it cannot resolve', () => {
    const result = withRetired({
      'src-server/runtime/serve.ts': `export function serve(previews: { keepGraduated(entry: object): void }, id: string) {
  previews.keepGraduated({ id, label: 'Unknown', description: 'Unresolved.' });
}`,
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      "src-server/runtime/serve.ts:2 lists a catalog entry whose id 'id' cannot be resolved to a string, so the check cannot tell which preview it serves. Name the id with a string literal or an exported string constant.",
    );
  });
});
