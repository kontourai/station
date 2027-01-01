import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
  persistentRunnerPolicyFindings,
  readWorkflowDocuments,
} from '../actionlint-gate.mjs';
import {
  BLACKSMITH_CHECKOUT_ACTION,
  blacksmithPolicyFindings,
  PAID_PULL_REQUEST_SLOTS,
  REVIEWED_RUNNERS,
  resolveReviewedRunners,
  runnerSwitch,
} from '../lib/ci-runners.mjs';

const FILE = '.github/workflows/example.yml';

function findings(job: Record<string, unknown>, document = {}) {
  return blacksmithPolicyFindings([
    { file: FILE, document: { ...document, jobs: { example: job } } },
  ]).map(({ message }) => message);
}

/** What GitHub evaluates `runs-on` to for a value of STATION_CI_RUNNERS. */
function evaluate(expression: string, setting?: string, event = 'push') {
  const body = expression.replace(/^\$\{\{|\}\}$/g, '');
  return new Function('vars', 'github', `return ${body};`)(
    { STATION_CI_RUNNERS: setting },
    { event_name: event },
  );
}

/** One workflow's jobs with the switch as written, not resolved. */
function writtenJobs(name: string): Record<string, any> {
  const workflow = readWorkflowDocuments({ asWritten: true }).find(
    ({ file }) => file === `.github/workflows/${name}`,
  );
  if (!workflow) throw new Error(`Missing workflow ${name}`);
  return (workflow.document as { jobs: Record<string, any> }).jobs;
}

