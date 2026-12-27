import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { expect, it } from 'vitest';
import { advisoryWindow } from '../release-advisory-window.mjs';

type Step = {
  id?: string;
  uses?: string;
  with?: Record<string, unknown>;
  'timeout-minutes'?: number;
};
type Job = {
  uses?: string;
  steps?: Step[];
  'timeout-minutes'?: number;
};

function jobs(file: string) {
  const path = resolve(import.meta.dirname, '../..', file);
  return (load(readFileSync(path, 'utf8')) as { jobs: Record<string, Job> })
    .jobs;
}

const advisory = './.github/workflows/release-advisory.yml';
const nightly = './.github/workflows/nightly.yml';

it('bounds the trusted policy fetch on both attempts without losing ancestry checks', () => {
  const callers = jobs(nightly);
  expect(callers.advisory.uses).toBe(advisory);
  expect(callers['advisory-rerun'].uses).toBe(advisory);
  const policy = jobs(advisory).native.steps?.find(
    (step) => step.with?.path === 'release-policy',
  );
  expect(policy).toMatchObject({
    uses: expect.stringMatching(/^actions\/checkout@/),
    'timeout-minutes': 5,
    with: {
      ref: `refs/heads/\${{ github.event.repository.default_branch }}`,
      'fetch-depth': 0,
      'persist-credentials': false,
    },
  });
  expect(policy).not.toHaveProperty('continue-on-error');
});

it('leaves time after checkout in each Nightly job, including called workflows', () => {
  const workflows = new Set([nightly]);
  for (const file of workflows) {
    for (const [id, job] of Object.entries(jobs(file))) {
      if (job.uses?.startsWith('./.github/workflows/')) workflows.add(job.uses);
      const checkouts = job.steps?.filter((step) =>
        step.uses?.includes('/checkout@'),
      );
      if (!checkouts?.length) continue;
      const where = `${file} / ${id}`;
      // A successful full-history Windows checkout took 24m30s.
      const fullWindows =
        file === './.github/workflows/nightly-native-stage.yml' &&
        id === 'stage-windows';
      let minutes = 0;
      for (const step of checkouts) {
        expect(step, where).toMatchObject({
          'timeout-minutes': fullWindows ? 30 : 5,
          env: { GIT_HTTP_LOW_SPEED_LIMIT: '1', GIT_HTTP_LOW_SPEED_TIME: '60' },
        });
        minutes += step['timeout-minutes'] ?? 0;
      }
      expect(job['timeout-minutes'], where).toBeGreaterThan(minutes);
    }
  }
});

it('cannot approve a retry with a missing policy, an incomplete scan or an earlier decision', () => {
  const window = jobs(advisory).audit.steps?.find(
    (step) => step.id === 'window',
  );
  expect(window).toMatchObject({
    env: {
      POLICY_SHA: `\${{ needs.native.outputs.policy_sha }}`,
      NATIVE_WINDOW: `\${{ needs.native.outputs.decision }}`,
    },
    run: expect.stringContaining('release-advisory-window.mjs npm'),
  });
  const source = 'a'.repeat(40);
  const policy = 'b'.repeat(40);
  const now = 1_800_000_000;
  const decision = `native/123/2/nightly/${source}/${policy}/${now + 60}`;
  const env = {
    GITHUB_RUN_ID: '123',
    GITHUB_RUN_ATTEMPT: '2',
    AUDIT_ID: 'nightly',
    RELEASE_SHA: source,
    POLICY_SHA: policy,
    NATIVE_WINDOW: decision,
  };
  const receipt = {
    schemaVersion: 1,
    kind: 'station.release-advisory',
    sourceSha: source,
    policySha: policy,
    auditedAt: new Date((now - 1) * 1000).toISOString(),
    completedAt: new Date(now * 1000).toISOString(),
    scanCompleted: true,
    passed: true,
    lockfileSha256: 'c'.repeat(64),
    result: {
      ok: true,
      scopes: Object.fromEntries(
        ['root', 'sdk', 'shared'].flatMap((scope) =>
          ['full', 'production'].map((view) => [
            `${scope}/${view}`,
            { total: 0 },
          ]),
        ),
      ),
    },
  };
  const approve = (evidence = receipt, inputs = env) =>
    advisoryWindow(
      'npm',
      evidence,
      inputs,
      { exceptions: [], residuals: [] },
      now,
    );
  expect(approve()).toBe(`npm/123/2/nightly/${source}/${policy}/${now + 60}`);
  for (const missing of [
    { POLICY_SHA: '' },
    { NATIVE_WINDOW: '' },
    { NATIVE_WINDOW: decision.replace('/2/', '/1/') },
  ]) {
    expect(() => approve(receipt, { ...env, ...missing })).toThrow(
      /Incomplete/,
    );
  }
  expect(() => approve({ ...receipt, scanCompleted: false })).toThrow(
    /Incomplete/,
  );
});
