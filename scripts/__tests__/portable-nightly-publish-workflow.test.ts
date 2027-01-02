import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { load } from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import {
  alreadyPublished,
  assertNotRegressing,
  assertPayloadIdentity,
  checkArchives,
  compareNightlyVersions,
  createDryRunKeys,
  DRY_RUN_SIGNING_KEY_ID,
  isStaleRollingManifest,
  ManifestMismatchError,
  NIGHTLY_MANIFEST_ASSET,
  portableNightlyVersion,
  publicationLocations,
  ROLLING_NIGHTLY_TAG,
  reservedNightlyVersion,
  verifyExpectedManifest,
  verifyPublishedAssets,
} from '../portable-nightly-publication.mjs';
import { createCohortPlan } from '../release-cohort.mjs';
import { platformPayload } from './fixtures/release-manifest-v2';

/**
 * #2675 slice E. The portable Nightly publication must be impossible without
 * the owner's explicit gate, so these tests read the real workflow graph and
 * evaluate the publish job's own `if:` against the scenarios that must NOT
 * publish, and drive the real signer and helper CLIs as children.
 */

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
};
type Job = {
  needs?: string | string[];
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  secrets?: unknown;
  permissions?: Record<string, string>;
  environment?: unknown;
  env?: Record<string, string>;
  steps?: Step[];
};
type Workflow = {
  on?: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs: Record<string, Job>;
};

const repoRoot = resolve(import.meta.dirname, '../..');
const workflowsDir = join(repoRoot, '.github/workflows');
const readWorkflow = (name: string) =>
  load(readFileSync(join(workflowsDir, name), 'utf8')) as Workflow;
const PUBLISH_WORKFLOW = 'portable-nightly-publish.yml';
const publication = readWorkflow(PUBLISH_WORKFLOW);
const nightly = readWorkflow('nightly.yml');
const GATE_VARIABLE = 'STATION_PORTABLE_NIGHTLY_PUBLISH';
const SIGNING_SECRET = 'STATION_PORTABLE_NIGHTLY_MANIFEST_SIGNING_KEY';

const makeTempDir = trackTempDirs({ lifetime: 'file' });

/** Top-level `&&` conjuncts of a `${{ }}` expression (never inside parens). */
function conjuncts(expression: string): string[] {
  const inner = expression
    .trim()
    .replace(/^\$\{\{|\}\}$/g, '')
    .trim();
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index];
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (depth === 0 && inner.startsWith('&&', index)) {
      parts.push(current.trim());
      current = '';
      index += 1;
      continue;
    }
    current += char;
  }
  parts.push(current.trim());
  return parts;
}

type Context = {
  cancelled?: boolean;
  plan?: string;
  vars: Record<string, string>;
  ref: string;
  workflowRef: string;
  repository: string;
  reserved: string;
  assemble: string;
  verified: string;
  releaseTag: string;
};

/**
 * Evaluates the publish gate's conjuncts against a scenario. Only the
 * comparison shapes the gate is allowed to use are understood; anything else
 * throws, so a rewritten gate cannot pass these scenarios by being opaque.
 */
function gateAllows(expression: string, context: Context): boolean {
  const value = (operand: string): string => {
    const literal = operand.match(/^'([^']*)'$/);
    if (literal) return literal[1];
    const variable = operand.match(/^vars\.([A-Z_]+)$/);
    if (variable) return context.vars[variable[1]] ?? '';
    const format = operand.match(/^format\('([^']*)', github\.repository\)$/);
    if (format) return format[1].replace('{0}', context.repository);
    const known: Record<string, string> = {
      'github.ref': context.ref,
      'github.workflow_ref': context.workflowRef,
      'needs.plan.result': context.plan ?? 'success',
      'needs.plan.outputs.reserved': context.reserved,
      'needs.assemble.result': context.assemble,
      'needs.assemble.outputs.verified': context.verified,
      'needs.plan.outputs.release_tag': context.releaseTag,
    };
    if (operand in known) return known[operand];
    throw new Error(`unrecognised gate operand: ${operand}`);
  };
  // `contains(fromJSON(format('[...]', github.repository)), github.workflow_ref)`:
  // exact membership of the caller identity in a literal list.
  const membership = (part: string): boolean | null => {
    const match = part.match(
      /^contains\(fromJSON\(format\('(\[[^']*\])', github\.repository\)\), github\.workflow_ref\)$/,
    );
    if (!match) return null;
    const list = JSON.parse(
      match[1].replaceAll('{0}', context.repository),
    ) as unknown;
    if (!Array.isArray(list)) throw new Error('membership list is not a list');
    return list.includes(context.workflowRef);
  };
  return conjuncts(expression).every((part) => {
    if (part === '!cancelled()') return !context.cancelled;
    const member = membership(part);
    if (member !== null) return member;
    const comparison = part.match(/^(.+?) (==|!=) (.+)$/);
    if (!comparison) throw new Error(`unrecognised gate conjunct: ${part}`);
    const [, left, operator, right] = comparison;
    const equal = value(left.trim()) === value(right.trim());
    return operator === '==' ? equal : !equal;
  });
}

/** A literal GitHub expression, as the workflow YAML spells it. */
const expr = (inner: string) => `\${{ ${inner} }}`;
const REPOSITORY = 'kontourai/station';
const NIGHTLY_ON_MAIN = `${REPOSITORY}/.github/workflows/nightly.yml@refs/heads/main`;
// Main qualification calls nightly.yml, and a called workflow's
// github.workflow_ref names the top-level caller.
const QUALIFICATION_ON_MAIN = `${REPOSITORY}/.github/workflows/main-qualification.yml@refs/heads/main`;
const enabledNightly: Context = {
  vars: { [GATE_VARIABLE]: 'enabled' },
  ref: 'refs/heads/main',
  workflowRef: NIGHTLY_ON_MAIN,
  repository: REPOSITORY,
  reserved: 'true',
  assemble: 'success',
  verified: 'true',
  releaseTag: 'v0.1.11-nightly.245600',
};

