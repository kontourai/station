import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { load } from 'js-yaml';
import { expect, it } from 'vitest';
import { spawnSyncBounded } from '../lib/bounded-capture.mjs';
import { advisoryWindow } from '../release-advisory-window.mjs';

type Job = {
  needs?: string[];
  with?: Record<string, string>;
  outputs?: Record<string, string>;
  'timeout-minutes': number;
  steps: Array<{
    id?: string;
    name?: string;
    run: string;
    if?: string;
    env: Record<string, string>;
  }>;
};
function workflow(name: string) {
  return load(
    readFileSync(
      resolve(import.meta.dirname, `../../.github/workflows/${name}.yml`),
      'utf8',
    ),
  ) as {
    jobs: Record<string, Job>;
    on: { workflow_call: { outputs: Record<string, { value: string }> } };
  };
}
const source = 'a'.repeat(40);
const policy = 'b'.repeat(40);
const runner = { GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2' };
const context = {
  ...runner,
  RELEASE_SHA: source,
  POLICY_SHA: policy,
  AUDIT_ID: 'publication',
};
const approvals = { exceptions: [], residuals: [] };
const now = Date.parse('2026-12-17T23:00:00Z') / 1000;
const iso = (time: number) => new Date(time * 1000).toISOString();
const common = {
  schemaVersion: 1,
  scanCompleted: true,
  passed: true,
  sourceSha: source,
  policySha: policy,
  completedAt: iso(now),
};
const native = {
  ...common,
  kind: 'station.native-advisory',
  startedAt: iso(now - 120),
  status: 'PASS',
  revision: 'c'.repeat(40),
  databaseUpdatedAt: iso(now - 3600),
  locks: [
    'src-desktop/Cargo.lock',
    'patches/android-native-keyring-store/Cargo.lock',
  ].map((path) => ({
    path,
    sha256: 'd'.repeat(64),
    passed: true,
    registry: { checked: 10, yanked: [] },
    findings: [],
  })),
};
const scopes = Object.fromEntries(
  ['root', 'sdk', 'shared'].flatMap((scope) =>
    ['full', 'production'].map((view) => [`${scope}/${view}`, { total: 0 }]),
  ),
);
const npm = {
  ...common,
  kind: 'station.release-advisory',
  auditedAt: iso(now - 30),
  lockfileSha256: 'e'.repeat(64),
  result: { ok: true, scopes },
};
const approval = advisoryWindow('native', native, context, approvals, now);
const both = { ...context, NATIVE_WINDOW: approval };

it('takes the earliest of both scans, RustSec freshness and each approval cutoff', () => {
  expect(advisoryWindow('npm', npm, both, approvals, now)).toBe(
    `npm/123/2/publication/${source}/${policy}/${now - 120 + 21600}`,
  );
  const old = { ...native, databaseUpdatedAt: iso(now - 7 * 86400 + 900) };
  const deadline = advisoryWindow('native', old, context, approvals, now);
  expect(
    advisoryWindow(
      'npm',
      npm,
      { ...context, NATIVE_WINDOW: deadline },
      approvals,
      now,
    ),
  ).toMatch(`/${now + 900}`);
  for (const key of ['exceptions', 'residuals']) {
    expect(
      advisoryWindow(
        'npm',
        npm,
        both,
        { ...approvals, [key]: [{ expires: '2026-12-18' }] },
        now,
      ),
    ).toMatch(`/${now + 3600}`);
  }
});

it('refuses failed, partial, future, mismatched and prior-attempt approvals', () => {
  for (const bad of [
    { passed: false },
    { scanCompleted: false },
    { sourceSha: policy },
    { policySha: source },
    { completedAt: iso(now + 60) },
  ]) {
    expect(() =>
      advisoryWindow('native', { ...native, ...bad }, context, approvals, now),
    ).toThrow(/decision/);
    expect(() =>
      advisoryWindow('npm', { ...npm, ...bad }, both, approvals, now),
    ).toThrow(/decision/);
  }
  for (const bad of [
    { status: 'NOT_VERIFIED' },
    { locks: native.locks.slice(1) },
    { startedAt: iso(now - 21600) },
    { databaseUpdatedAt: iso(now - 7 * 86400) },
  ]) {
    expect(() =>
      advisoryWindow('native', { ...native, ...bad }, context, approvals, now),
    ).toThrow(/decision/);
  }
  const partial = { ...scopes };
  delete partial['shared/full'];
  expect(() =>
    advisoryWindow(
      'npm',
      { ...npm, result: { ok: true, scopes: partial } },
      both,
      approvals,
      now,
    ),
  ).toThrow(/decision/);
  for (const bad of [
    { NATIVE_WINDOW: '' },
    { GITHUB_RUN_ATTEMPT: '3' },
    { GITHUB_RUN_ID: '456' },
    { AUDIT_ID: 'packages' },
  ]) {
    expect(() =>
      advisoryWindow('npm', npm, { ...both, ...bad }, approvals, now),
    ).toThrow(/decision/);
  }
});

it('only forwards decisions after successful scanners and retained receipts', () => {
  const gate = workflow('release-advisory');
  expect(gate.on.workflow_call.outputs.decision.value).toBe(
    expr('jobs.audit.outputs.decision'),
  );
  expect(gate.on.workflow_call.outputs.policy_sha.value).toBe(
    expr('jobs.native.outputs.policy_sha'),
  );
  for (const [name, kind, file] of [
    ['native', 'native', 'native'],
    ['audit', 'npm', 'release'],
  ]) {
    const job = gate.jobs[name];
    expect(job.outputs?.decision).toBe(expr('steps.window.outputs.decision'));
    const last = job.steps.at(-1)!;
    expect(last).toMatchObject({
      id: 'window',
      run: `node release-policy/scripts/release-advisory-window.mjs ${kind} "$RUNNER_TEMP/${file}-advisory.json"`,
      env: {
        AUDIT_ID: expr('inputs.audit_id'),
        RELEASE_SHA: expr('inputs.source_sha'),
      },
    });
    expect(last.if).toBeUndefined();
    expect(job.steps.at(-2)).toMatchObject({
      with: { 'if-no-files-found': 'error' },
    });
    expect(job.steps.at(-3)?.run).toContain(`${file}-advisory-gate.mjs`);
  }
  expect(gate.jobs.audit.steps.at(-1)?.env.NATIVE_WINDOW).toBe(
    expr('needs.native.outputs.decision'),
  );
});

const tagged = [
  'tagged-stage',
  'needs.preflight.outputs.sha',
  'needs.advisory.outputs.policy_sha',
];
const publish = [
  'publication',
  'needs.resolve.outputs.sha',
  'needs.resolve.outputs.policy_sha',
];
const expr = (value: string) => `\${{ ${value} }}`;
const callers = [
  ['release', 'desktop-macos', ...tagged],
  ['release', 'desktop-windows', ...tagged],
  ['release', 'desktop-linux', ...tagged],
  ['release', 'android', ...tagged],
  ['release', 'container', ...tagged],
  ['release', 'assemble-draft', ...tagged],
  [
    'macos-store-delivery',
    'macos-testflight',
    'tagged-stage',
    'inputs.source_sha',
    'inputs.advisory_policy',
  ],
  ['publish-release', 'publish', ...publish],
  ['publish-release', 'host-pointer', ...publish],
  [
    'publish-packages',
    'publish',
    'packages',
    'github.sha',
    'github.workflow_sha',
    "github.event_name == 'workflow_dispatch'",
  ],
  [
    'testflight-delivery',
    'upload',
    expr("format('testflight-{0}', inputs.channel)"),
    'inputs.source_sha',
    'needs.advisory.outputs.policy_sha',
    "inputs.channel != 'nightly'",
  ],
];
it.each(callers)(
  'executes the first step after the wait in %s / %s before any writes',
  (file, name, boundary, sha, trusted, condition) => {
    const job = workflow(file).jobs[name];
    const step = job.steps[0];
    const mac = name === 'macos-testflight';
    const caller = mac ? workflow('release').jobs['desktop-macos-store'] : job;
    expect(caller.needs).toContain('advisory');
    if (mac)
      expect(caller.with).toMatchObject({
        advisory_decision: expr('needs.advisory.outputs.decision'),
        advisory_policy: expr('needs.advisory.outputs.policy_sha'),
      });
    expect(step.if).toBe(condition);
    if (name === 'desktop-windows')
      expect(step).toHaveProperty('shell', 'bash');
    expect(step).not.toHaveProperty('continue-on-error');
    const minutes = job['timeout-minutes'];
    expect(step.env).toEqual({
      SOURCE: expr(sha),
      POLICY: expr(trusted),
      BOUNDARY: boundary,
      DECISION: expr(
        mac ? 'inputs.advisory_decision' : 'needs.advisory.outputs.decision',
      ),
      JOB_MINUTES: String(minutes),
    });
    const id = file === 'testflight-delivery' ? 'testflight-stable' : boundary;
    const env = { ...context, AUDIT_ID: id };
    const active = {
      ...env,
      NATIVE_WINDOW: advisoryWindow('native', native, env, approvals, now),
    };
    const decision = advisoryWindow('npm', npm, active, approvals, now);
    function run(changes: NodeJS.ProcessEnv, time = now) {
      const result = spawnSyncBounded(
        'bash',
        ['-c', `date() { echo ${time}; }\n${step.run}`],
        {
          encoding: 'utf8',
          timeout: 5000,
          env: {
            ...runner,
            PATH: process.env.PATH,
            DECISION: decision,
            SOURCE: source,
            POLICY: policy,
            BOUNDARY: id,
            JOB_MINUTES: String(minutes),
            ...changes,
          },
        },
      );
      if (result.error) throw result.error;
      return [result.status, result.stdout.trim()];
    }
    const limit = now - 120 + 21600 - minutes * 60;
    expect(run({}, limit - 1)).toEqual([0, '']);
    const refused = [1, expect.stringContaining('::error::')];
    expect(run({}, limit)).toEqual(refused);
    for (const mismatch of [
      { DECISION: '' },
      { DECISION: approval },
      { DECISION: `${decision}x` },
      { SOURCE: policy },
      { POLICY: source },
      { GITHUB_RUN_ATTEMPT: '3' },
      { BOUNDARY: 'another-stage' },
    ])
      expect(run(mismatch)).toEqual(refused);
  },
);

const nightlyDecision = expr(
  'needs.advisory.outputs.decision || needs.security-exception.outputs.decision',
);
const nightlyCallee = {
  DECISION: expr('inputs.security_decision'),
  SOURCE: expr('inputs.source_sha'),
  POLICY: expr('inputs.security_policy'),
  BOUNDARY: 'nightly',
};
const fromCaller = (yes: string, no: string) =>
  expr(`inputs.nightly_decision_from_caller && ${yes} || ${no}`);
// Every job that distributes a Nightly, and the step that performs its first
// external write. A new publisher belongs in this table.
const nightlyPublishers = [
  ['nightly-native-cohort', 'admit-cohort', nightlyCallee, 30],
  ['nightly-native-cohort', 'promote-android', nightlyCallee, 90],
  ['nightly-native-cohort', 'promote-macos', nightlyCallee, 60],
  ['portable-nightly-publish', 'publish', nightlyCallee, 30],
  [
    'nightly',
    'nightly-cli',
    {
      DECISION: nightlyDecision,
      SOURCE: expr('needs.test-gate.outputs.source_sha'),
      POLICY: expr('needs.advisory.outputs.policy_sha'),
      BOUNDARY: 'nightly',
    },
    30,
  ],
  [
    'testflight-delivery',
    'upload',
    {
      DECISION: fromCaller(
        'inputs.nightly_security_decision',
        'needs.advisory.outputs.decision',
      ),
      SOURCE: expr('inputs.source_sha'),
      POLICY: fromCaller(
        'inputs.nightly_security_policy',
        'needs.advisory.outputs.policy_sha',
      ),
      BOUNDARY: fromCaller("'nightly'", "'testflight-nightly'"),
    },
    60,
  ],
] as const;

it.each(nightlyPublishers)(
  'checks the Nightly decision before %s / %s writes, and blocks only when enforcing',
  (file, name, bindings, timeout) => {
    const job = workflow(file).jobs[name];
    const index = job.steps.findIndex(
      (step) => step.name === 'Require a current Nightly security decision',
    );
    const step = job.steps[index];
    if (file === 'nightly') {
      const publish = job.steps[index + 1];
      expect(publish.id).toBe('cli_npm_publish');
      expect(step.if).toBe(publish.if);
    } else if (file === 'testflight-delivery') {
      expect(index).toBe(1);
      expect(step.if).toBe("inputs.channel == 'nightly'");
    } else {
      expect(index).toBe(0);
      expect(step.if).toBeUndefined();
    }
    expect(step).not.toHaveProperty('continue-on-error');
    expect(job['timeout-minutes']).toBe(timeout);
    const { JOB_MINUTES, ...env } = step.env;
    expect(env).toEqual({
      ...bindings,
      GATE: expr('vars.STATION_NIGHTLY_SECURITY_GATE'),
    });
    expect(Number(JOB_MINUTES)).toBeGreaterThanOrEqual(timeout);

    const expires = now + 5 * 3600;
    const identity = `123/2/nightly/${source}/${policy}`;
    const run = (changes: NodeJS.ProcessEnv, time = now) => {
      const result = spawnSyncBounded(
        'bash',
        ['-c', `date() { echo ${time}; }\n${step.run}`],
        {
          encoding: 'utf8',
          timeout: 5000,
          env: {
            ...runner,
            PATH: process.env.PATH,
            GATE: 'enforce',
            DECISION: `npm/${identity}/${expires}`,
            SOURCE: source,
            POLICY: policy,
            BOUNDARY: 'nightly',
            JOB_MINUTES,
            ...changes,
          },
        },
      );
      if (result.error) throw result.error;
      return [result.status, result.stdout.trim()];
    };
    const limit = expires - Number(JOB_MINUTES) * 60;
    expect(run({}, limit - 1)).toEqual([0, '']);
    expect(run({ DECISION: `exception/${identity}/${expires}` })).toEqual([
      0,
      '',
    ]);
    const refused = [1, expect.stringContaining('::error::')];
    const reported = [0, expect.stringMatching(/^::warning::/)];
    expect(run({}, limit)).toEqual(refused);
    expect(run({ GATE: 'report' }, limit)).toEqual(reported);
    for (const bad of [
      { DECISION: '' },
      { DECISION: `native/${identity}/${expires}` },
      { DECISION: `npm/${identity}/${expires}x` },
      { DECISION: `npm/${identity}/${now + 21601}` },
      { SOURCE: policy },
      { POLICY: '' },
      { GITHUB_RUN_ID: '124' },
      { GITHUB_RUN_ATTEMPT: '3' },
      { BOUNDARY: 'testflight-nightly' },
    ]) {
      expect(run(bad)).toEqual(refused);
      expect(run({ ...bad, GATE: '' })).toEqual(reported);
    }
    // A misspelled mode must not quietly turn enforcement off.
    expect(run({ GATE: 'enforced' })).toEqual(refused);
  },
);

it('forwards one decision to every Nightly publisher and keeps staging independent', () => {
  const jobs = workflow('nightly').jobs;
  for (const name of ['native-cohort', 'portable-nightly']) {
    expect(jobs[name].needs).toEqual(
      expect.arrayContaining([
        'advisory',
        'security-exception',
        'advisory-rerun',
      ]),
    );
    // nightly-retry.test.ts evaluates both expressions for each attempt.
    expect(jobs[name].with).toMatchObject({
      security_decision: expr(
        "github.run_attempt == '1' && (needs.advisory.outputs.decision || needs.security-exception.outputs.decision) || needs.advisory-rerun.outputs.decision",
      ),
      security_policy: expr(
        "github.run_attempt == '1' && needs.advisory.outputs.policy_sha || needs.advisory-rerun.outputs.policy_sha",
      ),
    });
  }
  expect(
    workflow('nightly-native-cohort').jobs['deliver-ios'].with,
  ).toMatchObject({
    nightly_decision_from_caller: true,
    nightly_security_decision: nightlyCallee.DECISION,
    nightly_security_policy: nightlyCallee.POLICY,
  });
});

it('lets only a Nightly caller run both scans without failing its run', () => {
  const gate = workflow('release-advisory').jobs;
  for (const name of ['native', 'audit'])
    expect(gate[name]).toHaveProperty(
      'continue-on-error',
      expr('inputs.decision_only'),
    );
  expect(gate.audit).toHaveProperty(
    'if',
    expr(
      "!cancelled() && (needs.native.result == 'success' || inputs.decision_only)",
    ),
  );
  for (const [file, job] of [
    ['release', 'advisory'],
    ['publish-release', 'advisory'],
    ['publish-packages', 'advisory'],
  ])
    expect(workflow(file).jobs[job].with).not.toHaveProperty('decision_only');
});
