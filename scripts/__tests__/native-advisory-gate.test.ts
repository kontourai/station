import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { load } from 'js-yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { execFileSyncBounded } from '../lib/bounded-capture.mjs';
import { auditNative } from '../native-advisory-gate.mjs';

const temp = trackTempDirs();
const desktop = 'src-desktop/Cargo.lock';
const android = 'patches/android-native-keyring-store/Cargo.lock';
const checksum = 'd'.repeat(64);
const date = '2026-12-01T00:00:00Z';
const lock = `# Generated
version = 4

[[package]]
name = "sample"
version = "1.0.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
checksum = "${checksum}"
`;
function repository(files: Record<string, string>) {
  const root = temp('native-gate-');
  const git = (...args: string[]) =>
    execFileSyncBounded('git', args, {
      cwd: root,
      encoding: 'utf8',
      timeout: 10000,
      env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    }).trim();
  git('init', '-q');
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  git('add', '.');
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.test',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'fixture',
  );
  return { root, sha: git('rev-parse', 'HEAD') };
}

function fixture(
  mode: string,
  files: Record<string, string> = { [desktop]: lock, [android]: lock },
) {
  vi.spyOn(Date, 'now').mockReturnValue(
    Date.parse(
      mode === 'stale' ? '2026-12-10T00:00:00Z' : '2026-12-01T01:00:00Z',
    ),
  );
  const source = repository({
    ...files,
    '.cargo/audit.toml': 'invalid candidate policy',
  });
  const policy = repository({ policy: 'trusted' });
  const db = repository({ advisory: 'fixture' });
  const options = {
    sourceRoot: source.root,
    sourceSha: source.sha,
    policyRoot: policy.root,
    policySha: policy.sha,
  };
  let count = 0;
  const run = vi.fn((_scanner: string, home: string, bytes: Buffer) => {
    count++;
    if (bytes.toString() !== lock) throw new Error('Unexpected scanner bytes');
    cpSync(db.root, join(home, 'advisory-db'), { recursive: true });
    const cache = join(
      home,
      'registry/index/index.crates.io-test/.cache/sa/mp',
    );
    mkdirSync(cache, { recursive: true });
    const yanked = mode === 'yanked' && count === 2;
    const vulnerable = mode === 'vulnerable' && count === 1;
    const unsound = mode === 'unsound';
    const entry = {
      name: 'sample',
      vers: '1.0.0',
      cksum: mode === 'checksum' ? 'e'.repeat(64) : checksum,
      yanked: yanked || mode === 'yank-mismatch',
    };
    if (mode !== 'missing-index')
      writeFileSync(
        join(cache, 'sample'),
        `etag\x001.0.0\0${JSON.stringify(entry)}\0`,
      );
    const item = {
      package: { name: 'sample', version: '1.0.0' },
      advisory: { id: 'RUSTSEC-2026-0001' },
    };
    const kind = yanked ? 'yanked' : unsound ? 'unsound' : 'unmaintained';
    const report = {
      database: {
        'advisory-count': 1,
        'last-commit': mode === 'wrong-revision' ? 'a'.repeat(40) : db.sha,
        'last-updated': date,
      },
      lockfile: { 'dependency-count': mode === 'partial' ? 2 : 1 },
      settings: {
        ignore: [],
        target_arch: [],
        target_os: mode === 'filtered' ? ['linux'] : [],
        severity: null,
        informational_warnings: ['notice', 'unsound', 'unmaintained'],
      },
      vulnerabilities: {
        count: vulnerable ? 1 : 0,
        found: vulnerable,
        list: vulnerable ? [item] : [],
      },
      warnings: { [kind]: [{ ...item, kind }] },
    };
    return {
      pid: 1,
      signal: null,
      output: [],
      status:
        vulnerable || yanked || unsound || mode === 'unexpected-exit' ? 1 : 0,
      stderr: mode === 'registry-error' ? 'index unavailable' : '',
      stdout: mode === 'malformed' ? '{' : JSON.stringify(report),
    };
  });
  return {
    options,
    services: { install: () => 'scanner', remote: () => db.sha, run },
  };
}

