import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { changelogEntry } from '../publish-package-releases.mjs';

const root = resolve(import.meta.dirname, '../..');
const workflows = join(root, '.github/workflows');

describe('package releases', () => {
  const tempDir = trackTempDirs();

  /** Runs the script with a `gh` that knows `existing` and records the rest. */
  function publish(published: unknown, existing: string[] = []) {
    const directory = tempDir('station-package-releases-');
    const log = join(directory, 'gh.log');
    const bin = join(directory, 'bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/sh
if [ "$2" = view ]; then
  case " ${existing.join(' ')} " in *" $3 "*) exit 0 ;; *) exit 1 ;; esac
fi
printf '%s\\n' "$*" >>'${log}'
cat >'${directory}/notes'
`,
    );
    chmodSync(join(bin, 'gh'), 0o755);
    const result = spawnSync(
      process.execPath,
      [
        join(root, 'scripts/publish-package-releases.mjs'),
        '--repository',
        'kontourai/station',
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH ?? ''}`,
          PUBLISHED_PACKAGES: JSON.stringify(published),
        },
      },
    );
    return {
      result,
      calls: existsSync(log)
        ? readFileSync(log, 'utf8').trim().split('\n')
        : [],
      notes: () => readFileSync(join(directory, 'notes'), 'utf8'),
    };
  }

  it('creates each missing release on its existing tag, never as the latest one', () => {
    const { result, calls, notes } = publish(
      [
        { name: '@kontourai/station-shared', version: '0.8.0' },
        { name: '@kontourai/station-sdk', version: '0.8.0' },
      ],
      ['@kontourai/station-shared@0.8.0'],
    );
    expect(result.status, result.stderr).toBe(0);
    expect(calls).toEqual([
      'release create @kontourai/station-sdk@0.8.0 --repo kontourai/station --verify-tag --title @kontourai/station-sdk@0.8.0 --notes-file - --latest=false',
    ]);
    expect(notes()).toBe(
      changelogEntry(
        readFileSync(join(root, 'packages/sdk/CHANGELOG.md'), 'utf8'),
        '0.8.0',
      ),
    );
    expect(notes()).not.toBe('');
  });

  it('fails for a package or version it cannot describe', () => {
    for (const unknown of [
      { name: '@kontourai/no-such-package', version: '1.0.0' },
      { name: '@kontourai/station-sdk', version: '999.0.0' },
    ]) {
      const { result, calls } = publish([unknown]);
      expect(result.status).not.toBe(0);
      expect(calls).toEqual([]);
    }
  });

  it('reads one version from a changelog', () => {
    const changelog = '# name\n\n## 1.1.0\n\nnew\n\n## 1.0.0\n\nold\n';
    expect(changelogEntry(changelog, '1.1.0')).toBe('new');
    expect(changelogEntry(changelog, '1.0.0')).toBe('old');
    expect(changelogEntry(changelog, '1.0')).toBeNull();
  });
});

describe('the repository’s latest release', () => {
  type Step = {
    uses?: string;
    run?: string;
    with?: Record<string, unknown>;
  };
  const steps = readdirSync(workflows)
    .filter((name) => /\.ya?ml$/.test(name))
    .flatMap((name) => {
      const { jobs } = load(readFileSync(join(workflows, name), 'utf8')) as {
        jobs: Record<string, { steps?: Step[] }>;
      };
      return Object.values(jobs).flatMap((job) =>
        (job.steps ?? []).map((step) => ({ name, step })),
      );
    });
  /** Commands with their continuation lines joined. */
  const commands = [
    ...steps.flatMap(({ name, step }) =>
      (step.run ?? '').split(/(?<!\\)\n/).map((line) => ({ name, line })),
    ),
    ...readdirSync(join(root, 'scripts'))
      .filter((name) => name.endsWith('.sh'))
      .flatMap((name) =>
        readFileSync(join(root, 'scripts', name), 'utf8')
          .split(/(?<!\\)\n/)
          .map((line) => ({ name, line })),
      ),
  ];

  it('is only ever set by the publication of a Stable release', () => {
    const latest = commands.filter(({ line }) =>
      /gh release .*--latest(?!=false)/.test(line),
    );
    expect(latest.map(({ name }) => name)).toEqual([
      'publish-mobile-feed-transaction.sh',
    ]);
    expect(latest[0].line).toContain('--prerelease=false --latest');
  });

  it('is never left for GitHub to choose', () => {
    // A new public release becomes the latest one unless told otherwise.
    const created = commands.filter(({ line }) =>
      /^\s*gh release create/.test(line),
    );
    expect(created.length).toBeGreaterThan(0);
    for (const { name, line } of created)
      expect(line, name).toMatch(/--latest=false|--draft/);
    const changesets = steps.filter(({ step }) =>
      step.uses?.startsWith('changesets/action@'),
    );
    expect(changesets).toHaveLength(1);
    expect(changesets[0].step.with?.['create-github-releases']).toBe(false);
    expect(
      steps.filter(({ step }) =>
        step.run?.includes('scripts/publish-package-releases.mjs'),
      ),
    ).toHaveLength(1);
  });
});