/** Every step that changes what is published or signs with the real key. */
function isPublicationEffect(step: Step): boolean {
  const run = step.run ?? '';
  return (
    /gh release (create|upload|edit|delete)|gh api[^\n]*(POST|PATCH|DELETE)/.test(
      run,
    ) ||
    (run.includes('ecosystem-manifest.mjs create') &&
      !run.includes('--allow-unpinned-key'))
  );
}

function referencesCredential(value: unknown): boolean {
  return /\bsecrets\b|github\.token|GITHUB_TOKEN/.test(JSON.stringify(value));
}

describe('portable Nightly publication workflow: the owner gate', () => {
  const publish = publication.jobs.publish;
  const gate = publish.if ?? '';

  it('publishes nothing when the owner has not set the gate variable', () => {
    expect(gate).toContain(`vars.${GATE_VARIABLE} == 'enabled'`);
    for (const value of [undefined, '', 'true', 'Enabled', 'enabled ']) {
      const vars: Record<string, string> =
        value === undefined ? {} : { [GATE_VARIABLE]: value };
      expect(gateAllows(gate, { ...enabledNightly, vars }), String(value)).toBe(
        false,
      );
    }
  });

  it('keeps a direct dispatch, on main or any branch, a dry run even with the gate enabled', () => {
    for (const context of [
      {
        ...enabledNightly,
        workflowRef: `${REPOSITORY}/.github/workflows/${PUBLISH_WORKFLOW}@refs/heads/main`,
        reserved: 'false',
      },
      {
        ...enabledNightly,
        ref: 'refs/heads/feat/x',
        workflowRef: `${REPOSITORY}/.github/workflows/${PUBLISH_WORKFLOW}@refs/heads/feat/x`,
        reserved: 'false',
      },
      // Nightly dispatched on a branch, or from a fork's copy of the workflow.
      {
        ...enabledNightly,
        ref: 'refs/heads/feat/x',
        workflowRef: `${REPOSITORY}/.github/workflows/nightly.yml@refs/heads/feat/x`,
      },
      {
        ...enabledNightly,
        workflowRef:
          'someone/station/.github/workflows/nightly.yml@refs/heads/main',
      },
      // Main qualification on a branch, or from a fork's copy.
      {
        ...enabledNightly,
        ref: 'refs/heads/feat/x',
        workflowRef: `${REPOSITORY}/.github/workflows/main-qualification.yml@refs/heads/feat/x`,
      },
      {
        ...enabledNightly,
        workflowRef:
          'someone/station/.github/workflows/main-qualification.yml@refs/heads/main',
      },
      // Any other workflow on main that might call this one.
      {
        ...enabledNightly,
        workflowRef: `${REPOSITORY}/.github/workflows/release.yml@refs/heads/main`,
      },
      // A synthetic (unreserved) version or a failed dry run never publishes.
      { ...enabledNightly, reserved: 'false' },
      { ...enabledNightly, assemble: 'failure' },
      // continue-on-error can report a failed dry run as a success; only
      // assemble's last step sets `verified`.
      { ...enabledNightly, verified: '' },
      // A plan that failed before naming the release never publishes.
      { ...enabledNightly, releaseTag: '' },
    ])
      expect(gateAllows(gate, context), JSON.stringify(context)).toBe(false);
  });

  it('publishes only for the enabled, reserved Nightly on main', () => {
    expect(gateAllows(gate, enabledNightly)).toBe(true);
  });

  it('publishes for the Nightly that Main qualification starts on main', () => {
    expect(
      gateAllows(gate, {
        ...enabledNightly,
        workflowRef: QUALIFICATION_ON_MAIN,
      }),
    ).toBe(true);
    // The dry-run summary names the same two entry points as the gate.
    const record = publication.jobs.assemble.steps?.find(
      (step) => step.name === 'Record what this run will do',
    );
    expect(record?.run).toContain(
      '"$GITHUB_REPOSITORY/.github/workflows/nightly.yml@refs/heads/main" | "$GITHUB_REPOSITORY/.github/workflows/main-qualification.yml@refs/heads/main") entry=nightly ;;',
    );
  });

  it('has no reusable Nightly caller that can bypass its independent entry gate', () => {
    const nightlyCallers = readdirSync(workflowsDir)
      .filter((file) => /\.ya?ml$/.test(file))
      .filter((file) =>
        Object.values(readWorkflow(file).jobs ?? {}).some(
          (job) => job?.uses === './.github/workflows/nightly.yml',
        ),
      );
    expect(nightlyCallers).toEqual([]);
  });

  it('is a plain conjunction that nothing upstream can widen', () => {
    // always() would run it after a failed dry run; a top-level || would let
    // one disjunct bypass the variable.
    expect(gate).not.toMatch(/always\(\)|\|\||success\(\)|failure\(\)/);
    expect(publish.needs).toEqual(['plan', 'assemble']);
    expect(gateAllows(gate, { ...enabledNightly, cancelled: true })).toBe(
      false,
    );
    expect(gateAllows(gate, { ...enabledNightly, plan: 'failure' })).toBe(
      false,
    );
    // The plan reports `reserved` only after re-reading the reservation tag.
    const plan = publication.jobs.plan.steps?.find(
      (step) =>
        step.name === 'Bind the source SHA and derive the Nightly version',
    );
    expect(plan?.run).toContain('refs/tags/nightly-version-code/$VERSION_CODE');
    expect(plan?.run).toContain('test "$reserved" = "$SOURCE_SHA"');
  });

  it('can only run on triggers the owner controls', () => {
    expect(Object.keys(publication.on ?? {}).sort()).toEqual([
      'workflow_call',
      'workflow_dispatch',
    ]);
    // A dispatch takes no input that could name a version or a publish mode.
    expect(publication.on?.workflow_dispatch ?? null).toBeNull();
    // Its one caller is Nightly; no pull-request workflow calls it.
    const callers = readdirSync(workflowsDir)
      .filter((file) => /\.ya?ml$/.test(file))
      .filter((file) =>
        Object.values(readWorkflow(file).jobs ?? {}).some(
          (job) => job?.uses === `./.github/workflows/${PUBLISH_WORKFLOW}`,
        ),
      );
    expect(callers).toEqual(['nightly.yml']);
    expect(Object.keys(nightly.on ?? {}).join()).not.toMatch(/pull_request/);
  });
});