afterEach(() => vi.restoreAllMocks());
describe('trusted native advisory decision', () => {
  it('uses both committed blobs and independent policy, retaining maintenance warnings', () => {
    const { options, services } = fixture('clean');
    writeFileSync(
      join(options.sourceRoot, android),
      'working copy is not the candidate',
    );
    const result = auditNative(options, services);
    expect(result).toMatchObject({
      status: 'PASS',
      passed: true,
      scanCompleted: true,
      sourceSha: options.sourceSha,
      policySha: options.policySha,
      revision: services.remote(),
    });
    expect(result.locks).toMatchObject(
      [desktop, android].map((path) => ({
        path,
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        registry: { checked: 1, yanked: [] },
        maintenance: [{ kind: 'unmaintained' }],
      })),
    );
    expect(services.run).toHaveBeenCalledTimes(2);
  });
  it.each(['sourceSha', 'policySha'] as const)(
    'rejects a mismatched %s before downloading tools',
    (key) => {
      const { options, services } = fixture('clean');
      expect(
        auditNative({ ...options, [key]: 'a'.repeat(40) }, services),
      ).toMatchObject({
        status: 'NOT_VERIFIED',
        reason: 'Checkout identity mismatch',
      });
      expect(services.run).not.toHaveBeenCalled();
    },
  );
  it.each(['vulnerable', 'unsound', 'yanked'])(
    'reports %s as a completed blocking decision',
    (mode) => {
      const { options, services } = fixture(mode);
      const result = auditNative(options, services);
      expect(result).toMatchObject({
        status: 'FINDINGS',
        passed: false,
        scanCompleted: true,
      });
      expect(services.run).toHaveBeenCalledTimes(2);
      if (mode === 'yanked')
        expect(result.locks[1]).toMatchObject({
          registry: { yanked: ['sample@1.0.0'] },
        });
      else
        expect(result.locks[0]).toMatchObject({
          findings: [{ id: 'RUSTSEC-2026-0001' }],
        });
    },
  );
  it.each([
    ['stale', 'Stale or unverified RustSec database'],
    ['wrong-revision', 'Stale or unverified RustSec database'],
    ['partial', 'Incomplete RustSec coverage'],
    ['filtered', 'Incomplete RustSec coverage'],
    ['malformed', 'Malformed RustSec report'],
    ['registry-error', 'Scanner or registry error'],
    ['missing-index', 'Incomplete crates.io index'],
    ['checksum', 'Invalid registry evidence'],
    ['unexpected-exit', 'Inconsistent scanner exit'],
    ['yank-mismatch', 'Inconsistent yank evidence'],
  ])('refuses %s evidence even when findings are empty', (mode, reason) => {
    const { options, services } = fixture(mode);
    expect(auditNative(options, services)).toMatchObject({
      status: 'NOT_VERIFIED',
      passed: false,
      scanCompleted: false,
      reason,
    });
    expect(services.run).toHaveBeenCalledOnce();
  });
  it.each<Record<string, string>>([
    { [desktop]: lock },
    { [desktop]: 'invalid', [android]: lock },
    { [desktop]: lock.replace('registry+', 'git+'), [android]: lock },
  ])(
    'refuses missing, malformed or unsupported inputs before scanning',
    (files) => {
      const { options, services } = fixture('clean', files);
      expect(auditNative(options, services)).toMatchObject({
        status: 'NOT_VERIFIED',
        scanCompleted: false,
      });
      expect(services.run).not.toHaveBeenCalled();
    },
  );
});

type Step = {
  run?: string;
  uses?: string;
  with?: Record<string, string>;
  if?: string;
  env?: Record<string, string>;
};
function jobs(name: string) {
  return (
    load(readFileSync(`.github/workflows/${name}.yml`, 'utf8')) as {
      jobs: Record<
        string,
        { steps: Step[]; needs?: string; outputs?: Record<string, string> }
      >;
    }
  ).jobs;
}
it('requires the same trusted native decision on schedule and before release installation', () => {
  const release = jobs('release-advisory');
  const scheduled = jobs('dependency-advisory').audit;
  expect(release.audit.needs).toBe('native');
  expect(release.native.outputs?.policy_sha).toBe(
    `\${{ steps.policy.outputs.sha }}`,
  );
  expect(release.native.steps.map((step) => step.run).join(' ')).not.toContain(
    'dependencies:ci',
  );
  expect(
    release.native.steps.find((step) => step.with?.path === 'candidate')?.with,
  ).toMatchObject({
    ref: `\${{ inputs.source_sha }}`,
    'persist-credentials': false,
  });
  for (const job of [release.native, scheduled]) {
    const gate = job.steps.find((step) =>
      step.run?.includes('native-advisory-gate.mjs'),
    );
    expect(gate?.run).toContain('"$RUNNER_TEMP/native-advisory.json"');
    expect(gate).not.toHaveProperty('continue-on-error');
    expect(
      job.steps.find(
        (step) =>
          step.with?.path === `\${{ runner.temp }}/native-advisory.json`,
      ),
    ).toMatchObject({ if: 'always()', with: { 'if-no-files-found': 'error' } });
    if (job === scheduled) expect(gate?.if).toBe('!cancelled()');
    else {
      expect(gate?.if).toBeUndefined();
      expect(gate?.env).toEqual({
        RELEASE_SHA: `\${{ inputs.source_sha }}`,
        POLICY_SHA: `\${{ steps.policy.outputs.sha }}`,
      });
      expect(gate?.run).toContain(
        'node release-policy/scripts/native-advisory-gate.mjs "$GITHUB_WORKSPACE/candidate" "$RELEASE_SHA" "$POLICY_SHA"',
      );
    }
  }
});
