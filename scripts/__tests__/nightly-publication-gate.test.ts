import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { expect, it, vi } from 'vitest';
import { readMainEvidence } from '../main-landing-evidence.mjs';
import { requireNightlyPublication } from '../nightly-publication-gate.mjs';

const sha = 'a'.repeat(40);
const env = {
  GITHUB_REPOSITORY: 'kontourai/station',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_SHA: sha,
  SOURCE_SHA: sha,
  STATION_INTEGRATION_PAUSED: '',
};
const proof = {
  sha,
  ready: true,
  provisional: false,
  reasons: ['main', 'windows', 'ios'],
};
const rule = (type: string, parameters = {}) => ({
  type,
  parameters,
  ruleset_source: env.GITHUB_REPOSITORY,
  ruleset_source_type: 'Repository',
  ruleset_id: 42,
});
function protections(queue = false) {
  const actions = [
    'Secret Scan / gitleaks',
    'Merge-queue regression',
    'Cold Home first paint',
  ];
  if (!queue) actions.push('Landing proof', 'Main is open');
  return [
    rule('required_status_checks', {
      required_status_checks: [
        ...[
          'Source verification policy',
          'Dependency review',
          'Windows PR portable floor',
          'build-ios-verification',
          'PR title policy',
        ].map((context) => ({ context })),
        ...actions.map((context) => ({ context, integration_id: 15368 })),
      ],
    }),
    rule('pull_request'),
    rule('non_fast_forward'),
    rule('deletion'),
    ...(queue ? [rule('merge_queue', { merge_method: 'SQUASH' })] : []),
  ];
}
function live(rules = protections(), issues: unknown = []) {
  return async (path: string) => {
    if (path === 'repos/kontourai/station/rules/branches/main') return rules;
    if (
      path ===
      'repos/kontourai/station/issues?state=open&labels=plumb%3Aci-incident&per_page=1'
    )
      return issues;
    throw new Error(`Unexpected request ${path}`);
  };
}

const parent = 'b'.repeat(40);
function queueRequest({
  absent = false,
  before = parent,
  marker = 'skipped',
  pause = false,
  conclusion = 'success',
} = {}) {
  const rules = protections(true);
  const policy = live(rules);
  const repository = { full_name: env.GITHUB_REPOSITORY };
  return async (path: string) => {
    if (
      path ===
      `repos/kontourai/station/actions/workflows/ci.yml/runs?event=merge_group&head_sha=${sha}&per_page=100`
    ) {
      if (absent) return { total_count: 0, workflow_runs: [] };
      return {
        total_count: 1,
        workflow_runs: [
          {
            id: 3,
            run_attempt: 2,
            head_sha: sha,
            event: 'merge_group',
            path: '.github/workflows/ci.yml',
            repository,
            head_repository: repository,
            status: 'completed',
            conclusion,
            head_branch: `gh-readonly-queue/main/pr-42-${before}`,
          },
        ],
      };
    }
    if (
      path ===
      'repos/kontourai/station/actions/runs/3/attempts/2/jobs?per_page=100'
    ) {
      if (pause) rules.push(rule('update'));
      return {
        total_count: 2,
        jobs: ['fast-checks', 'Merge-queue regression'].map((name) => ({
          name,
          run_id: 3,
          run_attempt: 2,
          head_sha: sha,
          status: 'completed',
          conclusion: 'success',
          steps: [{ name: 'Mark fast-checks provisional', conclusion: marker }],
        })),
      };
    }
    return policy(path);
  };
}