describe('portable Nightly publication workflow: token, secret and effect scope', () => {
  it('grants contents: write to the publish job alone, and id-token to nothing', () => {
    expect(publication.permissions).toEqual({ contents: 'read' });
    for (const [id, job] of Object.entries(publication.jobs))
      expect(job.permissions, id).toEqual(
        id === 'publish'
          ? { contents: 'write' }
          : ['check-archives', 'verify-archives'].includes(id)
            ? { contents: 'read', actions: 'read' }
            : { contents: 'read' },
      );
    expect(JSON.stringify(publication)).not.toContain('id-token');
  });

  it('reads the signing secret only in the publish job, inside the protected environment', () => {
    const publish = publication.jobs.publish;
    expect(publish.environment).toBe('portable-nightly-signing');
    for (const [id, job] of Object.entries(publication.jobs)) {
      if (id === 'publish') continue;
      const inspected = structuredClone(job);
      if (['check-archives', 'verify-archives'].includes(id)) {
        const read = inspected.steps?.find((step) =>
          step.run?.includes('gh api --paginate --slurp'),
        );
        expect(read?.env?.GH_TOKEN).toBe(expr('github.token'));
        delete read?.env?.GH_TOKEN;
      }
      if (id === 'plan') {
        expect(inspected.permissions).toEqual({ contents: 'read' });
        const historySteps = (inspected.steps ?? []).filter(
          (step) =>
            step.name ===
            'Refuse a Nightly base at or below a published RC or final',
        );
        expect(historySteps).toHaveLength(1);
        expect(historySteps[0].env?.GH_TOKEN).toBe(`\${{ github.token }}`);
        delete historySteps[0].env?.GH_TOKEN;
      }
      expect(referencesCredential(inspected), id).toBe(false);
    }
    const secretSteps = (publish.steps ?? []).filter((step) =>
      /\bsecrets\./.test(JSON.stringify(step)),
    );
    expect(secretSteps.map((step) => step.name)).toEqual([
      'Sign with the pinned Nightly key',
    ]);
    expect(secretSteps[0].env).toEqual({
      SIGNING_KEY: `\${{ secrets.${SIGNING_SECRET} }}`,
    });
    expect(secretSteps[0].run).toContain(
      '--key-id station-portable-nightly-2026-09',
    );
    // The workflow declares no secrets to be passed in; the key lives only in
    // the environment. The caller must still inherit, because a reusable
    // workflow's job reads its environment's secrets only then: without it
    // the first enabled Nightly signed with an empty key.
    expect(JSON.stringify(publication.on?.workflow_call)).not.toContain(
      'secrets',
    );
    expect(nightly.jobs['portable-nightly'].secrets).toBe('inherit');
  });

  it('keeps every publication effect in the publish job, rolling manifest last and re-verified', () => {
    for (const [id, job] of Object.entries(publication.jobs)) {
      if (id === 'publish') continue;
      for (const step of job.steps ?? [])
        expect(isPublicationEffect(step), `${id}: ${step.name}`).toBe(false);
    }
    const steps = publication.jobs.publish.steps ?? [];
    const index = (name: string) => {
      const found = steps.findIndex((step) => step.name === name);
      expect(found, name).toBeGreaterThanOrEqual(0);
      return found;
    };
    const effects = steps
      .map((step, position) => ({ step, position }))
      .filter(({ step }) => isPublicationEffect(step));
    const rolling = index('Replace the rolling Nightly manifest (last)');
    expect(effects.at(-1)?.position).toBe(rolling);
    expect(steps[rolling].run).toContain('gh release upload "$ROLLING_TAG"');
    // Before the rolling write: the pinned-key verify, the not-newer refusal,
    // the pointer and immutability checks, and the versioned upload with its
    // re-download comparison.
    for (const name of [
      'Verify the signed manifest with the pinned key table',
      'Refuse to publish over a newer or equal rolling Nightly',
      "Require the owner's rolling pointer release and a fresh version",
      'Upload the versioned release assets',
      'Re-download the versioned assets and compare them with the manifest',
    ])
      expect(index(name), name).toBeLessThan(rolling);
    const reverify = index(
      'Re-fetch and re-verify the rolling manifest with the pinned key',
    );
    expect(reverify).toBe(rolling + 1);
    expect(steps[reverify].run).toContain('--manifest "$ROLLING_MANIFEST_URL"');
    // Pinned-key verification: no --keys or --public-key override.
    expect(steps[reverify].run).not.toMatch(/--keys|--public-key/);
    // The versioned release is never the repository's "latest".
    expect(steps[index('Upload the versioned release assets')].run).toContain(
      '--latest=false',
    );
    // This Nightly's installers ride on its immutable release, created with
    // it, and are read back byte for byte before the rolling write.
    expect(steps[index('Upload the versioned release assets')].run).toMatch(
      /gh release create "\$RELEASE_TAG" [^\n]* install\.sh install\.ps1\n/,
    );
    const readback =
      steps[
        index(
          'Re-download the versioned assets and compare them with the manifest',
        )
      ].run ?? '';
    expect(readback).toContain('for script in install.sh install.ps1; do');
    expect(readback).toContain(
      'cmp "$script" "$RUNNER_TEMP/published-$script"',
    );
  });

  it("refuses a payload that is not this run's Nightly before signing or any release exists", () => {
    const steps = publication.jobs.publish.steps ?? [];
    const check = steps.findIndex(
      (step) => step.name === "Confirm the payload is this run's Nightly",
    );
    const firstSecretOrEffect = steps.findIndex(
      (step) =>
        /\bsecrets\./.test(JSON.stringify(step)) || isPublicationEffect(step),
    );
    expect(check).toBeGreaterThanOrEqual(0);
    expect(check).toBeLessThan(firstSecretOrEffect);
    expect(steps[check].run).toContain(
      'check-payload --payload "$RUNNER_TEMP/publication/payload.json" --version "$VERSION" --source-sha "$SOURCE_SHA"',
    );
    const payload = platformPayload();
    const expected = {
      version: '0.7.0-nightly.12',
      sourceSha: '0123456789abcdef0123456789abcdef01234567',
    };
    expect(assertPayloadIdentity(payload, expected)).toBe(payload);
    for (const [override, reason] of [
      [{ version: '0.7.0-nightly.13' }, /version 0.7.0-nightly.13/],
      [{ releaseTag: 'v0.7.0-nightly.13' }, /releaseTag/],
      [{ sourceSha: 'f'.repeat(40) }, /sourceSha/],
      [{ channel: 'stable' }, /channel stable \(expected nightly\)/],
    ] as const)
      expect(() =>
        assertPayloadIdentity(platformPayload(override), expected),
      ).toThrow(reason);
    const cli = runNode('scripts/portable-nightly-publication.mjs', [
      'check-payload',
      '--payload',
      writeJson('identity-payload.json', payload),
      '--version',
      '0.7.0-nightly.11',
      '--source-sha',
      expected.sourceSha,
    ]);
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain("payload is not this run's Nightly");
  });

  it('finds a draft left by a failed run and names its cleanup instead of retrying over it', () => {
    const step = (publication.jobs.publish.steps ?? []).find(
      (candidate) =>
        candidate.name ===
        "Require the owner's rolling pointer release and a fresh version",
    );
    // Drafts have no tag, so a view by tag is not the check.
    expect(step?.run).not.toContain('gh release view "$RELEASE_TAG"');
    expect(step?.run).toContain(
      'gh api --paginate "repos/$GITHUB_REPOSITORY/releases?per_page=100"',
    );
    expect(step?.run).toContain('select(.tag_name == env.RELEASE_TAG)');
    expect(step?.run).toContain('if [ "$release_draft" = true ]; then');
    expect(step?.run).toContain(
      'gh api --method DELETE repos/$GITHUB_REPOSITORY/releases/$release_id',
    );
  });

  it('dry-runs the whole signing path with a throwaway key the pinned table refuses', () => {
    const assemble = publication.jobs.assemble.steps ?? [];
    const sign = assemble.find(
      (step) => step.name === 'Sign with a throwaway key and verify',
    );
    expect(sign?.run).toContain('--allow-unpinned-key');
    expect(sign?.run).toContain(`--key-id ${DRY_RUN_SIGNING_KEY_ID}`);
    expect(sign?.run).toContain(
      'if node scripts/ecosystem-manifest.mjs verify --manifest publication/dry-run-manifest.json > /dev/null 2>&1; then',
    );
    const assembleStep = assemble.find((step) =>
      step.run?.includes('ecosystem-manifest.mjs assemble'),
    );
    expect(assembleStep?.run).toContain('--channel nightly');
    expect(assembleStep?.run).not.toMatch(/--allow-partial|--targets/);
  });

  it('builds through the reusable archive workflow for the nightly ring', () => {
    const archives = publication.jobs.archives;
    expect(archives.uses).toBe(
      './.github/workflows/portable-server-archives.yml',
    );
    expect(archives.with).toEqual({
      ref: expr('needs.plan.outputs.source_sha'),
      version: expr('needs.plan.outputs.version'),
      ring: 'nightly',
      non_blocking: expr(`vars.${GATE_VARIABLE} != 'enabled'`),
    });
  });
});