describe('CI runner switch', () => {
  it.each(Object.entries(REVIEWED_RUNNERS))(
    'runs %s on GitHub unless a provider is named',
    (image, { depot, blacksmith }) => {
      const expression = runnerSwitch(image);
      for (const setting of [undefined, '', 'github', 'Depots'])
        for (const event of ['push', 'merge_group', 'pull_request_target'])
          expect(evaluate(expression, setting, event)).toBe(image);
      for (const [name, runner] of Object.entries({ depot, blacksmith })) {
        expect(evaluate(expression, name)).toBe(runner);
        expect(evaluate(expression, name, 'merge_group')).toBe(runner);
        expect(evaluate(expression, `${name}-queue`, 'merge_group')).toBe(
          runner,
        );
        for (const event of ['push', 'pull_request_target', 'schedule'])
          expect(evaluate(expression, `${name}-queue`, event)).toBe(image);
      }
      expect(resolveReviewedRunners(`runs-on: ${expression}`)).toBe(
        `runs-on: ${image}`,
      );
    },
  );

  it('gives small Linux jobs two cores and resolves to the same image', () => {
    const expression = runnerSwitch('ubuntu-22.04', { small: true });
    expect(evaluate(expression, 'depot')).toBe('depot-ubuntu-22.04');
    expect(evaluate(expression, 'blacksmith')).toBe(
      'blacksmith-2vcpu-ubuntu-2404',
    );
    expect(evaluate(expression)).toBe('ubuntu-22.04');
    expect(resolveReviewedRunners(expression)).toBe('ubuntu-22.04');
  });

  it('keeps Windows pull request checks on GitHub and its queue job on the provider', () => {
    const expression = writtenJobs('windows-pr-verification.yml')[
      'windows-pr-portable'
    ]['runs-on'];
    expect(expression).toBe(
      runnerSwitch('windows-latest', { scope: 'mergeQueue' }),
    );
    for (const [name, runner] of Object.entries(
      REVIEWED_RUNNERS['windows-latest'],
    ))
      for (const setting of [name, `${name}-queue`]) {
        expect(evaluate(expression, setting, 'merge_group')).toBe(runner);
        expect(evaluate(expression, setting, 'pull_request_target')).toBe(
          'windows-latest',
        );
      }
    for (const setting of [undefined, 'github'])
      expect(evaluate(expression, setting, 'merge_group')).toBe(
        'windows-latest',
      );
    expect(resolveReviewedRunners(expression)).toBe('windows-latest');
  });

  it('builds iOS on the provider before landing and on GitHub after it', () => {
    const expression =
      writtenJobs('build-ios.yml')['build-ios-verification']['runs-on'];
    expect(expression).toBe(
      runnerSwitch('macos-26', { scope: 'beforeLanding' }),
    );
    for (const [name, runner] of Object.entries(REVIEWED_RUNNERS['macos-26'])) {
      for (const event of ['pull_request_target', 'merge_group'])
        expect(evaluate(expression, name, event)).toBe(runner);
      expect(evaluate(expression, name, 'push')).toBe('macos-26');
      expect(evaluate(expression, `${name}-queue`, 'merge_group')).toBe(runner);
      expect(evaluate(expression, `${name}-queue`, 'push')).toBe('macos-26');
    }
    expect(resolveReviewedRunners(expression)).toBe('macos-26');
  });

  it('leaves no provider image in the workflows once switched back', () => {
    const switched = readWorkflowDocuments();
    const written = readWorkflowDocuments({ asWritten: true });
    const runners = (documents: { document: any }[]) =>
      JSON.stringify(
        documents.flatMap(({ document }) =>
          Object.values<any>(document.jobs ?? {}).map((job) => [
            job['runs-on'],
            job.strategy,
          ]),
        ),
      );
    expect(runners(written)).toMatch(/depot-ubuntu.*blacksmith-/);
    expect(runners(switched)).not.toMatch(
      /blacksmith|depot|STATION_CI_RUNNERS/,
    );
  });

  it('frees pull requests from the shared slots only on a paid provider', () => {
    const jobs = writtenJobs('ci.yml');
    const group = (
      id: string,
      setting: string | undefined,
      { run = 1, event = 'pull_request_target', bot = false } = {},
    ) =>
      new Function(
        'vars',
        'github',
        'matrix',
        'format',
        'endsWith',
        'startsWith',
        `return ${jobs[id].concurrency.group.replace(/^\$\{\{|\}\}$/g, '')};`,
      )(
        { STATION_CI_RUNNERS: setting },
        {
          event_name: event,
          run_id: run,
          repository: 'kontourai/station',
          ref: 'ref',
          sha: 'sha',
          event: {
            pull_request: {
              number: 4940,
              user: { login: bot ? 'station-automation[bot]' : 'octocat' },
              head: {
                sha: 'head',
                ref: bot ? 'changeset-release/main' : 'feature',
                repo: { full_name: 'kontourai/station' },
              },
              base: { sha: 'base' },
            },
          },
        },
        { shard: 1, part: 'statics' },
        (pattern: string, ...values: unknown[]) =>
          pattern.replace(/\{(\d+)\}/g, (_match, index) =>
            String(values[Number(index)] ?? ''),
          ),
        (value: unknown, suffix: string) => String(value).endsWith(suffix),
        (value: unknown, prefix: string) => String(value).startsWith(prefix),
      );
    expect(Object.keys(PAID_PULL_REQUEST_SLOTS)).toEqual([
      'fast-checks-statics',
      'fast-checks-journeys',
      'fast-checks-shard',
    ]);
    for (const id of Object.keys(PAID_PULL_REQUEST_SLOTS)) {
      for (const paid of ['depot', 'blacksmith']) {
        expect(group(id, paid)).toMatch(/^ci-pr-paid-/);
        expect(group(id, paid, { run: 2 })).not.toBe(group(id, paid));
        expect(group(id, paid, { bot: true })).toBe('ci-pr-release-bot');
        expect(group(id, paid, { event: 'merge_group' })).toMatch(/^ci-fast-/);
      }
      // Pull requests stay on GitHub here, so its pool still needs the slots.
      for (const setting of [undefined, 'github', 'depot-queue'])
        expect(group(id, setting)).toMatch(
          /^ci-pr-(shards|statics|journeys)-even$/,
        );
    }
  });

  it('keeps a bare, unlisted or reworded provider image refused', () => {
    for (const runsOn of [
      'blacksmith-4vcpu-ubuntu-2404',
      'depot-ubuntu-24.04-4',
      "${{ vars.STATION_CI_RUNNERS == 'github' && 'ubuntu-22.04' || 'blacksmith-32vcpu-ubuntu-2404' }}",
      "${{ vars.OTHER == 'github' && 'ubuntu-22.04' || 'blacksmith-4vcpu-ubuntu-2404' }}",
    ]) {
      const source = `jobs:\n  example:\n    runs-on: ${runsOn}\n    steps: [{ run: 'true' }]\n`;
      expect(
        persistentRunnerPolicyFindings([
          { file: FILE, document: load(resolveReviewedRunners(source)) },
        ]).map(({ message }: { message: string }) => message),
      ).toContainEqual(expect.stringContaining('runner routing is unresolved'));
    }
  });

  it('does not resolve a checkout that follows a movable tag', () => {
    expect(resolveReviewedRunners('uses: useblacksmith/checkout@v1')).toContain(
      'useblacksmith/checkout@v1',
    );
    expect(
      findings({ steps: [{ uses: 'useblacksmith/checkout@v1' }] }),
    ).toContainEqual(expect.stringContaining('commit-pinned'));
    expect(findings({ steps: [{ uses: BLACKSMITH_CHECKOUT_ACTION }] })).toEqual(
      [],
    );
  });

  it('keeps the shared git mirror away from credentials', () => {
    const steps = [{ uses: BLACKSMITH_CHECKOUT_ACTION }];
    const refused = expect.stringContaining('shared git mirror');
    expect(findings({ steps, environment: 'release' })).toContainEqual(refused);
    expect(
      findings({ steps, permissions: { contents: 'write' } }),
    ).toContainEqual(refused);
    expect(
      findings({ steps }, { permissions: { 'id-token': 'write' } }),
    ).toContainEqual(refused);
    expect(
      findings({ steps, env: { KEY: '${{ secrets.SIGNING_KEY }}' } }),
    ).toContainEqual(refused);
    expect(
      findings({ steps, permissions: { statuses: 'write' } }),
    ).toContainEqual(refused);
    expect(
      blacksmithPolicyFindings([
        {
          file: '.github/workflows/publish-release.yml',
          document: { jobs: { resolve: { steps } } },
        },
      ]).map(({ message }) => message),
    ).toContainEqual(refused);
    expect(findings({ steps, permissions: { contents: 'read' } })).toEqual([]);
  });

  it('keeps npm publishing and attestation on GitHub-hosted runners', () => {
    const refused = expect.stringContaining('GitHub-hosted runner');
    const runsOn = runnerSwitch('ubuntu-22.04');
    for (const step of [
      { run: 'npm publish --access public' },
      { uses: 'actions/attest-build-provenance@abc' },
      { uses: 'changesets/action@abc' },
    ]) {
      expect(findings({ 'runs-on': runsOn, steps: [step] })).toContainEqual(
        refused,
      );
      expect(
        findings({
          'runs-on': '${{ matrix.runner }}',
          strategy: { matrix: { include: [{ runner: runsOn }] } },
          steps: [step],
        }),
      ).toContainEqual(refused);
      expect(findings({ 'runs-on': 'ubuntu-22.04', steps: [step] })).toEqual(
        [],
      );
    }
  });

  it('holds for every workflow in the repository', () => {
    expect(
      blacksmithPolicyFindings(readWorkflowDocuments({ asWritten: true })),
    ).toEqual([]);
  });
});
