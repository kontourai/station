import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { loadPublicDocs } from '../build-github-pages.mjs';
import {
  renderWhatsNewMarkdown,
  selectWhatsNewSlices,
  WHATS_NEW_SLICE_LIMIT,
} from '../deploy-ledger.mjs';
import { spawnSyncBounded } from '../lib/bounded-capture.mjs';

/**
 * docs/user/whats-new.md is generated from the deploy ledger. The check
 * fails when the page drifts, and the renderer keeps one slice per ship
 * commit even when several channels publish it.
 */

const repoRoot = resolve(import.meta.dirname, '../..');
const script = join(repoRoot, 'scripts/whats-new-page.mjs');
const makeTempDir = trackTempDirs();
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

function entry(overrides: Record<string, unknown> = {}) {
  return {
    timestampUtc: '2026-12-12T03:00:00Z',
    channel: 'nightly-desktop',
    version: '0.2.0-nightly.20261212',
    sha: SHA_A,
    changelog: {
      previousSha: 'c'.repeat(40),
      groups: {
        feat: [
          '[#1](https://github.com/kontourai/station/pull/1) feat(tasks): keep the revision',
        ],
        fix: [
          '[#2](https://github.com/kontourai/station/pull/2) fix(ui): keep the chip',
        ],
        ci: [
          '[#3](https://github.com/kontourai/station/pull/3) ci: keep the workflow',
        ],
        docs: [],
        other: [],
      },
      note: null,
      commitCount: 3,
    },
    ...overrides,
  };
}