describe('the dry run cannot turn Nightly red until publication is enabled', () => {
  const NON_BLOCKING = expr(`vars.${GATE_VARIABLE} != 'enabled'`);
  const archivesWorkflow = readWorkflow('portable-server-archives.yml');

  it('marks every dry-run job continue-on-error while the gate is off, and never publish', () => {
    expect(publication.jobs.plan).toMatchObject({
      'continue-on-error': NON_BLOCKING,
    });
    expect(publication.jobs.assemble).toMatchObject({
      'continue-on-error': NON_BLOCKING,
    });
    // A reusable-workflow call cannot take continue-on-error; the callee's
    // matrix does, from this input.
    expect(publication.jobs.archives.with?.non_blocking).toBe(NON_BLOCKING);
    expect(
      (archivesWorkflow.jobs.archive as Record<string, unknown>)[
        'continue-on-error'
      ],
    ).toBe(expr('inputs.non_blocking == true'));
    expect(
      (
        (archivesWorkflow.on ?? {}).workflow_call as {
          inputs: Record<string, unknown>;
        }
      ).inputs.non_blocking,
    ).toMatchObject({ required: false, default: false, type: 'boolean' });
    expect(Object.hasOwn(publication.jobs.publish, 'continue-on-error')).toBe(
      false,
    );
    expect(
      Object.hasOwn(nightly.jobs['portable-nightly'], 'continue-on-error'),
    ).toBe(false);
  });

  it('lets no plan or assemble step be skipped or tolerated before the outputs publish trusts', () => {
    // A step-level continue-on-error or if would let a failed or skipped
    // check still reach the step that sets `reserved` or `verified`.
    for (const id of ['plan', 'assemble']) {
      for (const step of publication.jobs[id].steps ?? []) {
        const label = `${id}: ${step.name ?? step.uses}`;
        expect(Object.hasOwn(step, 'continue-on-error'), label).toBe(false);
        expect(Object.hasOwn(step, 'if'), label).toBe(false);
      }
    }
    const plan = publication.jobs.plan as {
      outputs?: Record<string, string>;
      steps?: Array<Step & { id?: string }>;
    };
    expect(plan.outputs?.reserved).toBe(
      expr('steps.reserved.outputs.reserved'),
    );
    expect(plan.steps?.at(-1)?.id).toBe('reserved');
    // Only the last step writes `reserved`.
    for (const step of plan.steps?.slice(0, -1) ?? [])
      expect(step.run ?? '', step.name).not.toMatch(/reserved=(true|false)/);
    expect(conjuncts(publication.jobs.publish.if ?? '')).toContain(
      "needs.plan.outputs.release_tag != ''",
    );
  });

  it('gates publication on the output only a finished dry run sets', () => {
    const steps = publication.jobs.assemble.steps ?? [];
    expect(steps.at(-1)).toMatchObject({
      id: 'verified',
      run: `echo 'verified=true' >> "$GITHUB_OUTPUT"`,
    });
    expect(steps.at(-1)?.if).toBeUndefined();
    expect(
      (publication.jobs.assemble as { outputs?: Record<string, string> })
        .outputs,
    ).toEqual({ verified: expr('steps.verified.outputs.verified') });
    expect(conjuncts(publication.jobs.publish.if ?? '')).toContain(
      "needs.assemble.outputs.verified == 'true'",
    );
  });

  it('leaves main-health keyed on the run conclusion, with no portable job it waits for', () => {
    const mainHealth = readWorkflow('main-health.yml');
    expect(mainHealth.jobs['report-failure'].if).toContain(
      "github.event.workflow_run.conclusion == 'failure'",
    );
    const text = readFileSync(join(workflowsDir, 'main-health.yml'), 'utf8');
    expect(text).not.toMatch(/[Pp]ortable server Nightly/);
  });
});

