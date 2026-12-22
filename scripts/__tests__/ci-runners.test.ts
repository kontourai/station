import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import {
  persistentRunnerPolicyFindings,
  readWorkflowDocuments,
} from '../actionlint-gate.mjs';
import {
  BLACKSMITH_CHECKOUT_ACTION,
  blacksmithPolicyFindings,
  REVIEWED_RUNNER_PAIRS,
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
function evaluate(expression: string, setting: string | undefined) {
  const body = expression.replace(/^\$\{\{|\}\}$/g, '');
  return new Function('vars', `return ${body};`)({
    STATION_CI_RUNNERS: setting,
  });
}

describe('CI runner switch', () => {
  it('uses Blacksmith by default and the original image when set to github', () => {
    for (const [github, blacksmith] of Object.entries(REVIEWED_RUNNER_PAIRS)) {
      const expression = runnerSwitch(github);
      expect(evaluate(expression, undefined)).toBe(blacksmith);
      expect(evaluate(expression, '')).toBe(blacksmith);
      expect(evaluate(expression, 'github')).toBe(github);
      expect(resolveReviewedRunners(`runs-on: ${expression}`)).toBe(
        `runs-on: ${github}`,
      );
    }
  });

  it('leaves no Blacksmith image in the workflows once switched back', () => {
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
    expect(runners(written)).toContain('blacksmith-');
    expect(runners(switched)).not.toMatch(/blacksmith|STATION_CI_RUNNERS/);
  });

  it('keeps a bare, unlisted or reworded Blacksmith image refused', () => {
    for (const runsOn of [
      'blacksmith-4vcpu-ubuntu-2404',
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