function runPage(args: string[], directory: string) {
  const result = spawnSyncBounded(process.execPath, [script, ...args], {
    cwd: directory,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  });
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe("What's new projection", () => {
  test('shows only public CLI fallback reasons until the apps ship', () => {
    const reason = 'Command line only; no app this time: GitHub had no Mac';
    const cli = entry({
      channel: 'nightly-npm',
      notes: ['private diagnostics', reason],
    });
    const page = (entries: ReturnType<typeof entry>[]) =>
      renderWhatsNewMarkdown({ entries, githubRepo: 'kontourai/station' });
    expect(page([cli])).toContain(reason);
    expect(page([cli])).not.toContain('private diagnostics');
    expect(page([entry(), cli])).not.toContain(reason);
    expect(page([entry({ notes: [reason] })])).not.toContain(reason);
    expect(
      page([
        entry({
          channel: 'nightly-npm',
          notes: ['Command line only. The macOS build failed.'],
        }),
      ]),
    ).not.toContain('GitHub had no Mac');
  });

  test('collapses channels that shipped the same commit and the same lines', () => {
    const desktop = entry();
    const android = entry({
      channel: 'nightly-android',
      version: '0.2.0-nightly.20261212',
    });
    const slices = selectWhatsNewSlices([android, desktop]);
    expect(slices).toHaveLength(1);
    expect(slices[0]?.channels).toEqual([
      { channel: 'nightly-android', version: '0.2.0-nightly.20261212' },
      { channel: 'nightly-desktop', version: '0.2.0-nightly.20261212' },
    ]);
    const page = renderWhatsNewMarkdown({
      entries: [android, desktop],
      githubRepo: 'kontourai/station',
    });
    expect(page).toContain('Nightly for Android `0.2.0-nightly.20261212`');
    expect(page).toContain('Nightly desktop `0.2.0-nightly.20261212`');
    expect(page).toContain(
      `[\`aaaaaaa\`](https://github.com/kontourai/station/commit/${SHA_A})`,
    );
    expect(page).toContain('### Features');
    expect(page).toContain(
      '- [#1](https://github.com/kontourai/station/pull/1) feat(tasks): keep the revision',
    );
    expect(page).toContain('### Fixes');
    expect(page).not.toContain('ci: keep the workflow');
    expect(page.match(/## 2026-12-12/g)).toHaveLength(1);
  });

  test('keeps a same-sha channel whose feature lines differ, and skips notes', () => {
    const desktop = entry();
    const npm = entry({
      channel: 'nightly-npm',
      version: '0.13.0-nightly.20261212',
      changelog: {
        previousSha: 'd'.repeat(40),
        groups: {
          feat: [
            '[#9](https://github.com/kontourai/station/pull/9) feat(tasks): a shorter slice',
          ],
          fix: [],
          ci: [],
          docs: [],
          other: [],
        },
        note: null,
        commitCount: 1,
      },
    });
    const companion = entry({
      channel: 'nightly-npm',
      version: '0.2.0-nightly.20261212',
      sha: SHA_B,
      changelog: {
        previousSha: null,
        groups: { feat: [], fix: [], ci: [], docs: [], other: [] },
        note: 'Changelog slice omitted: same-sha companion',
        commitCount: 0,
      },
    });
    const slices = selectWhatsNewSlices([companion, npm, desktop]);
    expect(slices.map((slice) => slice.sha)).toEqual([SHA_A, SHA_A]);
    expect(slices[0]?.channels[0]?.channel).toBe('nightly-npm');
    expect(slices[1]?.channels[0]?.channel).toBe('nightly-desktop');
  });

  test('stops at eight slices and still attaches a later channel to an earlier one', () => {
    const entries = Array.from(
      { length: WHATS_NEW_SLICE_LIMIT + 1 },
      (_, index) =>
        entry({
          sha: `${index.toString(16).padStart(40, '0')}`,
          timestampUtc: `2026-12-${String(12 - (index % 9)).padStart(2, '0')}T00:00:00Z`,
          version: `0.2.0-nightly.${index}`,
        }),
    );
    const lateTwin = entry({
      channel: 'nightly-android',
      version: '0.2.0-nightly.android',
      sha: entries[0]?.sha,
    });
    const slices = selectWhatsNewSlices([lateTwin, ...entries]);
    expect(slices).toHaveLength(WHATS_NEW_SLICE_LIMIT);
    expect(slices[0]?.channels.map((channel) => channel.channel)).toEqual([
      'nightly-android',
      'nightly-desktop',
    ]);
    expect(
      slices.some((slice) => slice.sha === entries[WHATS_NEW_SLICE_LIMIT]?.sha),
    ).toBe(false);
  });

  test('says when a slice records workflow and maintenance changes', () => {
    const page = renderWhatsNewMarkdown({
      entries: [
        entry({
          changelog: {
            previousSha: 'c'.repeat(40),
            groups: {
              feat: [],
              fix: [],
              ci: ['ci: refresh'],
              docs: [],
              other: [],
            },
            note: null,
            commitCount: 1,
          },
        }),
      ],
      githubRepo: 'kontourai/station',
    });
    expect(page).toContain(
      'This slice records workflow and maintenance changes. The [deploy ledger](https://github.com/kontourai/station/blob/main/docs/reference/deploy-ledger.md) keeps the full row.',
    );
    expect(page).not.toContain('### Features');
    expect(page).not.toContain('ci: refresh');
  });

  test('renders twice to the same bytes', () => {
    const entries = [entry()];
    const page = renderWhatsNewMarkdown({
      entries,
      githubRepo: 'kontourai/station',
    });
    expect(page).toBe(
      renderWhatsNewMarkdown({ entries, githubRepo: 'kontourai/station' }),
    );
    expect(page.endsWith('\n')).toBe(true);
    expect(page.endsWith('\n\n')).toBe(false);
  });
});

describe("what's new page check", () => {
  test('accepts this repository', () => {
    const result = runPage(['--check'], repoRoot);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toMatch(/What's new page matches the deploy ledger/);
  });

  test('the CLI and Pages admission reject drift and accept regeneration', async () => {
    const directory = makeTempDir('station-whats-new-');
    const ledger = join(directory, 'docs/reference/deploy-ledger.json');
    mkdirSync(dirname(ledger), { recursive: true });
    writeFileSync(ledger, `${JSON.stringify([entry()], null, 2)}\n`);
    const page = join(directory, 'docs/user/whats-new.md');
    mkdirSync(dirname(page), { recursive: true });
    writeFileSync(page, "# What's new\n\nHand edited.\n");
    const manifestPath = join(directory, 'public-docs.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: 1,
        documents: [{ source: 'user/whats-new.md', section: 'Start Here' }],
      }),
    );
    const admit = () =>
      loadPublicDocs({
        root: join(directory, 'docs'),
        manifestPath,
        isTracked: () => true,
      });
    await expect(admit()).rejects.toThrow("What's new page is stale");
    const stale = runPage(['--check', directory], directory);
    expect(stale.status, stale.output).toBe(1);
    expect(stale.output).toMatch(/What's new page is stale/);
    const written = runPage(['--write', directory], directory);
    expect(written.status, written.output).toBe(0);
    const fresh = runPage(['--check', directory], directory);
    expect(fresh.status, fresh.output).toBe(0);
    expect(readFileSync(page, 'utf8')).toContain('Nightly desktop');
    await expect(admit()).resolves.toHaveLength(1);
    writeFileSync(ledger, '[]\n');
    await expect(admit()).rejects.toThrow("What's new page is stale");
  });
});