describe('Nightly caller', () => {
  const caller = nightly.jobs['portable-nightly'];

  it('passes the native reservation as the version and waits for source usability', () => {
    expect(caller.uses).toBe(`./.github/workflows/${PUBLISH_WORKFLOW}`);
    expect(caller.with).toEqual({
      source_sha: expr('needs.test-gate.outputs.source_sha'),
      marketing_version: expr(
        'needs.native-reservation.outputs.marketing_version',
      ),
      version_code: expr('needs.native-reservation.outputs.version_code'),
      security_decision: expr(
        "github.run_attempt == '1' && (needs.advisory.outputs.decision || needs.security-exception.outputs.decision) || needs.advisory-rerun.outputs.decision",
      ),
      security_policy: expr(
        "github.run_attempt == '1' && needs.advisory.outputs.policy_sha || needs.advisory-rerun.outputs.policy_sha",
      ),
    });
    expect(caller.needs).toEqual([
      'test-gate',
      'native-reservation',
      'advisory',
      'security-exception',
      'advisory-rerun',
    ]);
    const parts = conjuncts(caller.if ?? '');
    for (const required of [
      "needs['test-gate'].result == 'success'",
      "github.ref == 'refs/heads/main'",
      "needs['native-reservation'].result == 'success'",
      "needs['native-reservation'].outputs.build == 'true'",
      "needs['native-reservation'].outputs.published == 'false'",
    ])
      expect(parts).toContain(required);
    // Native build health does not gate the server; the reservation does.
    expect(caller.if).not.toContain('native-stage');
  });

  const sha = 'a'.repeat(40);
  const evaluate = (
    id: string,
    needs: Record<string, { result: string; outputs: Record<string, string> }>,
    cancelled = false,
  ) =>
    Function(
      'needs',
      'github',
      'always',
      'cancelled',
      `return (${(nightly.jobs[id].if ?? '').slice(3, -2)})`,
    )(
      needs,
      { ref: 'refs/heads/main', sha, event_name: 'schedule' },
      () => true,
      () => cancelled,
    );
  const gate = { result: 'success', outputs: { source_sha: sha } };
  const reserved = {
    result: 'success',
    outputs: {
      build: 'true',
      published: 'false',
      marketing_version: '0.2.0',
      version_code: '254801',
    },
  };

  // The stage's outputs can arrive empty although planning succeeded, when
  // GitHub could not start one of its jobs (Nightly runs 51314744319, where no
  // Mac was free, and 48879187406, where an environment could not be read).
  it.each(['success', 'failure', 'cancelled'])(
    'builds the server from the reservation when the native stage ended %s without outputs',
    (result) => {
      const needs = {
        'test-gate': gate,
        'native-stage': { result, outputs: {} },
        'native-reservation': reserved,
      };
      expect(evaluate('portable-nightly', needs)).toBe(true);
      expect(evaluate('native-reservation', needs)).toBe(true);
      // A person cancelling the run still stops both.
      expect(evaluate('native-reservation', needs, true)).toBe(false);
      expect(evaluate('portable-nightly', needs, true)).toBe(false);
    },
  );

  it.each([
    ['the plan had nothing to build', 'success', { build: 'false' }],
    ['the plan could not be read', 'failure', { build: 'true' }],
    // GitHub reads an unset output as the empty string.
    [
      'the read named no version',
      'success',
      { build: 'true', version_code: '' },
    ],
    ['the read never ran', 'skipped', {}],
    [
      'the first attempt already published it',
      'success',
      { ...reserved.outputs, published: 'true' },
    ],
    [
      'it is not known whether one is out',
      'success',
      { ...reserved.outputs, published: '' },
    ],
  ])('builds no server when %s', (_label, result, outputs) => {
    expect(
      evaluate('portable-nightly', {
        'test-gate': gate,
        'native-stage': { result: 'success', outputs: reserved.outputs },
        'native-reservation': {
          result,
          outputs: outputs as Record<string, string>,
        },
      }),
    ).toBe(false);
  });

  it('lets no Nightly job depend on outputs a lost runner can empty', () => {
    const readers: string[] = [];
    for (const [id, job] of Object.entries(nightly.jobs)) {
      const text = JSON.stringify(job);
      for (const need of [job.needs ?? []].flat()) {
        if (!nightly.jobs[need].uses) continue;
        const reads =
          text.includes(`needs.${need}.outputs.`) ||
          text.includes(`needs['${need}'].outputs.`);
        const needsSuccess = conjuncts(job.if ?? '').includes(
          `needs['${need}'].result == 'success'`,
        );
        if (reads && !needsSuccess) readers.push(`${id} <- ${need}`);
      }
    }
    // The Mac app's report says so itself when its outcome was lost. Each
    // publisher checks the security decision itself, and handles an empty one
    // as STATION_NIGHTLY_SECURITY_GATE says.
    expect(readers.sort()).toEqual([
      'desktop-server-start <- native-stage',
      'native-cohort <- advisory',
      'native-cohort <- advisory-rerun',
      'nightly-cli <- advisory',
      'portable-nightly <- advisory',
      'portable-nightly <- advisory-rerun',
      'security-exception <- advisory',
    ]);
  });

  it('reads the plan this run uploaded in the last step of planning', () => {
    const upload = readWorkflow('nightly-native-stage.yml').jobs[
      'plan-cohort'
    ].steps?.at(-1);
    expect(upload?.uses).toMatch(/^actions\/upload-artifact@/);
    expect(String(upload?.with?.path)).toContain('cohort-plan.json');
    const job = nightly.jobs['native-reservation'];
    const download = job.steps?.find((step) =>
      step.uses?.startsWith('actions/download-artifact@'),
    );
    expect(download?.with?.name).toBe(upload?.with?.name);
    expect(job.permissions).toEqual({ contents: 'read', actions: 'read' });
  });

  // The step's shell is bash on the Linux runner it uses.
  it.skipIf(process.platform === 'win32').each([
    ['0', 0, 'build=false\n'],
    ['1', 0, 'build=true\n'],
    ['null', 1, ''],
    ['', 1, ''],
  ])('decides from an artifact count of %j', (count, status, output) => {
    const dir = makeTempDir('station-native-plan-');
    writeFileSync(join(dir, 'gh'), `#!/bin/sh\nprintf '%s\\n' '${count}'\n`, {
      mode: 0o755,
    });
    const outputPath = join(dir, 'output');
    writeFileSync(outputPath, '');
    const find = nightly.jobs['native-reservation'].steps?.find(
      (step) => step.name === "Find this run's native plan",
    );
    const result = spawnSync('bash', ['-c', find?.run ?? 'exit 99'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${dir}:${process.env.PATH}`,
        GITHUB_OUTPUT: outputPath,
        GITHUB_REPOSITORY: 'kontourai/station',
        GITHUB_RUN_ID: '51314744319',
      },
      windowsHide: true,
      timeout: 30_000,
    });
    expect(result.status, result.stderr).toBe(status);
    expect(readFileSync(outputPath, 'utf8')).toBe(output);
  });

  it('passes Actions read for allocation checks alongside the publisher permission', () => {
    expect(caller.permissions).toEqual({ contents: 'write', actions: 'read' });
  });
});

describe('portable Nightly helpers', () => {
  it('derives the UTC date and two-digit build from the reserved native code', () => {
    expect(portableNightlyVersion('0.1.11', '245600')).toBe(
      '0.1.11-nightly.2026092200',
    );
    expect(portableNightlyVersion('0.1.11', 249900)).toBe(
      '0.1.11-nightly.2026110400',
    );
    expect(portableNightlyVersion('0.1.11', 249901)).toBe(
      '0.1.11-nightly.2026110401',
    );
    for (const [marketing, code] of [
      ['0.1.11-nightly.1', '1'],
      ['0.1', '1'],
      ['0.1.11', '0'],
      ['0.1.11', '01'],
      ['0.1.11', ''],
      ['0.1.11', '2.1'],
      ['0.1.11', '2100000001'],
    ])
      expect(() => portableNightlyVersion(marketing, code)).toThrow();
  });

  it('reads the reserved version only from this source and run', () => {
    const facts = (over: Record<string, unknown> = {}) => ({
      channel: 'nightly',
      sourceSha: 'a'.repeat(40),
      workflowRunId: '51314744319',
      versionIdentities: {
        android: {
          packageName: 'io.kontourai.station.nightly',
          versionCode: 254801,
          versionName: '0.2.0-nightly.20261223.1',
        },
        desktop: {
          bundleVersion: '254801',
          releaseTag: 'nightly-desktop',
          version: '0.2.0-nightly.20261223.1',
        },
      },
      availabilityPolicy: {
        releaseMode: 'per-platform',
        requiredReceipt: 'provider-backed',
        externalEvidenceAuthority: 'github-artifact-attestation',
      },
      requiredPlatforms: ['android', 'linux', 'macos', 'windows'],
      ...over,
    });
    const own = { sourceSha: 'a'.repeat(40), runId: '51314744319' };
    const plan = createCohortPlan(facts());
    expect(reservedNightlyVersion(plan, own)).toEqual({
      marketingVersion: '0.2.0',
      versionCode: '254801',
    });
    expect(() =>
      reservedNightlyVersion(plan, { ...own, sourceSha: 'b'.repeat(40) }),
    ).toThrow(/names source/);
    expect(() =>
      reservedNightlyVersion(plan, { ...own, runId: '51314744320' }),
    ).toThrow(/belongs to run/);
    const edited = structuredClone(plan);
    edited.versionIdentities.android.versionCode = 254802;
    edited.versionIdentities.desktop.bundleVersion = '254802';
    expect(() => reservedNightlyVersion(edited, own)).toThrow(/canonical/);
    expect(() =>
      reservedNightlyVersion(
        createCohortPlan(facts({ channel: 'preview' })),
        own,
      ),
    ).toThrow(/not nightly/);
    const split = facts();
    split.versionIdentities.desktop.bundleVersion = '254800';
    expect(() => reservedNightlyVersion(createCohortPlan(split), own)).toThrow(
      /for desktop/,
    );
  });

  it('orders Nightly versions numerically, release first', () => {
    expect(
      compareNightlyVersions('0.1.11-nightly.9', '0.1.11-nightly.10'),
    ).toBe(-1);
    expect(
      compareNightlyVersions('0.1.12-nightly.1', '0.1.11-nightly.99'),
    ).toBe(1);
    expect(compareNightlyVersions('0.1.11-nightly.5', '0.1.11-nightly.5')).toBe(
      0,
    );
    expect(() =>
      compareNightlyVersions('0.1.11', '0.1.11-nightly.1'),
    ).toThrow();
  });

  it('points artifacts at the versioned release and the manifest at the rolling pointer', () => {
    expect(publicationLocations(REPOSITORY, '0.1.11-nightly.245600')).toEqual({
      releaseTag: 'v0.1.11-nightly.245600',
      baseUrl:
        'https://github.com/kontourai/station/releases/download/v0.1.11-nightly.245600/',
      rollingTag: ROLLING_NIGHTLY_TAG,
      manifestAsset: NIGHTLY_MANIFEST_ASSET,
      rollingManifestUrl: `https://github.com/kontourai/station/releases/download/${ROLLING_NIGHTLY_TAG}/${NIGHTLY_MANIFEST_ASSET}`,
    });
    expect(() =>
      publicationLocations('bad repo', '0.1.11-nightly.1'),
    ).toThrow();
    expect(() => publicationLocations(REPOSITORY, '0.1.11')).toThrow();
  });
});