it.each(['skipped', 'success'])(
  'requires an exact queue proof with coverage marker %s',
  async (marker) => {
    const reader = vi.fn();
    const getParent = vi.fn(() => parent);
    await expect(
      requireNightlyPublication(
        env,
        queueRequest({ marker }),
        reader,
        getParent,
      ),
    ).resolves.toEqual({
      mode: 'queue',
      sha,
      provisional: marker === 'success',
    });
    expect(getParent).toHaveBeenCalledWith(sha);
    expect(reader).not.toHaveBeenCalled();
  },
);
it('rejects an invalid queue proof and a live hold raised while reading it', async () => {
  const reader = vi.fn(async () => proof);
  for (const opts of [
    { before: sha },
    { marker: 'cancelled' },
    { conclusion: 'failure' },
    { pause: true },
  ])
    await expect(
      requireNightlyPublication(env, queueRequest(opts), reader, () => parent),
    ).rejects.toThrow(/queue proof|paused/);
  expect(reader).not.toHaveBeenCalled();
  await expect(
    requireNightlyPublication(env, live([]), reader),
  ).rejects.toThrow();
});
it('requires landing evidence after rollback, allowing qualified record-only sources', async () => {
  const request = queueRequest({ absent: true });
  const reader = vi.fn(async () => proof);
  await expect(
    requireNightlyPublication(env, request, reader, () => parent),
  ).resolves.toEqual({ mode: 'queue', sha, provisional: false });
  expect(reader).toHaveBeenCalledWith(
    expect.objectContaining({ sha, request }),
  );
  await expect(
    requireNightlyPublication(
      env,
      request,
      async () => ({ ...proof, ready: false }),
      () => parent,
    ),
  ).rejects.toThrow('incomplete');
});
it('blocks a missing verdict job with or without a restored queue', async () => {
  for (const request of [live(), queueRequest({ absent: true })]) {
    await expect(
      requireNightlyPublication(
        env,
        request,
        (opts: Parameters<typeof readMainEvidence>[0]) =>
          readMainEvidence({ ...opts, fileAt: () => '' }),
        () => parent,
      ),
    ).rejects.toThrow('has no job');
  }
});
it.each([false, true])(
  'requires a positive verdict for Nightly and reports provisional=%s',
  async (provisional) => {
    const reader = vi.fn(async () => ({ ...proof, provisional }));
    await expect(
      requireNightlyPublication(env, live(), reader),
    ).resolves.toEqual({ sha, mode: 'verdicts', provisional });
    expect(reader).toHaveBeenCalledWith(
      expect.objectContaining({ sha, repository: env.GITHUB_REPOSITORY }),
    );
  },
);
it('rejects red, missing, provisional without a pass, unknown or stale verdicts', async () => {
  for (const result of [
    { ...proof, ready: false },
    { ...proof, ready: false, provisional: true },
    { ...proof, sha: 'b'.repeat(40) },
    { ...proof, provisional: undefined },
    { ...proof, ready: 'true' },
    {},
  ]) {
    await expect(
      requireNightlyPublication(env, live(), vi.fn().mockResolvedValue(result)),
    ).rejects.toThrow();
  }
  await expect(
    requireNightlyPublication(
      env,
      live(),
      vi.fn().mockRejectedValue(new Error('cancelled')),
    ),
  ).rejects.toThrow('cancelled');
});
it('blocks a pause raised during staging, including a resumed job with a green source gate', async () => {
  const rules = protections();
  const req = live(rules);
  const read = async () => proof;
  await requireNightlyPublication(env, req, read);
  rules.push(rule('update'));
  await expect(requireNightlyPublication(env, req, read)).rejects.toThrow(
    'paused',
  );
  await expect(
    requireNightlyPublication(env, live(), async () => {
      throw new Error('unknown');
    }),
  ).rejects.toThrow('unknown');
});
it('rechecks for an incident that opens during evidence reads', async () => {
  const issues: unknown[] = [];
  await expect(
    requireNightlyPublication(env, live(protections(), issues), async () => {
      issues.push({ state: 'open' });
      return proof;
    }),
  ).rejects.toThrow('incident');
});
it('refuses a manual hold, an unreadable incident list, a stale event and ambiguous protection', async () => {
  const read = async () => proof;
  for (const value of ['true', 'unknown', undefined]) {
    await expect(
      requireNightlyPublication(
        { ...env, STATION_INTEGRATION_PAUSED: value },
        live(),
        read,
      ),
    ).rejects.toThrow('Manual');
  }
  for (const value of [null, {}, [{ state: 'open' }]]) {
    await expect(
      requireNightlyPublication(env, live(protections(true), value), read),
    ).rejects.toThrow('incident');
  }
  await expect(
    requireNightlyPublication(
      { ...env, SOURCE_SHA: 'c'.repeat(40) },
      live(),
      read,
    ),
  ).rejects.toThrow('source');
  for (const rules of [
    [...protections(), rule('required_status_checks')],
    protections().slice(1),
    protections(true).slice(0, -1),
    [...protections(), rule('merge_queue', { merge_method: 'SQUASH' })],
  ]) {
    await expect(
      requireNightlyPublication(env, live(rules), read),
    ).rejects.toThrow();
  }
});

