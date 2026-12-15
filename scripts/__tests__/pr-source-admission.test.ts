import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { admitPullRequest } from '../pr-source-admission.mjs';

const temp = trackTempDirs();
const base = 'b'.repeat(40);
const head = 'a'.repeat(40);
const merge = 'd'.repeat(40);
const repository = 'kontourai/station';

type Mergeable = boolean | null;

/** A GitHub API double shaped like the REST responses the real check reads. */
async function withGithub<T>(
  mergeable: Mergeable | (() => Mergeable),
  run: (url: string, requests: () => number) => Promise<T>,
  options: {
    locked?: string;
    failPulls?: boolean;
    moveOnSecondRead?: 'head' | 'base';
  } = {},
) {
  let pullReads = 0;
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    if (options.locked && request.url?.endsWith(`?ref=${head}`)) {
      const files = new Map([
        [
          'pnpm-lock.yaml',
          [
            "lockfileVersion: '9.0'",
            'importers:',
            '',
            '  .:',
            '    dependencies:',
            '      koffi:',
            '        specifier: 3.5.0',
            `        version: ${options.locked}`,
            '',
          ].join('\n'),
        ],
        [
          'config/dependency-lifecycle-allowlist.json',
          JSON.stringify({
            entries: [
              {
                name: 'koffi',
                version: '3.3.8',
                lock: 'pnpm-lock.yaml',
                path: 'node_modules/koffi',
              },
            ],
          }),
        ],
      ]);
      const text = files.get(request.url.split('/contents/')[1]?.split('?')[0]);
      response.end(
        JSON.stringify({
          type: 'file',
          encoding: 'base64',
          content: Buffer.from(text ?? '').toString('base64'),
        }),
      );
    } else if (request.url?.endsWith('/git/ref/heads/main')) {
      response.end(
        JSON.stringify({
          ref: 'refs/heads/main',
          object: { type: 'commit', sha: base },
        }),
      );
    } else if (request.url?.endsWith('/pulls/42')) {
      pullReads++;
      if (options.failPulls) {
        response.writeHead(503);
        response.end();
        return;
      }
      const value = typeof mergeable === 'function' ? mergeable() : mergeable;
      // The check reads the pull request twice per observation; the owner
      // moves between those two reads (every even-numbered read).
      const moved = pullReads % 2 === 0 ? options.moveOnSecondRead : undefined;
      const movedSha = 'c'.repeat(40);
      response.end(
        JSON.stringify({
          number: 42,
          state: 'open',
          mergeable: value,
          merge_commit_sha: value === true ? merge : null,
          base: {
            ref: 'main',
            sha: moved === 'base' ? movedSha : base,
            repo: { full_name: repository, id: 1 },
          },
          head: {
            ref: 'feature',
            sha: moved === 'head' ? movedSha : head,
            repo: { full_name: repository, id: 1 },
          },
        }),
      );
    } else if (request.url?.endsWith(`/git/commits/${merge}`)) {
      response.end(
        JSON.stringify({
          sha: merge,
          parents: [{ sha: base }, { sha: head }],
        }),
      );
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('missing address');
    return await run(`http://127.0.0.1:${address.port}`, () => pullReads);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

function environment(
  url: string,
  overrides: Record<string, string> = {},
  event: Record<string, unknown> = {},
) {
  const eventPath = join(temp('pr-admission-event-'), 'event.json');
  writeFileSync(
    eventPath,
    JSON.stringify({
      pull_request: {
        number: 42,
        base: { ref: 'main', repo: { full_name: repository } },
        head: { sha: head, repo: { full_name: repository } },
        ...event,
      },
    }),
  );
  return {
    ...process.env,
    GITHUB_REPOSITORY: repository,
    GITHUB_API_URL: url,
    GITHUB_EVENT_NAME: 'pull_request_target',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_EVENT_PATH: eventPath,
    ...overrides,
  };
}

const noWait = { sleep: async () => {}, retryMs: 0 };

test.each([
  ['stale approval', '3.5.0', false],
  ['matching approval', '3.3.8', true],
  ['unavailable contents', undefined, true],
] as const)(
  'Dependabot admission uses both files at the event head for %s',
  async (_, locked, admitted) => {
    await withGithub(
      true,
      async (url, reads) => {
        const env = environment(
          url,
          {},
          { user: { login: 'dependabot[bot]' } },
        );
        const verdict = await admitPullRequest({ env, ...noWait });
        expect(verdict.admitted).toBe(admitted);
        if (!admitted) expect(verdict.reason).toBe('lifecycle-version-drift');
        expect(reads()).toBe(admitted ? 2 : 0);
      },
      { locked },
    );
  },
);

test('a conflict confirmed by a second observation is deferred', async () => {
  await withGithub(false, async (url, reads) => {
    expect(
      await admitPullRequest({ env: environment(url), ...noWait }),
    ).toEqual({ admitted: false, reason: 'conflict', base });
    // Two observations of two reads each; a conflict is never retried further.
    expect(reads()).toBe(4);
  });
});

test.each(['head', 'base'] as const)(
  'a conflict is not deferred when the pull request %s moves between the two reads',
  async (moving) => {
    await withGithub(
      false,
      async (url) => {
        expect(
          await admitPullRequest({ env: environment(url), ...noWait }),
        ).toEqual({
          admitted: true,
          reason: 'inconclusive: identity-or-base-changed',
        });
      },
      { moveOnSecondRead: moving },
    );
  },
);

test('a mergeable candidate is admitted', async () => {
  await withGithub(true, async (url) => {
    expect(
      await admitPullRequest({ env: environment(url), ...noWait }),
    ).toEqual({ admitted: true, reason: 'mergeable' });
  });
});

test('mergeability still being computed retries, then admits rather than blocks', async () => {
  await withGithub(null, async (url, reads) => {
    const result = await admitPullRequest({
      env: environment(url),
      attempts: 3,
      ...noWait,
    });
    expect(result).toEqual({
      admitted: true,
      reason: 'inconclusive: mergeability-unknown',
    });
    expect(reads()).toBe(6);
  });
});

test('a conflict that appears after GitHub finishes computing is still deferred', async () => {
  let calls = 0;
  await withGithub(
    () => (++calls <= 4 ? null : false),
    async (url) => {
      expect(
        await admitPullRequest({ env: environment(url), ...noWait }),
      ).toMatchObject({ admitted: false, reason: 'conflict' });
    },
  );
});

test('a conflict GitHub reports once and then retracts is admitted', async () => {
  let calls = 0;
  await withGithub(
    () => (++calls <= 2 ? false : true),
    async (url) => {
      expect(
        await admitPullRequest({ env: environment(url), ...noWait }),
      ).toEqual({ admitted: true, reason: 'mergeable' });
    },
  );
});

test('conflicts separated by an inconclusive observation do not confirm each other', async () => {
  // Per attempt the check reads the PR twice: conflict, unknown, conflict.
  const sequence = [false, null, false];
  let reads = 0;
  await withGithub(
    () => sequence[Math.floor(reads++ / 2)] ?? null,
    async (url) => {
      expect(
        await admitPullRequest({
          env: environment(url),
          attempts: 3,
          ...noWait,
        }),
      ).toEqual({
        admitted: true,
        reason: 'inconclusive: conflict',
      });
    },
  );
});

test('a conflict on a head that is no longer current is not deferred', async () => {
  await withGithub(false, async (url) => {
    const result = await admitPullRequest({
      env: environment(
        url,
        {},
        {
          head: { sha: 'c'.repeat(40), repo: { full_name: repository } },
        },
      ),
      attempts: 3,
      ...noWait,
    });
    expect(result).toEqual({
      admitted: true,
      reason: 'inconclusive: identity-or-base-changed',
    });
  });
});

test('an unavailable API admits the run instead of blocking feedback', async () => {
  await withGithub(
    false,
    async (url) => {
      expect(
        await admitPullRequest({
          env: environment(url),
          attempts: 2,
          ...noWait,
        }),
      ).toMatchObject({ admitted: true });
    },
    { failPulls: true },
  );
});

test.each([
  ['wrong event', { GITHUB_EVENT_NAME: 'workflow_dispatch' }, {}],
  ['wrong ref', { GITHUB_REF: 'refs/heads/feature' }, {}],
  [
    'foreign head repository',
    {},
    { head: { sha: head, repo: { full_name: 'other/repo' } } },
  ],
  [
    'non-main base',
    {},
    { base: { ref: 'dev', repo: { full_name: repository } } },
  ],
  [
    'malformed head',
    {},
    { head: { sha: 'zz', repo: { full_name: repository } } },
  ],
])('an untrusted event is refused: %s', async (_name, overrides, event) => {
  await withGithub(true, async (url) => {
    await expect(
      admitPullRequest({ env: environment(url, overrides, event), ...noWait }),
    ).rejects.toThrow('untrusted PR admission event');
  });
});

test.each([
  ['conflict', false, 1, 'reason=conflict'],
  ['drift', true, 1, 'reason=lifecycle-version-drift'],
  ['mergeable', true, 0, 'admitted=true'],
] as const)(
  'the CLI exits with the admission verdict: %s',
  async (_name, mergeable, expected, output) => {
    const drift = _name === 'drift';
    await withGithub(
      mergeable,
      async (url) => {
        const outputPath = join(temp('pr-admission-output-'), 'output');
        writeFileSync(outputPath, '');
        const child = spawn(
          process.execPath,
          ['scripts/pr-source-admission.mjs'],
          {
            windowsHide: true,
            timeout: 20000,
            stdio: 'ignore',
            env: {
              ...environment(
                url,
                {},
                drift ? { user: { login: 'dependabot[bot]' } } : {},
              ),
              GITHUB_OUTPUT: outputPath,
            },
          },
        );
        const code = await new Promise<number | null>((resolve, reject) => {
          child.once('error', reject);
          child.once('exit', resolve);
        });
        expect(code).toBe(expected);
        const result = readFileSync(outputPath, 'utf8');
        expect(result).toContain(output);
        expect(result).toContain(`admitted=${expected === 0}`);
      },
      drift ? { locked: '3.5.0' } : {},
    );
  },
);

test('the CLI admits, with no deferral output, when the event is unreadable', async () => {
  await withGithub(false, async (url) => {
    const outputPath = join(temp('pr-admission-output-'), 'output');
    writeFileSync(outputPath, '');
    const child = spawn(process.execPath, ['scripts/pr-source-admission.mjs'], {
      windowsHide: true,
      timeout: 20000,
      stdio: 'ignore',
      env: {
        ...environment(url, { GITHUB_EVENT_NAME: 'workflow_dispatch' }),
        GITHUB_OUTPUT: outputPath,
      },
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });
    expect(code).toBe(0);
    expect(readFileSync(outputPath, 'utf8')).not.toContain('admitted=false');
  });
});