const scratch = makeTempDir('station-portable-nightly-');
let archiveFixtures = 0;

function runNode(script: string, args: string[]) {
  return spawnSync(process.execPath, [join(repoRoot, script), ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  });
}

function writeJson(name: string, value: unknown): string {
  const path = join(scratch, name);
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  return path;
}

describe('dry-run signing through the real signer CLI', () => {
  const payload = platformPayload();
  const payloadPath = writeJson('payload.json', payload);
  const keysDir = join(scratch, 'keys');

  it('signs with a throwaway key that verifies against its own table and never the pinned one', () => {
    const keys = runNode('scripts/portable-nightly-publication.mjs', [
      'dry-run-keys',
      '--out-dir',
      keysDir,
    ]);
    expect(keys.status, keys.stderr).toBe(0);
    const manifest = join(scratch, 'dry-run-manifest.json');
    const created = runNode('scripts/ecosystem-manifest.mjs', [
      'create',
      '--payload',
      payloadPath,
      '--key-id',
      DRY_RUN_SIGNING_KEY_ID,
      '--private-key',
      join(keysDir, 'dry-run-private-key.pem'),
      '--allow-unpinned-key',
      '--output',
      manifest,
    ]);
    expect(created.status, created.stderr).toBe(0);
    const verified = runNode('scripts/portable-nightly-publication.mjs', [
      'verify',
      '--manifest',
      manifest,
      '--keys',
      join(keysDir, 'dry-run-keys.json'),
      '--expected-payload',
      payloadPath,
    ]);
    expect(verified.status, verified.stderr).toBe(0);
    expect(verified.stdout).toContain('verified 0.7.0-nightly.12');
    // Against the pinned table (the default) the same envelope is refused.
    const pinned = runNode('scripts/portable-nightly-publication.mjs', [
      'verify',
      '--manifest',
      manifest,
      '--expected-payload',
      payloadPath,
    ]);
    expect(pinned.status).toBe(1);
    expect(pinned.stderr).toContain(
      `manifest signing key ${DRY_RUN_SIGNING_KEY_ID} is not pinned`,
    );
  });

  it('refuses a validly signed manifest whose payload is not the one this run signed', () => {
    const { privateKeyPem, keyTable } = createDryRunKeys();
    const keyPath = join(scratch, 'other-key.pem');
    writeFileSync(keyPath, privateKeyPem, { mode: 0o600 });
    const other = writeJson(
      'other-payload.json',
      platformPayload({
        version: '0.7.0-nightly.13',
        releaseTag: 'v0.7.0-nightly.13',
      }),
    );
    // The fixture's artifact URLs name v0.7.0-nightly.12; the payload shape
    // does not tie them to the version, only the assembler does.
    const manifest = join(scratch, 'other-manifest.json');
    const created = runNode('scripts/ecosystem-manifest.mjs', [
      'create',
      '--payload',
      other,
      '--key-id',
      DRY_RUN_SIGNING_KEY_ID,
      '--private-key',
      keyPath,
      '--allow-unpinned-key',
      '--output',
      manifest,
    ]);
    expect(created.status, created.stderr).toBe(0);
    const envelope = JSON.parse(readFileSync(manifest, 'utf8'));
    expect(() => verifyExpectedManifest(envelope, keyTable, payload)).toThrow(
      /not the payload this run signed/,
    );
    // The real mismatch carries the fetched version the retry decision reads.
    let mismatch: unknown;
    try {
      verifyExpectedManifest(envelope, keyTable, payload);
    } catch (error) {
      mismatch = error;
    }
    expect(mismatch).toBeInstanceOf(ManifestMismatchError);
    expect((mismatch as ManifestMismatchError).fetchedVersion).toBe(
      '0.7.0-nightly.13',
    );
    expect(
      verifyExpectedManifest(
        envelope,
        keyTable,
        JSON.parse(readFileSync(other, 'utf8')),
      ).version,
    ).toBe('0.7.0-nightly.13');
  });
});

