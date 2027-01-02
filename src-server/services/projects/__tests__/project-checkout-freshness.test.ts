import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { trackTempDirs } from '../../../__test-utils__/temp-dirs.js';
import * as gitExec from '../../../utils/git-exec.js';
import { createProjectCheckoutFreshnessReader } from '../project-checkout-freshness.js';

const temp = trackTempDirs();

const THRESHOLDS = { commits: 3, days: 3 };
const DAY_MS = 24 * 60 * 60 * 1000;
/** git records whole seconds. */
const whole = (date: Date) =>
  new Date(Math.floor(date.getTime() / 1000) * 1000).toISOString();

function git(cwd: string, args: string[], date?: Date): string {
  const stamp = date
    ? `@${Math.floor(date.getTime() / 1000)} +0000`
    : undefined;
  return gitExec
    .execGitSync(
      [
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        // A commit or fetch can start git's detached auto-maintenance, which
        // creates and removes `objects/maintenance.lock` while a test
        // snapshots `.git` (#6705). The reader under test runs only
        // read-only plumbing, which never starts maintenance.
        '-c',
        'gc.auto=0',
        '-c',
        'maintenance.auto=false',
        ...args,
      ],
      {
        cwd,
        encoding: 'utf-8',
        // The fixture's upstream is a local bare repository.
        hardening: { allowFileProtocol: true },
        ...(stamp
          ? { env: { GIT_AUTHOR_DATE: stamp, GIT_COMMITTER_DATE: stamp } }
          : {}),
      },
    )
    .toString()
    .trim();
}

/**
 * A bare upstream, a clone tracking its `main` (the Project's checkout), and
 * a second clone that pushes new work to the upstream.
 */
function fixture() {
  const root = temp('station-checkout-freshness-');
  const upstream = join(root, 'upstream.git');
  const checkout = join(root, 'checkout');
  const other = join(root, 'other');
  git(root, ['init', '-q', '--bare', '-b', 'main', upstream]);
  git(root, ['clone', '-q', upstream, other]);
  git(other, ['checkout', '-q', '-b', 'main']);
  git(other, ['commit', '-q', '--allow-empty', '-m', 'first']);
  git(other, ['push', '-q', 'origin', 'main']);
  git(root, ['clone', '-q', upstream, checkout]);
  const land = (count: number, date?: Date) => {
    for (let i = 0; i < count; i += 1)
      git(
        other,
        ['commit', '-q', '--allow-empty', '-m', `upstream ${i}`],
        date,
      );
    git(other, ['push', '-q', 'origin', 'main']);
  };
  return { root, upstream, checkout, other, land };
}