type Step = {
  name?: string;
  run?: string;
  id?: string;
  if?: string;
  env?: Record<string, string>;
  'continue-on-error'?: boolean;
};
type Job = {
  steps: Step[];
  permissions?: Record<string, string>;
  env?: Record<string, string>;
};
function jobs(name: string) {
  return (
    load(
      readFileSync(
        resolve(import.meta.dirname, `../../.github/workflows/${name}.yml`),
        'utf8',
      ),
    ) as { jobs: Record<string, Job> }
  ).jobs;
}
const nightly = jobs('nightly');
const cohort = jobs('nightly-native-cohort');
const upload = jobs('testflight-delivery').upload;
const portable = jobs('portable-nightly-publish').publish;
const gate = 'node scripts/nightly-publication-gate.mjs';
const expr = (text: string) => `\${{ ${text} }}`;
it('requires authority before the optional receipt and before every provider write', () => {
  for (const [job, target] of [
    [nightly['test-gate'], 'receipt'],
    [nightly['nightly-cli'], 'cli_npm_publish'],
    [
      cohort['create-promotion-fence'],
      'Construct, create, and exactly read back the promotion fence',
    ],
    [cohort['promote-android'], 'play_upload'],
    [
      cohort['promote-macos'],
      'Upload all desktop packages, then publish latest.json last',
    ],
    [upload, 'testflight'],
    [upload, 'Record processed provider receipt and channel group membership'],
    [upload, 'external'],
  ] as const) {
    const i = job.steps.findIndex((s) => s.id === target || s.name === target);
    expect(i, target).toBeGreaterThan(0);
    const step = job.steps[i - 1];
    expect(step.run, target).toBe(gate);
    expect(step['continue-on-error']).toBeUndefined();
    expect(step.env?.STATION_INTEGRATION_PAUSED).toBe(
      expr('vars.STATION_INTEGRATION_PAUSED'),
    );
    expect(step.env?.GH_TOKEN).toBe(expr('github.token'));
    expect(step.env?.SOURCE_SHA).toBe(
      job === nightly['test-gate']
        ? expr('steps.source.outputs.sha')
        : job === nightly['nightly-cli']
          ? expr('needs.test-gate.outputs.source_sha')
          : expr('inputs.source_sha'),
    );
    expect(step.if).toBe(
      job === upload
        ? "startsWith(inputs.source_ref, 'refs/tags/nightly-version-code/')"
        : target === 'cli_npm_publish'
          ? job.steps[i].if
          : undefined,
    );
  }
});
it('rechecks after the draft upload and before moving the rolling pointer', () => {
  const commands = portable.steps.flatMap(
    (s) => s.run?.split('\n').map((line) => line.trim()) ?? [],
  );
  for (const effect of [
    'gh release create',
    'gh release edit',
    'gh release upload',
  ]) {
    const i = commands.findIndex((line) => line.startsWith(effect));
    expect(i, effect).toBeGreaterThan(0);
    expect(commands[i - 1]).toBe(gate);
  }
  expect(portable.env?.STATION_INTEGRATION_PAUSED).toBe(
    expr('vars.STATION_INTEGRATION_PAUSED'),
  );
});
it('passes the extra reads through both reusable caller chains', () => {
  for (const job of [
    nightly['native-cohort'],
    nightly['portable-nightly'],
    cohort['deliver-ios'],
    portable,
  ]) {
    expect(job.permissions).toMatchObject({
      actions: 'read',
      issues: 'read',
      statuses: 'read',
      'pull-requests': 'read',
    });
  }
});