describe('rolling-manifest re-verify retries only staleness', () => {
  const expected = { version: '0.7.0-nightly.13' };
  it('retries a validly signed but OLDER manifest: the asset host serving replaced bytes', () => {
    expect(
      isStaleRollingManifest(
        new ManifestMismatchError('0.7.0-nightly.12', expected.version),
        expected,
      ),
    ).toBe(true);
  });
  it('fails at once on anything waiting cannot fix', () => {
    for (const error of [
      new ManifestMismatchError('0.7.0-nightly.13', expected.version),
      new ManifestMismatchError('0.7.0-nightly.14', expected.version),
      new ManifestMismatchError('not-a-version', expected.version),
      new Error('manifest signature did not verify'),
    ])
      expect(isStaleRollingManifest(error, expected), error.message).toBe(
        false,
      );
  });
});

describe('publication checks', () => {
  function signedWith(version: string, over: Record<string, unknown> = {}) {
    const { privateKeyPem, keyTable } = createDryRunKeys();
    const keyPath = join(scratch, `key-${version}.pem`);
    writeFileSync(keyPath, privateKeyPem, { mode: 0o600 });
    const payloadPath = writeJson(
      `payload-${version}.json`,
      platformPayload({ version, releaseTag: `v${version}`, ...over }),
    );
    const manifest = join(scratch, `manifest-${version}.json`);
    const created = runNode('scripts/ecosystem-manifest.mjs', [
      'create',
      '--payload',
      payloadPath,
      '--key-id',
      DRY_RUN_SIGNING_KEY_ID,
      '--private-key',
      keyPath,
      '--allow-unpinned-key',
      '--output',
      manifest,
    ]);
    expect(created.status, created.stderr).toBe(0);
    return { envelope: JSON.parse(readFileSync(manifest, 'utf8')), keyTable };
  }

  it('refuses to replace the rolling manifest with an older or equal version', () => {
    const { envelope, keyTable } = signedWith('0.7.0-nightly.10');
    expect(
      assertNotRegressing({
        current: envelope,
        keys: keyTable,
        candidateVersion: '0.7.0-nightly.11',
      }),
    ).toEqual({ current: '0.7.0-nightly.10' });
    for (const candidate of ['0.7.0-nightly.10', '0.7.0-nightly.9'])
      expect(() =>
        assertNotRegressing({
          current: envelope,
          keys: keyTable,
          candidateVersion: candidate,
        }),
      ).toThrow(/not newer/);
    // The first publish has no rolling manifest yet.
    expect(
      assertNotRegressing({
        current: null,
        keys: keyTable,
        candidateVersion: '0.7.0-nightly.1',
      }),
    ).toEqual({ current: null });
    // A rolling manifest that does not verify is refused, not overwritten.
    expect(() =>
      assertNotRegressing({
        current: envelope,
        keys: createDryRunKeys().keyTable,
        candidateVersion: '0.7.0-nightly.11',
      }),
    ).toThrow(/signature did not verify/);
  });

  function archiveFixture() {
    archiveFixtures += 1;
    const dir = join(scratch, `archives-${archiveFixtures}`);
    mkdirSync(dir);
    const artifacts = ['darwin-arm64', 'win32-x64'].map((id, index) => {
      const format = id.startsWith('win32') ? 'zip' : 'tar.gz';
      const name = `station-server-${id}.${format}`;
      const bytes = Buffer.from(`archive ${index}`);
      mkdirSync(join(dir, `station-server-${id}`));
      writeFileSync(join(dir, `station-server-${id}`, name), bytes);
      return {
        name,
        size: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        url: `https://example.test/${name}`,
      };
    });
    return { dir, payload: { artifacts } };
  }

  it('uploads only archives whose bytes are the signed ones', () => {
    const { dir, payload } = archiveFixture();
    expect(checkArchives(payload, dir)).toHaveLength(2);
    writeFileSync(
      join(dir, 'station-server-win32-x64', 'station-server-win32-x64.zip'),
      'tampered',
    );
    expect(() => checkArchives(payload, dir)).toThrow(
      'station-server-win32-x64.zip is not the archive the manifest signs',
    );
    rmSync(join(dir, 'station-server-darwin-arm64'), { recursive: true });
    expect(() => checkArchives(payload, dir)).toThrow(/is missing/);
  });

  it('compares every re-downloaded asset with the manifest', async () => {
    const { payload } = archiveFixture();
    const served = new Map(
      payload.artifacts.map((artifact, index) => [
        artifact.url,
        Buffer.from(`archive ${index}`),
      ]),
    );
    const fetchImpl = async (url: string) =>
      new Response(served.get(url) ?? null, {
        status: served.has(url) ? 200 : 404,
      });
    await expect(
      verifyPublishedAssets(payload, { fetchImpl, attempts: 1 }),
    ).resolves.toBeUndefined();
    served.set(payload.artifacts[1].url, Buffer.from('swapped'));
    await expect(
      verifyPublishedAssets(payload, { fetchImpl, attempts: 1 }),
    ).rejects.toThrow(/is not the archive the manifest signs/);
  });

  it('skips a server that is already out only when it is exactly this Nightly', async () => {
    const version = '0.7.0-nightly.21';
    const manifest = 'https://example.test/manifest.json';
    const served = new Map<string, Buffer>();
    const published = platformPayload().artifacts as {
      name: string;
      url: string;
    }[];
    const artifacts = published.map((artifact) => {
      const bytes = Buffer.from(`published ${artifact.name}`);
      served.set(artifact.url, bytes);
      return {
        ...artifact,
        size: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
    });
    const { envelope, keyTable } = signedWith(version, { artifacts });
    const { sourceSha } = platformPayload();
    let status = 200;
    const fetchImpl = async (url: string) =>
      new Response(served.get(url) ?? null, {
        status: served.has(url) ? status : 404,
      });
    const ask = (over: object = {}) =>
      alreadyPublished(
        { manifest, version, sourceSha, keys: keyTable, ...over },
        { fetchImpl, attempts: 1 },
      );

    await expect(ask()).resolves.toBe(false);
    served.set(manifest, Buffer.from(JSON.stringify(envelope)));
    await expect(ask()).resolves.toBe(true);
    // Anything else under this version stops the run instead of being skipped.
    await expect(ask({ sourceSha: 'f'.repeat(40) })).rejects.toThrow(
      /sourceSha/,
    );
    await expect(ask({ version: '0.7.0-nightly.22' })).rejects.toThrow(
      /version/,
    );
    await expect(ask({ keys: createDryRunKeys().keyTable })).rejects.toThrow(
      /signature did not verify/,
    );
    served.set(artifacts[0].url, Buffer.from('swapped'));
    await expect(ask()).rejects.toThrow(/is not the archive/);
    // An unreadable answer is not "not published".
    status = 503;
    await expect(ask()).rejects.toThrow(/503/);
  });
});