describe('project checkout freshness', () => {
  test('a checkout at its upstream is not stale and names its branch', async () => {
    const { checkout } = fixture();
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      status: 'not-stale',
      staleBecause: [],
      branch: 'main',
      upstream: 'origin/main',
      upstreamCommit: git(checkout, ['rev-parse', 'origin/main']),
      behind: 0,
      ahead: 0,
      thresholds: THRESHOLDS,
      updateCommand: `git -C ${process.platform === 'win32' ? `'${checkout}'` : checkout} pull --ff-only`,
    });
  });

  test('counts only commits the last fetch brought in: no fetch, no behind', async () => {
    const { checkout, land } = fixture();
    land(5);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({ status: 'not-stale', behind: 0 });
  });

  test('behind by the commit threshold after a fetch is stale for commits, and the fetch time is reported', async () => {
    const { checkout, land } = fixture();
    land(3);
    git(checkout, ['fetch', '-q']);
    const fetchedAt = statSync(join(checkout, '.git', 'FETCH_HEAD')).mtime;
    const reflog = join(
      checkout,
      '.git',
      'logs',
      'refs',
      'remotes',
      'origin',
      'main',
    );
    // Git may update the reflog after FETCH_HEAD. The newest record wins.
    const later = new Date(fetchedAt.getTime() + 1000);
    utimesSync(reflog, later, later);
    const newestRecord = statSync(reflog).mtime;
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      status: 'stale',
      staleBecause: ['commits'],
      behind: 3,
      ahead: 0,
      upstreamFetchedAt: newestRecord.toISOString(),
    });
  });

  test('the Project warning uses 50 commits and three days without any Station settings', async () => {
    const { checkout, land } = fixture();
    land(1);
    git(checkout, ['fetch', '-q']);
    const result = await createProjectCheckoutFreshnessReader().read(checkout);
    expect(result).toMatchObject({
      status: 'not-stale',
      behind: 1,
      thresholds: { commits: 50, days: 3 },
    });
  });

  test('one commit below the threshold is not stale', async () => {
    const { checkout, land } = fixture();
    land(2);
    git(checkout, ['fetch', '-q']);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({ status: 'not-stale', behind: 2 });
  });

  test('one missing commit this checkout has known about for longer than the day threshold is stale for age', async () => {
    const { checkout, land } = fixture();
    const landed = new Date(Date.now() - 5 * DAY_MS);
    land(1, landed);
    // git stamps the reflog entry with the committer date: this fetch is
    // recorded four days ago.
    const fetched = new Date(Date.now() - 4 * DAY_MS);
    git(checkout, ['fetch', '-q'], fetched);
    const result = await createProjectCheckoutFreshnessReader().read(checkout, {
      commits: 3,
      days: 3,
    });
    expect(result).toMatchObject({
      status: 'stale',
      behind: 1,
      behindSince: whole(fetched),
    });
    expect(result.status === 'stale' && result.staleBecause).toContain('age');
  });

  test('an old commit fast-forwarded and fetched just now is not stale for age', async () => {
    const { checkout, land } = fixture();
    // Its committer date is thirty days old, but it reached the upstream,
    // and this checkout, only now.
    land(1, new Date(Date.now() - 30 * DAY_MS));
    git(checkout, ['fetch', '-q']);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      status: 'not-stale',
      staleBecause: [],
      behind: 1,
    });
  });

  test('without a reflog, age follows the first-parent line, not a merged branch’s older commits', async () => {
    const { checkout, other } = fixture();
    git(other, ['checkout', '-q', '-b', 'feature']);
    git(
      other,
      ['commit', '-q', '--allow-empty', '-m', 'old work'],
      new Date(Date.now() - 10 * DAY_MS),
    );
    git(other, ['checkout', '-q', 'main']);
    git(
      other,
      ['merge', '-q', '--no-ff', '-m', 'merge feature', 'feature'],
      new Date(Date.now() - DAY_MS),
    );
    git(other, ['push', '-q', 'origin', 'main']);
    git(checkout, ['fetch', '-q']);
    rmSync(join(checkout, '.git', 'logs', 'refs', 'remotes', 'origin', 'main'));
    const result = await createProjectCheckoutFreshnessReader().read(checkout, {
      commits: 50,
      days: 3,
    });
    expect(result).toMatchObject({ status: 'not-stale', behind: 2 });
  });

  test('a last fetch older than the day threshold is stale for fetch age, even with nothing behind', async () => {
    const { checkout } = fixture();
    git(checkout, ['fetch', '-q']);
    const old = new Date(Date.now() - 5 * DAY_MS);
    utimesSync(join(checkout, '.git', 'FETCH_HEAD'), old, old);
    // Every fetch record, including the one `git clone` wrote.
    for (const name of ['main', 'HEAD']) {
      const reflog = join(
        checkout,
        '.git',
        'logs',
        'refs',
        'remotes',
        'origin',
        name,
      );
      if (existsSync(reflog)) utimesSync(reflog, old, old);
    }
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      status: 'stale',
      staleBecause: ['fetch-age'],
      behind: 0,
      upstreamFetchedAt: old.toISOString(),
    });
  });

  test('fetch timestamps use the same millisecond rounding as ordinary stat', async () => {
    const { checkout } = fixture();
    git(checkout, ['fetch', '-q']);
    const timestamp = new Date('2026-10-30T22:40:00.001Z');
    const fetchHead = join(checkout, '.git', 'FETCH_HEAD');
    utimesSync(fetchHead, timestamp, timestamp);
    for (const name of ['main', 'HEAD']) {
      const reflog = join(
        checkout,
        '.git',
        'logs',
        'refs',
        'remotes',
        'origin',
        name,
      );
      if (existsSync(reflog)) {
        const older = new Date(timestamp.getTime() - DAY_MS);
        utimesSync(reflog, older, older);
      }
    }
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      upstreamFetchedAt: statSync(fetchHead).mtime.toISOString(),
    });
  });

  test('a local branch as upstream reports no fetch time', async () => {
    const { checkout, land } = fixture();
    land(1);
    git(checkout, ['fetch', '-q']);
    git(checkout, ['branch', '-q', 'local-base', 'origin/main']);
    git(checkout, ['checkout', '-q', '-b', 'feature', 'main']);
    git(checkout, ['branch', '-q', '--set-upstream-to=local-base']);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({ upstream: 'local-base', behind: 1 });
    expect(result).not.toHaveProperty('upstreamFetchedAt');
  });

  test('an upstream whose ref is missing, or whose remote does not exist, is no-upstream', async () => {
    const { checkout } = fixture();
    const reader = createProjectCheckoutFreshnessReader({ ttlMs: 0 });
    git(checkout, ['config', 'branch.main.remote', 'nowhere']);
    await expect(reader.read(checkout, THRESHOLDS)).resolves.toMatchObject({
      status: 'unknown',
      reason: 'no-upstream',
    });
    git(checkout, ['config', 'branch.main.remote', 'origin']);
    git(checkout, ['update-ref', '-d', 'refs/remotes/origin/main']);
    await expect(reader.read(checkout, THRESHOLDS)).resolves.toMatchObject({
      status: 'unknown',
      reason: 'no-upstream',
    });
  });

  test('a tag named like the branch does not hide the branch’s upstream', async () => {
    const { checkout, land } = fixture();
    land(3);
    git(checkout, ['fetch', '-q']);
    git(checkout, ['tag', 'main']);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      status: 'stale',
      branch: 'main',
      upstream: 'origin/main',
      behind: 3,
    });
  });

  test('a clone never fetched since takes its fetch time from the clone', async () => {
    const { checkout } = fixture();
    expect(existsSync(join(checkout, '.git', 'FETCH_HEAD'))).toBe(false);
    const cloned = new Date(Date.now() - 5 * DAY_MS);
    utimesSync(
      join(checkout, '.git', 'logs', 'refs', 'remotes', 'origin', 'HEAD'),
      cloned,
      cloned,
    );
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      status: 'stale',
      staleBecause: ['fetch-age'],
      upstreamFetchedAt: cloned.toISOString(),
    });
  });

  test('a reflog entry naming a missing object is skipped, not a failed read', async () => {
    const { checkout, land } = fixture();
    land(1);
    git(checkout, ['fetch', '-q']);
    const reflog = join(
      checkout,
      '.git',
      'logs',
      'refs',
      'remotes',
      'origin',
      'main',
    );
    const missing = '1'.repeat(40);
    appendFileSync(
      reflog,
      `${missing} ${missing} Test <test@example.com> ${Math.floor(Date.now() / 1000)} +0000\tforged\n`,
    );
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({ status: 'not-stale', behind: 1 });
  });

  test('a reflog entry written without a message still dates the move past HEAD', async () => {
    const { checkout, land } = fixture();
    land(1, new Date(Date.now() - 6 * DAY_MS));
    git(checkout, ['fetch', '-q']);
    const tip = git(checkout, ['rev-parse', 'origin/main']);
    const base = git(checkout, ['rev-parse', 'HEAD']);
    // Move the ref back to HEAD and past it again with `update-ref`, which
    // without -m writes no tab and no message.
    const moved = new Date(Date.now() - 5 * DAY_MS);
    git(checkout, ['update-ref', 'refs/remotes/origin/main', base], moved);
    git(checkout, ['update-ref', 'refs/remotes/origin/main', tip], moved);
    const result = await createProjectCheckoutFreshnessReader().read(checkout, {
      commits: 50,
      days: 3,
    });
    expect(result).toMatchObject({
      status: 'stale',
      staleBecause: ['age'],
      behind: 1,
      behindSince: whole(moved),
    });
  });

  test('a fetch record reached through a link is ignored', async () => {
    const { root, checkout } = fixture();
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(join(elsewhere, 'origin'), { recursive: true });
    writeFileSync(join(elsewhere, 'origin', 'HEAD'), 'not a reflog\n');
    const old = new Date('2020-01-01T00:00:00Z');
    utimesSync(join(elsewhere, 'origin', 'HEAD'), old, old);
    const remotes = join(checkout, '.git', 'logs', 'refs', 'remotes');
    rmSync(remotes, { recursive: true, force: true });
    symlinkSync(elsewhere, remotes);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({ status: 'not-stale', behind: 0 });
    expect(result).not.toHaveProperty('upstreamFetchedAt');
  });

  test('a damaged repository is unreadable, not no-upstream, and that answer is not remembered', async () => {
    const { checkout, land } = fixture();
    land(1);
    git(checkout, ['fetch', '-q']);
    const tip = git(checkout, ['rev-parse', 'origin/main']);
    const object = join(
      checkout,
      '.git',
      'objects',
      tip.slice(0, 2),
      tip.slice(2),
    );
    const aside = `${object}.aside`;
    renameSync(object, aside);
    const reader = createProjectCheckoutFreshnessReader({ ttlMs: 60_000 });
    await expect(reader.read(checkout, THRESHOLDS)).resolves.toMatchObject({
      status: 'unknown',
      reason: 'unreadable',
    });
    renameSync(aside, object);
    // Well inside the window: a remembered failure would answer again.
    await expect(reader.read(checkout, THRESHOLDS)).resolves.toMatchObject({
      status: 'not-stale',
      behind: 1,
    });
  });

  test('an upstream pruned away while a ref under its name remains is no-upstream', async () => {
    const { checkout, other } = fixture();
    git(other, ['push', '-q', 'origin', 'main:refs/heads/gone']);
    git(checkout, ['fetch', '-q']);
    git(checkout, ['checkout', '-q', '-b', 'gone', '--track', 'origin/gone']);
    // The remote replaces `gone` with `gone/x`; a pruning fetch follows.
    git(other, ['push', '-q', 'origin', ':refs/heads/gone']);
    git(other, ['push', '-q', 'origin', 'main:refs/heads/gone/x']);
    git(checkout, ['fetch', '-q', '--prune']);
    // A branch spelled like the pruned ref, which a revision parser would
    // guess its way to.
    git(checkout, ['branch', 'refs/remotes/origin/gone', 'main']);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({ status: 'unknown', reason: 'no-upstream' });
  });

  test('an upstream configured as a revision rather than a ref is no-upstream', async () => {
    const { checkout, land } = fixture();
    land(2);
    git(checkout, ['fetch', '-q']);
    const reader = createProjectCheckoutFreshnessReader({ ttlMs: 0 });
    git(checkout, ['config', 'branch.main.merge', 'refs/heads/main~1']);
    await expect(reader.read(checkout, THRESHOLDS)).resolves.toMatchObject({
      status: 'unknown',
      reason: 'no-upstream',
    });
    // A local "upstream" naming an object id rather than a ref.
    git(checkout, ['config', 'branch.main.remote', '.']);
    git(checkout, [
      'config',
      'branch.main.merge',
      git(checkout, ['rev-parse', 'origin/main']),
    ]);
    await expect(reader.read(checkout, THRESHOLDS)).resolves.toMatchObject({
      status: 'unknown',
      reason: 'no-upstream',
    });
    // A local "upstream" shaped like an option is never handed to git as one.
    const config = join(checkout, '.git', 'config');
    writeFileSync(
      config,
      readFileSync(config, 'utf8').replace(/merge = .*/, 'merge = --hash'),
    );
    await expect(reader.read(checkout, THRESHOLDS)).resolves.toMatchObject({
      status: 'unknown',
      reason: 'no-upstream',
    });
  });

  test('an upstream naming an annotated tag reports the commit it compared, not the tag object', async () => {
    const { checkout, land } = fixture();
    land(2);
    git(checkout, ['fetch', '-q']);
    git(checkout, ['tag', '-a', 'release', '-m', 'release', 'origin/main']);
    const commit = git(checkout, ['rev-parse', 'origin/main']);
    // The fixture would not prove the peel if the tag were lightweight.
    expect(git(checkout, ['rev-parse', 'refs/tags/release'])).not.toBe(commit);
    git(checkout, ['config', 'branch.main.remote', '.']);
    git(checkout, ['config', 'branch.main.merge', 'refs/tags/release']);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      status: 'not-stale',
      upstreamCommit: commit,
      behind: 2,
      ahead: 0,
    });
    expect(result).not.toHaveProperty('upstreamFetchedAt');
  });

  test('an upstream a refspec maps outside refs/remotes is still read', async () => {
    const { checkout, land } = fixture();
    git(checkout, [
      'config',
      'remote.origin.fetch',
      '+refs/heads/*:refs/origin/*',
    ]);
    git(checkout, ['fetch', '-q']);
    land(3);
    git(checkout, ['fetch', '-q']);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      status: 'stale',
      upstream: 'refs/origin/main',
      behind: 3,
    });
    expect(result).toHaveProperty('upstreamFetchedAt');
  });

  test('an upstream whose name holds a character git allows but a regex might not is read', async () => {
    const { checkout, other } = fixture();
    // A no-break space: allowed in a ref name, unlike an ASCII space.
    const name = 'f\u00a0x';
    git(other, ['push', '-q', 'origin', `main:refs/heads/${name}`]);
    git(checkout, ['fetch', '-q']);
    git(checkout, ['checkout', '-q', '-b', 'nb', '--track', `origin/${name}`]);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      status: 'not-stale',
      upstream: `origin/${name}`,
    });
  });

  test('a line break written into the upstream config cannot shift which remote is read', async () => {
    const { checkout, land } = fixture();
    land(1);
    git(checkout, ['fetch', '-q']);
    // `git config` refuses this; a member can still write the file.
    const config = join(checkout, '.git', 'config');
    writeFileSync(
      config,
      readFileSync(config, 'utf8').replace(
        /merge = refs\/heads\/main/,
        'merge = "refs/heads/main\\nupstream"',
      ),
    );
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({ status: 'unknown', reason: 'no-upstream' });
  });

  test('an upstream reflog in a folder whose case differs from the ref is still read', async () => {
    const { checkout, other, land } = fixture();
    // On a case-insensitive file system both refs share one folder on disk,
    // named for whichever came first.
    git(other, ['push', '-q', 'origin', 'main:refs/heads/feature/b']);
    git(checkout, ['fetch', '-q']);
    land(1);
    git(other, ['push', '-q', 'origin', 'main:refs/heads/Feature/x']);
    git(checkout, ['fetch', '-q']);
    git(checkout, [
      'checkout',
      '-q',
      '-b',
      'fx',
      '--track',
      'origin/Feature/x',
    ]);
    const old = new Date(Date.now() - 5 * DAY_MS);
    utimesSync(join(checkout, '.git', 'FETCH_HEAD'), old, old);
    utimesSync(
      join(checkout, '.git', 'logs', 'refs', 'remotes', 'origin', 'HEAD'),
      old,
      old,
    );
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    // The upstream's own reflog, written by the last fetch, is the newest.
    expect(result).toMatchObject({
      upstream: 'origin/Feature/x',
      status: 'not-stale',
    });
  });

  test('a remote whose name has a slash takes its clone record from its own folder', async () => {
    const { checkout, upstream } = fixture();
    git(checkout, ['remote', 'add', 'team/mirror', upstream]);
    git(checkout, ['fetch', '-q', 'team/mirror']);
    git(checkout, ['remote', 'set-head', 'team/mirror', 'main']);
    git(checkout, [
      'checkout',
      '-q',
      '-b',
      'mirrored',
      '--track',
      'team/mirror/main',
    ]);
    const old = new Date(Date.now() - 6 * DAY_MS);
    const setHead = new Date(Date.now() - DAY_MS);
    const logs = join(checkout, '.git', 'logs', 'refs', 'remotes');
    utimesSync(join(checkout, '.git', 'FETCH_HEAD'), old, old);
    utimesSync(join(logs, 'team', 'mirror', 'main'), old, old);
    utimesSync(join(logs, 'team', 'mirror', 'HEAD'), setHead, setHead);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      upstream: 'team/mirror/main',
      upstreamFetchedAt: setHead.toISOString(),
    });
  });

  test('a remote name that climbs out of the git directory reaches no file', async () => {
    const { root, checkout } = fixture();
    // From .git/logs/refs/remotes, five steps up is the fixture root.
    const climbing = '../../../../../outside';
    git(checkout, [
      'config',
      `remote.${climbing}.url`,
      join(root, 'upstream.git'),
    ]);
    git(checkout, [
      'config',
      `remote.${climbing}.fetch`,
      '+refs/heads/*:refs/remotes/evil/*',
    ]);
    git(checkout, ['update-ref', 'refs/remotes/evil/main', 'HEAD']);
    git(checkout, ['config', 'branch.main.remote', climbing]);
    mkdirSync(join(root, 'outside'));
    writeFileSync(join(root, 'outside', 'HEAD'), 'any file\n');
    const old = new Date(Date.now() - 6 * DAY_MS);
    const logs = join(checkout, '.git', 'logs', 'refs', 'remotes');
    // Every record inside the repository is old, including the upstream
    // reflog `update-ref` just wrote; only the outside file is recent.
    utimesSync(join(logs, 'origin', 'HEAD'), old, old);
    utimesSync(join(logs, 'evil', 'main'), old, old);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      upstream: 'evil/main',
      behind: 0,
      upstreamFetchedAt: old.toISOString(),
    });
  });

  test('a fetch during the read keeps each comparison pinned and recovers on retry', async () => {
    const { checkout, land } = fixture();
    const compared = git(checkout, ['rev-parse', 'origin/main']);
    land(1);
    const original = gitExec.execGit;
    let fetched: string | undefined;
    const run = vi
      .spyOn(gitExec, 'execGit')
      .mockImplementation(async (args, options) => {
        const result = await original(args, options);
        if (!fetched && args.includes('--left-right')) {
          git(checkout, ['fetch', '-q']);
          fetched = git(checkout, ['rev-parse', 'origin/main']);
        }
        return result;
      });
    try {
      const result = await createProjectCheckoutFreshnessReader().read(
        checkout,
        THRESHOLDS,
      );
      expect(fetched).toBeDefined();
      expect(fetched).not.toBe(compared);
      expect(result).toMatchObject({
        upstreamCommit: fetched,
        behind: 1,
        ahead: 0,
      });
      // The repository guard retries with a fresh snapshot after the fetch.
      // No snapshot should resolve the upstream again to match FETCH_HEAD.
      const resolutions = run.mock.calls.filter(
        ([args]) =>
          args.includes('rev-parse') &&
          args.some((arg) => arg.startsWith('refs/remotes/origin/main')),
      );
      const comparisons = run.mock.calls.filter(([args]) =>
        args.includes('--left-right'),
      );
      expect(comparisons.length).toBeGreaterThanOrEqual(2);
      expect(resolutions).toHaveLength(comparisons.length);
    } finally {
      run.mockRestore();
    }
  });

  test('a fetch of another remote does not count as a fetch of the upstream', async () => {
    const { root, checkout } = fixture();
    git(checkout, ['fetch', '-q']);
    const old = new Date(Date.now() - 5 * DAY_MS);
    for (const name of ['main', 'HEAD']) {
      const reflog = join(
        checkout,
        '.git',
        'logs',
        'refs',
        'remotes',
        'origin',
        name,
      );
      if (existsSync(reflog)) utimesSync(reflog, old, old);
    }
    utimesSync(join(checkout, '.git', 'FETCH_HEAD'), old, old);
    // Another remote, with history of its own, fetched just now.
    const elsewhere = join(root, 'elsewhere.git');
    git(root, ['init', '-q', '--bare', '-b', 'main', elsewhere]);
    const seed = join(root, 'seed');
    git(root, ['clone', '-q', elsewhere, seed]);
    git(seed, ['checkout', '-q', '-b', 'main']);
    git(seed, ['commit', '-q', '--allow-empty', '-m', 'unrelated']);
    git(seed, ['push', '-q', 'origin', 'main']);
    git(checkout, ['remote', 'add', 'elsewhere', elsewhere]);
    git(checkout, ['fetch', '-q', 'elsewhere']);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      status: 'stale',
      staleBecause: ['fetch-age'],
      upstreamFetchedAt: old.toISOString(),
    });
  });

  test('a relative working directory gives a command naming its absolute path', async () => {
    const { checkout } = fixture();
    const result = await createProjectCheckoutFreshnessReader().read(
      relative(process.cwd(), checkout),
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      updateCommand: `git -C ${process.platform === 'win32' ? `'${checkout}'` : checkout} pull --ff-only`,
    });
  });

  test('a repository whose own config Station does not run git with is config-refused', async () => {
    const { checkout } = fixture();
    git(checkout, ['config', 'credential.helper', 'store']);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      status: 'unknown',
      reason: 'config-refused',
    });
  });

  test('ahead and behind are both reported for a diverged checkout', async () => {
    const { checkout, land } = fixture();
    land(4);
    git(checkout, ['commit', '-q', '--allow-empty', '-m', 'local']);
    git(checkout, ['fetch', '-q']);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({ status: 'stale', behind: 4, ahead: 1 });
  });

  test('a read leaves every ref, reflog, fetch record and index byte as it was', async () => {
    const { checkout, land } = fixture();
    land(4);
    git(checkout, ['commit', '-q', '--allow-empty', '-m', 'local']);
    git(checkout, ['fetch', '-q']);
    // Every entry under the checkout, `.git` included: path, kind, size,
    // modification time and content.
    const snapshot = () =>
      readdirSync(checkout, { recursive: true, withFileTypes: true })
        .map((entry) => {
          const path = join(entry.parentPath, entry.name);
          const stats = statSync(path, { bigint: true });
          return [
            relative(checkout, path),
            entry.isDirectory() ? 'dir' : 'file',
            String(stats.size),
            String(stats.mtimeNs),
            entry.isFile()
              ? createHash('sha256').update(readFileSync(path)).digest('hex')
              : '',
          ].join(' ');
        })
        .sort();
    const refs = () =>
      git(checkout, ['for-each-ref', '--format=%(refname) %(objectname)']);
    const before = { files: snapshot(), refs: refs() };
    expect(
      before.files.some((row) => row.startsWith(join('.git', 'FETCH_HEAD'))),
    ).toBe(true);
    const reader = createProjectCheckoutFreshnessReader({ ttlMs: 0 });
    await expect(reader.read(checkout, THRESHOLDS)).resolves.toMatchObject({
      status: 'stale',
      behind: 4,
      ahead: 1,
    });
    await reader.read(checkout, THRESHOLDS);
    expect({ files: snapshot(), refs: refs() }).toEqual(before);
  });

  test('a branch with no upstream is unknown, not an error', async () => {
    const { checkout } = fixture();
    git(checkout, ['checkout', '-q', '-b', 'local-only']);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({ status: 'unknown', reason: 'no-upstream' });
  });

  test('a detached HEAD is unknown', async () => {
    const { checkout } = fixture();
    git(checkout, ['checkout', '-q', '--detach']);
    const result = await createProjectCheckoutFreshnessReader().read(
      checkout,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      status: 'unknown',
      reason: 'detached-head',
    });
  });

  test('a directory outside any repository is unknown', async () => {
    const { root } = fixture();
    const plain = join(root, 'plain');
    mkdirSync(plain);
    const result = await createProjectCheckoutFreshnessReader().read(
      plain,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      status: 'unknown',
      reason: 'not-a-repository',
    });
  });

  test('a missing directory and an unset one are unknown', async () => {
    const { root } = fixture();
    const reader = createProjectCheckoutFreshnessReader();
    await expect(
      reader.read(join(root, 'gone'), THRESHOLDS),
    ).resolves.toMatchObject({
      status: 'unknown',
      reason: 'missing-directory',
    });
    await expect(reader.read(undefined, THRESHOLDS)).resolves.toMatchObject({
      status: 'unknown',
      reason: 'no-working-directory',
    });
  });

  test('a fetch made in a sibling worktree counts as the shared upstream ref’s fetch time', async () => {
    const { root, checkout, land } = fixture();
    const worktree = join(root, 'worktree');
    git(checkout, [
      'worktree',
      'add',
      '-q',
      worktree,
      '-b',
      'feature',
      'origin/main',
    ]);
    git(worktree, ['branch', '-q', '--set-upstream-to=origin/main']);
    land(3);
    git(checkout, ['fetch', '-q']);
    // The worktree has no FETCH_HEAD of its own. Give the shared records
    // distinct times: the main checkout's FETCH_HEAD is the newest.
    const reflogAt = new Date(Date.now() - 10 * DAY_MS);
    const mainFetch = new Date(Date.now() - 2 * DAY_MS);
    utimesSync(
      join(checkout, '.git', 'logs', 'refs', 'remotes', 'origin', 'main'),
      reflogAt,
      reflogAt,
    );
    utimesSync(
      join(checkout, '.git', 'logs', 'refs', 'remotes', 'origin', 'HEAD'),
      reflogAt,
      reflogAt,
    );
    utimesSync(join(checkout, '.git', 'FETCH_HEAD'), mainFetch, mainFetch);
    const result = await createProjectCheckoutFreshnessReader().read(
      worktree,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      status: 'stale',
      branch: 'feature',
      behind: 3,
      upstreamFetchedAt: mainFetch.toISOString(),
    });
  });

  test('a directory path with spaces is quoted in the update command', async () => {
    const { root } = fixture();
    const spaced = join(root, 'my checkout');
    git(root, ['clone', '-q', join(root, 'upstream.git'), spaced]);
    const result = await createProjectCheckoutFreshnessReader().read(
      spaced,
      THRESHOLDS,
    );
    expect(result).toMatchObject({
      updateCommand: `git -C '${spaced}' pull --ff-only`,
    });
  });

  test('reuses facts within the window, reads again after it, and applies new thresholds at once', async () => {
    const { checkout, land } = fixture();
    let clock = Date.now();
    const reader = createProjectCheckoutFreshnessReader({
      now: () => new Date(clock),
      ttlMs: 1_000,
    });
    land(1);
    git(checkout, ['fetch', '-q']);
    await expect(reader.read(checkout, THRESHOLDS)).resolves.toMatchObject({
      status: 'not-stale',
      behind: 1,
    });
    land(3);
    git(checkout, ['fetch', '-q']);
    // Within the window: the remembered facts, judged by the new thresholds.
    await expect(
      reader.read(checkout, { commits: 1, days: 3 }),
    ).resolves.toMatchObject({
      status: 'stale',
      staleBecause: ['commits'],
      behind: 1,
    });
    clock += 1_001;
    await expect(reader.read(checkout, THRESHOLDS)).resolves.toMatchObject({
      status: 'stale',
      behind: 4,
    });
  });
});
