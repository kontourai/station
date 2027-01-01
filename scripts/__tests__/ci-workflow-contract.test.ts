import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { load } from 'js-yaml';
import ts from 'typescript-api';
import { describe, expect, it, vi } from 'vitest';
import { PR_BROWSER_SMOKE_CONTRACT } from '../../tests/e2e-manifest.mjs';
// The gate declares the reviewed capacity-action commit; this test reads it
// rather than restating it. When those were two literals they drifted (#3443
// moved this one and left the gate's behind, taking `main` red).
import {
  ANDROID_BUILD_TOOLS_VERSION,
  ANDROID_NDK_VERSION,
  CHECKOUT_ACTION,
  FAST_CHECKS_JOB_TIMEOUT_MINUTES,
  PNPM_SETUP_ACTION,
  REVIEWED_PHYSICAL_HOST_CAPACITY_ACTION_SHA,
  REVIEWED_SECRET_SCAN_REUSABLE_WORKFLOW_SHA,
  readWorkflowDocuments,
} from '../actionlint-gate.mjs';
import { resolveReviewedRunners } from '../lib/ci-runners.mjs';
import {
  FAST_CHECKS_MAX_SHARD_COUNT,
  FAST_CHECKS_PLAN_BUDGET_MS,
  FAST_CHECKS_SHARD_BUDGET_MS,
  FAST_CHECKS_SHARD_COUNT,
  fastChecksShardCount,
} from '../lib/fast-checks-shards.mjs';
import { readPnpmLockfile } from '../lib/pnpm-lockfile.mjs';
import {
  failureDigest,
  parseMainHealthState,
  renderMainHealthComment,
} from '../main-health-comment-policy.mjs';
import {
  resolveAndroidBuildRun,
  sanitizeLookupDiagnostic,
  validateAndroidBuildRun,
} from '../resolve-android-build-run.mjs';
import {
  COVERAGE_SLICE_TIMEOUT_SCALE,
  coverageShardIds,
} from '../run-coverage-corpus.mjs';
import { VITEST_CORPUS_GROUP_NAMES } from '../run-vitest-corpus.mjs';
import {
  CI_FAST_TIMEOUT_MS,
  FULL_REGRESSION_PHASES,
} from '../verification-lanes.mjs';

const root = resolve(import.meta.dirname, '../..');

// The status publishers run before dependency installation. Follow their
// imports so adding a helper also requires updating the sparse checkout.
function policyCheckoutPaths(policy: string) {
  const paths = new Set(['/.nvmrc']);
  function visit(file: string) {
    if (paths.has(file)) return;
    paths.add(file);
    const source = readFileSync(resolve(root, file.slice(1)), 'utf8');
    for (const { fileName } of ts.preProcessFile(source, true, true)
      .importedFiles) {
      if (fileName.startsWith('node:')) continue;
      expect(fileName, file).toMatch(/^\.\.?\//);
      visit(posix.join(posix.dirname(file), fileName));
    }
  }
  visit(`/scripts/${policy}.mjs`);
  return [...paths].sort();
}

function workflow(name: string) {
  return resolveReviewedRunners(
    readFileSync(resolve(root, '.github/workflows', name), 'utf8'),
  );
}

/**
 * Evaluates a GitHub Actions `if:` expression made only of `github.*`
 * properties, string literals, ==, !=, && and ||. Anything else is refused,
 * so a richer expression fails loudly instead of evaluating wrongly. Mirrors
 * the evaluator in merge-queue-dequeue.test.ts.
 */
function evaluateGithubIf(expression: string, github: Record<string, unknown>) {
  const body = expression.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1');
  const stripped = body
    .replace(/'[^']*'/g, '')
    .replace(/github(?:\.[A-Za-z_]+)+/g, '')
    .replace(/==|!=|&&|\|\||[()\s]/g, '');
  if (stripped) throw new Error(`unsupported expression syntax: ${stripped}`);
  const js = body
    .replace(
      /github((?:\.[A-Za-z_]+)+)/g,
      (_m, path: string) => `github${path.replaceAll('.', '?.')}`,
    )
    .replace(/==/g, '===')
    .replace(/!===/g, '!==');
  return new Function('github', `return (${js});`)(github) as boolean;
}

/**
 * The draft and release-PR guard every heavy platform job (iOS build,
 * Windows floor, Gallery capture) carries, verbatim. Written out here rather
 * than read from one workflow so the three cannot drift together.
 */
const HEAVY_PR_LANE_GUARD =
  "github.event_name != 'pull_request_target' || (!github.event.pull_request.draft && (github.event.pull_request.head.ref != 'changeset-release/main' || github.event.pull_request.head.repo.full_name != github.repository || github.event.pull_request.user.login != 'station-automation[bot]' || github.event.action == 'auto_merge_enabled' || github.event.pull_request.auto_merge != null) && (vars.STATION_PR_HEAVY_CHECKS != 'when-armed' || github.event.pull_request.head.repo.full_name != github.repository || github.event.action == 'auto_merge_enabled' || github.event.pull_request.auto_merge != null || github.run_attempt > 1 || contains(github.event.pull_request.labels.*.name, 'full-checks')))";

/**
 * Evaluates a job-level `if:` made of `github.*` and `needs.*` properties,
 * string and boolean literals, `always()`, `cancelled()`, !, ==, !=, && and
 * ||. Anything else is refused. `always()` is true; `cancelled()` is the
 * context's `cancelled` flag (false unless a scenario cancels the run).
 */
function evaluateJobIf(
  expression: string,
  context: {
    github: Record<string, unknown>;
    needs?: Record<string, unknown>;
    steps?: Record<string, unknown>;
    matrix?: Record<string, unknown>;
    cancelled?: boolean;
    vars?: Record<string, string>;
  },
) {
  const labels = (
    context.github as {
      event?: { pull_request?: { labels?: Array<{ name: string }> } };
    }
  ).event?.pull_request?.labels;
  const body = expression
    .replace(
      "contains(github.event.pull_request.labels.*.name, 'full-checks')",
      String(labels?.some((label) => label.name === 'full-checks') ?? false),
    )
    .trim()
    .replace(/^\$\{\{([\s\S]*)\}\}$/, '$1');
  const stripped = body
    .replace(/'[^']*'/g, '')
    .replace(/(?:github|needs|steps|vars|matrix)(?:\.[A-Za-z_-]+)+/g, '')
    .replace(
      /\b(?:always|cancelled)\(\)|\btrue\b|\bfalse\b|\bnull\b|\b1\b/g,
      '',
    )
    .replace(/==|!=|&&|\|\||[()!>\s]/g, '');
  if (stripped) throw new Error(`unsupported expression syntax: ${stripped}`);
  const js = body
    .replace(/\balways\(\)/g, 'true')
    .replace(/\bcancelled\(\)/g, String(Boolean(context.cancelled)))
    .replace(
      /\b(github|needs|steps|vars|matrix)((?:\.[A-Za-z_-]+)+)/g,
      (_m, root: string, path: string) =>
        `${root}${path.replace(/\.([A-Za-z_-]+)/g, "?.['$1']")}`,
    )
    .replace(/==/g, '===')
    .replace(/!===/g, '!==');
  return new Function(
    'github',
    'needs',
    'steps',
    'vars',
    'matrix',
    `return (${js});`,
  )(
    context.github,
    context.needs ?? {},
    context.steps ?? {},
    context.vars ?? {},
    context.matrix ?? {},
  ) as boolean;
}

/**
 * #2709: the job that used to be `fast-checks` is `fast-checks-statics`; the
 * `fast-checks` id is the required aggregator that follows it. Refuses a
 * missing or reordered job rather than slicing to an empty string, which
 * would let every negative assertion on the result pass vacuously.
 */
function staticsJobText(ci: string) {
  const start = ci.indexOf('\n  fast-checks-statics:\n');
  const end = ci.indexOf('\n  fast-checks:\n');
  if (start < 0 || end <= start)
    throw new Error(
      'ci.yml must declare fast-checks-statics before fast-checks',
    );
  return ci.slice(start + 1, end + 1);
}

/**
 * station#3579: extracts the concatenated bodies of every YAML `run:` step
 * within `yamlSource` — both bare single-line `run: <command>` forms and
 * `run: |` block-scalar forms — after first dropping every `#`-prefixed
 * comment line. Comments and `run:` bodies are otherwise textually
 * indistinguishable to a raw `.toContain`/`.not.toContain` check on a whole
 * workflow file, which cuts both ways:
 *
 * - A `not.toContain('run: <command>')` check only matches a literal
 *   `run: ` prefix, so a regression that re-adds the forbidden command
 *   *inside* a `run: |` block scalar's body (which carries no per-line
 *   `run: ` prefix) slips through silently.
 * - A bare-string `not.toContain('<command>')` check (dropping that prefix
 *   to close the gap above) instead risks reddening a CORRECT tree the
 *   moment a comment explains the constant by name in plain prose, since
 *   the comment's text is otherwise indistinguishable from executed shell.
 *
 * Asserting over this extraction closes both: a bare-command match is
 * strengthened (block-scalar-proof) without becoming comment-sensitive
 * (comment-proof), because comment lines never reach the extracted text at
 * all.
 *
 * This is a line-oriented approximation of the `run:` mapping key, not a
 * YAML parser — verified line-for-line against a real YAML parser (pyyaml)
 * across all 22 checked-in workflows (0 under-extracted, 0 over-extracted
 * on the corpus as it exists today), but its known failure modes matter
 * for what a FUTURE workflow edit could defeat:
 *
 * `run: |`, `run: >`, and their explicit chomping-indicator forms
 * (`run: |-`, `run: |2`, `run: >-`, ...) are all recognized as block
 * scalars (anything starting with `|` or `>`) and collect the following
 * more-indented block until the first blank or dedented line (GitHub
 * Actions' own scalar-block rule); `run: <inline command>` takes the rest
 * of the line; both forms may be preceded by a `- ` sequence-item marker
 * (the `- run: <cmd>` shorthand for a step with no separate `name:` key,
 * used throughout these workflows).
 *
 * Two genuine UNDER-extraction gaps exist, neither present in this repo's
 * workflows today (grepped), and under-extraction is the dangerous
 * direction for a `not.toContain` assertion — a command in a form this
 * helper misses is invisible to every negative check built on it:
 *
 * - `run:` with its value entirely on the FOLLOWING line, no `|`/`>`
 *   indicator (a valid plain-scalar YAML form) — `trimmedRest` is empty,
 *   which does not start with `|`/`>`, so the inline branch runs and
 *   pushes an empty string; the step contributes NOTHING to the extracted
 *   text.
 * - A quoted flow scalar spanning multiple lines (`run: "cmd &&\n  cmd2"`)
 *   — only the first source line is captured; continuation lines are
 *   never visited because block-scalar collection never triggers.
 *
 * A known OVER-extraction gap, also unexercised today: `keyIndent` is the
 * indentation of the `run:` KEY LINE (including a leading `- ` marker's own
 * column, not the column immediately after it), so a `- run: |` shorthand
 * swallows any sibling `env:`/`with:` key written at that same line's
 * indentation, since such a sibling is still more-indented than
 * `keyIndent`. Only step-body-shaped YAML (a `run:` key with siblings
 * indented further than the marker line) exists in this repo's workflows,
 * so this has not manifested — but a future edit combining `- run: |`
 * shorthand with a sibling key at the marker's own column would have its
 * sibling silently absorbed into the extracted "shell" text.
 */
function extractRunBodies(yamlSource: string): string {
  const lines = yamlSource.split('\n').filter((line) => !/^\s*#/.test(line));
  const bodies: string[] = [];
  const runKeyPattern = /^(\s*)(?:- )?run:(\s*)(.*)$/;

  for (let i = 0; i < lines.length; i++) {
    const match = runKeyPattern.exec(lines[i]);
    if (!match) continue;
    const [, indent, , rest] = match;
    const trimmedRest = rest.trim();
    if (trimmedRest.startsWith('|') || trimmedRest.startsWith('>')) {
      const keyIndent = indent.length;
      let j = i + 1;
      while (j < lines.length) {
        const line = lines[j];
        if (line.trim() === '') {
          bodies.push('');
          j++;
          continue;
        }
        const lineIndent = /^(\s*)/.exec(line)?.[1].length ?? 0;
        if (lineIndent <= keyIndent) break;
        bodies.push(line);
        j++;
      }
      i = j - 1;
    } else {
      bodies.push(trimmedRest);
    }
  }
  return bodies.join('\n');
}

const coordinatedArtifactPaths = [
  '.kontourai/verification-receipts/',
  '.kontourai/verification-output/',
];

const androidRunUrl =
  'https://api.github.com/repos/kontourai/station/actions/runs/123';
const encoder = new TextEncoder();

function androidBuildRun(overrides = {}) {
  return {
    id: 123,
    head_sha: 'a'.repeat(40),
    conclusion: 'success',
    path: '.github/workflows/build-android.yml',
    event: 'push',
    head_branch: 'main',
    head_repository: { full_name: 'kontourai/station' },
    ...overrides,
  };
}

function apiResponse({
  body = JSON.stringify(androidBuildRun()),
  bodyReadError,
  headers = {},
  keepOpen = false,
  onCancel,
  redirected = false,
  status = 200,
  statusText = 'OK',
  url = androidRunUrl,
}: {
  body?: string | Uint8Array[];
  bodyReadError?: unknown;
  headers?: Record<string, string>;
  keepOpen?: boolean;
  onCancel?: () => void;
  redirected?: boolean;
  status?: number;
  statusText?: string;
  url?: string;
} = {}) {
  const chunks = typeof body === 'string' ? [encoder.encode(body)] : body;
  const contentLength = chunks.reduce(
    (total, chunk) => total + chunk.byteLength,
    0,
  );
  return {
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        if (bodyReadError) controller.error(bodyReadError);
        else if (!keepOpen) controller.close();
      },
      cancel() {
        onCancel?.();
      },
    }),
    headers: new Headers({
      'content-length': String(contentLength),
      ...headers,
    }),
    ok: status >= 200 && status < 300,
    redirected,
    status,
    statusText,
    url,
  } as Response;
}

function resolverInput(overrides = {}) {
  return {
    appendFile: vi.fn(),
    env: { GH_TOKEN: 'test-token' },
    fetchImpl: async () => apiResponse(),
    outputPath: 'unused',
    repository: 'kontourai/station',
    runId: '123',
    ...overrides,
  };
}

describe('CI verification workflow contracts', () => {
  it('resolves every workflow_run reference to an existing workflow name', () => {
    const documents = readWorkflowDocuments().map(({ file, document }) => ({
      file,
      document: document as {
        name: string;
        on?: { workflow_run?: { workflows?: string[] } };
      },
    }));
    const names = documents.map(({ document }) => document.name);
    expect(names.length).toBeGreaterThan(0);
    expect(new Set(names).size).toBe(names.length);
    for (const { file, document } of documents) {
      const trigger = document.on?.workflow_run;
      if (!trigger) continue;
      expect(
        trigger.workflows,
        `${file}: workflow_run.workflows`,
      ).toBeInstanceOf(Array);
      expect(trigger.workflows?.length).toBeGreaterThan(0);
      for (const name of trigger.workflows ?? []) {
        expect(
          names,
          `${file}: stale workflow_run reference ${name}`,
        ).toContain(name);
      }
    }
  });

  it('bounds stalled Git transfers on each required workflow checkout', () => {
    type Step = {
      uses?: string;
      env?: Record<string, string>;
      'timeout-minutes'?: number;
      'continue-on-error'?: boolean;
      with?: Record<string, unknown>;
    };
    type Job = Step & { steps?: Step[] };
    const workflows = new Set([
      'ci.yml',
      'source-verification-policy.yml',
      'build-ios.yml',
      'windows-pr-verification.yml',
      'security-analysis.yml',
    ]);
    const limits = new Map<string, [number, number]>([
      ['ci.yml#merge-queue-regression', [4, 6]],
      ['windows-pr-verification.yml#windows-pr-portable', [30, 75]],
    ]);
    const policies = new Map([
      ['ci.yml#pr-title', 'pr-title-check'],
      ['ci.yml#merge-queue-regression', 'source-verification-policy'],
      [
        'source-verification-policy.yml#reconcile',
        'source-verification-policy',
      ],
    ]);
    for (const { file, document } of readWorkflowDocuments({
      asWritten: true,
    })) {
      const name = posix.basename(file);
      if (!workflows.has(name)) continue;
      const workflow = document as Step & { jobs: Record<string, Job> };
      const checkScope = (scope: Step) => {
        expect(scope.env ?? {}, file).not.toHaveProperty(
          'GIT_HTTP_LOW_SPEED_LIMIT',
        );
        expect(scope.env ?? {}, file).not.toHaveProperty(
          'GIT_HTTP_LOW_SPEED_TIME',
        );
      };
      checkScope(workflow);
      for (const [id, job] of Object.entries(workflow.jobs)) {
        checkScope(job);
        const label = `${name}#${id}`;
        for (const step of job.steps ?? []) {
          if (!step.uses?.includes('/checkout@')) {
            checkScope(step);
            continue;
          }
          workflows.delete(name);
          const [checkoutMinutes, jobMinutes] = limits.get(label) ?? [5, 8];
          expect(step.env, label).toMatchObject({
            GIT_HTTP_LOW_SPEED_LIMIT: '1',
            GIT_HTTP_LOW_SPEED_TIME: '60',
          });
          expect(step['timeout-minutes'], label).toBe(checkoutMinutes);
          expect(job['timeout-minutes'], label).toBeGreaterThanOrEqual(
            jobMinutes,
          );
          expect(step['continue-on-error'], label).toBeUndefined();
          expect(step.with?.['persist-credentials'], label).toBe(false);
          const policy = policies.get(label);
          if (!policy) continue;
          policies.delete(label);
          expect(step.with?.['fetch-depth'], label).toBe(1);
          expect(step.with?.['sparse-checkout-cone-mode'], label).toBe(false);
          const paths = String(step.with?.['sparse-checkout'])
            .trim()
            .split('\n');
          expect(paths.sort(), label).toEqual(policyCheckoutPaths(policy));
        }
      }
    }
    expect([...workflows]).toEqual([]);
    expect([...policies.keys()]).toEqual([]);
  });

  it('keeps always-on secret scanning independent from heavy CI concurrency', () => {
    const ci = workflow('ci.yml');
    const secretScan = workflow('secret-scan.yml');
    const parsed = load(secretScan) as {
      on: Record<string, { branches?: string[] } | null>;
      permissions: Record<string, string>;
      concurrency: { group: string };
      jobs: Record<
        string,
        { uses?: string; permissions?: Record<string, string> }
      >;
    };

    // Scan every candidate, including the final composition in the queue.
    expect(Object.keys(parsed.on).sort()).toEqual([
      'merge_group',
      'pull_request',
      'push',
      'workflow_dispatch',
    ]);
    expect(parsed.on.merge_group).toEqual({
      branches: ['main'],
      types: ['checks_requested'],
    });
    expect(parsed.on.push?.branches).toEqual(['main']);
    expect(parsed.on.pull_request?.branches).toEqual(['main']);
    expect(parsed.permissions).toEqual({ contents: 'read' });
    const jobs = Object.values(parsed.jobs);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].permissions).toEqual({ contents: 'read' });
    expect(jobs[0].uses).toBe(
      `kontourai/.github/.github/workflows/secret-scan.yml@${REVIEWED_SECRET_SCAN_REUSABLE_WORKFLOW_SHA}`,
    );
    expect(secretScan).not.toContain('capacity-coordination-root:');
    expect(secretScan).not.toContain('capacity-host-id:');
    expect(secretScan).not.toContain("github.event_name != 'pull_request'");
    // Its own concurrency group, so heavy CI can never cancel it.
    expect(parsed.concurrency.group).toMatch(/^station-secret-scan-/);
    expect(ci).not.toContain('paths-ignore:');
    expect(ci).toContain('needs.classify.outputs.heavy');
    expect(ci).not.toContain('  secret-scan:');
  });

  it('tracks and closes one attributed issue per red main-only workflow', () => {
    const mainHealth = workflow('main-health.yml');
    const workflowDocuments = readWorkflowDocuments();
    const parsedMainHealth = workflowDocuments.find(
      ({ file }) => file === '.github/workflows/main-health.yml',
    )?.document as
      | {
          on?: { workflow_run?: { workflows?: unknown; branches?: unknown } };
          permissions?: unknown;
          jobs?: Record<string, { steps?: { uses?: string }[] }>;
        }
      | undefined;
    // Both jobs require head_branch == 'main', so a branch filter on the
    // triggering run's head branch removes only runs that would skip.
    expect(parsedMainHealth?.on?.workflow_run?.branches).toEqual(['main']);
    const intendedTargetFiles = [
      '.github/workflows/nightly.yml',
      '.github/workflows/nightly-gallery.yml',
      '.github/workflows/qualification-health.yml',
      '.github/workflows/container-smoke.yml',
      '.github/workflows/daily-driver.yml',
      '.github/workflows/browser-journeys.yml',
      '.github/workflows/engine-compatibility.yml',
      '.github/workflows/engine-installers.yml',
      '.github/workflows/secret-scan.yml',
      '.github/workflows/android-test.yml',
      '.github/workflows/dependency-advisory.yml',
      // Its scheduled main run replaced a per-push run that stayed red for
      // 8 days with no tracker.
      '.github/workflows/security-analysis.yml',
      // Only its main push run reaches the head_branch guard: the sole iOS
      // build of a UI-only change happens there (build-ios.yml).
      '.github/workflows/build-ios.yml',
      '.github/workflows/windows-pr-verification.yml',
      // Scheduled housekeeping that went red unnoticed: the docs sweep for
      // weeks (#4270).
      '.github/workflows/docs-freshness-sweep.yml',
      // Every other scheduled workflow (owner decision: a scheduled red must
      // open an issue). scheduled-failure-reporting.test.ts holds the whole
      // scheduled set to this list or a justified allowlist.
      '.github/workflows/backlog-priority-policy.yml',
      '.github/workflows/dated-todo-sweep.yml',
      '.github/workflows/starved-pr-report.yml',
      '.github/workflows/pr-duplicate-sweep.yml',
      '.github/workflows/fresh-home-walkthrough.yml',
      '.github/workflows/ios-rust-cache-warm.yml',
      // Push-only, path-filtered; its main push run is the only Seatbelt run.
      '.github/workflows/seatbelt-kernel.yml',
      '.github/workflows/room-copy-platforms.yml',
    ];
    const intendedTargetNames = intendedTargetFiles.map((targetFile) => {
      const target = workflowDocuments.find(({ file }) => file === targetFile)
        ?.document as { name?: unknown } | undefined;
      expect(target?.name).toEqual(expect.any(String));
      return target?.name as string;
    });
    const watchedWorkflows = parsedMainHealth?.on?.workflow_run?.workflows;
    expect(watchedWorkflows).toEqual(expect.any(Array));
    expect(new Set(watchedWorkflows as string[])).toEqual(
      new Set(intendedTargetNames),
    );
    const trigger = mainHealth.slice(
      mainHealth.indexOf('  workflow_run:'),
      mainHealth.indexOf('\npermissions:'),
    );
    const failureJob = mainHealth.slice(
      mainHealth.indexOf('  report-failure:'),
      mainHealth.indexOf('  close-after-success:'),
    );
    const successJob = mainHealth.slice(
      mainHealth.indexOf('  close-after-success:'),
      mainHealth.indexOf('  overdue-schedules:'),
    );

    expect(trigger).toContain('types: [completed]');
    expect(trigger).not.toContain('Main: Health');
    // `contents: read` was added for one reason — checking out the default
    // branch so the failure job can import its comment-policy module (#1811).
    // Pinned as an exact object rather than a `not.toContain`, so the next
    // scope added to this privileged workflow_run handler is a visible edit
    // here and not a silently passing absence check.
    // `checks: read` reads annotations: the failing lines the tracker
    // quotes and who cancelled a run.
    expect(parsedMainHealth?.permissions).toEqual({
      actions: 'read',
      checks: 'read',
      contents: 'read',
      issues: 'write',
    });
    expect(failureJob).toContain(
      "github.event.workflow_run.conclusion == 'failure'",
    );
    expect(failureJob).toContain('classifyCancellation(annotations)');
    expect(successJob).toContain(
      "github.event.workflow_run.conclusion == 'success'",
    );
    const githubScriptActions = ['report-failure', 'close-after-success'].map(
      (id) => {
        const steps = parsedMainHealth?.jobs?.[id]?.steps?.filter(({ uses }) =>
          uses?.startsWith('actions/github-script@'),
        );
        expect(steps, id).toHaveLength(1);
        const action = steps?.[0]?.uses;
        expect(action, id).toMatch(/^actions\/github-script@[0-9a-f]{40}$/);
        return action;
      },
    );
    expect(new Set(githubScriptActions).size).toBe(1);
    for (const job of [failureJob, successJob]) {
      expect(job).toContain("github.event.workflow_run.head_branch == 'main'");
      expect(job).toContain(
        'github.event.workflow_run.head_repository.full_name == github.repository',
      );
      expect(job).toContain('github.event.workflow_run.html_url');
      expect(job).toContain('github.event.workflow_run.head_sha');
      expect(job).toContain('trackerTitle(workflowName)');
      // One consistent listing of the bot's issues, never a scan of every
      // issue (scheduled-failure-reporting.test.ts executes it).
      expect(job).toContain(
        'consolidateTracker(github, context.repo, await listTrackers(github, context.repo), title)',
      );
      expect(job).not.toContain(
        'github.paginate(github.rest.issues.listForRepo',
      );
    }
    expect(failureJob).toContain('labels,');
    expect(failureJob).toContain(
      'group: main-health-$' + '{{ github.event.workflow_run.name }}',
    );
    expect(failureJob).not.toContain('cancel-in-progress');
    // The comment policy lives in a module so its transitions are testable
    // without a workflow_run event; re-inlining it would take that away
    // silently. The checkout reads the default branch, never the reported
    // run's code, and keeps no credentials.
    expect(failureJob).toContain(`uses: ${CHECKOUT_ACTION}`);
    expect(failureJob).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      'ref: ${{ github.event.repository.default_branch }}',
    );
    expect(failureJob).toContain('persist-credentials: false');
    expect(failureJob).toContain('scripts/main-health-comment-policy.mjs');
    expect(failureJob).toContain('summarizeRunFailure(jobs)');
    expect(failureJob).toContain('github.rest.issues.updateComment');
    expect(successJob).toContain("state: 'closed'");
    expect(successJob).not.toContain("conclusion == 'failure'");
  });

  it('refuses to close a main-health issue for a skip-bearing run', () => {
    const mainHealth = workflow('main-health.yml');
    const successJob = mainHealth.slice(
      mainHealth.indexOf('  close-after-success:'),
      mainHealth.indexOf('  overdue-schedules:'),
    );

    expect(successJob).toContain('github.rest.actions.listJobsForWorkflowRun');
    expect(successJob).toContain(
      "jobs.some((job) => job.conclusion === 'success')",
    );
    expect(successJob).toContain(
      "jobs.some((job) => job.conclusion === 'skipped')",
    );
    expect(successJob).toContain(
      'if (!hasSuccessfulJob || hasSkippedJob) return;',
    );
  });

  /**
   * Runs the report-failure step's own script, the way the Nightly test below
   * runs close-after-success's. The module pin above proves the workflow
   * NAMES the policy; only executing the script proves it ACTS on the answer —
   * a step that imported the module and then commented unconditionally would
   * satisfy every string assertion in this file.
   *
   * The `workflow_run` event itself still cannot be raised locally; what this
   * covers is everything downstream of it.
   */
  async function runReportFailure({
    comments,
    failingStep,
    issueState = 'open',
  }: {
    comments: { id: number; body: string; user?: { type: string } }[];
    failingStep: string;
    issueState?: 'open' | 'closed';
  }) {
    const document = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/main-health.yml',
    )?.document as {
      jobs: Record<string, { steps: { with?: { script?: string } }[] }>;
    };
    const script = document.jobs['report-failure'].steps.find(
      (step) => typeof step.with?.script === 'string',
    )?.with?.script as string;
    // `new Function` cannot host a dynamic `import()`, and this step's first
    // statement is one. vm.compileFunction with the main context's loader can,
    // so the script runs verbatim rather than being rewritten to suit the test.
    const run = vm.compileFunction(
      `return async function (github, context, process, core) {\n${script}\n};`,
      [],
      { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER },
    )();
    const listForRepo = vi.fn();
    const listJobs = vi.fn();
    const listComments = vi.fn();
    const createComment = vi.fn();
    const updateComment = vi.fn();
    const updateIssue = vi.fn();
    const github = {
      rest: {
        actions: { listJobsForWorkflowRun: listJobs },
        issues: {
          getLabel: vi.fn(async () => {
            throw Object.assign(new Error('Not Found'), { status: 404 });
          }),
          listForRepo,
          listComments,
          create: vi.fn(),
          update: updateIssue,
          addLabels: vi.fn(),
          createComment,
          updateComment,
        },
      },
      paginate: vi.fn(async (method: unknown) => {
        if (method === listJobs)
          return [
            {
              name: 'policy',
              conclusion: 'failure',
              steps: [{ name: failingStep, conclusion: 'failure' }],
            },
          ];
        if (method === listComments) return comments;
        if (method === listForRepo)
          return [
            {
              number: 42,
              state: issueState,
              title: 'Main pipeline red: Repo: Backlog policy',
              body: 'A required workflow failed on main.\n\nWorkflow: Repo: Backlog policy',
            },
          ];
        throw new Error('unexpected paginate');
      }),
    };
    await run(
      github,
      {
        repo: { owner: 'kontourai', repo: 'station' },
        payload: { workflow_run: { id: 123 } },
      },
      {
        env: {
          // The Linux workflow uses this value only as an import base.
          GITHUB_WORKSPACE: pathToFileURL(root).href,
          WORKFLOW_NAME: 'Repo: Backlog policy',
          RUN_URL: 'https://example.test/run/123',
          HEAD_SHA: 'a'.repeat(40),
        },
      },
      { info: vi.fn() },
    );
    return { createComment, updateComment, updateIssue };
  }

  function recordedComment(failure: string, ageMs = 0) {
    return renderMainHealthComment(
      {
        workflowName: 'Repo: Backlog policy',
        runUrl: 'https://example.test/run/1',
        headSha: 'a'.repeat(40),
      },
      {
        lead: 'The workflow failed again on main.',
        failures: [failure],
        failureCount: 1,
        digest: failureDigest([failure]),
        redRunsSinceComment: 4,
        commentedAt: new Date(Date.now() - ageMs).toISOString(),
      },
    );
  }

  it('records an unchanged red run in the existing comment rather than adding one', async () => {
    const { createComment, updateComment } = await runReportFailure({
      comments: [
        {
          id: 7,
          body: recordedComment('policy > Run the gate (failure)'),
          user: { type: 'Bot' },
        },
      ],
      failingStep: 'Run the gate',
    });

    expect(createComment).not.toHaveBeenCalled();
    expect(updateComment).toHaveBeenCalledTimes(1);
    const [call] = updateComment.mock.calls;
    expect(call[0].comment_id).toBe(7);
    expect(parseMainHealthState(call[0].body)?.redRunsSinceComment).toBe(5);
  });

  it('comments when a different step fails than a day-old comment recorded', async () => {
    const { createComment, updateComment } = await runReportFailure({
      comments: [
        {
          id: 7,
          body: recordedComment(
            'policy > Run the gate (failure)',
            25 * 60 * 60 * 1000,
          ),
          user: { type: 'Bot' },
        },
      ],
      failingStep: 'Publish the report',
    });

    expect(updateComment).not.toHaveBeenCalled();
    expect(createComment).toHaveBeenCalledTimes(1);
    expect(createComment.mock.calls[0][0].body).toContain(
      'policy > Publish the report (failure)',
    );
  });

  it('speaks when a green-closed tracker is reopened, even with matching state', async () => {
    // The reducer's own reopen test passes `reopened: true` directly, so it
    // never reaches the wiring. Here the ONLY signal is the closed issue the
    // workflow reads: with `reopened` hardcoded false at the call site, the
    // pre-close marker still matches and the tracker reopens in silence —
    // the one comment the design most owes a reader.
    const { createComment, updateComment, updateIssue } =
      await runReportFailure({
        comments: [
          {
            id: 7,
            body: recordedComment('policy > Run the gate (failure)'),
            user: { type: 'Bot' },
          },
        ],
        failingStep: 'Run the gate',
        issueState: 'closed',
      });

    expect(updateIssue).toHaveBeenCalledWith(
      expect.objectContaining({ issue_number: 42, state: 'open' }),
    );
    expect(updateComment).not.toHaveBeenCalled();
    expect(createComment).toHaveBeenCalledTimes(1);
  });

  it('scans the advisory floor on its own sub-daily schedule, in a shape main-health can clear (#1753)', () => {
    const document = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/dependency-advisory.yml',
    )?.document as
      | {
          on?: { schedule?: unknown; workflow_dispatch?: unknown };
          permissions?: unknown;
          jobs?: Record<
            string,
            { if?: unknown; 'runs-on'?: unknown; steps?: { run?: unknown }[] }
          >;
        }
      | undefined;

    // Parsed values, not file text: every constant below is also named in
    // that workflow's own comments, so a substring check over the source
    // would stay green if the key itself changed while the prose survived.
    //
    // A registry-side break reds the floor for every pull request whose diff
    // touches a dependency input (the policy narrows by range), with no
    // commit to attribute it to — a newly disclosed advisory, or an affected
    // range narrowing until a ledger residual is unused. Four slots a day
    // bound how long that goes unattributed; one slot leaves it to whichever
    // pull request gates next, which is how four such breaks were found on
    // 2026-09-08.
    expect(document?.on?.schedule).toEqual([{ cron: '23 2,8,14,20 * * *' }]);
    expect(document?.on).toHaveProperty('workflow_dispatch');
    // main-health.yml owns every issue write; a red scan here only has to be
    // observable as a failed run on main.
    expect(document?.permissions).toEqual({ contents: 'read' });

    // main-health clears this workflow's tracker only for a run that has a
    // successful job and NO skipped job. A second job here, or an `if:` on
    // this one, would leave the tracker open against a floor that has since
    // gone green.
    const jobs = Object.entries(document?.jobs ?? {});
    expect(jobs).toHaveLength(1);
    const [, audit] = jobs[0];
    expect(audit.if).toBeUndefined();
    expect(audit['runs-on']).toBe('ubuntu-22.04');
    expect(audit.steps?.map((step) => step.run)).toContain(
      'npm run audit:policy',
    );
  });

  it('closes delivery, iOS, Gallery and CodeQL health only after their terminal proof, despite expected skips', async () => {
    const document = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/main-health.yml',
    )?.document as {
      jobs: Record<string, { steps: { with: { script: string } }[] }>;
    };
    const script = document.jobs['close-after-success'].steps.find(
      (step) => typeof step.with?.script === 'string',
    )?.with.script as string;
    // The step imports the tracker lookup, so it needs a host for dynamic
    // import(); vm.compileFunction with the main loader runs it as written.
    const run = vm.compileFunction(
      `return async function (github, context, process, core) {\n${script}\n};`,
      [],
      { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER },
    )();
    const scenarios = [
      {
        workflowName: 'PR: iOS build',
        requiredNames: ['iOS build attempt 1', 'build-ios-verification'],
        optionalName: 'iOS build attempt 2',
      },
      {
        workflowName: 'PR: iOS build',
        requiredNames: ['build-ios-verification', 'iOS build attempt 1'],
        optionalName: 'iOS build attempt 3',
      },
      {
        workflowName: 'Nightly',
        requiredNames: [
          '3 · Publish native cohort / Record ledger and markers',
          '3 · Publish CLI to npm nightly',
          '3 · Stage portable fleet evidence / Admit portable bytes',
        ],
        optionalName:
          '3 · Publish native cohort / Record incomplete-cohort receipt',
      },
      {
        workflowName: 'Nightly: Gallery',
        requiredNames: ['Capture and diff screenshot gallery'],
        optionalName: 'Review gallery usability',
      },
      {
        // Dependency review is skipped in every run on main, so the generic
        // skip-bearing rule would never clear this tracker.
        workflowName: 'PR: Security analysis',
        requiredNames: ['CodeQL JavaScript and TypeScript'],
        optionalName: 'Dependency review',
      },
    ];
    for (const { workflowName, requiredNames, optionalName } of scenarios) {
      for (const terminalResult of [
        'success',
        'skipped',
        'failure',
        'cancelled',
        'absent',
      ]) {
        const update = vi.fn();
        const jobs = requiredNames.flatMap((name, index) =>
          index === 0 && terminalResult === 'absent'
            ? []
            : [
                {
                  name,
                  run_id: 123,
                  run_attempt: 2,
                  conclusion: index === 0 ? terminalResult : 'success',
                },
              ],
        );
        jobs.push({
          name: optionalName,
          run_id: 123,
          run_attempt: 2,
          conclusion: 'skipped',
        });
        if (workflowName === 'PR: iOS build')
          jobs.push({
            name: requiredNames[0],
            run_id: 123,
            run_attempt: 1,
            conclusion: 'success',
          });
        const listJobs = vi.fn();
        const listForRepo = vi.fn();
        const tracker = {
          number: 1,
          state: 'open',
          title: `Main pipeline red: ${workflowName}`,
          body: `A required workflow failed on main.\n\nWorkflow: ${workflowName}`,
        };
        const github = {
          rest: {
            actions: {
              listJobsForWorkflowRun: listJobs,
              listWorkflowRuns: vi.fn(async () => ({
                data: { workflow_runs: [] },
              })),
            },
            issues: { listForRepo, createComment: vi.fn(), update },
          },
          paginate: vi.fn(async (method) =>
            method === listJobs
              ? jobs
              : method === listForRepo
                ? [tracker]
                : [],
          ),
        };
        await run(
          github,
          {
            repo: { owner: 'kontourai', repo: 'station' },
            payload: { workflow_run: { id: 123, run_attempt: 2 } },
          },
          {
            env: {
              GITHUB_WORKSPACE: pathToFileURL(root).href,
              WORKFLOW_NAME: workflowName,
              RUN_URL: 'https://example.test/run/123',
              HEAD_SHA: 'a'.repeat(40),
            },
          },
          { info: vi.fn() },
        );
        expect(
          update,
          `${workflowName}: ${terminalResult}`,
        ).toHaveBeenCalledTimes(terminalResult === 'success' ? 1 : 0);
      }
    }
  });

  // The gate treats this pin as an allowlist key: a `pull_request_target`
  // router step whose `uses` does not match it exactly is reported as an
  // unreviewed custom action. That property is worth keeping — such a step runs
  // beside a write-scoped token — but it also means a Dependabot bump of
  // `pnpm/setup` can never be green on its own (#1042, #1725). Reading the pin
  // from the gate rather than restating it keeps the remedy to one edit, and
  // keeps the workflows and the gate from disagreeing while both stay green.
  it('bootstraps pnpm from the reviewed pin in every workflow that uses it', () => {
    const uses = readWorkflowDocuments().flatMap(({ file, document }) =>
      Object.values(
        (document as { jobs?: Record<string, { steps?: { uses?: string }[] }> })
          .jobs ?? {},
      ).flatMap((job) =>
        (job?.steps ?? [])
          .map((step) => step?.uses)
          .filter(
            (value): value is string =>
              typeof value === 'string' && value.startsWith('pnpm/setup@'),
          )
          .map((value) => `${file}: ${value}`),
      ),
    );
    expect(uses.length).toBeGreaterThan(0);
    expect(uses.filter((entry) => !entry.endsWith(PNPM_SETUP_ACTION))).toEqual(
      [],
    );
  });

  it('restores the trusted Chromium cache before each nonempty required CI install', () => {
    const ci = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/ci.yml',
    );
    if (!ci) throw new Error('Expected the CI workflow');
    const jobs = (
      ci.document as {
        jobs: Record<
          string,
          {
            steps: Array<{
              name?: string;
              uses?: string;
              if?: string;
              'continue-on-error'?: boolean;
              with?: Record<string, unknown>;
              run?: string;
            }>;
          }
        >;
      }
    ).jobs;
    for (const job of ['fast-checks-shard', 'fast-checks-journeys']) {
      const steps = jobs[job].steps;
      const cache = steps.findIndex(
        (step) => step.name === 'Restore trusted Chromium cache',
      );
      const install = steps.findIndex(
        (step) =>
          step.name === 'Install Chromium for changed-set touch-target checks',
      );
      expect(cache).toBeGreaterThanOrEqual(0);
      expect(steps[cache].uses).toBe(
        'actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9',
      );
      expect(steps[cache]['continue-on-error']).toBe(true);
      expect(steps[cache].with).toEqual({
        path: '~/.cache/ms-playwright',
        key: `station-playwright-v1-\${{ runner.os }}-\${{ runner.arch }}-\${{ hashFiles('pnpm-lock.yaml') }}`,
      });
      expect(steps[cache].if).toBe(
        job === 'fast-checks-shard'
          ? `\${{ steps.slice.outputs.empty == 'false' && steps.slice.outputs.requires-chromium != 'false' }}`
          : undefined,
      );
      expect(install).toBeGreaterThan(cache);
      expect(steps[install].if).toBe(steps[cache].if);
      expect(steps[install]['continue-on-error']).toBeUndefined();
      expect(steps[install].run).toContain('npx playwright install chromium');
    }
    expect(
      jobs['fast-checks-statics'].steps.some(
        (step) =>
          step.name === 'Install Chromium for changed-set touch-target checks',
      ),
    ).toBe(false);
  });

  // Three lanes build Android from three separate definitions: build-android.yml
  // verifies main, nightly-native-stage.yml signs and ships to Play, release.yml
  // ships a tag. A toolchain revision restated per lane can therefore be right
  // in the lane you are reading and wrong in the lane that ships. #1795 is the
  // worked example: a bare `aapt` in build-android.yml while
  // nightly-native-stage.yml resolved it correctly, so main was red for a day
  // while nightly kept shipping and neither lane's state implied anything about
  // the other's. Read the pins from the gate; do not restate them here either.
  it('pins one Android NDK and build-tools revision across every lane', () => {
    const seen = readWorkflowDocuments().flatMap(({ file, document }) => {
      const source = resolveReviewedRunners(readFileSync(file, 'utf8'));
      return [
        ...[...source.matchAll(/ndk[;/]([0-9][0-9.]*)/g)].map((m) => ({
          file,
          kind: 'ndk',
          value: m[1],
        })),
        ...[...source.matchAll(/build-tools[;/]([0-9][0-9.]*)/g)].map((m) => ({
          file,
          kind: 'build-tools',
          value: m[1],
        })),
        // Workflows name the revision once, as a job-level
        // ANDROID_BUILD_TOOLS_VERSION, and install
        // `build-tools;${ANDROID_BUILD_TOOLS_VERSION}`. Read the env value from
        // the parsed YAML so its quoting style cannot hide it from the pin.
        ...Object.values(
          (
            document as {
              jobs?: Record<string, { env?: Record<string, unknown> }>;
            }
          )?.jobs ?? {},
        )
          .map((job) => job?.env?.ANDROID_BUILD_TOOLS_VERSION)
          .filter((value) => value !== undefined)
          .map((value) => ({
            file,
            kind: 'build-tools',
            value: String(value),
          })),
      ];
    });
    // Guards the guard: a typo in the patterns above would make this vacuous.
    expect(seen.filter((e) => e.kind === 'ndk').length).toBeGreaterThan(0);
    expect(seen.filter((e) => e.kind === 'build-tools').length).toBeGreaterThan(
      0,
    );

    const expected = {
      ndk: ANDROID_NDK_VERSION,
      'build-tools': ANDROID_BUILD_TOOLS_VERSION,
    } as Record<string, string>;
    expect(
      seen
        .filter((entry) => entry.value !== expected[entry.kind])
        .map((entry) => `${entry.file}: ${entry.kind} ${entry.value}`),
    ).toEqual([]);
  });

  // The pin above compares only the values it finds, so a lane that stops
  // installing the NDK, or stops naming its build-tools revision, would pass on
  // the other lanes' matches and build with whatever the runner preinstalled.
  // Every job that runs sdkmanager must install both, pinned, itself.
  it('installs the pinned NDK and build-tools in every Android lane', () => {
    const lanes = readWorkflowDocuments().flatMap(({ file, document }) =>
      Object.entries(
        (
          document as {
            jobs?: Record<
              string,
              { env?: Record<string, unknown>; steps?: { run?: unknown }[] }
            >;
          }
        )?.jobs ?? {},
      ).flatMap(([jobName, job]) => {
        const installs = (job?.steps ?? [])
          .map((step) => (typeof step?.run === 'string' ? step.run : ''))
          .filter((run) => /\bsdkmanager\b/.test(run));
        if (installs.length === 0) return [];
        const install = installs.join('\n');
        const buildTools = job?.env?.ANDROID_BUILD_TOOLS_VERSION;
        return [
          {
            lane: `${file}#${jobName}`,
            ndk: /"ndk;([0-9][0-9.]*)"/.exec(install)?.[1] ?? null,
            buildTools:
              install.includes(
                '"build-tools;${ANDROID_BUILD_TOOLS_VERSION}"',
              ) && buildTools !== undefined
                ? String(buildTools)
                : (/"build-tools;([0-9][0-9.]*)"/.exec(install)?.[1] ?? null),
          },
        ];
      }),
    );
    // The three lanes that ship or verify Android; a lane dropping out of this
    // set (renamed job, sdkmanager moved elsewhere) must be a visible change.
    expect(lanes.map(({ lane }) => lane.split('#')[0]).sort()).toEqual([
      '.github/workflows/build-android.yml',
      '.github/workflows/nightly-native-stage.yml',
      '.github/workflows/release.yml',
    ]);
    expect(
      lanes.filter(
        (lane) =>
          lane.ndk !== ANDROID_NDK_VERSION ||
          lane.buildTools !== ANDROID_BUILD_TOOLS_VERSION,
      ),
    ).toEqual([]);
  });

  // A workflow that verifies `main` on push but has no pull-request trigger
  // cannot fail before it has already landed. That is not a hypothetical
  // shape: #1795 (bare aapt) and #1726 (jni 0.22, a breaking API change) both
  // passed every required check and reddened main, because build-android.yml
  // is push-only. #1726 also broke that night's Play upload.
  //
  // The list below is the point of this test. Adding a main-only verification
  // lane is currently a silent decision; this makes it a declared one, and
  // gives the next person a list to read instead of a red main to diagnose.
  it('declares why each push-to-main workflow has no pull-request signal', () => {
    // Reason strings are the contract. "Publishes" means there is nothing to
    // verify before merge; "reduced PR lane" names where the PR signal lives.
    const declared: Record<string, string> = {
      '.github/workflows/pages.yml':
        'publishes GitHub Pages from merged main; nothing to pre-verify',
      '.github/workflows/publish-packages.yml':
        'publishes released packages from merged main; nothing to pre-verify',
      '.github/workflows/source-availability.yml':
        'reports on merged main and files issues; observational, not a build',
      '.github/workflows/container-smoke.yml':
        'exercises the built container on classified main pushes or manual dispatch; PR checks cover container release wiring',
      '.github/workflows/build-android.yml':
        'desktop-rust.yml type-checks the Android target on pull requests; full APK assembly stays post-merge',
      '.github/workflows/ios-rust-cache-warm.yml':
        'writes the iOS Rust cache from trusted main only; build-ios.yml is the pull-request and merge-queue signal and only restores it',
      '.github/workflows/room-copy-platforms.yml':
        'the Windows PR floor covers native setup and transfer. Separate hosts replay the same signed room commands after merge',
      '.github/workflows/seatbelt-kernel.yml':
        'macOS-only Seatbelt kernel legs (#4772), path-filtered to confinement code; the Linux and Windows PR lanes skip them and the workflow gate refuses a new candidate-controlled pull_request trigger, so a regression shows after merge',
    };

    const pushOnly = readWorkflowDocuments()
      .filter(({ document }) => {
        const on = (document as { on?: Record<string, unknown> })?.on;
        if (!on || typeof on !== 'object') return false;
        const push = (on as { push?: { branches?: string[] } }).push;
        if (!push?.branches?.includes('main')) return false;
        return !('pull_request' in on) && !('pull_request_target' in on);
      })
      .map(({ file }) => file);

    expect(pushOnly.length).toBeGreaterThan(0);
    expect(pushOnly.filter((file) => !declared[file])).toEqual([]);
    // Stale entries are as misleading as missing ones: a workflow that gained a
    // pull-request trigger should lose its exemption, not keep a reason nobody
    // rechecks.
    expect(
      Object.keys(declared).filter((file) => !pushOnly.includes(file)),
    ).toEqual([]);
    for (const file of pushOnly) {
      expect(declared[file].length).toBeGreaterThan(20);
    }
  });

  it('classifies the complete push diff before entering independent heavy concurrency groups', () => {
    const ci = workflow('ci.yml');
    const containerSmoke = workflow('container-smoke.yml');

    for (const source of [ci, containerSmoke]) {
      expect(source).toContain('push:');
      expect(source).toContain('branches: [main]');
      expect(source).not.toContain('paths-ignore:');
      expect(source).toContain('Exact full-diff classification');
      expect(source).toContain('fetch-depth: 0');
      expect(source).toContain('scripts/classify-ci-change.mjs');
      expect(source).toContain('workflow_dispatch:');
    }
    expect(ci).toContain('runs-on: ubuntu-22.04');
    expect(ci).not.toContain('runs-on: [self-hosted, Linux');
    const containerClassify = containerSmoke.slice(
      containerSmoke.indexOf('  classify:'),
      containerSmoke.indexOf('  smoke:'),
    );
    expect(containerClassify).toContain('runs-on: ubuntu-24.04');
    expect(containerClassify).not.toContain('self-hosted');
    // The head sha is part of the group identity, not decoration: without it
    // two runs for the same PR at different heads collide and
    // `cancel-in-progress` picks a winner by arrival order (#1445).
    // An arming run (STATION_PR_HEAVY_CHECKS) gets its own identity, so it
    // and the push run on the same head never cancel each other.
    expect(ci).toContain(
      `group: ci-fast-\${{ github.event_name }}\${{ github.event.action == 'auto_merge_enabled' && '-armed' || '' }}-\${{ github.event.pull_request.number || github.ref }}-\${{ github.event.pull_request.head.sha || github.sha }}`,
    );
    expect(containerSmoke).toContain(
      `group: container-smoke-\${{ github.ref }}`,
    );
    // A 20-minute smoke must outlive the next queue merge; the group still
    // collapses pending runs, so only the in-progress verdict is preserved.
    const containerSmokeJob = containerSmoke.slice(
      containerSmoke.indexOf('  smoke:'),
    );
    expect(containerSmokeJob).toContain('cancel-in-progress: false');
    expect(containerSmokeJob).not.toContain('cancel-in-progress: true');
    // Only main's pushes share a workflow group. A replaced one is not lost:
    // the next range starts at the newest green landing, not at this push's
    // `before` (scripts/main-landing-base.mjs). Every other run keeps a group
    // of its own, so a pull request never waits for or cancels another.
    expect(
      (load(ci) as { concurrency: Record<string, unknown> }).concurrency,
    ).toEqual({
      group:
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        "${{ github.event_name == 'push' && 'ci-main-landing' || format('ci-run-{0}', github.run_id) }}",
      'cancel-in-progress': false,
    });
    expect(containerSmoke).not.toMatch(/^concurrency:/m);
  });

  // The merge queue fast-forwards main to the candidate its merge_group run
  // verified, so a queue landing's push skipped only the repeat of that
  // verdict. The push run itself still exists and concludes, because
  // qualification-after-repair and station-dogfood-reconcile consume a
  // successful push-event `PR: CI` run for the exact main SHA.
  it('skips the heavy push lane only on a proven merge-queue verdict for the exact SHA', () => {
    type Step = {
      id?: string;
      if?: string;
      run?: string;
      env?: Record<string, string>;
      'continue-on-error'?: boolean;
    };
    const ci = load(workflow('ci.yml')) as {
      on: Record<string, unknown>;
      jobs: Record<
        string,
        { if?: string; outputs?: Record<string, string>; steps?: Step[] }
      >;
    };
    expect(Object.keys(ci.on)).toContain('push');
    const classify = ci.jobs.classify;
    expect(classify.outputs?.heavy).toBe(
      "${{ steps.merge-group-verdict.outputs.verified == 'true' && steps.landing-base.outputs.settled == 'true' && 'false' || steps.classify.outputs.heavy }}",
    );
    const steps = classify.steps ?? [];
    const classifyIndex = steps.findIndex((step) => step.id === 'classify');
    const verdictIndex = steps.findIndex(
      (step) => step.id === 'merge-group-verdict',
    );
    expect(classifyIndex).toBeGreaterThanOrEqual(0);
    // After the classifier, so a lookup can never prevent classification.
    expect(verdictIndex).toBeGreaterThan(classifyIndex);
    const verdict = steps[verdictIndex];
    // Merge-group and dispatch runs never consult it.
    expect(verdict.if).toBe("${{ github.event_name == 'push' }}");
    // A crashed step leaves `verified` unset, which keeps the full lane.
    expect(verdict['continue-on-error']).toBe(true);
    expect(verdict.run).toBe('node scripts/ci-merge-group-verdict.mjs');
    expect(verdict.env).toEqual({
      GH_TOKEN: '${{ github.token }}',
      PUSH_BEFORE: '${{ github.event.before }}',
    });

    const repair = load(workflow('qualification-after-repair.yml')) as {
      on: { workflow_run: { workflows: string[]; branches?: string[] } };
      jobs: { dispatch: { if: string } };
    };
    expect(repair.on.workflow_run.workflows).toEqual(['PR: CI']);
    // The job also requires head_branch == 'main'; the trigger filter only
    // stops PR and queue runs from starting a run that would skip.
    expect(repair.on.workflow_run.branches).toEqual(['main']);
    expect(repair.jobs.dispatch.if).toContain(
      "github.event.workflow_run.head_branch == 'main'",
    );
    expect(repair.jobs.dispatch.if).toContain(
      "github.event.workflow_run.event == 'push'",
    );
  });

  it('runs the advisory docs gate on the merge queue instead of repeating it on main pushes', () => {
    const docsKit = load(workflow('docs-kit.yml')) as {
      name: string;
      on: Record<string, unknown>;
    };
    expect(Object.keys(docsKit.on).sort()).toEqual([
      'merge_group',
      'pull_request_target',
      'workflow_dispatch',
    ]);
    // A future workflow_run consumer of this gate would need its push runs back.
    const consumers = readWorkflowDocuments().filter(({ document }) => {
      const on = (
        document as { on?: { workflow_run?: { workflows?: string[] } } }
      ).on;
      return on?.workflow_run?.workflows?.includes(docsKit.name) ?? false;
    });
    expect(docsKit.name).toBe('PR: Docs kit');
    expect(consumers).toEqual([]);
  });

  it('runs container smoke on an isolated hosted VM with the same Docker checks', () => {
    type Step = {
      id?: string;
      name?: string;
      if?: string;
      uses?: string;
      with?: Record<string, unknown>;
      run?: string;
    };
    const document = readWorkflowDocuments().find(
      (entry) => entry.file === '.github/workflows/container-smoke.yml',
    )?.document as {
      jobs: {
        smoke: {
          'runs-on': unknown;
          'continue-on-error'?: boolean;
          'timeout-minutes': number;
          steps: Step[];
        };
      };
    };
    const smoke = document.jobs.smoke;
    expect(smoke['runs-on']).toBe('ubuntu-24.04');
    expect(smoke['timeout-minutes']).toBe(80);
    expect(smoke['continue-on-error']).toBeUndefined();
    expect(smoke.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          uses: expect.stringMatching(/runner-preflight@[a-f0-9]{40}$/),
          with: { 'require-docker': 'true' },
        }),
        expect.objectContaining({
          run: expect.stringContaining(
            'playwright install --with-deps chromium',
          ),
        }),
        expect.objectContaining({ run: 'scripts/container-smoke.sh' }),
        expect.objectContaining({
          run: 'node deploy/public-ingress/smoke.mjs',
        }),
      ]),
    );

    const isolate = smoke.steps.find(
      (step) => step.name === 'Isolate Docker client state',
    );
    const remove = smoke.steps.find(
      (step) => step.name === 'Remove isolated Docker client state',
    );
    expect(isolate?.id).toEqual(expect.any(String));
    expect(remove?.if).toContain('always()');
    expect(remove?.if).toContain(`steps.${isolate?.id}.outcome == 'success'`);
  });

  it('pins remaining desktop-win capacity leases to a bounded shared lifetime', () => {
    const reviewedSha = REVIEWED_PHYSICAL_HOST_CAPACITY_ACTION_SHA;
    const performance = workflow('interactive-workspace-performance.yml');
    expect(
      performance.match(
        new RegExp(`physical-host-capacity@${reviewedSha}`, 'g'),
      ),
    ).toHaveLength(3);
    expect(performance.match(/owner-lifetime-seconds: "7800"/g)).toHaveLength(
      3,
    );
    expect(
      workflow('windows-vitest-diagnostic.yml').match(
        new RegExp(`physical-host-capacity@${reviewedSha}`, 'g'),
      ),
    ).toHaveLength(1);
    // Only playwright-full holds the physical-host lease now (#2416):
    // coverage moved to hosted coverage-shard/coverage-merge jobs, which
    // need nothing from the fleet host.
    expect(
      workflow('ci-extended.yml').match(
        new RegExp(`physical-host-capacity@${reviewedSha}`, 'g'),
      ),
    ).toHaveLength(1);
    for (const name of [
      'android-test.yml',
      'build-android.yml',
      'ci.yml',
      'nightly.yml',
      'publish-packages.yml',
      'backlog-priority-policy.yml',
      'container-smoke.yml',
      // #1645: the gallery capture moved to a digest-pinned Playwright
      // container on a hosted runner, so it no longer reserves half of
      // desktop-win for up to its owner lifetime. It held `lease-weight: "5"`
      // of 10 capacity units while never once reaching a runner.
      'nightly-gallery.yml',
    ]) {
      expect(workflow(name), name).not.toContain('physical-host-capacity@');
    }
  });

  it('keeps Tool: CI extended as the dispatch-only full-browser surface without rerunning ci:fast', () => {
    const ci = workflow('ci.yml');
    const extended = workflow('ci-extended.yml');
    const coverageShard = extended.slice(
      extended.indexOf('  coverage-shard:'),
      extended.indexOf('  coverage-merge:'),
    );
    const coverageMerge = extended.slice(
      extended.indexOf('  coverage-merge:'),
      extended.indexOf('  playwright-full:'),
    );
    const playwrightFull = extended.slice(
      extended.indexOf('  playwright-full:'),
    );

    expect(ci).not.toContain('playwright-full:');
    // The PR smoke lives in fast-checks; the post-completion duplicate that
    // could only ever run on dispatch is gone (200 of 200 push runs skipped).
    expect(ci).not.toContain('  browser-smoke:');
    expect(extended).toContain('coverage-shard:');
    expect(extended).toContain('coverage-merge:');
    expect(extended).toContain('playwright-full:');
    expect(extended).not.toContain('run: npm run ci:extended');
    expect(extended).not.toContain('run: npm run ci:fast');
    // #2416: coverage-shard runs one slice directly (never the coordinated
    // `npm run test:coverage` lane, which assumes one process owns the whole
    // corpus); coverage-merge applies the same fail-closed merge and
    // thresholds through its own thin wrapper.
    expect(extended).not.toContain('run: npm run test:coverage\n');
    expect(coverageShard).toContain('node scripts/run-vitest-corpus.mjs');
    expect(coverageShard).toContain('--coverage-root=coverage/shards');
    expect(coverageMerge).toContain('run: npm run test:coverage:merge');
    expect(extended).toContain('run: npm run verify:e2e:full');
    // Dispatch only until a run is green; a scheduled red nobody acts on is noise.
    expect(extended).not.toContain('schedule:');
    expect(extended).toMatch(/^ {2}workflow_dispatch:$/m);

    // Hosted, not fleet: neither coverage job holds the physical-host lease,
    // so nothing forces them to wait for playwright-full to free it (#2416).
    for (const job of [coverageShard, coverageMerge]) {
      expect(job).toContain('runs-on: ubuntu-22.04');
      expect(job).not.toContain('runner-preflight@');
      expect(job).not.toContain('physical-host-capacity@');
      expect(job).not.toContain('self-hosted');
    }
    expect(coverageShard).not.toContain('needs:');
    expect(coverageMerge).toContain('needs: coverage-shard');
    expect(playwrightFull).not.toContain('needs: coverage');

    expect(playwrightFull).toContain(
      'runs-on: [self-hosted, Linux, X64, kontour-linux, heavy-host, playwright]',
    );
    expect(playwrightFull).toContain("github.event_name != 'pull_request'");
    expect(playwrightFull).toContain('runner-preflight@');
    expect(playwrightFull).toContain('physical-host-capacity@');
    expect(playwrightFull).toContain('owner-lifetime-seconds: "7800"');
  });

  describe('parallel hosted coverage shards (#2416)', () => {
    type Step = {
      name?: string;
      uses?: string;
      run?: string;
      with?: Record<string, unknown>;
    };
    type MatrixEntry = { id?: string; args?: string; timeoutMinutes?: number };
    type Job = {
      needs?: string | string[];
      if?: string;
      'runs-on'?: unknown;
      'timeout-minutes'?: unknown;
      strategy?: {
        'fail-fast'?: boolean;
        matrix?: { include?: MatrixEntry[] };
      };
      steps: Step[];
    };
    function jobs() {
      const entry = readWorkflowDocuments().find(
        ({ file }) => file === '.github/workflows/ci-extended.yml',
      );
      if (!entry)
        throw new Error('Expected the checked-in ci-extended workflow.');
      return (entry.document as { jobs: Record<string, Job> }).jobs;
    }

    // The coverage plan's own source of truth, not a hand list here: a slice
    // added to or removed from corpusDescriptors() (run-vitest-corpus.mjs)
    // changes this without anyone touching the workflow.
    const expectedSliceIds = coverageShardIds();

    it('names every plan slice exactly once, deriving the expected set from the corpus plan', () => {
      const shard = jobs()['coverage-shard'];
      expect(shard.strategy?.['fail-fast']).toBe(false);
      const include = shard.strategy?.matrix?.include ?? [];
      const ids = include.map((entry) => entry.id);
      expect(ids, 'a matrix id is missing or duplicated').toHaveLength(
        new Set(ids).size,
      );
      // Fault injection: drop one entry from ci-extended.yml's matrix (or add
      // an id `coverageShardIds()` does not plan for) and this goes red.
      expect([...ids].sort()).toEqual([...expectedSliceIds].sort());
    });

    it("encodes each matrix entry's own slice in its --group/--shard args", () => {
      const include = jobs()['coverage-shard'].strategy?.matrix?.include ?? [];
      for (const entry of include) {
        const match = /^--group=(\S+)(?: --shard=(\S+))?$/.exec(
          entry.args ?? '',
        );
        expect(match, `unparseable args for ${entry.id}`).not.toBeNull();
        const [, group, shard] = match ?? [];
        const impliedId =
          group === 'ordinary'
            ? `ordinary-${shard?.replace('/', '-of-')}`
            : group;
        expect(impliedId, entry.id).toBe(entry.id);
      }
    });

    it("sizes each matrix leg's timeout from the canonical phase fence, not a bare number", () => {
      // ceil(phase.timeoutMs / 60000 * COVERAGE_SLICE_TIMEOUT_SCALE) + a flat
      // setup allowance for checkout/deps/Chromium/SDK builds, shared with
      // merge-queue-regression's hosted corpus jobs.
      const SETUP_BUFFER_MINUTES = 15;
      const include = jobs()['coverage-shard'].strategy?.matrix?.include ?? [];
      expect(include.length).toBe(expectedSliceIds.length);
      for (const entry of include) {
        const phase = FULL_REGRESSION_PHASES.find(
          ({ id }) => id === `test-full-${entry.id}`,
        );
        expect(phase, `no canonical phase for slice ${entry.id}`).toBeDefined();
        const expectedMinutes =
          Math.ceil(
            ((phase?.timeoutMs ?? 0) / 60_000) * COVERAGE_SLICE_TIMEOUT_SCALE,
          ) + SETUP_BUFFER_MINUTES;
        expect(entry.timeoutMinutes, entry.id).toBe(expectedMinutes);
      }
      const shard = jobs()['coverage-shard'];
      expect(shard['timeout-minutes']).toBe(
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        '${{ matrix.timeoutMinutes }}',
      );
    });

    it('needs every shard and fails closed rather than merging a partial set', () => {
      const merge = jobs()['coverage-merge'];
      // Fault injection: this needs relationship is what makes "drop a shard
      // from the matrix" structurally unable to produce a green merge on its
      // own — the merge job cannot even start without coverage-shard.
      expect(merge.needs).toBe('coverage-shard');
      expect(merge.if).toContain('always()');
      expect(merge.if).toContain('!cancelled()');
      const runs = merge.steps.map(({ run }) => run ?? '');
      expect(runs).toContain('npm run test:coverage:merge');
      // The merge step runs no corpus of its own: it must never spell the
      // full local diagnostic lane, which would re-run every slice serially
      // and defeat the entire point of parallelizing them.
      expect(runs.join('\n')).not.toContain('npm run test:coverage:raw');
      expect(runs.join('\n')).not.toMatch(/\bnpm run test:coverage\b(?!:)/);
    });

    it('installs Chromium and prepares SDK builds before running each slice', () => {
      const shard = jobs()['coverage-shard'];
      const runs = shard.steps.map(({ run }) => run ?? '');
      const chromium = runs.findIndex((run) =>
        run.includes('npx playwright install chromium'),
      );
      const prepare = runs.findIndex((run) =>
        run.includes('--phase=browser-prerequisite --phase=sdk-builds'),
      );
      const prepareStatic = runs.findIndex((run) =>
        run.includes('npm run prepare:verify-static'),
      );
      const slice = runs.findIndex((run) =>
        run.includes('run-vitest-corpus.mjs'),
      );
      expect(chromium).toBeGreaterThan(-1);
      expect(prepare).toBeGreaterThan(chromium);
      expect(prepareStatic).toBe(prepare);
      expect(slice).toBeGreaterThan(prepare);
      // Each leg uploads only its own slice's report, named by its matrix id.
      const upload = shard.steps.find(
        (step) => step.name === 'Upload coverage shard report',
      );
      expect(upload?.with?.name).toBe(
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        'coverage-shard-${{ matrix.id }}',
      );
      expect(upload?.with?.path).toBe(
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        'coverage/shards/${{ matrix.id }}/',
      );
    });
  });

  it('runs only the exact screenshot bucket nightly and fails on baseline drift (#518, #875)', () => {
    const gallery = workflow('nightly-gallery.yml');
    const runBodies = extractRunBodies(gallery);

    const galleryOn = (load(gallery) as { on: Record<string, unknown> }).on;
    expect(galleryOn.schedule).toEqual([{ cron: expect.any(String) }]);
    expect(gallery).toMatch(/^ {2}workflow_dispatch:$/m);
    expect(gallery).toContain(`group: nightly-gallery-\${{ github.ref }}`);
    // #1645: NOT cancel-in-progress. Two daily runs are 24h apart, so nothing
    // legitimately cancels its predecessor — and while this job could not
    // reach a runner at all, that setting is what converted four of six
    // consecutive stalls into a fresh-looking `cancelled` run.
    //
    // Read the parsed value, not the file text: a prose line explaining the
    // choice satisfies `toContain('cancel-in-progress: false')` on its own, so
    // the substring form would stay green if the key itself flipped or went
    // away while the comment survived.
    const galleryDocument = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/nightly-gallery.yml',
    )?.document as
      | { concurrency?: { 'cancel-in-progress'?: unknown } }
      | undefined;
    expect(galleryDocument?.concurrency?.['cancel-in-progress']).toBe(false);
    expect(gallery).toContain("if: github.event_name != 'pull_request'");
    // #1645: a digest-pinned Playwright container on a hosted runner, not the
    // fleet. The comparator hashes a decoded RGBA buffer with no threshold, so
    // the baseline is bound to whichever renderer produced it — and the
    // fleet's kontour-linux runner is a WSL2 instance in a shared developer
    // desktop whose system libraries and fonts are unmanaged and unpinnable.
    // A digest rather than the `v1.63.0-noble` tag: a rebuilt base image
    // published under the same tag is a different renderer wearing the same
    // name. Bump it in lockstep with `@playwright/test`.
    expect(gallery).toContain('runs-on: ubuntu-22.04');
    expect(gallery).not.toContain('runs-on: [self-hosted');
    // Anchored to the parsed `container.image`, not matched loose against the
    // file, so a digest quoted in a comment cannot stand in for the pin. The
    // version is a strict dotted triple rather than `[\d.]+`, which would
    // accept `1..2` or a bare `1`.
    const galleryJob = (
      galleryDocument as
        | {
            jobs?: Record<
              string,
              {
                container?: { image?: unknown };
                defaults?: { run?: { shell?: unknown } };
              }
            >;
          }
        | undefined
    )?.jobs?.['gallery-capture'];
    const containerImage = galleryJob?.container?.image;
    expect(containerImage).toEqual(expect.any(String));

    // A CONTAINER job's default shell is `sh`, not `bash`. Measured in run
    // 34064794212: dash rejected `set -euo pipefail` with "Illegal option -o
    // pipefail" and the job died before any real work. Every `run:` here needs
    // pipefail — without it the `tee` in the dependency install masks a failed
    // `dependencies:ci`, which is precisely the pipe-masking this job exists
    // not to do — so the job must declare bash for all of them at once.
    expect(galleryJob?.defaults?.run?.shell).toBe('bash');
    const container = String(containerImage).match(
      /^mcr\.microsoft\.com\/playwright:v(?<version>\d+\.\d+\.\d+)-[a-z]+@sha256:(?<digest>[0-9a-f]{64})$/,
    );
    expect(container?.groups?.digest).toEqual(expect.any(String));

    // The container IS the renderer, so the Playwright inside it must be the
    // Playwright that drives it. The digest cannot be derived from anything in
    // this repository — that half stays unverifiable, and a skew there surfaces
    // as a Playwright launch error rather than silently. The VERSION in the tag
    // can be derived, and it is the half worth guarding: a bump to
    // `@playwright/test` that leaves the image behind would otherwise only be
    // discovered by a nightly that nobody is watching closely.
    //
    // The oracle is the LOCKFILE, not `package.json`. The declared specifier is
    // a caret range (`^1.63.0`), so comparing against the declaration would
    // miss exactly the case that matters — a resolved minor bump that installs
    // a Playwright the pinned image does not contain.
    const resolvedPlaywright = (
      readPnpmLockfile(root) as {
        importers: Record<
          string,
          { devDependencies?: Record<string, { version?: unknown }> }
        >;
      }
    ).importers['.']?.devDependencies?.['@playwright/test']?.version;
    expect(resolvedPlaywright).toEqual(expect.any(String));
    // pnpm appends peer suffixes to some resolutions; the version is the head.
    const installedVersion = String(resolvedPlaywright).replace(/\(.*$/, '');
    expect(container?.groups?.version).toBe(installedVersion);
    // runner-preflight reports the capabilities of a SELF-HOSTED runner; it
    // has nothing to assert about a hosted container.
    expect(gallery).not.toContain('runner-preflight@');
    // The capture and the diff must refer to the SAME pixels. Through
    // `run-e2e-coverage.mjs` they did not: it overrides
    // `STATION_E2E_GALLERY_DIR` to a run-scoped
    // `.kontourai/e2e-runs/<runId>/evidence/gallery` while `screenshot:diff`
    // reads `gallery/`, so the gate captured one directory and compared
    // another. Measured in run 34065319882 — capture PASSED, diff aborted with
    // "No capture manifest at …/gallery/capture.json". The bucket script
    // invoked directly retains `gallery/`, which is what the spec's own comment
    // says it is for.
    expect(runBodies).toContain('npm run test:e2e:screenshot');
    expect(runBodies).not.toContain('run-e2e-coverage.mjs --only=screenshot');
    expect(runBodies).toContain('npm run screenshot:diff');
    expect(runBodies.indexOf('npm run test:e2e:screenshot')).toBeLessThan(
      runBodies.indexOf('npm run screenshot:diff'),
    );
    expect(runBodies).not.toContain('npm run verify:e2e:full');
    expect(runBodies).not.toContain('npm run test:coverage');
    expect(gallery).toContain('name: Upload gallery and pixel diffs');
    expect(gallery).toContain('if: always()');
    expect(gallery).toContain('continue-on-error: true');
    expect(gallery).toContain('gallery/');

    // Capture and comparison integrity failures must still fail the job. A
    // file-level `toContain('continue-on-error')` would stay green if that
    // key migrated onto another step, so pin it to the upload step:
    // everything before the upload must be able to fail the job.
    type Step = Record<string, unknown> & { name?: string; run?: string };
    const jobs = (
      load(gallery) as {
        jobs: Record<string, Record<string, unknown> & { steps: Step[] }>;
      }
    ).jobs;
    expect(Object.keys(jobs)).toEqual([
      'gallery-plan',
      'gallery-capture',
      'screenshot-diff',
      'image-review',
    ]);
    const { steps } = jobs['screenshot-diff'];
    for (const step of steps)
      expect(step['continue-on-error'], step.name).toBe(
        step.name === 'Upload gallery and pixel diffs' ? true : undefined,
      );

    // Every screen: the script has no way to select fewer.
    expect(runBodies).toContain(
      'node scripts/gallery-shards.mjs plan --map=tests/gallery-screen-sources.json >>',
    );
    expect(runBodies).not.toContain('gallery-pr-selection');
    // Each shard: capture, record the outcome, deliver. A failing screen is
    // evidence, so the capture does not end the job; undelivered evidence does.
    const shard = jobs['gallery-capture'];
    expect(shard.strategy).toEqual({
      'fail-fast': false,
      matrix: {
        include: `\${{ fromJSON(needs.gallery-plan.outputs.shards) }}`,
      },
    });
    const [capture, receipt, deliver] = shard.steps.slice(-3);
    expect(capture).toMatchObject({
      'continue-on-error': true,
      env: { SCREENS: `\${{ matrix.screens }}` },
      run: 'npm run test:e2e:screenshot -- --screens="$SCREENS"',
    });
    // It must end before the job does, or nothing is delivered.
    expect(Number(capture['timeout-minutes'])).toBeLessThanOrEqual(
      Number(shard['timeout-minutes']) - 10,
    );
    expect(receipt.env).toEqual({
      CAPTURE: `\${{ steps.capture.outcome }}`,
      SHARD: `\${{ matrix.shard }}`,
    });
    expect(deliver['continue-on-error']).toBeUndefined();
    expect(deliver.with).toMatchObject({
      name: `gallery-shard-\${{ needs.gallery-plan.outputs.attempt }}-\${{ matrix.shard }}`,
      'if-no-files-found': 'error',
      overwrite: true,
    });
    expect(
      steps.find((step) => step.name === 'Download the shard evidence')?.with,
    ).toEqual({
      pattern: `gallery-shard-\${{ needs.gallery-plan.outputs.attempt }}-*`,
      path: 'test-results/gallery-shards',
    });
    // The comparing job runs, and fails, whatever its parts did. It keeps
    // the name main-health.yml closes the tracker on.
    expect(jobs['screenshot-diff']).toMatchObject({
      name: 'Capture and diff screenshot gallery',
      needs: ['gallery-plan', 'gallery-capture'],
      if: "!cancelled() && github.event_name != 'pull_request'",
      outputs: { combined: `\${{ steps.merge.outcome }}` },
    });
    expect(steps[0]).toMatchObject({
      id: 'admit',
      env: {
        PLAN_RESULT: `\${{ needs.gallery-plan.result }}`,
        CAPTURE_RESULT: `\${{ needs.gallery-capture.result }}`,
      },
    });
    const at = (name: string) =>
      steps.findIndex((step) => step.name === name || step.id === name);
    expect(at('Report exact pixel differences')).toBe(
      at('Refuse a capture with failing screens') + 1,
    );
    expect(at('Refuse a capture with failing screens')).toBe(at('merge') + 1);
    expect(steps[at('Refuse a capture with failing screens')].if).toBe(
      "steps.merge.outputs.capture != 'success'",
    );
    expect(steps[at('Report exact pixel differences')].if).toBeUndefined();
    // Every combined gallery is checked for product problems, whatever the
    // comparison did. The report never fails on a problem, only when the
    // checks did not run, so nothing may hide its exit status.
    expect(jobs['screenshot-diff'].permissions).toEqual({
      contents: 'read',
      actions: 'read',
    });
    const combined = "always() && steps.merge.outcome == 'success'";
    const report = steps[at('Report product problems')];
    expect(steps[at('previous')].if).toBe(combined);
    expect(at('previous')).toBeLessThan(at('Report product problems'));
    expect(report.if).toBe(combined);
    expect(report.env).toEqual({
      PREVIOUS_RUN: `\${{ steps.previous.outputs.run }}`,
    });
    expect(report.run).toMatch(
      /^node scripts\/gallery-ui-findings\.mjs report --summary="\$GITHUB_STEP_SUMMARY" \\\n/,
    );
    expect(report.run).not.toMatch(/\|\||;|\| /);
    // "No verdict" is said exactly when no complete gallery was compared.
    expect(steps[at('Report that there is no verdict')].if).toBe(
      "always() && steps.merge.outcome != 'success'",
    );

    // The image review reads PNGs and capture.json at the artifact's root,
    // and only a gallery this attempt combined.
    const upload = steps[at('Upload gallery and pixel diffs')];
    const download = jobs['image-review'].steps.find((step) =>
      String(step.uses).startsWith('actions/download-artifact@'),
    );
    expect(upload.with).toEqual({
      name: `nightly-gallery-\${{ github.run_id }}`,
      path: 'gallery/\ngallery/diffs/\n',
      'if-no-files-found': 'ignore',
      overwrite: true,
      'retention-days': 14,
    });
    expect(download).toMatchObject({
      if: "needs.screenshot-diff.outputs.combined == 'success'",
      with: {
        name: `nightly-gallery-\${{ github.run_id }}`,
        path: 'test-results/gallery',
      },
    });
  });

  it('runs the nightly gallery gate on gallery-relevant PRs in the same pinned renderer (#2428)', () => {
    type Step = {
      id?: string;
      name?: string;
      uses?: string;
      run?: string;
      if?: string;
      env?: Record<string, unknown>;
      with?: Record<string, unknown>;
      'continue-on-error'?: unknown;
    };
    type Job = {
      needs?: unknown;
      if?: unknown;
      'runs-on'?: unknown;
      container?: unknown;
      env?: unknown;
      defaults?: unknown;
      'timeout-minutes'?: unknown;
      steps: Step[];
    };
    type Doc = {
      on?: Record<string, unknown>;
      permissions?: unknown;
      jobs: Record<string, Job>;
    };
    const documentFor = (file: string) => {
      const entry = readWorkflowDocuments().find(
        (candidate) => candidate.file === `.github/workflows/${file}`,
      );
      if (!entry) throw new Error(`Expected the checked-in ${file}.`);
      return entry.document as Doc;
    };
    const pr = documentFor('gallery-pr-check.yml');
    const nightly = documentFor('nightly-gallery.yml');

    // The protected PR workflow and synthesized queue candidate must both
    // produce the Gallery contexts before it can be required for landing, so
    // merge_group stays a trigger even though the capture skips there (the
    // ready-gating suite below pins that skip).
    expect(Object.keys(pr.on ?? {})).toEqual([
      'pull_request_target',
      'merge_group',
    ]);
    expect(pr.on?.merge_group).toEqual({
      branches: ['main'],
      types: ['checks_requested'],
    });
    // ready_for_review: a draft skips the capture until it is marked ready
    // (the ready-gating suite below owns that behavior).
    expect(pr.on?.pull_request_target).toEqual({
      branches: ['main'],
      types: [
        'opened',
        'synchronize',
        'reopened',
        'ready_for_review',
        'auto_merge_enabled',
      ],
    });
    expect(pr.permissions).toEqual({ contents: 'read' });
    // The nightly stays a nightly: this check is additive, not a move.
    expect(Object.keys(nightly.on ?? {}).sort()).toEqual([
      'schedule',
      'workflow_dispatch',
    ]);

    // The path filter is the base commit's classifier, not a `paths:` list: a
    // candidate cannot edit the rule that decides whether its screens are
    // photographed, and the scope it asks for is the gallery one.
    expect(Object.keys(pr.jobs).sort()).toEqual([
      'allowlist-ceiling',
      'classify',
      'gallery-diff',
    ]);
    const classifierRuns = (eventName: string) =>
      evaluateJobIf(String(pr.jobs.classify.if ?? 'true'), {
        github: {
          event_name: eventName,
          event: { pull_request: { draft: false, head: { ref: 'feature' } } },
        },
      });
    expect(classifierRuns('pull_request_target')).toBe(true);
    expect(classifierRuns('merge_group')).toBe(false);
    const classifyStep = pr.jobs.classify.steps.find(
      (step) => step.id === 'relevance',
    );
    expect(classifyStep?.env?.BASE_SHA).toBe(
      `\${{ github.event.pull_request.base.sha || github.event.merge_group.base_sha }}`,
    );
    expect(classifyStep?.env?.HEAD_SHA).toBe(
      `\${{ github.event.pull_request.head.sha || github.event.merge_group.head_sha }}`,
    );
    const classifyRun = classifyStep?.run ?? '';
    expect(classifyRun).toContain(
      'git show "$BASE_SHA:scripts/classify-ci-change.mjs"',
    );
    expect(classifyRun).toContain('--scope gallery --mode candidate');
    const job = pr.jobs['gallery-diff'];
    expect(job.needs).toBe('classify');
    expect(pr.jobs.classify).toMatchObject({
      outputs: { slot: `\${{ steps.slot.outputs.slot }}` },
    });
    const slot = pr.jobs.classify.steps.find((step) => step.id === 'slot');
    expect(slot?.env?.PR_NUMBER).toBe(
      `\${{ github.event.pull_request.number }}`,
    );
    expect(slot?.run).toContain('slot=$((PR_NUMBER % 4))');
    expect(job).toMatchObject({
      concurrency: {
        group: `gallery-capture-\${{ needs.classify.outputs.slot || '0' }}`,
        queue: 'max',
        'cancel-in-progress': false,
      },
    });
    expect(job.if).toBe(
      `!cancelled() && github.event_name == 'pull_request_target' && (${HEAVY_PR_LANE_GUARD}) && (needs.classify.result != 'success' || needs.classify.outputs.relevant != 'false')`,
    );
    const classificationGuard = job.steps[0];
    expect(classificationGuard.env).toEqual({
      CLASSIFICATION_RESULT: `\${{ needs.classify.result }}`,
      GALLERY_RELEVANT: `\${{ needs.classify.outputs.relevant }}`,
    });
    expect(classificationGuard.run).toContain(
      '"$CLASSIFICATION_RESULT" != success || "$GALLERY_RELEVANT" != true',
    );
    expect(classificationGuard.run).toContain('exit 1');

    // Renderer parity. The comparator is exact, so a baseline is a claim about
    // one renderer; a PR check in any other container would contradict the
    // nightly on pixels nobody changed. Compare parsed values, so a digest
    // bump in one file alone fails here.
    // The nightly photographs in shards and compares in another job.
    const nightlyJob = nightly.jobs['gallery-capture'];
    const nightlyCompare = nightly.jobs['screenshot-diff'];
    for (const key of [
      'runs-on',
      'container',
      'env',
      'defaults',
      'timeout-minutes',
    ] as const) {
      expect(job[key], key).toEqual(nightlyJob[key]);
    }
    expect(String((job.container as { image?: unknown })?.image)).toMatch(
      /@sha256:[0-9a-f]{64}$/,
    );

    // Setup parity: every shell step the nightly runs before its capture —
    // toolchain, safe.directory, install, degraded-capture refusal — runs here
    // verbatim, in the same order. A fix to one copy that skips the other
    // would photograph two different builds.
    const nightlyCaptureIndex = nightlyJob.steps.findIndex((step) =>
      step.run?.includes('npm run test:e2e:screenshot'),
    );
    expect(nightlyCaptureIndex).toBeGreaterThan(0);
    const setupRuns = (steps: Step[]) =>
      steps
        .filter((step) => typeof step.run === 'string')
        .map((step) => ({ name: step.name, run: step.run }));
    const nightlySetup = setupRuns(
      nightlyJob.steps.slice(0, nightlyCaptureIndex),
    );
    expect(nightlySetup.length).toBeGreaterThanOrEqual(4);
    const captureIndex = job.steps.findIndex((step) => step.id === 'capture');
    // The composition is the one setup step the nightly lacks: main has
    // nothing to merge. It runs after safe.directory (git in the container)
    // and before the install, so dependencies come from the composed tree.
    const composeIndex = job.steps.findIndex((step) => step.id === 'compose');
    expect(job.steps[composeIndex - 1]?.name).toBe(
      'Trust the workspace checkout inside the container',
    );
    expect(job.steps[composeIndex + 1]?.name).toBe('Install dependencies');
    expect(
      setupRuns(
        job.steps
          .slice(1, captureIndex)
          .filter((step) => step.id !== 'compose'),
      ),
    ).toEqual(nightlySetup);
    // #4898/#4931: the capture photographs the pinned head merged into the
    // base tip the event fired against. `github.sha` is that tip under
    // pull_request_target; the event's base.sha is the head's merge base
    // (stale), and refs/pull/N/merge moves after the event.
    const compose = job.steps[composeIndex];
    expect(compose.env).toEqual({
      HEAD_SHA: `\${{ github.event.pull_request.head.sha }}`,
      BASE_SHA: `\${{ github.sha }}`,
      UPSTREAM_URL: `https://github.com/\${{ github.repository }}.git`,
    });
    expect(compose.run).toContain(
      'merge --no-ff --no-edit --no-verify "$BASE_SHA"',
    );
    for (const moving of ['refs/pull', 'base.sha', 'origin/', 'FETCH_HEAD'])
      expect(compose.run, moving).not.toContain(moving);
    const checkout = job.steps.find((step) =>
      step.uses?.startsWith('actions/checkout@'),
    );
    expect(checkout?.with?.['persist-credentials']).toBe(false);
    expect(checkout?.with?.['fetch-depth']).toBe(0);
    const nightlyUses = nightlyJob.steps
      .slice(0, nightlyCaptureIndex)
      .map((step) => step.uses)
      .filter(Boolean);
    expect(
      job.steps
        .slice(0, captureIndex)
        .map((step) => step.uses)
        .filter(Boolean),
    ).toEqual(nightlyUses);

    // Capture, then the exact diff, as separate steps so a failure names its
    // half; nothing up to the upload may swallow a failure.
    const diffIndex = job.steps.findIndex((step) => step.id === 'diff');
    expect(job.steps[captureIndex]?.run).toContain(
      'npm run test:e2e:screenshot -- --screens="$screens"',
    );
    expect(job.steps[diffIndex]?.if).toBe(
      "steps.capture.outcome == 'success' && steps.capture.outputs.deferred != 'true'",
    );
    expect(job.steps[diffIndex]?.run).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal bash expansion.
      'npm run screenshot:diff -- --report-only --summary="$GITHUB_STEP_SUMMARY" ${SCREENS:+--screens="$SCREENS"}',
    );
    expect(
      nightlyCompare.steps.find(
        (step) => step.name === 'Report exact pixel differences',
      )?.run,
    ).toBe(
      'npm run screenshot:diff -- --report-only --summary="$GITHUB_STEP_SUMMARY"',
    );
    expect(diffIndex).toBe(captureIndex + 1);
    // Product assertions are the blocking half: after the advisory pixel
    // report, still judged when that report fails, never after a capture
    // that did not complete.
    const assertionsIndex = job.steps.findIndex(
      (step) => step.id === 'assertions',
    );
    expect(assertionsIndex).toBe(diffIndex + 1);
    expect(job.steps[assertionsIndex]?.run).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal bash expansion.
      'node scripts/gallery-ui-findings.mjs check --summary="$GITHUB_STEP_SUMMARY" ${SCREENS:+--screens="$SCREENS"}',
    );
    expect(job.steps[assertionsIndex]?.if).toBe(
      "always() && steps.capture.outcome == 'success' && steps.capture.outputs.deferred != 'true'",
    );
    // The allowlist may only shrink, judged by the BASE commit's judge.
    const ceiling = pr.jobs['allowlist-ceiling'];
    const growth = ceiling.steps.find(
      (step) => step.name === 'Refuse allowlist growth',
    );
    expect(growth?.run).toContain(
      'git show "${BASE_SHA}:scripts/gallery-ui-findings.mjs"',
    );
    expect(growth?.env?.UPSTREAM_URL).toBe(
      `https://github.com/\${{ github.repository }}.git`,
    );
    expect(growth?.run).toContain('node "$judge" growth --base="$BASE_SHA"');
    expect(growth?.env?.BASE_SHA).toBe(
      `\${{ github.event.pull_request.base.sha || github.event.merge_group.base_sha }}`,
    );
    const uploadIndex = job.steps.findIndex((step) =>
      step.uses?.startsWith('actions/upload-artifact@'),
    );
    expect(uploadIndex).toBeGreaterThan(assertionsIndex);
    // Only the capture and the assertions record an outcome instead of
    // ending the job, so a failure can be attributed to main first. The last
    // step is the verdict, and it reads exactly those outcomes.
    for (const step of job.steps.slice(0, uploadIndex)) {
      expect(step['continue-on-error'], step.name).toBe(
        step.id === 'capture' || step.id === 'assertions' ? true : undefined,
      );
    }
    const verdict = job.steps.at(-1);
    expect(verdict?.name).toBe('Gallery verdict');
    expect(verdict?.if).toBe('always()');
    expect(verdict?.env).toEqual({
      COMPOSE: `\${{ steps.compose.outcome }}`,
      CAPTURE: `\${{ steps.capture.outcome }}`,
      DIFF: `\${{ steps.diff.outcome }}`,
      ASSERTIONS: `\${{ steps.assertions.outcome }}`,
      DEFERRED: `\${{ steps.capture.outputs.deferred }}`,
      ATTRIBUTION: `\${{ steps.attribution.outputs.verdict }}`,
      BASE_SHA: `\${{ steps.compose.outputs.base }}`,
    });
    // When the capture job runs, a train of this repository shows every screen.
    expect(
      job.steps.find((step) => step.id === 'capture')?.env?.FULL_GALLERY,
    ).toBe(
      `\${{ contains(github.event.pull_request.labels.*.name, 'full-checks') || startsWith(github.event.pull_request.head.ref, 'train/') && github.event.pull_request.head.repo.full_name == github.repository }}`,
    );
    const attribution = job.steps.find((step) => step.id === 'attribution');
    expect(job.steps.indexOf(attribution as Step)).toBe(assertionsIndex + 1);
    expect(attribution?.if).toBe(
      "!cancelled() && steps.compose.outcome == 'success' && steps.diff.outcome != 'failure' && (steps.capture.outcome == 'failure' || steps.assertions.outcome == 'failure')",
    );
    expect(attribution?.env).toEqual({
      BASE_SHA: `\${{ steps.compose.outputs.base }}`,
      CAPTURE: `\${{ steps.capture.outcome }}`,
      NODE_BIN: `\${{ steps.compose.outputs.node }}`,
      SCREENS: `\${{ steps.capture.outputs.screens }}`,
    });
    expect(attribution?.run).toContain('export GIT_NO_REPLACE_OBJECTS=1');
    // gallery-pr-composition.test.ts proves the replace-ref, base-checkout
    // and absolute-node guards behaviourally.
    // The rule that excuses a failure comes from the base worktree.
    expect(attribution?.run).toContain(
      'attribution="$base_root/scripts/gallery-main-attribution.mjs"',
    );

    // The artifact is the ONLY sanctioned baseline source, so it must exist
    // on failure and carry the gallery directory at its root (capture.json
    // plus PNGs), which is what `screenshot-diff.mjs baseline --gallery=`
    // reads. run_attempt keeps a re-run from colliding on the name.
    const upload = job.steps[uploadIndex];
    const nightlyUpload = nightlyCompare.steps.find((step) =>
      step.uses?.startsWith('actions/upload-artifact@'),
    );
    expect(upload.uses).toBe(nightlyUpload?.uses);
    expect(upload.if).toBe('always()');
    expect(upload.with?.path?.trim().split(/\r?\n/)).toEqual([
      'gallery/',
      'test-results/e2e-screenshot-*/station.log',
    ]);
    const artifactName = `gallery-pr-\${{ github.run_id }}-\${{ github.run_attempt }}`;
    expect(upload.with?.name).toBe(artifactName);

    const review = job.steps.find(
      (step) => step.name === 'Link visual review evidence',
    );
    expect(review?.if).toBe("always() && steps.diff.outcome != 'skipped'");
    expect(review?.env?.ARTIFACT).toBe(artifactName);
    expect(review?.run).toContain('GITHUB_STEP_SUMMARY');
    const pkg = JSON.parse(
      readFileSync(resolve(root, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    expect(pkg.scripts['screenshot:baseline']).toBe(
      'node scripts/screenshot-diff.mjs baseline',
    );
    const captureFailed = job.steps.find(
      (step) => step.name === 'Explain a capture that did not complete',
    );
    expect(captureFailed?.if).toBe(
      "always() && steps.capture.outcome == 'failure' && steps.attribution.outputs.verdict != 'main'",
    );
    expect(captureFailed?.run).toContain('do NOT re-baseline');
  });

  it('the nightly gallery entrypoint reaches the suppression-injecting suite (station#875)', () => {
    // nightly-gallery.yml invokes `test:e2e:screenshot`, but the
    // hermetic-roster flag lives in run-e2e-suite.mjs. Nothing else asserts
    // that chain, so a renamed bucket script would leave every test green while
    // the nightly captured with the host's real CLIs — the exact daily re-red
    // this lane exists to prevent.
    //
    // #1645 shortened this chain by one hop: the workflow used to reach the
    // bucket through `run-e2e-coverage.mjs --only=screenshot`, which wrote the
    // gallery somewhere `screenshot:diff` never looked. The roster is unchanged
    // either way because it has always lived in the suite runner, which is what
    // this asserts.
    expect(extractRunBodies(workflow('nightly-gallery.yml'))).toContain(
      'npm run test:e2e:screenshot',
    );
    const pkg = JSON.parse(
      readFileSync(resolve(root, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    expect(pkg.scripts['test:e2e:screenshot']).toContain('--suite=screenshot');
    const suite = readFileSync(
      resolve(root, 'scripts/run-e2e-suite.mjs'),
      'utf8',
    );
    expect(suite).toContain('STATION_E2E_SUPPRESS_NATIVE_ENGINE_ADOPTION');
  });

  it('keeps browser smoke inside fast-checks on every queue candidate', () => {
    // A second smoke job gated on full-regression (without always()) was
    // skipped on every push and merge_group run and only repeated this step
    // on dispatch. fast-checks-journeys runs on merge_group, push, dispatch,
    // and full-checks PRs, and the fast-checks aggregator requires its success
    // whenever it runs.
    const ci = workflow('ci.yml');
    const jobs = (load(ci) as { jobs: Record<string, unknown> }).jobs;
    const smokeJobs = Object.entries(jobs)
      .filter(([, job]) => JSON.stringify(job).includes('test:e2e:pr-smoke'))
      .map(([id]) => id);
    expect(smokeJobs).toEqual(['fast-checks-journeys']);
    expect(
      String((jobs['fast-checks-journeys'] as { if?: string }).if),
    ).toContain("github.event_name == 'workflow_dispatch'");
    expect(
      String((jobs['fast-checks-journeys'] as { if?: string }).if),
    ).toContain("github.event_name == 'merge_group'");
    expect(String((jobs['fast-checks'] as { if?: string }).if)).toContain(
      "github.event_name == 'workflow_dispatch'",
    );
    expect((jobs['fast-checks'] as { needs?: string[] }).needs).toContain(
      'fast-checks-statics',
    );
    expect((jobs['fast-checks'] as { needs?: string[] }).needs).toContain(
      'fast-checks-journeys',
    );
  });

  it('partitions the original verification commands exactly once across statics and journeys', () => {
    const doc = load(workflow('ci.yml')) as {
      jobs: Record<
        string,
        {
          strategy?: unknown;
          steps: Array<{ run?: string; if?: string; with?: { name?: string } }>;
        }
      >;
    };
    const statics = doc.jobs['fast-checks-statics'];
    const journeys = doc.jobs['fast-checks-journeys'];
    expect(statics.strategy).toBeUndefined();
    expect(journeys.strategy).toBeUndefined();
    const commands = [
      'npm run ci:fast',
      'node scripts/test-contract-review.mjs',
      'npm run performance:workspace:smoke',
      'npm run test:e2e:pr-smoke',
    ];
    const ranBy = (steps: typeof statics.steps) =>
      steps
        .filter(
          (step) =>
            step.run &&
            commands.includes(step.run) &&
            evaluateJobIf(step.if ?? 'true', {
              github: { event_name: 'merge_group' },
            }),
        )
        .map((step) => step.run);
    expect([ranBy(statics.steps), ranBy(journeys.steps)]).toEqual([
      commands.slice(0, 3),
      commands.slice(3),
    ]);
    expect(
      statics.steps.some((step) => step.with?.name?.endsWith('-statics')),
    ).toBe(true);
    expect(
      journeys.steps.some((step) => step.with?.name?.endsWith('-journeys')),
    ).toBe(true);
  });

  it('bounds the PR browser smoke and uploads its diagnostics even when it fails', () => {
    type Step = {
      name?: string;
      run?: string;
      if?: string;
      'timeout-minutes'?: unknown;
      with?: { path?: string };
    };
    const job = (
      load(workflow('ci.yml')) as {
        jobs: Record<string, { if?: string; steps: Step[] }>;
      }
    ).jobs['fast-checks-journeys'];
    const steps = job.steps;
    const smoke = steps.findIndex(
      (step) => step.run === 'npm run test:e2e:pr-smoke',
    );
    expect(smoke).toBeGreaterThanOrEqual(0);
    expect(steps[smoke]['timeout-minutes']).toBe(
      PR_BROWSER_SMOKE_CONTRACT.budgetMinutes,
    );
    // Browser smoke runs on merge_group, heavy main pushes, workflow_dispatch,
    // and full-checks PRs; ordinary slim PRs defer it to the outer loop.
    expect(
      evaluateJobIf(job.if ?? 'true', {
        github: { event_name: 'merge_group' },
        needs: {
          classify: { outputs: { heavy: '' } },
          'pr-admission': {
            outputs: { admitted: '', heavy: '', 'full-checks': '' },
          },
        },
      }),
    ).toBe(true);
    expect(
      evaluateJobIf(job.if ?? 'true', {
        github: {
          event_name: 'pull_request_target',
          repository: 'kontourai/station',
          event: {
            action: 'synchronize',
            pull_request: {
              head: { repo: { full_name: 'kontourai/station' } },
            },
          },
        },
        vars: { STATION_PR_HEAVY_CHECKS: 'when-armed' },
        needs: {
          classify: { outputs: { heavy: '' } },
          'pr-admission': {
            outputs: {
              admitted: 'true',
              heavy: 'true',
              'full-checks': 'false',
            },
          },
        },
      }),
    ).toBe(false);
    expect(
      evaluateJobIf(job.if ?? 'true', {
        github: {
          event_name: 'pull_request_target',
          repository: 'kontourai/station',
          event: {
            action: 'synchronize',
            pull_request: {
              head: { repo: { full_name: 'kontourai/station' } },
            },
          },
        },
        vars: { STATION_PR_HEAVY_CHECKS: 'when-armed' },
        needs: {
          classify: { outputs: { heavy: '' } },
          'pr-admission': {
            outputs: { admitted: 'true', heavy: 'true', 'full-checks': 'true' },
          },
        },
      }),
    ).toBe(true);
    // The upload must follow the smoke and run on its failure, or a red smoke
    // leaves no Playwright report or traces to diagnose.
    const upload = steps.findIndex(
      (step) => step.name === 'Upload bounded fast-feedback diagnostics',
    );
    expect(upload).toBeGreaterThan(smoke);
    expect(steps[upload].if).toBe('always()');
    const paths = String(steps[upload].with?.path).split('\n');
    expect(paths).toContain('playwright-report/');
    expect(paths).toContain('test-results/');
  });

  it('reports the UI bundle delta in a PR-only job and forwards only the confirmed regression signal (#1703)', () => {
    type Step = {
      name?: string;
      run?: string;
      env?: Record<string, string>;
      'continue-on-error'?: unknown;
    };
    const document = load(workflow('ci.yml')) as {
      jobs: Record<
        string,
        {
          if?: string;
          needs?: unknown;
          'continue-on-error'?: unknown;
          concurrency?: { group?: string };
          steps: Step[];
        }
      >;
    };
    const job = document.jobs['ui-bundle-delta'];
    expect(job).toMatchObject({
      outputs: { regression: `\${{ steps.delta.outputs.regression }}` },
    });
    expect(
      job.steps.find((step) => step.name === 'Report UI entry bundle delta'),
    ).toMatchObject({ id: 'delta' });
    expect(job.if).toBe(
      "${{ always() && !cancelled() && needs.pr-admission.outputs.admitted != 'false' && needs.pr-admission.outputs.heavy != 'false' && needs.pr-admission.outputs.full-checks == 'true' && github.event_name == 'pull_request_target' && (github.event.action != 'edited' || github.event.changes.base) && (github.event.action != 'auto_merge_enabled' || vars.STATION_PR_HEAVY_CHECKS == 'when-armed') && github.event.pull_request.head.repo.full_name == github.repository }}",
    );
    expect(job.if).not.toContain('merge_group');
    // Parallel to fast-checks, never behind it; only the heavy-check
    // decision (STATION_PR_HEAVY_CHECKS) comes first.
    expect(job.needs).toBe('pr-admission');
    expect(job['continue-on-error']).toBeUndefined();
    expect(job.concurrency?.group).toContain(
      'github.event.pull_request.head.sha',
    );
    const runs = job.steps.filter((step) => step.run !== undefined);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      name: 'Report UI entry bundle delta',
      run: 'node scripts/ui-bundle-delta-report.mjs',
      env: {
        STATION_UI_BUNDLE_DELTA_BASE:
          '${{ github.event.pull_request.base.sha }}',
      },
    });
    for (const step of job.steps)
      expect(step['continue-on-error'], step.name).toBeUndefined();
    // Observe mode for both builds is pinned behaviorally in
    // ui-bundle-delta-report.test.ts (deltaBuildEnv).
  });

  it('runs every complete ci:fast lane on a supported runner with enough time for bounded steps', () => {
    // #2577: the lane budget and each job fence are separate literals. Raising
    // the lane alone lets a job be killed before the coordinator's own
    // deadline fires and writes its receipt, so each fence must contain the
    // lane's budget, every other step's own bound, and the unbounded
    // setup/post steps (dependencies:ci, build:ui, ...; ~2 minutes
    // observed across 88 hosted fast-checks runs, budgeted at three). Jobs
    // are found by what they run, not by name, so a new caller (fork-smoke
    // was the one first missed) is covered without editing this test.
    type Step = { run?: string; 'timeout-minutes'?: number };
    type Job = {
      'runs-on'?: string;
      'timeout-minutes'?: number;
      steps?: Step[];
    };
    const runsCiFast = (step: Step) =>
      typeof step.run === 'string' &&
      /(^|[\s;&|])npm run ci:fast(?![\w:-])/.test(step.run);
    const callers = readWorkflowDocuments().flatMap(({ file, document }) =>
      Object.entries(
        ((document as { jobs?: Record<string, Job> } | null)?.jobs ??
          {}) as Record<string, Job>,
      )
        .filter(([, job]) => (job.steps ?? []).some(runsCiFast))
        .map(([jobId, job]) => ({ id: `${file}#${jobId}`, job })),
    );
    expect(callers.map(({ id }) => id).sort()).toEqual([
      '.github/workflows/ci.yml#fast-checks-statics',
      '.github/workflows/ci.yml#fork-smoke',
    ]);
    const unboundedAllowanceMs = 3 * 60_000;
    for (const { id, job } of callers) {
      expect(job['runs-on'], id).toBe('ubuntu-24.04');
      const steps = job.steps ?? [];
      const lane = steps.filter(runsCiFast);
      expect(lane, id).toHaveLength(1);
      // The lane step is bounded by its coordinator deadline, not a step
      // timeout; a step timeout below it would kill it first.
      expect(lane[0]['timeout-minutes'], id).toBeUndefined();
      const boundedStepsMs = steps.reduce(
        (sum, step) => sum + (step['timeout-minutes'] ?? 0) * 60_000,
        0,
      );
      expect((job['timeout-minutes'] ?? 0) * 60_000, id).toBeGreaterThanOrEqual(
        CI_FAST_TIMEOUT_MS + boundedStepsMs + unboundedAllowanceMs,
      );
    }
  });

  it('checks for a rejected queue candidate before setup and again before expensive work', () => {
    type Step = { run?: string; name?: string; if?: string };
    const { jobs } = load(workflow('ci.yml')) as {
      jobs: Record<string, { steps: Step[] }>;
    };
    const mainSteps: Record<string, string> = {
      'fast-checks-shard': 'Run fast-checks shard',
      'fast-checks-statics': 'Run fast CI lane',
      'fast-checks-journeys': 'Verify critical browser journeys before merge',
    };
    for (const id of [
      'fast-checks-shard',
      'fast-checks-statics',
      'fast-checks-journeys',
    ]) {
      const steps = jobs[id].steps;
      const guards = steps.filter(
        (step) => step.run === 'node scripts/check-queue-failure.mjs',
      );
      expect(guards, id).toHaveLength(2);
      for (const guard of guards)
        expect(guard.if).toBe("github.event_name == 'merge_group'");
      expect(steps.indexOf(guards[0])).toBeLessThan(
        steps.findIndex((step) => step.run === 'npm run dependencies:ci'),
      );
      const run = steps.findIndex((step) => step.name === mainSteps[id]);
      expect(steps.indexOf(guards[1]), id).toBe(run - 1);
    }
  });

  it('shards the affected selection behind the required fast-checks aggregator (#2709)', () => {
    type Step = {
      name?: string;
      run?: string;
      uses?: string;
      if?: string;
      env?: Record<string, string>;
      with?: Record<string, unknown>;
      'timeout-minutes'?: number;
    };
    type Job = {
      name?: string;
      needs?: string | string[];
      if?: string;
      'timeout-minutes'?: number;
      strategy?: { 'fail-fast'?: string; matrix?: { shard?: unknown } };
      steps?: Step[];
    };
    const jobs = (load(workflow('ci.yml')) as { jobs: Record<string, Job> })
      .jobs;
    // Source execution is diagnostic; its trusted status reconciler owns admission.
    expect(jobs['pr-title'].name).toBe('PR title status publisher');
    expect(jobs['fast-checks'].name).toBe(
      `\${{ github.event_name == 'pull_request_target' && github.event.action == 'edited' && !github.event.changes.base && 'fast-checks (metadata only)' || 'fast-checks' }}`,
    );
    for (const [id, job] of Object.entries(jobs))
      if (id !== 'fast-checks')
        expect(job.name ?? id, id).not.toBe('fast-checks');
    expect(jobs['fast-checks'].needs).toEqual([
      'classify',
      'pr-admission',
      'fast-checks-plan',
      'fast-checks-shard',
      'fast-checks-statics',
      'fast-checks-journeys',
      'ui-bundle-delta',
      'repo-scans',
    ]);
    const plan = jobs['fast-checks-plan'] as Job & {
      outputs?: Record<string, string>;
    };
    const planSteps = (plan.steps ?? []) as Array<Step & { id?: string }>;
    expect(plan.outputs).toEqual({
      'integration-ready':
        '${{ steps.merge-decision.outputs.integration-ready }}',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      'full-regression': '${{ steps.merge-decision.outputs.full-regression }}',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      shards: '${{ steps.plan.outputs.shards }}',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      'shard-count': '${{ steps.plan.outputs.shard-count }}',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      empty: '${{ steps.plan.outputs.empty }}',
    });
    for (const name of [
      'Plan the affected-test selection',
      'Upload fast-checks plan',
    ])
      expect(
        planSteps.find((step) => step.name === name)?.if,
        name,
      ).toBeUndefined();
    expect(jobs['fast-checks-shard'].if).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      "${{ always() && !cancelled() && needs.fast-checks-plan.result == 'success' && needs.actionlint-artifact.result == 'success' && needs.fast-checks-plan.outputs.empty != 'true' && needs.pr-admission.outputs.heavy != 'false' }}",
    );
    expect(jobs['fast-checks-shard'].needs).toEqual([
      'classify',
      'pr-admission',
      'fast-checks-plan',
      'actionlint-artifact',
    ]);

    // Downstream consumers still name the required check's id.
    expect(jobs['full-regression'].needs).toEqual(['classify', 'fast-checks']);

    const shard = jobs['fast-checks-shard'];
    for (const event of [
      'pull_request_target',
      'merge_group',
      'push',
      'workflow_dispatch',
    ]) {
      expect(
        evaluateJobIf(String(shard.strategy?.['fail-fast']), {
          github: { event_name: event },
        }),
        event,
      ).toBe(event === 'merge_group');
    }
    expect(shard.strategy?.matrix?.shard).toEqual(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      "${{ fromJSON(needs.fast-checks-plan.outputs.shards || '[1,2,3,4]') }}",
    );
    // Literal beside the derived value: a change to the constant must be a
    // deliberate edit here too.
    expect(FAST_CHECKS_SHARD_COUNT).toBe(4);
    // #5829: the matrix follows the planned count, so the planner's ceiling
    // is the matrix ceiling; the required status contexts name no shard.
    expect(FAST_CHECKS_MAX_SHARD_COUNT).toBe(16);
    expect(fastChecksShardCount(2758)).toBe(7);
    expect(fastChecksShardCount(2758)).toBeGreaterThan(FAST_CHECKS_SHARD_COUNT);
    // The five rotations repeat with a distinct suffix for legs 6-10 and 16.
    const shardGroup = String(shard.concurrency?.group);
    for (let leg = 1; leg <= 16; leg++)
      expect(
        shardGroup.match(
          new RegExp(`matrix\\.shard == ${leg} && 'ci-pr-shards-[a-z]+'`, 'g'),
        ),
        `leg ${leg}`,
      ).toHaveLength(5);
    expect(shardGroup).not.toContain('matrix.shard == 17');
    expect(shard.concurrency?.queue).toBe('max');
    expect(shard.concurrency?.['cancel-in-progress']).toBe(false);
    expect(
      (shard.strategy as { 'max-parallel'?: unknown } | undefined)?.[
        'max-parallel'
      ],
    ).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      "${{ github.event_name == 'pull_request_target' && 4 || 10 }}",
    );
    expect(
      planSteps.find((step) => step.name === 'Plan the affected-test selection')
        ?.id,
    ).toBe('plan');
    expect(
      planSteps.find((step) => step.name === 'Plan the affected-test selection')
        ?.env?.STATION_FAST_CHECKS_ADAPTIVE_SHARDS,
    ).toBe('true');
    const shardSteps = shard.steps ?? [];
    const shardRuns = shardSteps.flatMap((step) =>
      typeof step.run === 'string' &&
      /fast-checks-shard\.mjs|fast-checks:shard/.test(step.run)
        ? [step.run]
        : [],
    );
    expect(shardRuns).toHaveLength(2);
    for (const run of shardRuns)
      expect(run).toContain('--shard="$SHARD/$SHARD_COUNT"');
    for (const name of [
      'Resolve fast-checks shard slice',
      'Run fast-checks shard',
    ]) {
      expect(
        shardSteps.find((step) => step.name === name)?.env?.SHARD_COUNT,
      ).toBe(
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        "${{ needs.fast-checks-plan.outputs.shard-count || '4' }}",
      );
    }

    // Every shard stays inside the lane budget: the shard runner enforces
    // FAST_CHECKS_SHARD_BUDGET_MS itself, so its step has no step timeout below it,
    // and the job fence covers that budget, every bounded step and the
    // unbounded setup allowance.
    const run = shardSteps.find(
      (step) => step.name === 'Run fast-checks shard',
    );
    expect(run?.['timeout-minutes']).toBeUndefined();
    expect(run?.if).toBeUndefined();
    const boundedMs = shardSteps.reduce(
      (sum, step) => sum + (step['timeout-minutes'] ?? 0) * 60_000,
      0,
    );
    expect((shard['timeout-minutes'] ?? 0) * 60_000).toBeGreaterThanOrEqual(
      FAST_CHECKS_SHARD_BUDGET_MS + boundedMs + 3 * 60_000,
    );

    // Only slices with a Linux zsh requirement use the full-regression
    // preflight. An older slicer with no requirement output stays compatible.
    const zshName =
      'Provision and preflight zsh for process-heavy installer fixtures';
    const fullRegressionZsh = (
      load(workflow('full-regression.yml')) as {
        jobs: Record<string, Job>;
      }
    ).jobs.ordinary.steps?.find((step) => step.name === zshName);
    expect(fullRegressionZsh?.run).toContain('sudo bash "$bootstrap" zsh');
    const shardZshIndex = shardSteps.findIndex((step) => step.name === zshName);
    expect(shardZshIndex).toBeGreaterThan(-1);
    expect(shardSteps[shardZshIndex].if).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      "${{ steps.slice.outputs.empty == 'false' && steps.slice.outputs.requires-zsh != 'false' }}",
    );
    expect(shardSteps[shardZshIndex].run).toBe(fullRegressionZsh?.run);
    expect(shardSteps[shardZshIndex].env).toEqual({
      BOOTSTRAP_SOURCE_REPOSITORY: `\${{ github.repository }}`,
      BOOTSTRAP_SOURCE_SHA: `\${{ github.workflow_sha }}`,
    });
    expect(shardSteps[shardZshIndex].env).toEqual(fullRegressionZsh?.env);
    expect(shardSteps[shardZshIndex]['timeout-minutes']).toBe(
      fullRegressionZsh?.['timeout-minutes'],
    );
    expect(shardZshIndex).toBeLessThan(
      shardSteps.findIndex((step) => step.name === 'Run fast-checks shard'),
    );

    // The plan is uploaded once and read, by exact name, by the shards and
    // the aggregator; the receipts' upload name matches the aggregator's
    // download pattern.
    const aggregateCheckout = jobs['fast-checks'].steps?.find((step) =>
      step.uses?.includes('/checkout@'),
    );
    expect(aggregateCheckout?.with).toMatchObject({
      'sparse-checkout': 'scripts',
      'fetch-depth': 1,
      'persist-credentials': false,
    });
    const uploads = (job: Job, name: string) =>
      (job.steps ?? []).find((step) => step.name === name)?.with ?? {};
    const planName = uploads(
      jobs['fast-checks-plan'],
      'Upload fast-checks plan',
    ).name;
    expect(planName).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      'fast-checks-plan-${{ github.run_id }}',
    );
    for (const job of [shard, jobs['fast-checks']])
      expect(uploads(job, 'Download fast-checks plan').name).toBe(planName);
    expect(uploads(shard, 'Upload fast-checks shard receipt').name).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      'fast-checks-receipt-${{ matrix.shard }}-${{ github.run_id }}-${{ github.run_attempt }}',
    );
    expect(
      uploads(jobs['fast-checks'], 'Download fast-checks shard receipts')
        .pattern,
    ).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      'fast-checks-receipt-*-${{ github.run_id }}-*',
    );
  });

  it('runs the shards and the plan in the environment the lane ran its tests in (#2709 review F1)', () => {
    type Step = {
      name?: string;
      run?: string;
      uses?: string;
      env?: Record<string, string>;
      with?: Record<string, unknown>;
    };
    type Job = { 'runs-on'?: unknown; steps?: Step[] };
    const jobs = (load(workflow('ci.yml')) as { jobs: Record<string, Job> })
      .jobs;
    const statics = jobs['fast-checks-statics'].steps ?? [];
    const laneIndex = statics.findIndex(
      (step) => step.run === 'npm run ci:fast',
    );
    expect(laneIndex).toBeGreaterThan(-1);
    const lane = statics[laneIndex];
    const candidateCheckout = (steps: Step[]) => {
      const checkouts = steps.filter((step) =>
        step.uses?.startsWith('actions/checkout@'),
      );
      return checkouts[checkouts.length - 1]?.with ?? {};
    };
    // Tests that read git history (origin/main, the base) need the same clone.
    const laneCheckout = candidateCheckout(statics);
    expect(laneCheckout['fetch-depth']).toBe(0);
    // Steps that shape the tests' environment before the lane: PATH and
    // dependency install.
    const shaping = statics
      .slice(0, laneIndex)
      .filter(
        (step) =>
          typeof step.run === 'string' &&
          (/\$GITHUB_(PATH|ENV)\b/.test(step.run) ||
            step.run === 'npm run dependencies:ci'),
      )
      .map((step) => step.run);
    expect(shaping.length).toBeGreaterThanOrEqual(2);
    const isArtifactDownload = (step: Step) =>
      step.uses?.startsWith('actions/download-artifact@') === true;
    const laneActions = statics
      .slice(0, laneIndex)
      .filter((step) => step.uses && !isArtifactDownload(step))
      .map((step) => JSON.stringify({ uses: step.uses, with: step.with }));
    // Checkout, pnpm, and Node must all remain present (Chromium lives in
    // fast-checks-journeys and conditional shard slices).
    expect(laneActions).toHaveLength(3);
    const artifactDownloads = (steps: Step[]) =>
      steps
        .filter(isArtifactDownload)
        .map((step) => JSON.stringify({ uses: step.uses, with: step.with }));
    expect(artifactDownloads(statics)).toHaveLength(1);
    expect(artifactDownloads(jobs['fast-checks-shard'].steps ?? [])).toEqual(
      expect.arrayContaining(artifactDownloads(statics)),
    );
    for (const [jobId, entryName] of [
      ['fast-checks-shard', 'Run fast-checks shard'],
      ['fast-checks-plan', 'Plan the affected-test selection'],
    ] as const) {
      const steps = jobs[jobId].steps ?? [];
      expect(jobs[jobId]['runs-on'], jobId).toEqual(
        jobs['fast-checks-statics']['runs-on'],
      );
      const checkout = candidateCheckout(steps);
      for (const key of ['fetch-depth', 'repository', 'ref'])
        expect(checkout[key], `${jobId} ${key}`).toEqual(laneCheckout[key]);
      const entryIndex = steps.findIndex((step) => step.name === entryName);
      const entry = steps[entryIndex];
      // An npm-script entry, as `npm run ci:fast` was: npm_execpath and the
      // npm lifecycle environment reach the tests.
      expect(entry?.run, jobId).toMatch(/^npm run fast-checks:shard -- /);
      // The lane step's env, minus the scope that only drops the selector.
      const { STATION_CI_FAST_SCOPE: _scope, ...laneEnv } = lane.env ?? {};
      expect(Object.keys(laneEnv).length).toBeGreaterThan(0);
      for (const [key, value] of Object.entries(laneEnv))
        expect(entry?.env?.[key], `${jobId} ${key}`).toBe(value);
      if (jobId === 'fast-checks-shard') {
        const before = steps.slice(0, entryIndex).map((step) => step.run);
        for (const run of shaping) expect(before, jobId).toContain(run);
      }
      // Delta review: every action step that sets up the lane's tests
      // (checkout, pnpm, Node, with its exact inputs) also precedes this
      // entry, apart from the reviewed exclusions below.
      const actionsBefore = steps
        .slice(0, entryIndex)
        .filter((step) => step.uses)
        .map((step) => JSON.stringify({ uses: step.uses, with: step.with }));
      for (const step of laneActions)
        expect(actionsBefore, `${jobId} ${step}`).toContain(step);
    }
    // Job-level env reaches every step, tests included; the three jobs
    // declare the same (today: none), so no job's tests see an extra input.
    for (const jobId of ['fast-checks-shard', 'fast-checks-plan'])
      expect(
        (jobs[jobId] as { env?: unknown }).env,
        `${jobId} job env`,
      ).toEqual((jobs['fast-checks-statics'] as { env?: unknown }).env);
    const pkg = JSON.parse(
      readFileSync(resolve(root, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    expect(pkg.scripts['fast-checks:shard']).toBe(
      'node scripts/fast-checks-shard.mjs',
    );
  });

  it('pins the plan step fence to the budget discovery derives from (#2855)', () => {
    type Step = { name?: string; 'timeout-minutes'?: number };
    const jobs = (
      load(workflow('ci.yml')) as { jobs: Record<string, { steps: Step[] }> }
    ).jobs;
    const step = jobs['fast-checks-plan'].steps.find(
      (candidate) => candidate.name === 'Plan the affected-test selection',
    );
    expect((step?.['timeout-minutes'] ?? 0) * 60_000).toBe(
      FAST_CHECKS_PLAN_BUDGET_MS,
    );
  });

  it('keeps fast feedback bounded and composes the full merge gate separately', () => {
    const ci = workflow('ci.yml');
    const fastChecks = staticsJobText(ci);
    const fullRegression = ci.slice(
      ci.indexOf('\n  full-regression:'),
      ci.indexOf('  manual-completion-diagnostics:'),
    );

    expect(fastChecks).toContain(
      `timeout-minutes: ${FAST_CHECKS_JOB_TIMEOUT_MINUTES}`,
    );
    expect(fastChecks).toContain("needs.classify.outputs.heavy == 'true'");
    expect(fastChecks).toContain('runs-on: ubuntu-24.04');
    expect(fastChecks).not.toContain('self-hosted');
    expect(fastChecks).not.toContain('physical-host-capacity@');
    expect(fastChecks).toContain('STATION_CI_FAST_BASE');
    expect(fastChecks).toContain('run: npm run ci:fast');
    // #1703: the bundle delta report is a separate job, off this critical
    // path; fast-checks must not grow a second install and build.
    expect(fastChecks).not.toContain('ui-bundle-delta-report');
    expect(fastChecks).not.toContain('run: npm run full:regression');
    expect(fastChecks).not.toContain('test:connected-agents');

    expect(fullRegression).toContain('needs: [classify, fast-checks]');
    expect(fullRegression).toMatch(
      /if: \$\{\{ always\(\) && !cancelled\(\) && github\.event_name != 'pull_request_target' && github\.event_name == 'workflow_dispatch' \}\}/,
    );
    expect(fullRegression).not.toContain(
      "needs.classify.outputs.heavy == 'true'",
    );
    expect(fullRegression).toContain(
      'uses: ./.github/workflows/full-regression.yml',
    );
    expect(fullRegression).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      'source_sha: ${{ github.sha }}',
    );
    expect(fullRegression).not.toContain('self-hosted');
    expect(fullRegression).not.toContain('physical-host-capacity@');
    const desktopWinLeaseWeights = [
      'interactive-workspace-performance.yml',
      'windows-vitest-diagnostic.yml',
      'container-smoke.yml',
    ].flatMap((name) =>
      [...workflow(name).matchAll(/^\s+lease-weight: ["']?(\d+)["']?$/gm)].map(
        ([, weight]) => Number(weight),
      ),
    );
    expect(desktopWinLeaseWeights.length).toBeGreaterThan(0);
    expect(Math.max(...desktopWinLeaseWeights)).toBeLessThanOrEqual(9);
    expect(workflow('secret-scan.yml')).not.toContain('capacity-lease-weight:');
    expect(fullRegression).not.toContain('run: npm run full:regression');
  });

  it('runs required checks against the synthesized merge-group candidate', () => {
    const ci = workflow('ci.yml');
    const security = workflow('security-analysis.yml');
    const windows = workflow('windows-pr-verification.yml');
    const ios = workflow('build-ios.yml');

    for (const source of [ci, security, windows, ios]) {
      expect(source).toContain(
        'merge_group:\n    branches: [main]\n    types: [checks_requested]',
      );
    }
    // The queue's own combined-diff check reads the queue base; the full-diff
    // classifier no longer runs on merge groups, so it does not.
    expect(ci).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      "BASE_SHA: ${{ github.event.merge_group.base_sha || github.event.before || 'origin/main' }}",
    );
    expect(ci).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      "STATION_CI_FAST_BASE: ${{ github.event_name == 'pull_request_target' && github.event.pull_request.base.sha || github.event_name == 'merge_group' && github.event.merge_group.base_sha || needs.classify.outputs.base || 'origin/main' }}",
    );
    expect(security).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      'base-ref: ${{ github.event.merge_group.base_sha }}',
    );
    expect(security).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      'head-ref: ${{ github.event.merge_group.head_sha }}',
    );
    expect(windows).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      'group: windows-pr-verification-${{ github.event_name }}-${{ github.event.pull_request.number || github.ref }}',
    );
    expect(ios).toContain(
      "github.event_name == 'merge_group' && github.event.merge_group.head_sha",
    );
  });

  it('keeps coordinated lane receipts and failure artifacts downloadable', () => {
    for (const name of ['ci.yml', 'ci-extended.yml']) {
      const source = workflow(name);
      expect(source, name).toContain('if: always()');
      expect(source, name).toContain('if-no-files-found: ignore');
      expect(source, name).not.toContain('actions/cache/save@');
      expect(source, name).not.toContain('actions/cache@');
      for (const artifactPath of coordinatedArtifactPaths)
        expect(source, name).toContain(artifactPath);
    }

    const extended = workflow('ci-extended.yml');
    const playwrightUpload = extended.slice(
      extended.indexOf(
        '      - name: Upload Playwright verification diagnostics',
      ),
    );
    expect(extended).toContain('coverage/');
    expect(extended).toContain('playwright-report/');
    expect(extended).toContain('test-results/');
    expect(extended).toContain('.kontourai/e2e-latest/');
    expect(playwrightUpload).toMatch(
      /name: Upload Playwright verification diagnostics\n\s+if: always\(\)\n\s+uses: actions\/upload-artifact@/,
    );
    expect(playwrightUpload).toContain('.kontourai/e2e-latest/');
  });

  it('installs Playwright browsers to $HOME, not node_modules, in every job npm run dependencies:ci would otherwise wipe (station#3517, station#3555)', () => {
    const envExport =
      'echo "PLAYWRIGHT_BROWSERS_PATH=$HOME/.cache/ms-playwright" >> "$GITHUB_ENV"';
    const inNodeModulesPathZero = /PLAYWRIGHT_BROWSERS_PATH=0/;

    const ci = workflow('ci.yml');
    const fullRegression = workflow('full-regression.yml');
    const fastChecks = staticsJobText(ci);
    const extended = workflow('ci-extended.yml');
    const coverageShard = extended.slice(
      extended.indexOf('  coverage-shard:'),
      extended.indexOf('  coverage-merge:'),
    );
    const playwrightFull = extended.slice(
      extended.indexOf('  playwright-full:'),
    );

    // `npm run dependencies:ci` deletes and reinstalls all of `node_modules`, taking
    // `node_modules/playwright-core/.local-browsers` with it — but never
    // touches `$HOME`. Every job below exports `PLAYWRIGHT_BROWSERS_PATH` to
    // a `$HOME`-rooted path job-wide (via `$GITHUB_ENV`) and calls
    // `playwright install` directly, never through `npm run
    // install:playwright[:ci]` — those scripts hardcode
    // `PLAYWRIGHT_BROWSERS_PATH=0` (in-node_modules) as a package.json
    // prefix, which would silently override the exported path.
    for (const [job, name, installLine] of [
      [fullRegression, 'full-regression', 'npx playwright install chromium'],
      [
        playwrightFull,
        'playwright-full',
        'node scripts/install-playwright-browsers.mjs chromium',
      ],
      // The coverage corpus includes real-Chromium geometry tests, and its
      // lane checks for the pinned browser before any slice runs. Hosted, so
      // it follows merge-queue-regression.yml's retry-and-cap convention
      // rather than playwright-full's fleet-runner script (#2416).
      [coverageShard, 'coverage-shard', 'npx playwright install chromium'],
    ] as const) {
      const jobRunBody = extractRunBodies(job);
      // Both jobs' install steps are `run: |` block scalars — proven by
      // this non-vacuous check (station#3579: comment-stripping must not
      // reduce the asserted-over text to something that would pass any
      // negative check regardless of content).
      expect(jobRunBody, name).toContain(installLine);
      // station#3579 review round MEDIUM-1: this positive `envExport` check
      // stayed on raw `job` text only, so commenting out the REAL export
      // line inside the `run: |` block (the exact regression this test's
      // headline claims to guard) left it — and the ordering assertion
      // below it, which then compared against the comment's offset — both
      // green, because the substring survives as a shell comment. Checking
      // the extracted run body closes it the same way LOW-A/LOW-B did.
      expect(jobRunBody, name).toContain(envExport);
      expect(job, name).toContain(envExport);
      expect(job, name).toContain(installLine);
      // Dropped the `run: ` prefix and moved to the extracted run-body text
      // (station#3579 LOW-A): the old prefixed check on raw file text never
      // saw a regression re-added *inside* this block scalar's body (no
      // per-line `run: ` prefix there), and the bare string now also
      // appears in this file's own explanatory comments — asserting over
      // comment-stripped run bodies instead catches the block-scalar case
      // without being defeated by, or reddening on, prose.
      expect(jobRunBody, name).not.toContain('npm run install:playwright');
      // station#1648: `--with-deps` apt-installs system libraries as root and
      // the fleet's runner account has no passwordless sudo, so on this
      // runner the flag could only fail — three identical times in half a
      // second each, with `verify:e2e:full` never running once.
      //
      // This is the SECOND line of that guard, not the only one. A text scan
      // over workflow YAML cannot see a folded scalar and passes on an empty
      // value, so the real refusals live in code: `actionlint-gate.mjs`
      // rejects the flag on any persistent self-hosted step (over the PARSED
      // run string), and `install-playwright-browsers.mjs` refuses it before
      // spawning anything. Asserted on the extracted run body so that the
      // workflow's own comment explaining the flag's absence stays inert.
      expect(jobRunBody, name).not.toContain('--with-deps');
      // station#3579 LOW-B: same move for the raw-path literal — a future
      // author explaining the constant in plain prose must not red this.
      expect(jobRunBody, name).not.toMatch(inNodeModulesPathZero);
      // Exported before installed — an install that runs before the
      // export would read whatever PLAYWRIGHT_BROWSERS_PATH the job
      // already had (unset, defaulting every downstream reader to '0').
      // Asserted over the run body now that both operands are proven
      // present there (immediately above), not raw `job` text.
      expect(jobRunBody.indexOf(envExport), name).toBeLessThan(
        jobRunBody.indexOf(installLine),
      );
      // Installed after npm run dependencies:ci — installing before it would place browsers
      // under a still-to-be-wiped `node_modules` state on a first-ever
      // checkout, and more importantly would run before `npm run dependencies:ci` puts the
      // `playwright` CLI on disk for `npx` to find.
      //
      // station#3579 review round MEDIUM-2: `job.indexOf('run: npm run dependencies:ci')`
      // returns -1 when the string is absent (e.g. `npm run dependencies:ci` moved into a
      // `run: |` block scalar, or reordered after the install step), and
      // `expect(-1).toBeLessThan(N)` is vacuously true — the exact
      // regression this line exists to catch would pass. Pinned as its own
      // non-vacuous presence check first, then compared on the run body.
      const npmCiIndex = jobRunBody.indexOf('npm run dependencies:ci');
      expect(npmCiIndex, name).toBeGreaterThanOrEqual(0);
      expect(npmCiIndex, name).toBeLessThan(jobRunBody.indexOf(envExport));
    }

    // fast-checks (which now owns the only PR browser smoke) uses the same
    // convention — asserted here so a future edit that regresses it back
    // toward node_modules is caught by the same test.
    const fastChecksRunBody = extractRunBodies(fastChecks);
    expect(fastChecksRunBody).toContain(envExport);
    expect(fastChecks).toContain(envExport);
    expect(fastChecksRunBody).not.toMatch(inNodeModulesPathZero);
    // The browser must be installed before the slice that requires it runs.
    const coverageShardRunBody = extractRunBodies(coverageShard);
    expect(
      coverageShardRunBody.indexOf('run-vitest-corpus.mjs'),
    ).toBeGreaterThan(
      coverageShardRunBody.indexOf('npx playwright install chromium'),
    );
  });

  it('checks out enough history for exact candidate and completion identities', () => {
    const ci = workflow('ci.yml');
    const fastChecks = staticsJobText(ci);

    expect(fastChecks).toContain('fetch-depth: 0');
    expect(fastChecks).toContain('STATION_CI_FAST_BASE');
    expect(workflow('full-regression.yml')).toContain('fetch-depth: 0');
    expect(workflow('full-regression.yml')).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      'ref: ${{ inputs.source_sha }}',
    );
    expect(ci).not.toContain('  connected-agents:');
  });

  it('runs Android viewport coverage through the public isolated suite', () => {
    const android = workflow('android-test.yml');

    expect(
      android.match(
        /ref: \$\{\{ needs\.resolve-build\.outputs\.head_sha \}\}/g,
      ),
    ).toHaveLength(2);
    expect(android).toContain('run_id:');
    expect(android).toContain('required: true');
    expect(android).toContain('Resolve exact build revision');
    expect(android).toContain('node scripts/resolve-android-build-run.mjs');
    expect(android).toContain('persist-credentials: false');
    expect(android).not.toContain(
      'github.event.workflow_run.head_sha || github.sha',
    );
    // station#3579: moved from a raw-file `toContain` to the extracted
    // run-body text — the file already asserts this exact verbatim shell
    // line, and a raw-text positive check has the mirror-image risk of the
    // negative checks fixed above: a comment merely *mentioning* the
    // literal would satisfy it too, without the real command being present
    // at all. Checking the run body instead proves it's actually executed
    // shell.
    expect(extractRunBodies(android)).toContain(
      'PLAYWRIGHT_BROWSERS_PATH="$HOME/.cache/ms-playwright"',
    );
    expect(android).toContain('runs-on: ubuntu-22.04');
    expect(android).not.toContain('self-hosted');
    expect(android).toContain('reactivecircus/android-emulator-runner@');
    expect(android).toContain('run: npm run test:android');
    expect(android).not.toContain('npx vite preview');
    expect(android).not.toContain('npx playwright test --project=android');
    expect(android).toContain('test-results/');
  });

  // #3402: workflow_run fires for every completed Android build, including
  // ones cancelled by their own cancel-in-progress concurrency and ones
  // dispatched on a feature branch. Those have nothing to test and used to
  // fail the resolver, reporting main red. The cases below are the shapes of
  // the real triggering builds behind runs 39374482583 (cancelled push on
  // main) and 39388732637 (dispatch on a feature branch).
  it('skips the Android tests only for builds that have nothing to test', () => {
    const jobs = (
      load(workflow('android-test.yml')) as {
        jobs: Record<string, { if?: string; needs?: string | string[] }>;
      }
    ).jobs;
    const gate = jobs['resolve-build']?.if;
    if (typeof gate !== 'string') throw new Error('resolve-build has no if:');
    const runs = (
      event_name: string,
      workflow_run?: { head_branch: string; conclusion: string },
    ) => evaluateGithubIf(gate, { event_name, event: { workflow_run } });

    expect(
      runs('workflow_run', { head_branch: 'main', conclusion: 'success' }),
    ).toBe(true);
    // A real build failure must still reach the resolver and fail red.
    expect(
      runs('workflow_run', { head_branch: 'main', conclusion: 'failure' }),
    ).toBe(true);
    expect(
      runs('workflow_run', { head_branch: 'main', conclusion: 'cancelled' }),
    ).toBe(false);
    expect(
      runs('workflow_run', {
        head_branch: 'feat/some-branch',
        conclusion: 'success',
      }),
    ).toBe(false);
    // Manual dispatch keeps the resolver's strict validation of its run_id.
    expect(runs('workflow_dispatch')).toBe(true);
    expect(runs('pull_request')).toBe(false);

    // Every test job must hang off the gated resolver so a skip cascades.
    for (const [id, job] of Object.entries(jobs)) {
      if (id === 'resolve-build') continue;
      expect([job.needs].flat(), id).toContain('resolve-build');
      expect(job.if ?? '', id).not.toMatch(/always\(\)|cancelled\(\)/);
    }
  });

  it('keeps Linux CI on GitHub-hosted runners and desktop-win for hardware reference', () => {
    const linuxWorkflows = [
      'ci.yml',
      'android-test.yml',
      'build-android.yml',
      'secret-scan.yml',
      'nightly.yml',
      'publish-packages.yml',
      'backlog-priority-policy.yml',
      // #1645: the gallery capture belongs on a hosted runner now, because an
      // exact-pixel baseline needs a renderer pinned by digest.
      'nightly-gallery.yml',
      'gallery-pr-check.yml',
    ];
    for (const name of linuxWorkflows) {
      const source = workflow(name);
      expect(source, name).not.toContain('runs-on: [self-hosted, Linux');
      expect(source, name).not.toMatch(/runs-on:.*fast-feedback/);
    }

    const performance = workflow('interactive-workspace-performance.yml');
    expect(performance).toContain(
      'runs-on: [self-hosted, Windows, X64, kontour-windows, native]',
    );
    expect(workflow('container-smoke.yml')).not.toContain('self-hosted');
    expect(workflow('ci-extended.yml')).toContain(
      'runs-on: [self-hosted, Linux, X64, kontour-linux, heavy-host, playwright]',
    );
    const recovery = workflow('recover-terminal-capacity-owner.yml');
    expect(recovery).toContain(
      'runs-on: [self-hosted, Linux, X64, kontour-linux, heavy-host]',
    );
    expect(recovery).toContain(
      'runs-on: [self-hosted, Windows, X64, kontour-windows, native]',
    );
  });

  it('accepts only trusted same-repository main Android build runs', () => {
    const valid = androidBuildRun();
    expect(validateAndroidBuildRun(valid, 'kontourai/station')).toEqual({
      headSha: valid.head_sha,
      runId: '123',
      conclusion: 'success',
    });

    for (const untrusted of [
      { ...valid, event: 'pull_request' },
      {
        ...valid,
        head_repository: { full_name: 'attacker/station' },
      },
      { ...valid, head_branch: 'feature/untrusted' },
    ]) {
      expect(() =>
        validateAndroidBuildRun(untrusted, 'kontourai/station'),
      ).toThrow();
    }
  });

  it('resolves an exact Android build through authenticated REST without gh', async () => {
    const run = androidBuildRun();
    const fetchImpl = vi.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        expect(String(url)).toBe(androidRunUrl);
        expect(init?.headers).toMatchObject({
          Accept: 'application/vnd.github+json',
          Authorization: 'Bearer test-token',
          'X-GitHub-Api-Version': '2022-11-28',
        });
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        expect(init?.redirect).toBe('error');
        return apiResponse({ body: JSON.stringify(run) });
      },
    );
    const appendFile = vi.fn();

    await expect(
      resolveAndroidBuildRun(
        resolverInput({
          appendFile,
          fetchImpl,
        }),
      ),
    ).resolves.toEqual({
      headSha: run.head_sha,
      runId: '123',
      conclusion: 'success',
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(appendFile).toHaveBeenCalledWith(
      'unused',
      `head_sha=${run.head_sha}\nrun_id=123\nconclusion=success\n`,
    );
  });

  // The behaviour test above injects fetchImpl, so it cannot see a resolver
  // that falls back to shelling out to gh. This structural pin is that guard.
  it('never spawns a child process to resolve the build', () => {
    const resolver = readFileSync(
      resolve(root, 'scripts/resolve-android-build-run.mjs'),
      'utf8',
    );
    expect(resolver).not.toContain("from 'node:child_process'");
    expect(resolver).not.toContain('spawnSync(');
  });

  it('fails honestly when the authenticated run lookup returns an API error', async () => {
    const appendFile = vi.fn();
    await expect(
      resolveAndroidBuildRun(
        resolverInput({
          appendFile,
          fetchImpl: async () =>
            apiResponse({
              body: JSON.stringify({ message: 'capacity exhausted' }),
              status: 503,
              statusText: 'Service Unavailable',
            }),
        }),
      ),
    ).rejects.toThrow(
      'GitHub run lookup failed with HTTP 503 Service Unavailable: capacity exhausted',
    );
    expect(appendFile).not.toHaveBeenCalled();
  });

  it.each([
    ['HTTP', 'http://api.github.com', 'GITHUB_API_URL must use HTTPS'],
    [
      'credentials',
      'https://user:pass@api.github.com',
      'GITHUB_API_URL must not include credentials',
    ],
    [
      'query',
      'https://api.github.com?redirect=elsewhere',
      'GITHUB_API_URL must not include a query string',
    ],
    [
      'fragment',
      'https://api.github.com#elsewhere',
      'GITHUB_API_URL must not include a fragment',
    ],
  ])(
    'rejects an unsafe %s API URL before fetching',
    async (_kind, apiUrl, message) => {
      const appendFile = vi.fn();
      const fetchImpl = vi.fn();
      await expect(
        resolveAndroidBuildRun(
          resolverInput({
            appendFile,
            env: { GH_TOKEN: 'test-token', GITHUB_API_URL: apiUrl },
            fetchImpl,
          }),
        ),
      ).rejects.toThrow(message);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(appendFile).not.toHaveBeenCalled();
    },
  );

  it('rejects a missing token before fetching or exporting output', async () => {
    const appendFile = vi.fn();
    const fetchImpl = vi.fn();
    await expect(
      resolveAndroidBuildRun(resolverInput({ appendFile, env: {}, fetchImpl })),
    ).rejects.toThrow('GH_TOKEN is required');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(appendFile).not.toHaveBeenCalled();
  });

  it('rejects a redirected or cross-origin response before reading its body', async () => {
    const appendFile = vi.fn();
    await expect(
      resolveAndroidBuildRun(
        resolverInput({
          appendFile,
          fetchImpl: async () =>
            apiResponse({ url: 'https://unexpected.example/actions/runs/123' }),
        }),
      ),
    ).rejects.toThrow('GitHub run lookup response URL did not match request');
    expect(appendFile).not.toHaveBeenCalled();
  });

  it('rejects a response run ID that does not match the normalized request', async () => {
    const appendFile = vi.fn();
    await expect(
      resolveAndroidBuildRun(
        resolverInput({
          appendFile,
          fetchImpl: async () =>
            apiResponse({ body: JSON.stringify(androidBuildRun({ id: 124 })) }),
          runId: '000123',
        }),
      ),
    ).rejects.toThrow(
      "selected Android build run ID '124' does not match requested run ID '123'",
    );
    expect(appendFile).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a declared oversized body',
      apiResponse({
        headers: { 'content-length': String(2 * 1024 * 1024 + 1) },
      }),
    ],
    [
      'a streamed oversized body',
      apiResponse({
        body: [new Uint8Array(2 * 1024 * 1024), new Uint8Array(1)],
        headers: { 'content-length': '0' },
      }),
    ],
  ])('rejects %s without exporting output', async (_description, response) => {
    const appendFile = vi.fn();
    await expect(
      resolveAndroidBuildRun(
        resolverInput({ appendFile, fetchImpl: async () => response }),
      ),
    ).rejects.toThrow(
      'GitHub run lookup response body exceeds 2097152 byte limit',
    );
    expect(appendFile).not.toHaveBeenCalled();
  });

  it('cancels a declared oversized response before acquiring a reader', async () => {
    const appendFile = vi.fn();
    const onCancel = vi.fn();
    await expect(
      resolveAndroidBuildRun(
        resolverInput({
          appendFile,
          fetchImpl: async () =>
            apiResponse({
              headers: { 'content-length': String(2 * 1024 * 1024 + 1) },
              keepOpen: true,
              onCancel,
            }),
        }),
      ),
    ).rejects.toThrow(
      'GitHub run lookup response body exceeds 2097152 byte limit',
    );
    expect(onCancel).toHaveBeenCalledOnce();
    expect(appendFile).not.toHaveBeenCalled();
  });

  it('classifies an aborted body read as a timeout without leaking output', async () => {
    const appendFile = vi.fn();
    const controller = new AbortController();
    controller.abort();
    await expect(
      resolveAndroidBuildRun(
        resolverInput({
          appendFile,
          createAbortSignal: () => controller.signal,
          fetchImpl: async () =>
            apiResponse({ bodyReadError: new Error('body reader aborted') }),
        }),
      ),
    ).rejects.toThrow('GitHub run lookup body read timed out after 15000ms');
    expect(appendFile).not.toHaveBeenCalled();
  });

  it('classifies an AbortError from the body reader without leaking output', async () => {
    const appendFile = vi.fn();
    const abortError = new Error('request aborted');
    abortError.name = 'AbortError';
    await expect(
      resolveAndroidBuildRun(
        resolverInput({
          appendFile,
          fetchImpl: async () => apiResponse({ bodyReadError: abortError }),
        }),
      ),
    ).rejects.toThrow('GitHub run lookup body read aborted');
    expect(appendFile).not.toHaveBeenCalled();
  });

  it('rejects malformed successful response schema without exporting output', async () => {
    const appendFile = vi.fn();
    await expect(
      resolveAndroidBuildRun(
        resolverInput({
          appendFile,
          fetchImpl: async () =>
            apiResponse({
              body: JSON.stringify(androidBuildRun({ path: 'unexpected.yml' })),
            }),
        }),
      ),
    ).rejects.toThrow("selected run belongs to 'unexpected.yml'");
    expect(appendFile).not.toHaveBeenCalled();
  });

  it('rejects malformed successful JSON without exporting output', async () => {
    const appendFile = vi.fn();
    await expect(
      resolveAndroidBuildRun(
        resolverInput({
          appendFile,
          fetchImpl: async () => apiResponse({ body: '{not json' }),
        }),
      ),
    ).rejects.toThrow('GitHub run lookup returned invalid JSON');
    expect(appendFile).not.toHaveBeenCalled();
  });

  it('renders token-safe, single-line diagnostics', () => {
    const token = 'secret-token';
    const diagnostic = sanitizeLookupDiagnostic(
      `lookup failed\n${token}\u0000${'x'.repeat(2_000)}`,
      token,
    );
    expect(diagnostic).toContain('[REDACTED]');
    expect(diagnostic).not.toContain(token);
    expect(diagnostic).not.toContain('\r');
    expect(diagnostic).not.toContain('\n');
    expect(diagnostic).not.toContain('\u0000');
    expect(diagnostic.length).toBeLessThanOrEqual(1_024);
  });

  it('keeps the two copied classify jobs identical where they are copies, and different only where their own triggers require it', () => {
    // ci.yml and container-smoke.yml both carry a job called `classify` that
    // runs the same classifier. They had drifted, and the drift was invisible
    // because nothing compared them. Byte-equality is the wrong pin — one
    // workflow runs on merge_group and the other does not, so forcing the
    // expressions identical would add a dead branch to container-smoke. So
    // the invocation is pinned identical and the event handling is pinned
    // DERIVED from each workflow's own `on:` block.
    type ClassifyStep = {
      id?: string;
      run?: string;
      env?: Record<string, string>;
    };
    type ClassifyJob = {
      name?: string;
      'runs-on'?: string;
      if?: string;
      steps?: ClassifyStep[];
    };
    const documents = readWorkflowDocuments();
    const read = (file: string, stepId = 'classify') => {
      const entry = documents.find(
        (candidate) => candidate.file === `.github/workflows/${file}`,
      );
      expect(entry, `${file} must exist`).toBeDefined();
      const document = entry?.document as {
        on?: Record<string, unknown>;
        true?: Record<string, unknown>;
        jobs?: Record<string, ClassifyJob>;
      };
      // `on` is YAML 1.1 truthy, so a permissive parser can hand it back
      // under the key `true`. Both are accepted rather than assuming one.
      const triggers = Object.keys(document.on ?? document.true ?? {});
      const job = document.jobs?.classify;
      expect(job, `${file} must define job "classify"`).toBeDefined();
      const step = job?.steps?.find((candidate) => candidate.id === stepId);
      expect(
        step,
        `${file} classify job must have a step id "${stepId}"`,
      ).toBeDefined();
      return { triggers, job: job as ClassifyJob, step: step as ClassifyStep };
    };

    const ci = read('ci.yml');
    const smoke = read('container-smoke.yml');

    // The copied part: same classifier, same command, same runner, same
    // budget, same job name. A change to one that is not made to the other
    // fails here.
    expect(smoke.step.run).toBe(ci.step.run);
    expect(ci.step.run).toContain('node scripts/classify-ci-change.mjs');
    expect(smoke.job.name).toBe(ci.job.name);
    expect(smoke.job['runs-on']).toBe(ci.job['runs-on']);
    expect(smoke.job['runs-on']).toBe('ubuntu-24.04');

    // The part that is allowed to differ, and only in one direction: a
    // classify job handles merge_group in its BEFORE/AFTER expressions if
    // and only if it can run on merge_group — its workflow declares the
    // trigger and its job `if` does not skip that event. That is what makes
    // container-smoke's shorter expression correct rather than stale, and it
    // would catch a merge_group run admitted without the matching base_sha
    // branch (the actual drift shape here) or a dead branch left behind
    // when the job stops running there. ci.yml skips classify on merge
    // groups, whose consumers all admit merge_group by event.
    for (const { name, triggers, job, step } of [
      { name: 'ci.yml', ...ci },
      { name: 'container-smoke.yml', ...smoke },
    ]) {
      const runsOnMergeGroup =
        triggers.includes('merge_group') &&
        !String(job.if ?? '').includes("github.event_name != 'merge_group'");
      const expressions = `${step.env?.BEFORE ?? ''}${step.env?.AFTER ?? ''}`;
      expect(
        expressions,
        `${name} classify must derive BEFORE/AFTER`,
      ).toContain('github.sha');
      expect(
        expressions.includes('github.event.merge_group'),
        `${name}: classify ${runsOnMergeGroup ? 'runs' : 'never runs'} on merge_group, expression ${expressions.includes('github.event.merge_group') ? 'handles' : 'ignores'} it`,
      ).toBe(runsOnMergeGroup);
    }
    expect(ci.triggers).toContain('merge_group');
    expect(ci.job.if).toContain("github.event_name != 'merge_group'");
    // Neither copy runs on merge_group now. They differ in one point: ci.yml
    // coalesces landings, so its range starts at the newest green one;
    // container-smoke answers for each push and starts at its `before`.
    expect(ci.step.env?.AFTER).toBe(smoke.step.env?.AFTER);
    expect(ci.step.env?.BEFORE).toBe(
      smoke.step.env?.BEFORE?.replace(
        'github.event.before',
        'steps.landing-base.outputs.base',
      ),
    );

    // The guards that read as dead code and are not. Neither workflow
    // declares the event its job-level `if` excludes; the guard is what keeps
    // candidate code off a self-hosted runner if one is ever added. Pinned so
    // a later reader does not delete them as unreachable.
    expect(ci.triggers).not.toContain('pull_request');
    expect(smoke.triggers).not.toContain('pull_request');
    expect(smoke.job.if).toContain("github.event_name != 'pull_request'");
    // ci.yml's guard is live rather than defensive: it DOES declare
    // pull_request_target, and the classifier is intentionally skipped there
    // because a fork candidate must not choose its own classification.
    expect(ci.triggers).toContain('pull_request_target');
    expect(ci.job.if).toContain("github.event_name != 'pull_request_target'");

    // build-ios.yml also has a `classify` job. It is NOT a third copy and
    // must not be unified with these: it resolves the classifier out of the
    // BASE commit (`git show "$BASE_SHA:scripts/classify-ci-change.mjs"`) and
    // fails closed, because it runs on pull_request_target where the head
    // commit is untrusted. Deleting that difference in the name of removing
    // duplication would hand a fork PR control of its own iOS relevance.
    // Its step is `relevance`, not `classify` — the first sign these are
    // not the same thing.
    const ios = read('build-ios.yml', 'relevance');
    expect(ios.step.run).not.toBe(ci.step.run);
    expect(ios.step.run).toContain('$BASE_SHA:scripts/classify-ci-change.mjs');
    expect(ios.step.run).toContain('fail_closed');
  });

  it('runs the Windows floor for queue candidates and relevant PRs from base-controlled hosted policy', () => {
    const windows = workflow('windows-pr-verification.yml');
    const document = load(windows) as {
      jobs: Record<
        string,
        {
          steps: Array<{
            name?: string;
            if?: string;
            uses?: string;
            run?: string;
            with?: Record<string, unknown>;
          }>;
        }
      >;
    };
    expect(windows).toContain('pull_request_target:');
    expect(windows).toContain('merge_group:');
    expect(windows).not.toContain('  pull_request:\n');
    expect(windows).toContain('branches: [main]');
    expect(windows).not.toContain(
      'github.event.pull_request.head.repo.full_name == github.repository',
    );
    expect(windows).toContain('runs-on: windows-latest');
    expect(windows).not.toContain('self-hosted');
    expect(windows).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: asserting the workflow's literal GitHub expression
      "repository: ${{ github.event_name == 'pull_request_target' && github.event.pull_request.head.repo.full_name || github.repository }}",
    );
    expect(windows).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: asserting the workflow's literal GitHub expression
      "ref: ${{ github.event_name == 'pull_request_target' && github.event.pull_request.head.sha || github.sha }}",
    );
    expect(windows).toContain('run: npm run verification:policy:gate');
    expect(windows).toContain('run: npm run test:windows:portable');
    // The floor's only real-Windows run of the process identity probe
    // (#2675): every other test of it fakes PowerShell.
    const windowsPortable = (
      JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
      }
    ).scripts['test:windows:portable'];
    expect(windowsPortable.split(/\s+/)).toContain(
      'packages/cli/src/__tests__/windows-process-identity.process.test.ts',
    );
    for (const suite of [
      'src-server/security/__tests__/continuity-storage.test.ts',
      'src-server/runtime/bootstrap/__tests__/personal-home-authority-database.test.ts',
      'src-server/runtime/routes/__tests__/project-room-setup-storage.test.ts',
      'src-server/runtime/routes/__tests__/project-room-setup.test.ts',
      'src-server/runtime/routes/__tests__/project-room-continuity.test.ts',
      'src-server/runtime/routes/__tests__/project-room-continuity.process.test.ts',
      'src-server/services/projects/project-room-replica.test.ts',
      'src-server/services/projects/__tests__/project-room-copy.test.ts',
      'scripts/__tests__/room-copy-platforms.test.ts',
    ])
      expect(windowsPortable.split(/\s+/)).toContain(suite);
    // The only Windows run in which another process replaces the identity
    // record while Station reads it.
    expect(windowsPortable.split(/\s+/)).toContain(
      'src-server/services/ssh/__tests__/environment-record-replaced.process.test.ts',
    );
    // The only real-ConPTY run of the terminal session, socket and
    // retention suites (#3994).
    for (const suite of [
      'terminal-sessions',
      'terminal-gateway',
      'terminal-retention',
    ])
      expect(windowsPortable.split(/\s+/)).toContain(
        `src-server/services/terminal/__tests__/${suite}.process.test.ts`,
      );
    expect(windows).toContain('name: Compile desktop Rust tests');
    expect(windows).toContain(
      'cargo test --manifest-path src-desktop/Cargo.toml --no-run',
    );
    // tsc's verdict is OS-independent and ci:fast's typecheck aggregate owns
    // it; repeating it here only lengthened the required check. The policy
    // gate above stays: it is the only Windows run of the policy scripts. It
    // and the ratchets run when those scripts can have changed.
    const windowsRuns = document.jobs['windows-pr-portable'].steps.map((step) =>
      String(step.run ?? ''),
    );
    expect(windowsRuns.filter((run) => /\btypecheck\b/.test(run))).toEqual([]);
    expect(windows).toContain(
      'run: npm run gate:naming && npm run gate:ui-contracts',
    );
    const gateSteps = document.jobs['windows-pr-portable'].steps.filter(
      (step) => /verification:policy:gate|gate:naming/.test(String(step.run)),
    ) as Array<{ if?: string }>;
    expect(gateSteps).toHaveLength(2);
    for (const step of gateSteps)
      expect(step.if).toBe("steps.gate_relevance.outputs.relevant != 'false'");
    // The cargo compile is skipped only on an exact base-controlled `false`.
    // The shared readiness and arming guard controls PR admission.
    // Merge groups always run the floor (see the ready-gating suite).
    const floorJob = document.jobs['windows-pr-portable'] as {
      if?: string;
      steps: Array<{ id?: string; name?: string; if?: string; run?: string }>;
    };
    expect(floorJob.if).toBe(
      `!cancelled() && (github.event_name != 'push' || needs.landing-range.outputs.needed == 'true') && (github.event_name != 'pull_request_target' || (needs.classify.result != 'success' || needs.classify.outputs.relevant == 'true')) && (${HEAVY_PR_LANE_GUARD})`,
    );
    const resourceStaging = floorJob.steps.find(
      (step) => step.name === 'Verify desktop resource staging',
    );
    expect(resourceStaging?.run).toBe(
      'npm run test:focused -- scripts/__tests__/windows-resource-staging.test.ts scripts/__tests__/tauri-context.test.ts',
    );
    // One run has to be enough for a landing without the queue, so no step
    // leaves part of the floor for later. Only the gate scripts above, which
    // give the same verdict on Linux, depend on what changed.
    for (const step of floorJob.steps.filter(
      (step) =>
        step.run?.startsWith('npm run ') &&
        !gateSteps.includes(step as (typeof gateSteps)[number]),
    ))
      expect(step.if, step.run).toBeUndefined();
    expect(floorJob.steps.map((step) => step.name)).not.toContain(
      'Classify duplicate PR feedback',
    );
    const relevance = floorJob.steps.find(
      (step) => step.id === 'rust_relevance',
    );
    expect(relevance?.run).toContain(
      '$BASE_SHA:scripts/classify-ci-change.mjs',
    );
    expect(relevance?.run).toContain('--scope desktop-rust --mode candidate');
    expect(relevance?.run).toContain('fail_closed');
    const compile = floorJob.steps.find(
      (step) => step.name === 'Compile desktop Rust tests',
    );
    expect(compile?.if).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      "${{ steps.rust_relevance.outputs.relevant != 'false' }}",
    );
    // #3994: the Desktop test build's WebDriver plugin compiles against
    // Tauri's Windows crates only on Windows; check it after the staging step.
    const webdriverCheck = floorJob.steps.find(
      (step) => step.name === 'Check the Desktop webdriver build',
    );
    expect(webdriverCheck?.run).toBe(
      'cargo check --manifest-path src-desktop/Cargo.toml --features webdriver',
    );
    expect(webdriverCheck?.if).toBe(compile?.if);
    expect(floorJob.steps.indexOf(webdriverCheck!)).toBeGreaterThan(
      floorJob.steps.indexOf(compile!),
    );
    const relevanceIndex = floorJob.steps.findIndex(
      (step) => step.id === 'rust_relevance',
    );
    // Before ANY candidate code: an earlier `npm run` can rewrite
    // $GITHUB_PATH/$GITHUB_ENV and hand this "base-controlled" classifier a
    // fake node or git that prints whatever the candidate wants.
    const firstCandidateRun = floorJob.steps.findIndex((step) =>
      /\bnpm run\b|\bcargo\b/.test(String(step.run ?? '')),
    );
    expect(relevanceIndex).toBeGreaterThan(-1);
    expect(firstCandidateRun).toBeGreaterThan(-1);
    expect(relevanceIndex).toBeLessThan(firstCandidateRun);
    expect(relevanceIndex).toBeLessThan(
      floorJob.steps.findIndex(
        (step) => step.name === 'Compile desktop Rust tests',
      ),
    );
    const upload = document.jobs['windows-pr-portable'].steps.find(
      (step) => step.name === 'Upload Windows portable verification evidence',
    );
    expect(upload).toMatchObject({
      if: 'always()',
      with: {
        'include-hidden-files': true,
        'if-no-files-found': 'warn',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        name: expect.stringContaining('${{ github.run_attempt }}'),
      },
    });
    expect(upload?.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/);
    expect(String(upload?.with?.path)).toContain(
      '.kontourai/verification-receipts/',
    );
    expect(String(upload?.with?.path)).toContain(
      '.kontourai/verification-output/',
    );
  });

  it('keeps full Windows Vitest diagnostics complete, manual, and honestly red', () => {
    const diagnostic = workflow('windows-vitest-diagnostic.yml');

    expect(diagnostic).toMatch(
      /^name: "Tool: Windows full vitest diagnostic"$/m,
    );
    expect(diagnostic).toContain('workflow_dispatch:');
    expect(diagnostic).not.toContain('push:');
    expect(diagnostic).not.toContain('continue-on-error');
    expect(diagnostic).toContain(
      'runs-on: [self-hosted, Windows, X64, kontour-windows, native]',
    );
    expect(diagnostic).toContain('run: npm run test:windows:diagnostic');
    expect(diagnostic).toContain('if: always()');
    expect(diagnostic).toContain('.kontourai/windows-vitest/');
    expect(diagnostic).toContain('if-no-files-found: error');
  });

  it('keeps terminal capacity recovery manual, owner-scoped, and exact', () => {
    const recovery = workflow('recover-terminal-capacity-owner.yml');

    expect(recovery).toMatch(
      /^name: "Tool: Recover terminal capacity owner"$/m,
    );
    expect(recovery).toContain('workflow_dispatch:');
    expect(recovery).not.toContain('push:');
    expect(recovery).not.toContain('pull_request:');
    expect(recovery).toContain('actions: read');
    expect(recovery).toContain('contents: read');
    expect(recovery).toContain(
      'recover-terminal-capacity-owner@563effe7ec559c6f4fcc6c80b3532acb71d86373',
    );
    expect(recovery).toContain(
      'owner-repository: $' + '{{ github.repository }}',
    );
    expect(recovery).toContain('github-token: $' + '{{ github.token }}');
    expect(recovery).not.toContain('physical-host-capacity@');
    expect(recovery).toContain('cancel-in-progress: false');
  });
});

/**
 * #5802 moved `@playwright/test` to 1.65.1 while both Gallery workflows still
 * ran the v1.65.0 container, so every PR Gallery died before capturing with
 * `Executable doesn't exist at /ms-playwright/chromium_headless_shell-1255`
 * (#3508). The nightly pin was already compared with the lockfile above, but
 * the PR workflow was not, and a new workflow could pin an image nobody
 * compared. This reads every workflow instead of naming the two files.
 */
describe('every pinned Playwright image matches the lockfile', () => {
  const imagePattern =
    /mcr\.microsoft\.com\/playwright:v(\d+\.\d+\.\d+)-[a-z]+@sha256:[0-9a-f]{64}/g;
  const pinsByFile = () =>
    readdirSync(resolve(root, '.github/workflows'))
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => ({
        name,
        versions: [...workflow(name).matchAll(imagePattern)].map(
          (match) => match[1],
        ),
      }))
      .filter(({ versions }) => versions.length > 0);

  it('runs and retains both weekly browser jobs independently', () => {
    const { jobs } = load(workflow('daily-driver.yml')) as {
      jobs: Record<
        string,
        {
          strategy: unknown;
          steps: Array<{
            run?: string;
            uses?: string;
            with?: Record<string, unknown>;
          }>;
        }
      >;
    };
    const job = jobs['ui-journeys'];
    // The Playwright container needs Python for node-gyp before node-pty builds.
    const install = job.steps.findIndex(
      (step) => step.run === 'npm run dependencies:ci',
    );
    expect(install).toBeGreaterThan(0);
    expect(job.steps.slice(0, install)).toContainEqual({
      run: 'bash scripts/install-ci-ubuntu-packages.sh build-essential python3',
    });
    expect(job.strategy).toMatchObject({
      'fail-fast': false,
      matrix: { browser: ['chromium', 'webkit'] },
    });
    expect(job.steps).toContainEqual({
      run: `node scripts/e2e-public-log.mjs npm run test:ui:journeys -- --browser=\${{ matrix.browser }}`,
    });
    expect(
      job.steps.find((step) =>
        step.uses?.startsWith('actions/upload-artifact@'),
      ),
    ).toMatchObject({
      if: 'always()',
      with: {
        path: '.kontourai/browser-evidence/ui-journeys/*/*.json',
        'if-no-files-found': 'error',
      },
    });
  });

  it('runs every daily-driver check after a red one, stays red, and keeps what failed', () => {
    type Step = {
      id?: string;
      name?: string;
      run?: string;
      if?: string;
      'continue-on-error'?: boolean;
      with?: Record<string, unknown>;
    };
    const { jobs } = load(workflow('daily-driver.yml')) as {
      jobs: Record<string, { steps: Step[] }>;
    };
    const { steps } = jobs.baseline;
    const ready = steps.findIndex((step) => step.id === 'ready');
    const checks = steps
      .slice(ready + 1)
      .filter(
        (step) => step.run && !/^(Require|Collect) /.test(step.name ?? ''),
      );
    expect(checks.length).toBeGreaterThanOrEqual(6);
    for (const step of checks)
      expect(step.if, step.name).toBe(
        "${{ !cancelled() && steps.ready.outcome == 'success' }}",
      );
    // Only uploads may fail without turning the job red.
    for (const step of steps.filter((candidate) => candidate.run))
      expect(step['continue-on-error'], step.name).toBeUndefined();
    for (const job of ['baseline', 'ui-journeys']) {
      const names = jobs[job].steps.map((step) => step.name);
      const collect = names.indexOf(
        'Collect what may be shown of failed specs',
      );
      expect(jobs[job].steps[collect]).toMatchObject({
        if: '${{ failure() }}',
        run: 'node scripts/e2e-public-failures.mjs test-results "$RUNNER_TEMP/failed-specs"',
      });
      expect(jobs[job].steps[collect + 1]).toMatchObject({
        name: 'Keep screenshots and traces of what failed',
        if: '${{ failure() }}',
        with: { path: '${{ runner.temp }}/failed-specs/' },
      });
      // The job log is public as well.
      for (const step of jobs[job].steps)
        if (
          /test:(e2e:(product|smoke-live|extended)|ui:journeys)/.test(
            step.run ?? '',
          )
        )
          expect(step.run, step.name).toMatch(
            /^node scripts\/e2e-public-log\.mjs npm run /,
          );
      // The raw results hold every area's pictures and the Station log.
      for (const step of jobs[job].steps)
        expect(String(step.with?.path ?? ''), step.name).not.toContain(
          'test-results',
        );
    }
  });

  it('checks macOS speech and Keychain weekly and limits paid voice to manual runs on main', () => {
    const { jobs } = load(workflow('daily-driver.yml')) as {
      jobs: {
        macos: {
          strategy: unknown;
          steps: Array<{
            run?: string;
            if?: string;
            env?: Record<string, string>;
          }>;
        };
      };
    };
    expect(jobs.macos.strategy).toMatchObject({
      'fail-fast': false,
      matrix: { check: ['speech', 'keychain'] },
    });
    const { steps } = jobs.macos;
    const speech = steps.find((step) =>
      step.run?.includes('sherpa-transcriber.real.test.ts'),
    );
    expect(speech?.if).toBe("matrix.check == 'speech'");
    expect(speech?.env?.STATION_REAL_SPEECH).toBe('1');
    expect(speech?.run).toContain(
      'map(.kind) == ["download", "short", "long"]',
    );
    expect(
      steps.some(
        (step) =>
          step.if === "matrix.check == 'keychain'" &&
          step.run ===
            'node scripts/e2e-public-log.mjs npm run test:tauri-shell -- --build --lane=native-relay-key-prepare',
      ),
    ).toBe(true);
    const live = steps.filter((step) => step.env?.OPENAI_API_KEY);
    expect(live).toHaveLength(1);
    expect(live[0].if).toBe(
      "matrix.check == 'speech' && github.event_name == 'workflow_dispatch' && inputs.live_voice && github.ref == 'refs/heads/main' && github.repository == 'kontourai/station'",
    );
    expect(live[0].run).toContain(
      'voice-realtime-live-smoke.mjs --provider openai-realtime-compatible',
    );
  });

  it('opens the packaged macOS app only by hand, with read rights, no secret and a time limit', () => {
    const { on, jobs } = load(workflow('daily-driver.yml')) as {
      on: { schedule: Array<{ cron: string }> };
      jobs: Record<
        string,
        {
          if?: string;
          permissions?: Record<string, string>;
          'timeout-minutes'?: number;
          steps: Array<{
            run?: string;
            uses?: string;
            if?: string;
            env?: Record<string, string>;
            with?: Record<string, unknown>;
          }>;
        }
      >;
    };
    // Every scheduled run starts all the weekly jobs.
    expect(on.schedule).toEqual([{ cron: '17 5 * * 2' }]);
    const { 'packaged-start': start, ...weekly } = jobs;
    expect(start.if).toBe(
      "${{ github.event_name == 'workflow_dispatch' && inputs.only_packaged_start }}",
    );
    expect(start.permissions).toEqual({ contents: 'read' });
    expect(start['timeout-minutes']).toBeLessThanOrEqual(45);
    expect(Object.keys(weekly)).toEqual(['baseline', 'ui-journeys', 'macos']);
    for (const [name, job] of Object.entries(weekly))
      expect(job.if, name).toBe('${{ !inputs.only_packaged_start }}');
    expect(JSON.stringify(start)).not.toContain('secrets.');
    expect(start.steps.map(({ run }) => run)).toContain(
      'npm run test:tauri-shell -- --build --lane=packaged-start',
    );
    // A ref reaches the shell only as a variable, and only as a full commit.
    const older = start.steps.find((step) => step.env?.OLDER_REF);
    expect(older?.if).toBe('inputs.older_ref');
    expect(older?.run).toContain('^[0-9a-f]{40}$');
    expect(older?.run).not.toContain('inputs.');
    // The app's own log stays on the runner: artifacts here are public.
    expect(
      start.steps.find((step) =>
        step.uses?.startsWith('actions/upload-artifact@'),
      )?.with?.path,
    ).toBe('.kontourai/tauri-shell-e2e/packaged-start/');
  });

  it('pins each browser workflow to the resolved playwright-core version', () => {
    const lockfile = readPnpmLockfile(root) as {
      importers: Record<
        string,
        { devDependencies?: Record<string, { version?: unknown }> }
      >;
      packages: Record<string, unknown>;
    };
    const resolvedTest = String(
      lockfile.importers['.']?.devDependencies?.['@playwright/test']?.version,
    ).replace(/\(.*$/, '');
    // The browser revision the image ships is the one `playwright-core`
    // expects, so that is the version the image tag must equal.
    const coreVersions = Object.keys(lockfile.packages)
      .filter((key) => key.startsWith('playwright-core@'))
      .map((key) => key.slice('playwright-core@'.length));
    expect(coreVersions).toEqual([resolvedTest]);

    const pins = pinsByFile();
    // A workflow that drops its pin must fail here, not silently narrow the
    // set this loop checks.
    expect(pins.map(({ name }) => name).sort()).toEqual([
      'browser-journeys.yml',
      'browser-specs.yml',
      'daily-driver.yml',
      'gallery-pr-check.yml',
      'nightly-gallery.yml',
    ]);
    for (const { name, versions } of pins) {
      expect({ name, versions }).toEqual({
        name,
        versions: [resolvedTest],
      });
    }
  });
});

/**
 * The org's artifact retention default is 90 days. A ~169 MB debug APK per
 * push at that retention held 3.8 GB across 23 runs and filled the org's
 * storage quota, after which every upload step failed. Two properties keep
 * that from recurring, and neither is visible in a passing CI run — so pin
 * them here rather than rediscover them the next time uploads start failing
 * (station#2218).
 */
describe('artifact storage does not accumulate or gate verdicts', () => {
  it('bounds both selected debug APK identities at their shared upload owner', () => {
    const document = load(workflow('build-android.yml')) as {
      jobs: Record<
        string,
        {
          steps: Array<{
            id?: string;
            uses?: string;
            run?: string;
            with?: Record<string, unknown>;
          }>;
        }
      >;
    };
    const steps = document.jobs['build-android-verification'].steps;
    const selector = steps.find((step) => step.id === 'identity');
    expect(selector?.run).toBeDefined();
    const selectedArtifacts = [
      ...(selector?.run ?? '').matchAll(/artifact_name=([a-z0-9-]+)/g),
    ].map((match) => match[1]);
    expect(selectedArtifacts.sort()).toEqual([
      'station-android-debug',
      'station-android-onboarding-debug',
    ]);
    const uploads = steps.filter(
      (step) =>
        step.uses?.startsWith('actions/upload-artifact@') &&
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        step.with?.name === '${{ steps.identity.outputs.artifact_name }}',
    );
    expect(
      uploads,
      'both selected identities must reach the same bounded upload',
    ).toHaveLength(1);
    const retention = uploads[0].with?.['retention-days'];
    expect(typeof retention).toBe('number');
    expect(Number(retention)).toBeGreaterThan(0);
    expect(Number(retention)).toBeLessThanOrEqual(14);
  });

  it.each([
    ['ci.yml', 'ci-fast-verification'],
    ['ci-extended.yml', 'coverage-verification'],
    ['nightly-gallery.yml', 'nightly-gallery'],
    ['gallery-pr-check.yml', 'gallery-pr-'],
  ])('%s: the %s diagnostic upload cannot fail its job', (file, artifact) => {
    // A diagnostic that cannot be stored is an infrastructure condition, not
    // a verdict on the code. Read backwards from the artifact name to the
    // step that uploads it, since `continue-on-error` sits above `with:`.
    const source = workflow(file);
    const at = source.indexOf(`name: ${artifact}`);
    expect(at, `${artifact} not found in ${file}`).toBeGreaterThan(-1);
    const stepStart = source.lastIndexOf('- name:', at);
    expect(source.slice(stepStart, at)).toContain('continue-on-error: true');
  });
});

/**
 * The Tauri CLI DISCOVERS a config when none is given, by walking the tree.
 * A since-removed spike's `experiments/browser-host/*\/tauri.conf.json`
 * sorted before `src-desktop/` and declared `"version": "0.0.0"`, which the
 * Android packager rejects outright, so build-android produced no APK for four
 * days after the spike landed (station#2306). Nothing in the repo's own config
 * changed; any `tauri.conf.json` added elsewhere silently captures every
 * unpinned invocation.
 */
describe('every Tauri invocation is rooted at the app directory', () => {
  const DISCOVERY_EXPOSED = [
    'build-android.yml',
    'build-ios.yml',
    'ios-rust-cache-warm.yml',
    'nightly-native-stage.yml',
    'release.yml',
  ];

  function tauriInvocationErrors(step: string) {
    const hasWorkingDirectory = step.includes('working-directory: src-desktop');
    return step
      .split('\n')
      .filter((line) => line.includes('npx tauri'))
      .flatMap((line) => {
        const errors: string[] = [];
        if (!hasWorkingDirectory && !line.includes('(cd src-desktop &&'))
          errors.push('unrooted Tauri invocation');
        if (!line.includes('--config'))
          errors.push('Tauri invocation without explicit config');
        return errors;
      });
  }

  it.each(DISCOVERY_EXPOSED)(
    '%s runs tauri from src-desktop, not the repo root',
    (file) => {
      // --config supplies the config VALUES; the discovered directory still
      // supplies the app ROOT. Pinning only --config left `frontendDist:
      // ../dist-ui` resolving against experiments/browser-host/ (station#2306).
      const source = workflow(file);
      const steps = source
        .split(/\n {6}- /)
        .filter((step) => step.includes('npx tauri'));
      expect(steps.length).toBeGreaterThan(0);
      for (const step of steps) {
        expect(tauriInvocationErrors(step), file).toEqual([]);
      }
    },
  );

  it('rejects an unrooted Tauri invocation even when another invariant is present', () => {
    expect(
      tauriInvocationErrors(
        'run: npx tauri build --config "$RUNNER_TEMP/tauri.json"',
      ),
    ).toContain('unrooted Tauri invocation');
  });
});

describe('iOS verification proves packaged runtime readiness', () => {
  const ios = workflow('build-ios.yml');

  it('emits a stable check while reserving macOS for affected pull requests', () => {
    expect(ios).toContain('pull_request_target:');
    expect(ios).toContain('merge_group:');
    // The queue fast-forwards main to the candidate it built (merge_group run
    // 35778933116 and push run 35781390232 built the same SHA), so the push
    // trigger is back only for what the merge group deliberately skipped:
    // its classifier scope is `ios-post-merge`, never the native `ios` one.
    const triggers = Object.keys(
      (load(ios) as { on: Record<string, unknown> }).on,
    ).sort();
    expect(triggers).toEqual([
      'merge_group',
      'pull_request_target',
      'push',
      'workflow_dispatch',
    ]);
    // Which paths are iOS-relevant (and the push paths filter) is owned by
    // classify-ci-change.test.ts.
    expect(ios).toContain(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      "BASE_SHA: ${{ github.event_name == 'pull_request_target' && github.event.pull_request.base.sha || github.event_name == 'merge_group' && github.event.merge_group.base_sha || github.event_name == 'push' && github.event.before || '' }}",
    );
    expect(ios).toContain(
      'git show "$BASE_SHA:scripts/classify-ci-change.mjs"',
    );
    expect(ios).toContain(
      '            pull_request_target|merge_group)\n              scopes=ios\n              mode=candidate\n',
    );
    expect(ios).toContain(
      '            push)\n              scopes=ios-post-merge\n              [[ "$QUEUE_VERIFIED" == true ]] || scopes=\'ios-post-merge ios\'\n              mode=direct\n',
    );
    expect(ios).toContain('--scope "$scope" --mode "$mode"');
    expect(ios).toContain('relevant=true) answer=relevant=true ;;\n');
    expect(ios).toContain('relevant=false) ;;\n');
    expect(ios).toContain('fail_closed "classifier execution failed"');
    expect(ios).toContain('fail_closed "classifier returned malformed output"');
    expect(ios).toContain('needs: classify');
    expect(
      (load(ios) as { jobs: Record<string, { if?: string }> }).jobs[
        'build-ios-verification'
      ].if,
    ).toBe(
      `!cancelled() && (needs.classify.result != 'success' || needs.classify.outputs.relevant == 'true') && (${HEAVY_PR_LANE_GUARD})`,
    );
    expect(ios).toContain('runs-on: macos-26');
    expect(ios).toContain('/Applications/Xcode_26.6.app/Contents/Developer');
    expect(ios).not.toContain('self-hosted');
    expect(ios).toContain('persist-credentials: false');
    expect(ios).toContain("github.event_name == 'pull_request_target'");
    expect(ios).toContain(
      `--source-sha "\${{ github.event_name == 'pull_request_target' && github.event.pull_request.head.sha || github.event_name == 'merge_group' && github.event.merge_group.head_sha || github.sha }}"`,
    );
  });

  const document = load(ios) as {
    jobs: Record<
      string,
      {
        steps: Array<{
          name?: string;
          env?: Record<string, string>;
          run?: string;
          'continue-on-error'?: boolean;
          'working-directory'?: string;
        }>;
      }
    >;
  };
  const steps = document.jobs['build-ios-verification'].steps;

  it('preboots after dependency verification and keeps runtime smoke authoritative', () => {
    const preboot = steps.findIndex((step) =>
      String(step.run ?? '').includes('--preboot'),
    );
    const xcode = steps.findIndex((step) =>
      String(step.run ?? '').includes('xcode-select -s'),
    );
    const dependencies = steps.findIndex((step) =>
      String(step.run ?? '').includes('npm run dependencies:ci'),
    );
    const build = steps.findIndex((step) =>
      String(step.run ?? '').includes('npx tauri ios build'),
    );
    const smoke = steps.findIndex((step) =>
      String(step.run ?? '').includes('npm run test:ios-runtime-smoke --'),
    );
    // After the Xcode selection (simctl must be the reviewed Xcode's), before
    // the build it overlaps, and before the smoke that waits on it.
    expect(xcode).toBeGreaterThan(-1);
    expect(preboot).toBeGreaterThan(xcode);
    expect(dependencies).toBeGreaterThan(-1);
    expect(preboot).toBeGreaterThan(dependencies);
    expect(preboot).toBeLessThan(build);
    expect(build).toBeLessThan(smoke);
    // A failed pre-boot must not fail the job on its own: the smoke's own
    // boot path is the fallback, and it fails the run if it cannot boot.
    expect(steps[preboot]['continue-on-error']).toBe(true);
    // Same exact device: neither invocation overrides the smoke's defaults.
    for (const index of [preboot, smoke]) {
      expect(steps[index].run).not.toContain('--device');
      expect(steps[index].run).not.toContain('--runtime');
    }
  });

  it('stages only provenance and verifies the built client before smoke', () => {
    expect(ios).not.toContain('npm run build:native-client');
    const builds = steps.filter((step) =>
      step.run?.includes('npx tauri ios build'),
    );
    expect(builds).toHaveLength(2);
    for (const build of builds) {
      expect(build.env?.STATION_IOS_VERIFY_CLIENT).toBe('1');
      expect(build.run).toContain(
        'STATION_CLIENT_BUILD_REUSE=1 npx tauri ios build',
      );
    }
    const verify = ios.indexOf(
      'node scripts/ios-client-assets.mjs --verify "$simulator_app/$app_executable"',
    );
    expect(verify).toBeGreaterThan(ios.lastIndexOf('npx tauri ios build'));
    expect(verify).toBeLessThan(
      ios.indexOf('npm run test:ios-runtime-smoke --'),
    );
    const root = resolve(import.meta.dirname, '../..');
    const config = JSON.parse(
      readFileSync(resolve(root, 'src-desktop/tauri.conf.json'), 'utf8'),
    );
    const { scripts } = JSON.parse(
      readFileSync(resolve(root, 'package.json'), 'utf8'),
    );
    expect(config.build.beforeBuildCommand).toBe('npm run build:native-client');
    expect(scripts['build:native-client']).toBe(
      'node scripts/write-native-client-build-manifest.mjs && npm run build:connect && npm run build:sdk && npm run build:ui:native && node scripts/ios-client-assets.mjs',
    );
    expect(scripts['build:ui:native']).toContain(
      'build --mode native && node scripts/ui-bundle-budget.mjs',
    );
  });

  it('runs the native accessibility smoke and always retains its evidence', () => {
    expect(ios).toContain('npm run test:ios-runtime-smoke --');
    expect(ios).toContain('station-ios-simulator-runtime');
    const evidence = ios.indexOf('name: Upload iOS runtime evidence');
    expect(evidence).toBeGreaterThan(-1);
    expect(ios.slice(evidence - 120, evidence + 500)).toContain('if: always()');
  });
});

describe('the iOS Rust cache is written by main and only restored by PRs', () => {
  type Step = {
    name?: string;
    id?: string;
    if?: string;
    uses?: string;
    run?: string;
    with?: Record<string, unknown>;
    'working-directory'?: string;
  };
  type Doc = {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    jobs: Record<string, { 'runs-on': string; steps: Step[] }>;
  };
  const ios = load(workflow('build-ios.yml')) as Doc;
  const warmer = load(workflow('ios-rust-cache-warm.yml')) as Doc;
  const iosSteps = ios.jobs['build-ios-verification'].steps;
  const warmSteps = warmer.jobs.warm.steps;
  const CACHE_PREFIX = 'actions/cache';
  const byUses = (steps: Step[], prefix: string) =>
    steps.filter((step) => String(step.uses ?? '').startsWith(prefix));
  const runOf = (steps: Step[], needle: string) =>
    steps.filter((step) => String(step.run ?? '').includes(needle));

  it('never saves from the pull-request / merge-queue workflow', () => {
    const cacheSteps = byUses(iosSteps, CACHE_PREFIX);
    expect(cacheSteps.map((step) => step.uses)).toEqual([
      'actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9',
    ]);
    // Parsed, not grepped: the workflow's own comments name what it refuses.
    for (const [jobId, job] of Object.entries(ios.jobs)) {
      expect(Object.hasOwn(job, 'cache-mode'), jobId).toBe(false);
      const writers = job.steps.filter((step) => {
        const uses = String(step.uses ?? '');
        return (
          (uses.startsWith(CACHE_PREFIX) &&
            !uses.startsWith('actions/cache/restore@')) ||
          (uses.startsWith('actions/setup-node@') &&
            step.with?.cache !== undefined)
        );
      });
      expect(writers, jobId).toEqual([]);
    }
    expect(Object.hasOwn(ios, 'cache-mode')).toBe(false);
  });

  it('saves only from trusted main events, after a lookup that skips warm keys', () => {
    expect(Object.keys(warmer.on).sort()).toEqual([
      'push',
      'schedule',
      'workflow_dispatch',
    ]);
    expect((warmer.on.push as { branches: string[] }).branches).toEqual([
      'main',
    ]);
    expect(warmer.permissions).toEqual({ contents: 'read' });
    expect(warmer.jobs.warm['runs-on']).toBe(
      ios.jobs['build-ios-verification']['runs-on'],
    );
    const saves = byUses(warmSteps, 'actions/cache/save@');
    expect(saves).toHaveLength(1);
    expect(saves[0].if).toBe(
      "github.ref == 'refs/heads/main' && steps.lookup.outputs.cache-hit != 'true'",
    );
    const lookup = warmSteps.find((step) => step.id === 'lookup');
    expect(lookup?.with?.['lookup-only']).toBe(true);
  });

  it('keys and paths the restore exactly as the warmer saves them', () => {
    const [restore] = byUses(iosSteps, 'actions/cache/restore@');
    const lookup = warmSteps.find((step) => step.id === 'lookup');
    const [save] = byUses(warmSteps, 'actions/cache/save@');
    expect(restore.with?.key).toBe(lookup?.with?.key);
    expect(save.with?.key).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      '${{ steps.lookup.outputs.cache-primary-key }}',
    );
    expect(restore.with?.path).toBe(lookup?.with?.path);
    expect(save.with?.path).toBe(restore.with?.path);
    const key = String(restore.with?.key);
    for (const part of [
      'runner.os',
      'runner.arch',
      'steps.rust.outputs.cachekey',
      'aarch64-apple-ios-sim',
      "hashFiles('src-desktop/Cargo.lock')",
    ])
      expect(key).toContain(part);
    expect(String(restore.with?.['restore-keys']).trim()).toBe(
      key.slice(0, key.indexOf('${{ hashFiles')),
    );
  });

  it('builds with the same toolchain, Xcode and commands the restore serves', () => {
    // Cargo fingerprints include target, profile, env and paths: an entry
    // from a different invocation restores but rebuilds everything.
    const toolchain = (steps: Step[]) =>
      byUses(steps, 'dtolnay/rust-toolchain@').map((step) => [
        step.id,
        step.uses,
        step.with,
      ]);
    expect(toolchain(warmSteps)).toEqual(toolchain(iosSteps));
    expect(toolchain(iosSteps)).toHaveLength(1);
    expect(runOf(warmSteps, 'npm run build:native-client')).toHaveLength(0);
    for (const needle of [
      'sudo xcode-select -s /Applications/Xcode_26.6.app/Contents/Developer',
      'brew install xcodegen',
      'npm run dependencies:ci && test ! -e dist-ui && node scripts/write-native-client-build-manifest.mjs',
      'npx tauri ios init',
      'node scripts/write-ios-build-manifest.mjs',
      'npx tauri ios build',
    ]) {
      // The opt-in push build uses a different Cargo configuration; the
      // default restore path must still match the trusted cache warmer.
      const iosRuns = runOf(iosSteps, needle).filter(
        (step) => step.name !== 'Compile unsigned Stable push package',
      );
      const warmRuns = runOf(warmSteps, needle);
      expect(iosRuns, needle).toHaveLength(1);
      expect(warmRuns, needle).toHaveLength(1);
      const line = (step: Step) =>
        String(step.run)
          .split('\n')
          .find((candidate) => candidate.includes(needle));
      expect(line(warmRuns[0]), needle).toBe(line(iosRuns[0]));
      expect(warmRuns[0]['working-directory'], needle).toBe(
        iosRuns[0]['working-directory'],
      );
    }
  });
});

/**
 * Gradle's generated BuildTask.kt re-invokes the CLI as
 * `npm run -- tauri android android-studio-script`, and npm runs a script from
 * the package.json directory — the repo ROOT. From there the CLI discovers
 * `experiments/browser-host/*\/tauri.conf.json` and derived the experiment's
 * identifier, so it looked for a socket-address file named after the SPIKE and
 * aborted (station#2306):
 *
 *   failed to read missing addr file
 *   /tmp/io.kontour.station.browser-host-child-experiment-server-addr
 *
 * That file is generated into `src-desktop/gen/android` by `tauri android
 * init`, so the fix cannot live there — it would be overwritten. It lives in
 * the script npm actually runs.
 */
describe('the root tauri script roots itself at the app directory', () => {
  it('changes into src-desktop before invoking the CLI', () => {
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
    const script: string = pkg.scripts.tauri;
    expect(script).toMatch(/(^|\s|&&)cd\s+src-desktop(\s|$|&)/);
    expect(script).toContain('tauri');
  });

  it('is the invocation gradle actually uses', () => {
    // If the generated task stops calling `npm run`, this guard is protecting
    // a path nothing takes and should be revisited rather than trusted.
    const buildTask = readFileSync(
      resolve(
        root,
        'src-desktop/gen/android/buildSrc/src/main/java/io/kontourai/station/kotlin/BuildTask.kt',
      ),
      'utf8',
    );
    expect(buildTask).toContain('"run"');
    expect(buildTask).toContain('"tauri"');
  });
});

describe('hosted qualification workflow covers the full regression', () => {
  type Step = {
    name?: string;
    run?: string;
    env?: Record<string, string>;
    uses?: string;
    if?: string;
    shell?: string;
    'continue-on-error'?: unknown;
  };
  type Defaults = { run?: { shell?: string } };
  type Job = {
    'runs-on'?: string;
    name?: string;
    if?: string;
    needs?: string[];
    defaults?: Defaults;
    strategy?: {
      'fail-fast'?: boolean;
      'max-parallel'?: string;
      matrix?: { include?: Array<Record<string, string>> };
    };
    'timeout-minutes'?: number;
    steps?: Step[];
    'continue-on-error'?: unknown;
  };
  type Workflow = { defaults?: Defaults; jobs: Record<string, Job> };
  function document() {
    const entry = readWorkflowDocuments().find(
      (candidate) => candidate.file === '.github/workflows/full-regression.yml',
    );
    expect(entry, 'full-regression.yml must exist').toBeDefined();
    return entry?.document as Workflow;
  }

  const DRIVER = 'node scripts/run-full-regression-phases.mjs';
  const MATRIX_PHASES = `\${{ matrix.phases }}`;

  // Executed shell lines only: comment lines are dropped, and a line counts
  // as a driver call only when it STARTS with the driver command, so an
  // `echo` or a commented-out invocation selects nothing.
  function executedLines(run: string | undefined) {
    return (run ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
  }

  // The phase selections the workflow actually executes. A `PHASES` env or a
  // matrix entry counts only when its step reads it into the driver's argv;
  // a literal driver line counts as written.
  function driverSteps(jobs: Record<string, Job>) {
    const found: Array<{
      job: string;
      step: Step;
      texts: string[];
      consumesPhases: boolean;
    }> = [];
    for (const [job, definition] of Object.entries(jobs)) {
      for (const step of definition.steps ?? []) {
        const lines = executedLines(step.run);
        const calls = lines.filter((line) => line.startsWith(DRIVER));
        if (calls.length === 0) continue;
        const texts: string[] = [];
        let consumesPhases = false;
        for (const call of calls) {
          if (call.startsWith(`${DRIVER} "\${phases[@]}"`)) {
            consumesPhases = lines.includes('read -r -a phases <<< "$PHASES"');
            if (!consumesPhases) continue;
            const phases = step.env?.PHASES;
            if (phases === MATRIX_PHASES)
              for (const entry of definition.strategy?.matrix?.include ?? [])
                texts.push(entry.phases ?? '');
            else if (phases) texts.push(phases);
          } else texts.push(call);
        }
        found.push({ job, step, texts, consumesPhases });
      }
    }
    return found;
  }

  function selections(jobs: Record<string, Job>) {
    return driverSteps(jobs).flatMap(({ job, texts }) =>
      texts.map((text) => ({ job, text })),
    );
  }

  function phaseIds(text: string) {
    return [...text.matchAll(/--phase=([A-Za-z0-9-]+)/g)].map(
      (match) => match[1],
    );
  }

  it('selects exactly the FULL_REGRESSION_PHASES ids, so a new phase fails until the queue runs it', () => {
    const covered = new Set(
      selections(document().jobs).flatMap(({ text }) => phaseIds(text)),
    );
    expect([...covered].sort()).toEqual(
      FULL_REGRESSION_PHASES.map(({ id }) => id).sort(),
    );
    // Every resource class in the corpus runner reaches the queue through a
    // phase: the ordinary shards and each serialized group.
    for (const group of VITEST_CORPUS_GROUP_NAMES)
      expect(
        [...covered].some(
          (id) =>
            id === `test-full-${group}` || id.startsWith(`test-full-${group}-`),
        ),
        `corpus group ${group}`,
      ).toBe(true);
  });

  it('runs every ordinary shard exactly once', () => {
    const ordinary = selections(document().jobs)
      .flatMap(({ text }) => phaseIds(text))
      .filter((id) => id.startsWith('test-full-ordinary-'));
    const expected = FULL_REGRESSION_PHASES.map(({ id }) => id).filter((id) =>
      id.startsWith('test-full-ordinary-'),
    );
    expect(expected).toHaveLength(8);
    expect([...ordinary].sort()).toEqual([...expected].sort());
  });

  it('splits process-heavy into slices that cover the group exactly once', () => {
    expect(document().jobs['process-heavy']['runs-on']).toBe('ubuntu-24.04');
    const heavy = selections(document().jobs).filter(({ text }) =>
      phaseIds(text).includes('test-full-process-heavy'),
    );
    const shards = heavy.map(({ text }) => {
      const match = /--process-heavy-shard=(\d+)\/(\d+)/.exec(text);
      expect(match, `process-heavy without a slice: ${text}`).not.toBeNull();
      return { index: Number(match?.[1]), count: Number(match?.[2]) };
    });
    expect(shards.length).toBeGreaterThanOrEqual(2);
    const counts = new Set(shards.map(({ count }) => count));
    expect(counts.size).toBe(1);
    expect(shards.map(({ index }) => index).sort((a, b) => a - b)).toEqual(
      Array.from({ length: shards[0].count }, (_, index) => index + 1),
    );
  });

  it('declares bounded Free and explicit Expanded matrix fanout while retaining every leg', () => {
    const { jobs } = document();
    const profiles = [
      ['ordinary', 4, 'ordinary'],
      ['process-heavy', 5, 'heavy'],
    ] as const;
    for (const [name, legs, output] of profiles) {
      const job = jobs[name];
      expect(job.strategy?.['max-parallel'], name).toBe(
        `\${{ fromJSON(needs.resolve.outputs.${output}) }}`,
      );
      expect(job.strategy?.['fail-fast'], name).toBe(false);
      expect(job.strategy?.matrix?.include, name).toHaveLength(legs);
      expect(job['timeout-minutes'], name).toBe(120);
    }
  });

  it('runs phases only through the driver and gates on one aggregate check', () => {
    const { jobs } = document();
    const text = workflow('full-regression.yml');
    expect(text).not.toMatch(/:raw\b/);
    expect(jobs['android-viewport'].steps?.[0]).toMatchObject({
      uses: CHECKOUT_ACTION,
      with: { ref: `\${{ inputs.source_sha }}` },
    });
    const aggregate = jobs.qualification;
    expect(aggregate.name).toBe('Full source qualification');
    expect(aggregate.if).toBe('always() && !cancelled()');
    const testJobs = Object.keys(jobs).filter(
      (job) => job !== 'qualification' && job !== 'resolve',
    );
    expect([...(aggregate.needs ?? [])].sort()).toEqual(
      ['resolve', ...testJobs].sort(),
    );
    for (const job of testJobs)
      expect(jobs[job].if, job).toBe(
        ['exclusive', 'android-viewport'].includes(job)
          ? "always() && !cancelled() && needs.resolve.result == 'success' && needs.resolve.outputs.reuse_run == '' && needs.resolve.outputs.failed_run == ''"
          : "needs.resolve.outputs.reuse_run == '' && needs.resolve.outputs.failed_run == ''",
      );
    expect(jobs['android-viewport'].steps?.map(({ run }) => run)).toContain(
      'npm run test:android',
    );
  });

  it('keeps every driver step on the failure path: pipefail before tee, no if, no continue-on-error', () => {
    const steps = driverSteps(document().jobs);
    // static, 4 ordinary, 2 process-heavy, exclusive each have a Run step;
    // the three corpus job kinds also have a prerequisite step.
    expect(steps.filter(({ texts }) => texts.length > 0).length).toBe(
      steps.length,
    );
    const runSteps = steps.filter(({ step }) =>
      executedLines(step.run).some((line) => line.includes('| tee')),
    );
    expect(runSteps.map(({ job }) => job).sort()).toEqual([
      'exclusive',
      'ordinary',
      'process-heavy',
      'static',
    ]);
    for (const { job, step, consumesPhases } of steps) {
      expect(step.if, `${job}: ${step.name}`).toBeUndefined();
      expect(step['continue-on-error'], `${job}: ${step.name}`).toBeUndefined();
      const lines = executedLines(step.run);
      const tee = lines.findIndex((line) => line.includes('| tee'));
      if (tee >= 0) {
        const pipefail = lines.indexOf('set -o pipefail');
        expect(pipefail, `${job}: pipefail`).toBeGreaterThanOrEqual(0);
        expect(pipefail, `${job}: pipefail precedes tee`).toBeLessThan(tee);
        expect(consumesPhases, `${job}: Run step reads PHASES`).toBe(true);
      }
    }
    // The matrix jobs feed their Run step from the matrix itself.
    for (const job of ['ordinary', 'process-heavy'])
      expect(
        runSteps.find((entry) => entry.job === job)?.step.env?.PHASES,
      ).toBe(MATRIX_PHASES);
  });

  // Shell lines with `\` continuations joined, so a swallow written on the
  // `| tee` continuation still belongs to the driver line it continues.
  function logicalLines(run: string | undefined) {
    const joined: string[] = [];
    let pending = '';
    for (const line of executedLines(run)) {
      if (line.endsWith('\\')) pending += `${line.slice(0, -1).trim()} `;
      else {
        joined.push(`${pending}${line}`);
        pending = '';
      }
    }
    if (pending) joined.push(pending.trim());
    return joined;
  }

  // GitHub's `bash` keyword runs `bash --noprofile --norc -eo pipefail {0}`;
  // an unset shell is `bash -e {0}`. Any other override must keep both
  // errexit and pipefail, or a failed driver can exit its step green.
  function shellKeepsFailures(shell: string | undefined) {
    if (shell === undefined || shell === 'bash') return true;
    return (
      /(^|\s)bash(\s|$)/.test(shell) &&
      /(^|\s)-[a-z]*e[a-z]*(\s|$)/.test(shell) &&
      /\bpipefail\b/.test(shell)
    );
  }

  // Shell code (quotes and comments removed, see shellCode) that can turn a
  // failed command into a green step: disabling errexit/pipefail, an
  // explicit success exit anywhere, a trap that can rewrite the exit status,
  // and a backgrounded command whose status the step never collects.
  // Redirections (`2>&1`, `&>`, `>&2`) and `&&` are not backgrounding.
  const SWALLOWS: Array<[string, RegExp]> = [
    ['set +e', /\bset\s+\+[a-z]*e/],
    ['set +o errexit/pipefail', /\bset\s+\+o\s+(errexit|pipefail)\b/],
    ['exit 0', /\bexit\s+0\b/],
    ['trap', /(^|[\s;&|(])trap\b/],
    ['backgrounded command (&)', /(^|[^&>|<])&(?![&>])/],
  ];

  // Quoted text and trailing comments are data, not control flow: an
  // `echo "a || b"` or a jq filter must not read as an `||`.
  function shellCode(line: string) {
    let code = '';
    let quote: string | null = null;
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      if (quote) {
        if (quote === '"' && char === '\\') index += 1;
        else if (char === quote) quote = null;
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        code += ' ';
      } else if (char === '#' && (index === 0 || /\s/.test(line[index - 1])))
        break;
      else code += char;
    }
    return code;
  }

  // The one accepted `||`: a fallback that still fails the step,
  // `|| exit N` or `|| { ...; exit N; }` with N non-zero.
  const FAIL_LOUD =
    /^\s*(?:exit\s+[1-9][0-9]*|\{[^{}]*;\s*exit\s+[1-9][0-9]*\s*;?\s*\})\s*$/;

  function swallowingOr(line: string) {
    const segments = shellCode(line).split('||');
    return segments.slice(1).some((segment) => !FAIL_LOUD.test(segment));
  }

  function runSwallows(run: string | undefined) {
    const lines = logicalLines(run);
    const found = SWALLOWS.filter(([, pattern]) =>
      lines.some((line) => pattern.test(shellCode(line))),
    ).map(([label]) => label);
    for (const line of lines)
      if (swallowingOr(line)) found.push(`'||' swallows a failure: ${line}`);
    return found;
  }

  // The only steps exempt from the gate rules: `if: failure()` diagnostics.
  // They run only after the job has already failed, so they cannot make it
  // green -- unless the gate's own test command is moved into one, where it
  // would never run at all.
  // A test command: the phase driver, or an `npm run test:*` suite.
  const GATE_COMMAND = new RegExp(
    `(^|\\s)(${DRIVER.replaceAll('.', '\\.')}|npm run test:)`,
  );
  function isFailureDiagnostic(step: Step) {
    return step.if === 'failure()';
  }

  // One step's gate violations, and whether it runs a test command.
  function stepViolations(
    step: Step,
    where: string,
    inheritedShell: string | undefined,
  ) {
    const runsGateCommand = logicalLines(step.run).some((line) =>
      GATE_COMMAND.test(shellCode(line)),
    );
    if (isFailureDiagnostic(step))
      return {
        runsGateCommand: false,
        violations: runsGateCommand
          ? [`${where}: a gate command in an if: failure() step`]
          : [],
      };
    const violations: string[] = [];
    if (step['continue-on-error'] !== undefined)
      violations.push(`${where}: continue-on-error`);
    if (step.if !== undefined)
      violations.push(`${where}: if: ${step.if} can skip a gated step`);
    if (step.run !== undefined) {
      const shell = step.shell ?? inheritedShell;
      if (!shellKeepsFailures(shell))
        violations.push(`${where}: shell '${shell}' drops -e or pipefail`);
      for (const swallow of runSwallows(step.run))
        violations.push(`${where}: ${swallow}`);
    }
    return { runsGateCommand, violations };
  }

  /**
   * Every way a gate job could report success without its tests passing.
   * The aggregate's `needs` are the gate jobs; the aggregate itself is one
   * too. Every step in them is gated except `if: failure()` diagnostics.
   */
  function swallowedFailures(workflowDocument: Workflow) {
    const { jobs } = workflowDocument;
    const violations: string[] = [];
    const aggregateName = 'qualification';
    const aggregate = jobs[aggregateName];
    for (const name of [
      ...(aggregate?.needs ?? []).filter((id) => id !== 'resolve'),
      aggregateName,
    ]) {
      const job = jobs[name];
      if (!job) continue;
      if (job['continue-on-error'] !== undefined)
        violations.push(`${name}: job-level continue-on-error`);
      const inheritedShell =
        job.defaults?.run?.shell ?? workflowDocument.defaults?.run?.shell;
      let gatedTestCommands = 0;
      for (const step of job.steps ?? []) {
        const where = `${name}: ${step.name ?? step.uses ?? step.run?.split('\n')[0]}`;
        const result = stepViolations(step, where, inheritedShell);
        if (result.runsGateCommand) gatedTestCommands += 1;
        violations.push(...result.violations);
      }
      if (name !== aggregateName && gatedTestCommands === 0)
        violations.push(`${name}: no gated step runs a test command`);
    }
    // The CLI's exit status decides the aggregate; runtime failure controls
    // live in qualification-evidence.test.ts.
    const verdict = (aggregate?.steps ?? []).map(({ run }) => run ?? '');
    if (
      !verdict.some((run) =>
        run.includes('node scripts/qualification-evidence.mjs attest'),
      )
    )
      violations.push('qualification: no attestation verdict');
    return violations;
  }

  it('lets no gate job swallow a failed driver (false-positive control on the real workflow)', () => {
    expect(swallowedFailures(document())).toEqual([]);
    // An explicit shell that keeps errexit and pipefail is not a swallow.
    const explicit = structuredClone(document());
    for (const job of Object.values(explicit.jobs))
      for (const step of job.steps ?? []) step.shell = 'bash';
    explicit.jobs.static.defaults = {
      run: { shell: 'bash --noprofile --norc -eo pipefail {0}' },
    };
    expect(swallowedFailures(explicit)).toEqual([]);
    // A fallback that still fails the step is not a swallow, and `||` inside
    // quotes or a comment is not control flow.
    const loud = structuredClone(document());
    const prepare = loud.jobs.ordinary.steps?.find(
      ({ name }) => name === 'Prepare the corpus prerequisites',
    ) as Step;
    prepare.run = [
      'npm run prepare:verify-static || { echo "::error::prepare failed || stop"; exit 1; }',
      'npm run dependencies:verify || exit 2',
      "echo 'a || b' # || true",
      // Quoted or commented swallow text is data, and redirections are not
      // backgrounding.
      'echo "never exit 0 here; trap nothing &" >&2 # exit 0',
      'npm run dependencies:verify 2>&1 &>/dev/null && echo ok',
    ].join('\n');
    expect(swallowedFailures(loud)).toEqual([]);
  });

  it('catches every known way to swallow a driver failure (known-bad controls)', () => {
    const runStep = (workflowDocument: Workflow, job: string) => {
      const step = workflowDocument.jobs[job].steps?.find(
        ({ name }) => name === 'Run full-regression phases',
      );
      expect(step, job).toBeDefined();
      return step as Step;
    };
    const androidStep = (workflowDocument: Workflow) =>
      workflowDocument.jobs['android-viewport'].steps?.find(
        ({ run }) => run === 'npm run test:android',
      ) as Step;
    const mutated = (mutate: (workflowDocument: Workflow) => void) => {
      const copy = structuredClone(document());
      mutate(copy);
      return swallowedFailures(copy);
    };
    const onTee = (suffix: string) => (workflowDocument: Workflow) => {
      const step = runStep(workflowDocument, 'ordinary');
      step.run = step.run?.replace(
        '| tee "$RUNNER_TEMP/full-regression.log"',
        `| tee "$RUNNER_TEMP/full-regression.log"${suffix}`,
      );
    };
    const cases: Array<[string, (workflowDocument: Workflow) => void, RegExp]> =
      [
        ['|| true', onTee(' || true'), /ordinary: .*'\|\|' swallows/],
        ['|| :', onTee(' || :'), /ordinary: .*'\|\|' swallows/],
        ['; exit 0', onTee('; exit 0'), /ordinary: .*exit 0/],
        [
          'set +e',
          (workflowDocument) => {
            const step = runStep(workflowDocument, 'static');
            step.run = `set +e\n${step.run}`;
          },
          /static: .*set \+e/,
        ],
        [
          'set +o pipefail',
          (workflowDocument) => {
            const step = runStep(workflowDocument, 'exclusive');
            step.run = `${step.run}\nset +o pipefail`;
          },
          /exclusive: .*set \+o errexit\/pipefail/,
        ],
        [
          'a trailing exit 0 line',
          (workflowDocument) => {
            const step = runStep(workflowDocument, 'process-heavy');
            step.run = `${step.run}\nexit 0`;
          },
          /process-heavy: .*exit 0/,
        ],
        [
          'shell sh',
          (workflowDocument) => {
            runStep(workflowDocument, 'static').shell = 'sh {0}';
          },
          /static: .*shell 'sh \{0\}' drops/,
        ],
        [
          'shell without -e',
          (workflowDocument) => {
            runStep(workflowDocument, 'static').shell =
              'bash --noprofile --norc -o pipefail {0}';
          },
          /static: .*drops -e or pipefail/,
        ],
        [
          'shell without pipefail',
          (workflowDocument) => {
            runStep(workflowDocument, 'static').shell = 'bash -e {0}';
          },
          /static: .*drops -e or pipefail/,
        ],
        [
          'job defaults shell',
          (workflowDocument) => {
            workflowDocument.jobs.exclusive.defaults = {
              run: { shell: 'bash {0}' },
            };
          },
          /exclusive: .*shell 'bash \{0\}'/,
        ],
        [
          'workflow defaults shell',
          (workflowDocument) => {
            workflowDocument.defaults = { run: { shell: 'sh {0}' } };
          },
          /qualification: .*shell 'sh \{0\}'/,
        ],
        [
          'job-level continue-on-error on a gate job',
          (workflowDocument) => {
            workflowDocument.jobs.ordinary['continue-on-error'] =
              `\${{ matrix.experimental }}`;
          },
          /^ordinary: job-level continue-on-error$/,
        ],
        [
          'continue-on-error on the aggregate job',
          (workflowDocument) => {
            workflowDocument.jobs.qualification['continue-on-error'] = true;
          },
          /^qualification: job-level continue-on-error$/,
        ],
        [
          'a swallowed aggregate verdict',
          (workflowDocument) => {
            const step = workflowDocument.jobs.qualification.steps?.find(
              (item) => item.run?.includes('qualification-evidence.mjs attest'),
            );
            if (!step) throw new Error('Attestation step missing');
            step.run = `${step.run} || true`;
          },
          /qualification: .*'\|\|' swallows/,
        ],
        [
          'an aggregate without the attestation verdict',
          (workflowDocument) => {
            const step = workflowDocument.jobs.qualification.steps?.find(
              (item) => item.run?.includes('qualification-evidence.mjs attest'),
            );
            if (!step) throw new Error('Attestation step missing');
            step.run = 'echo skipped';
          },
          /^qualification: no attestation verdict$/,
        ],
        [
          'continue-on-error on the android viewport step',
          (workflowDocument) => {
            androidStep(workflowDocument)['continue-on-error'] = true;
          },
          /^android-viewport: Run Android viewport tests: continue-on-error$/,
        ],
        [
          'if: always() on the android viewport step',
          (workflowDocument) => {
            androidStep(workflowDocument).if = 'always()';
          },
          /^android-viewport: Run Android viewport tests: if: always\(\)/,
        ],
        [
          'shell sh on the android viewport step',
          (workflowDocument) => {
            androidStep(workflowDocument).shell = 'sh {0}';
          },
          /^android-viewport: Run Android viewport tests: shell 'sh \{0\}'/,
        ],
        [
          'the android test moved into an if: failure() step',
          (workflowDocument) => {
            androidStep(workflowDocument).if = 'failure()';
          },
          /android-viewport: .*gate command in an if: failure\(\) step/,
        ],
        [
          '|| true on a prepare line',
          (workflowDocument) => {
            const step = workflowDocument.jobs.ordinary.steps?.find(
              ({ name }) => name === 'Prepare the corpus prerequisites',
            ) as Step;
            step.run = step.run?.replace(
              'npm run prepare:verify-static',
              'npm run prepare:verify-static || true',
            );
          },
          /^ordinary: Prepare the corpus prerequisites: '\|\|' swallows/,
        ],
        [
          'an exit 0 mid-line, inside a compound command',
          (workflowDocument) => {
            const step = runStep(workflowDocument, 'static');
            step.run = `${step.run}\nif true; then exit 0; fi`;
          },
          /^static: Run full-regression phases: exit 0$/,
        ],
        [
          'a trap that rewrites the exit status',
          (workflowDocument) => {
            const step = runStep(workflowDocument, 'ordinary');
            step.run = `trap 'exit 0' EXIT\n${step.run}`;
          },
          /^ordinary: Run full-regression phases: trap$/,
        ],
        [
          'a backgrounded driver',
          (workflowDocument) => {
            const step = runStep(workflowDocument, 'process-heavy');
            step.run = step.run?.replace(
              '| tee "$RUNNER_TEMP/full-regression.log"',
              '| tee "$RUNNER_TEMP/full-regression.log" &',
            );
          },
          /^process-heavy: Run full-regression phases: backgrounded command/,
        ],
        [
          'a backgrounded android suite',
          (workflowDocument) => {
            androidStep(workflowDocument).run = 'npm run test:android &';
          },
          /^android-viewport: .*backgrounded command/,
        ],
        [
          'a gate job with its test step removed',
          (workflowDocument) => {
            const job = workflowDocument.jobs['android-viewport'];
            job.steps = job.steps?.filter(
              ({ run }) => run !== 'npm run test:android',
            );
          },
          /^android-viewport: no gated step runs a test command$/,
        ],
        [
          'continue-on-error on a setup step',
          (workflowDocument) => {
            const step = workflowDocument.jobs.static.steps?.find(
              ({ run }) => run === 'npm run dependencies:ci',
            ) as Step;
            step['continue-on-error'] = true;
          },
          /^static: npm run dependencies:ci: continue-on-error$/,
        ],
        [
          'continue-on-error on the aggregate step',
          (workflowDocument) => {
            const step = workflowDocument.jobs.qualification.steps?.find(
              (item) => item.run?.includes('qualification-evidence.mjs attest'),
            );
            if (!step) throw new Error('Attestation step missing');
            step['continue-on-error'] = true;
          },
          /qualification: .*: continue-on-error$/,
        ],
      ];
    for (const [label, mutate, expected] of cases) {
      const violations = mutated(mutate);
      expect(
        violations.some((violation) => expected.test(violation)),
        `${label}: ${JSON.stringify(violations)}`,
      ).toBe(true);
    }
  });

  it('includes quarantined files in every qualification corpus', () => {
    for (const { text } of selections(document().jobs))
      expect(text).not.toContain('--exclude-quarantined');
  });

  it('runs main qualification on schedule and manual dispatch and reconciles health after qualification and Nightly', () => {
    const qualification = load(workflow('main-qualification.yml')) as {
      name: string;
      on: { push?: unknown; schedule?: unknown; workflow_dispatch?: unknown };
    };
    expect(qualification.on.push).toBeUndefined();
    expect(qualification.on.schedule).toEqual([{ cron: '17 */6 * * *' }]);
    expect(qualification.on.workflow_dispatch).toBeDefined();
    expect(qualification).toMatchObject({
      jobs: {
        qualification: {
          if: "github.ref == 'refs/heads/main'",
          uses: './.github/workflows/full-regression.yml',
          with: { source_sha: `\${{ github.sha }}` },
        },
      },
    });
    const health = load(workflow('qualification-health.yml')) as {
      name: string;
    };
    const nightly = load(workflow('nightly.yml')) as { name: string };
    expect(health).toMatchObject({
      on: {
        workflow_run: {
          workflows: [qualification.name, nightly.name],
          types: ['completed'],
          branches: ['main'],
        },
      },
    });
    expect(load(workflow('main-health.yml'))).toMatchObject({
      on: {
        workflow_run: {
          workflows: expect.arrayContaining([health.name]),
          types: ['completed'],
          branches: ['main'],
        },
      },
    });
  });

  it('keeps scheduled full qualification canonical, including quarantined files', () => {
    expect(workflow('main-qualification.yml')).toContain(
      'uses: ./.github/workflows/full-regression.yml',
    );
    const hosted = workflow('full-regression.yml');
    expect(extractRunBodies(hosted)).toContain(
      'node scripts/run-full-regression-phases.mjs',
    );
    expect(extractRunBodies(hosted)).not.toContain('--exclude-quarantined');
    const scripts = JSON.parse(
      readFileSync(resolve(root, 'package.json'), 'utf8'),
    ).scripts as Record<string, string>;
    for (const name of [
      'full:regression',
      'full:regression:raw',
      'test:full:raw',
      ...FULL_REGRESSION_PHASES.map(({ privateScript }) => privateScript),
    ]) {
      expect(scripts[name], name).toBeDefined();
      expect(scripts[name], name).not.toContain('quarantine');
    }
    for (const phase of FULL_REGRESSION_PHASES)
      expect(phase.command, phase.id).not.toContain('quarantine');
  });

  it('counts only executed driver lines as selections (parser control)', () => {
    const jobs: Record<string, Job> = {
      probe: {
        steps: [
          {
            run: [
              '# node scripts/run-full-regression-phases.mjs --phase=app-builds',
              'echo node scripts/run-full-regression-phases.mjs --phase=sdk-builds',
              'node scripts/run-full-regression-phases.mjs --phase=repo-governance',
            ].join('\n'),
          },
          {
            // A PHASES env the step never reads selects nothing.
            env: { PHASES: '--phase=verify-static' },
            run: `node scripts/run-full-regression-phases.mjs "\${phases[@]}"`,
          },
        ],
      },
    };
    expect(selections(jobs).flatMap(({ text }) => phaseIds(text))).toEqual([
      'repo-governance',
    ]);
  });
});

describe('merge queue iOS runner acquisition', () => {
  type Job = {
    if: string;
    name: string;
    needs: string | string[];
    steps: { run?: string; env: Record<string, string> }[];
    'runs-on': string;
    'timeout-minutes': number;
  };
  const { jobs } = load(workflow('build-ios.yml')) as {
    jobs: Record<string, Job>;
  };
  const first = 'build-ios-verification';
  const github = { event_name: 'merge_group' };
  const verdict = jobs['ios-verdict'];

  it('requires the same verdict on every live queue run', () => {
    expect(jobs[first].name).toBe('iOS build attempt 1');
    expect(verdict.name).toBe(first);
    expect(
      Object.entries(jobs).filter(([id, job]) => (job.name ?? id) === first),
    ).toEqual([['ios-verdict', verdict]]);
    expect(verdict.needs).toEqual([
      'classify',
      first,
      'confirm-first',
      'ios-second',
      'confirm-second',
      'ios-third',
      'confirm-third',
    ]);
    expect(evaluateJobIf(verdict.if, { github })).toBe(true);
    expect(evaluateJobIf(verdict.if, { github, cancelled: true })).toBe(false);
    for (const event_name of [
      'pull_request_target',
      'push',
      'workflow_dispatch',
    ]) {
      for (const result of [
        'success',
        'failure',
        'cancelled',
        'abandoned',
        'skipped',
      ]) {
        expect(
          evaluateJobIf(verdict.if, {
            github: { event_name },
            needs: { [first]: { result, outputs: { started: 'true' } } },
          }),
        ).toBe(result !== 'skipped');
      }
    }
    for (const [result, relevant, expected] of [
      ['success', 'false', true],
      ['success', 'true', false],
      ['failure', 'false', false],
      ['success', '', false],
    ]) {
      const needs = { classify: { result, outputs: { relevant } } };
      expect(
        evaluateJobIf(verdict.steps[0].env.EXCLUDED, { github, needs }),
      ).toBe(expected);
    }
  });

  it.each(['cancelled', 'abandoned'])(
    'leaves a replaced push to Main Health when the Mac is %s before starting',
    (result) => {
      const needs = { [first]: { result, outputs: { started: '' } } };
      for (const event_name of [
        'push',
        'pull_request_target',
        'workflow_dispatch',
        'merge_group',
      ]) {
        expect(
          evaluateJobIf(verdict.if, { github: { event_name }, needs }),
        ).toBe(event_name !== 'push');
      }
    },
  );

  it.skipIf(process.platform === 'win32').each([
    [
      'success/skipped/skipped',
      'skipped/skipped/skipped',
      false,
      0,
      'Mac on try 1',
    ],
    [
      'cancelled/success/skipped',
      'success/skipped/skipped',
      false,
      0,
      'Mac on try 2',
    ],
    [
      'abandoned/cancelled/success',
      'success/success/skipped',
      false,
      0,
      'Mac on try 3',
    ],
    [
      'cancelled/abandoned/cancelled',
      'success/success/success',
      false,
      1,
      'No Mac was available three times',
    ],
    [
      'failure/skipped/skipped',
      'skipped/skipped/skipped',
      false,
      1,
      'The iPhone build failed',
    ],
    [
      'cancelled/failure/skipped',
      'success/skipped/skipped',
      false,
      1,
      'The iPhone build failed',
    ],
    [
      'cancelled/cancelled/success',
      'success/failure/skipped',
      false,
      1,
      'could not be verified',
    ],
    [
      'cancelled/success/skipped',
      'cancelled/skipped/skipped',
      false,
      1,
      'could not be verified',
    ],
    [
      'failure/success/skipped',
      'success/skipped/skipped',
      false,
      1,
      'could not be verified',
    ],
    ['unknown/success/skipped', 'success/skipped/skipped', false, 1, 'unknown'],
    [
      'skipped/skipped/skipped',
      'skipped/skipped/skipped',
      false,
      1,
      'could not be verified',
    ],
    [
      'skipped/skipped/skipped',
      'skipped/skipped/skipped',
      true,
      0,
      'No native iOS inputs',
    ],
  ] as const)(
    'judges %s with confirmations %s and exclusion %s',
    (results, confirmations, excluded, status, reason) => {
      const [FIRST, SECOND, THIRD] = results.split('/');
      const step = verdict.steps[0];
      const reply = spawnSync('bash', ['-c', step.run ?? 'exit 99'], {
        timeout: 5000,
        windowsHide: true,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          GITHUB_EVENT_NAME: 'merge_group',
          FIRST,
          SECOND,
          THIRD,
          EXCLUDED: String(excluded),
          CONFIRMATIONS: confirmations,
        },
      });
      expect(reply.status, reply.stderr).toBe(status);
      expect(reply.stdout).toContain(reason);
    },
  );

  it.skipIf(process.platform === 'win32')(
    'checks the current attempt and rejects assigned runners even with no steps',
    () => {
      const job = {
        name: 'iOS build attempt 1',
        run_id: 41,
        run_attempt: 2,
        status: 'completed',
        conclusion: 'cancelled',
        labels: ['macos-26'],
        runner_id: 0,
        runner_name: '',
        steps: [],
      };
      const run = jobs['confirm-first'].steps[0].run;
      expect(run).toBeTruthy();
      for (const [change, expected] of [
        [{}, 0],
        [{ runner_id: 42 }, 1],
        [{ runner_name: 'mac' }, 1],
        [{ steps: [{ name: 'started' }] }, 1],
        [{ run_attempt: 1 }, 1],
        [{ conclusion: 'failure' }, 1],
      ] as const) {
        const reply = spawnSync(
          'bash',
          [
            '-c',
            `sleep() { :; }
gh() {
  [[ "$2" == 'repos/org/repo/actions/runs/41/attempts/2/jobs?per_page=100' ]] || return 1
  printf '%s' "$PAYLOAD"
}
${run}`,
          ],
          {
            timeout: 5000,
            windowsHide: true,
            encoding: 'utf8',
            env: {
              PATH: process.env.PATH,
              GITHUB_REPOSITORY: 'org/repo',
              GITHUB_RUN_ID: '41',
              GITHUB_RUN_ATTEMPT: '2',
              GITHUB_STEP_SUMMARY: '/dev/null',
              RESULT: 'abandoned',
              ATTEMPT: job.name,
              PAYLOAD: JSON.stringify({
                total_count: 1,
                jobs: [{ ...job, ...change }],
              }),
            },
          },
        );
        expect(reply.status, reply.stderr).toBe(expected);
        expect(reply.stdout).toContain('needs.result=abandoned');
      }
    },
  );

  it.each([
    [first, 'confirm-first', 'ios-second'],
    ['ios-second', 'confirm-second', 'ios-third'],
  ])('asks again only after %s never started', (previous, confirm, retry) => {
    expect(jobs[confirm].needs).toBe(previous);
    expect(jobs[retry].needs).toBe(confirm);
    expect(jobs[retry].steps).toBe(jobs[first].steps);
    expect(jobs[confirm].steps).toBe(jobs['confirm-third'].steps);
    expect(jobs[retry]['runs-on']).toBe('macos-26');
    expect(jobs[retry]['timeout-minutes']).toBe(60);
    for (const result of [
      'success',
      'failure',
      'skipped',
      'cancelled',
      'abandoned',
      '',
    ]) {
      for (const started of ['', 'true']) {
        const needs = { [previous]: { result, outputs: { started } } };
        expect(evaluateJobIf(jobs[confirm].if, { github, needs })).toBe(
          !['success', 'failure', 'skipped'].includes(result) && started === '',
        );
      }
      const needs = { [confirm]: { result } };
      expect(evaluateJobIf(jobs[retry].if, { github, needs })).toBe(
        result === 'success',
      );
    }
    const needs = {
      [previous]: { result: 'cancelled', outputs: { started: '' } },
      [confirm]: { result: 'success' },
    };
    for (const job of [confirm, retry]) {
      expect(
        evaluateJobIf(jobs[job].if, { github, needs, cancelled: true }),
      ).toBe(false);
      // A pull request has no queue behind it that would ask again. Main's
      // pushes leave a missing Mac to Main Health.
      for (const [event_name, asks] of [
        ['pull_request_target', true],
        ['push', false],
        ['workflow_dispatch', false],
      ] as const)
        expect(
          evaluateJobIf(jobs[job].if, { github: { event_name }, needs }),
          event_name,
        ).toBe(asks);
    }
  });
});

describe('heavy platform lanes wait for ready-for-review on PR events', () => {
  type Job = { if?: string; concurrency?: Record<string, unknown> };
  type Doc = {
    on: Record<string, { types?: string[] } | null>;
    concurrency: { group: string; 'cancel-in-progress': boolean };
    jobs: Record<string, Job>;
  };
  const lanes = [
    {
      file: 'build-ios.yml',
      job: 'build-ios-verification',
      condition: `!cancelled() && (needs.classify.result != 'success' || needs.classify.outputs.relevant == 'true') && (${HEAVY_PR_LANE_GUARD})`,
      mergeGroupRuns: true,
    },
    {
      file: 'windows-pr-verification.yml',
      job: 'windows-pr-portable',
      condition: `!cancelled() && (github.event_name != 'push' || needs.landing-range.outputs.needed == 'true') && (github.event_name != 'pull_request_target' || (needs.classify.result != 'success' || needs.classify.outputs.relevant == 'true')) && (${HEAVY_PR_LANE_GUARD})`,
      mergeGroupRuns: true,
    },
    {
      file: 'gallery-pr-check.yml',
      job: 'gallery-diff',
      condition: `!cancelled() && github.event_name == 'pull_request_target' && (${HEAVY_PR_LANE_GUARD}) && (needs.classify.result != 'success' || needs.classify.outputs.relevant != 'false')`,
      // Gallery is not a required context, so a merge-group capture could
      // never stop a landing; Nightly: Gallery covers main after landing.
      mergeGroupRuns: false,
    },
  ];
  const repository = 'kontourai/station';
  const relevantNeeds = {
    classify: { result: 'success', outputs: { relevant: 'true' } },
  };
  function pullRequest({
    action = 'synchronize',
    draft = false,
    ref = 'feature/x',
    headRepository = repository,
    login = 'someone',
  }: {
    action?: string;
    draft?: boolean;
    ref?: string;
    headRepository?: string;
    login?: string;
  }) {
    return {
      event_name: 'pull_request_target',
      repository,
      run_attempt: 1,
      event: {
        action,
        pull_request: {
          auto_merge: null,
          labels: [] as Array<{ name: string }>,
          draft,
          head: { ref, repo: { full_name: headRepository } },
          user: { login },
        },
      },
    };
  }
  const releasePr = {
    ref: 'changeset-release/main',
    login: 'station-automation[bot]',
  };

  it.each(lanes)('$file runs $job when a draft is marked ready', ({ file }) => {
    const types = (load(workflow(file)) as Doc).on.pull_request_target?.types;
    expect(types).toEqual([
      'opened',
      'synchronize',
      'reopened',
      'ready_for_review',
      'auto_merge_enabled',
    ]);
  });

  it.each(lanes)('$file guards $job with the shared condition', (lane) => {
    const job = (load(workflow(lane.file)) as Doc).jobs[lane.job];
    expect(job.if).toBe(lane.condition);
  });

  it.each(lanes)(
    '$file skips $job only for drafts and the release PR',
    (lane) => {
      const condition = (load(workflow(lane.file)) as Doc).jobs[lane.job].if;
      const runs = (github: Record<string, unknown>) =>
        evaluateJobIf(String(condition), { github, needs: relevantNeeds });
      // Drafts wait, whoever opened them.
      expect(runs(pullRequest({ action: 'opened', draft: true }))).toBe(false);
      expect(runs(pullRequest({ draft: true }))).toBe(false);
      expect(
        runs(pullRequest({ draft: true, headRepository: 'someone/fork' })),
      ).toBe(false);
      // Ready, and every later push to a ready PR, runs. Forks included.
      expect(runs(pullRequest({ action: 'ready_for_review' }))).toBe(true);
      expect(runs(pullRequest({ action: 'opened' }))).toBe(true);
      expect(runs(pullRequest({}))).toBe(true);
      expect(runs(pullRequest({ headRepository: 'someone/fork' }))).toBe(true);
      // The automation app's same-repository release PR skips on PR events.
      expect(runs(pullRequest(releasePr))).toBe(false);
      expect(runs(pullRequest({ ...releasePr, action: 'opened' }))).toBe(false);
      // Each identity part is required: a fork's branch of that name, a human
      // on that branch, or the bot on another branch still runs.
      expect(
        runs(pullRequest({ ...releasePr, headRepository: 'someone/station' })),
      ).toBe(true);
      expect(runs(pullRequest({ ...releasePr, login: 'someone' }))).toBe(true);
      expect(runs(pullRequest({ ...releasePr, ref: 'feature/x' }))).toBe(true);
      // The merge group runs the required lanes for every candidate, the
      // release PR's included; Gallery's capture skips there by design.
      expect(
        runs({
          event_name: 'merge_group',
          repository,
          event: { merge_group: {} },
        }),
      ).toBe(lane.mergeGroupRuns);
    },
  );

  it.each(lanes)(
    '$file admits armed, opted-in, rerun and fork PRs in when-armed mode',
    (lane) => {
      const condition = String(
        (load(workflow(lane.file)) as Doc).jobs[lane.job].if,
      );
      const runs = (github: Record<string, unknown>) =>
        evaluateJobIf(condition, {
          github,
          needs: relevantNeeds,
          vars: { STATION_PR_HEAVY_CHECKS: 'when-armed' },
        });
      expect(runs(pullRequest({}))).toBe(false);
      expect(runs(pullRequest({ action: 'ready_for_review' }))).toBe(false);
      expect(runs(pullRequest({ action: 'auto_merge_enabled' }))).toBe(true);
      // The release pull request waits for arming too, and then has to prove
      // its own head: without a queue nothing runs these later.
      expect(runs(pullRequest(releasePr))).toBe(false);
      expect(
        runs(pullRequest({ ...releasePr, action: 'auto_merge_enabled' })),
      ).toBe(true);
      expect(
        runs(pullRequest({ draft: true, action: 'auto_merge_enabled' })),
      ).toBe(false);
      expect(runs(pullRequest({ headRepository: 'other/station' }))).toBe(true);
      expect(runs({ ...pullRequest({}), run_attempt: 2 })).toBe(true);
      const optIn = pullRequest({});
      optIn.event.pull_request.labels.push({ name: 'full-checks' });
      expect(runs(optIn)).toBe(true);
      const armed = pullRequest({});
      expect(
        runs({
          ...armed,
          event: {
            ...armed.event,
            pull_request: { ...armed.event.pull_request, auto_merge: {} },
          },
        }),
      ).toBe(true);
      expect(runs({ event_name: 'merge_group' })).toBe(lane.mergeGroupRuns);
    },
  );

  it('keeps the classifier decisive where it applies', () => {
    for (const lane of lanes.filter(
      ({ file }) => file !== 'windows-pr-verification.yml',
    )) {
      const condition = (load(workflow(lane.file)) as Doc).jobs[lane.job].if;
      expect(
        evaluateJobIf(String(condition), {
          github: pullRequest({ action: 'ready_for_review' }),
          needs: {
            classify: { result: 'success', outputs: { relevant: 'false' } },
          },
        }),
        lane.file,
      ).toBe(false);
    }
  });

  // A classify JOB that failed (checkout or runner failure, which the step's
  // own fail_closed cannot answer) must build, never leave the required check
  // skipped; a cancelled run must not start a build at all.
  it.each(lanes.filter(({ file }) => file !== 'windows-pr-verification.yml'))(
    '$file builds $job when classification is unknown, and never in a cancelled run',
    (lane) => {
      const condition = String(
        (load(workflow(lane.file)) as Doc).jobs[lane.job].if,
      );
      const scenarios = [
        pullRequest({ action: 'ready_for_review' }),
        { event_name: 'merge_group', repository, event: { merge_group: {} } },
        { event_name: 'push', repository, event: {} },
      ]
        .filter(
          (github) =>
            lane.mergeGroupRuns || github.event_name !== 'merge_group',
        )
        .filter(
          (github) =>
            lane.file === 'build-ios.yml' || github.event_name !== 'push',
        );
      for (const github of scenarios)
        for (const result of ['failure', 'cancelled', 'skipped'])
          expect(
            evaluateJobIf(condition, {
              github,
              needs: { classify: { result, outputs: {} } },
            }),
            `${lane.file} ${github.event_name} classify ${result}`,
          ).toBe(true);
      // Drafts still skip on PR events whatever the classifier did.
      expect(
        evaluateJobIf(condition, {
          github: pullRequest({ draft: true }),
          needs: { classify: { result: 'failure', outputs: {} } },
        }),
      ).toBe(false);
      // A cancelled run (a superseded head, a dropped candidate) starts
      // nothing, even with a relevant answer.
      expect(
        evaluateJobIf(condition, {
          github: pullRequest({ action: 'ready_for_review' }),
          needs: relevantNeeds,
          cancelled: true,
        }),
      ).toBe(false);
    },
  );

  it('coalesces post-merge iOS builds without cancelling a running one', () => {
    const ios = load(workflow('build-ios.yml')) as Doc;
    // Each push gets its own workflow group, so one push never cancels
    // another's classification; PRs keep their per-PR group.
    expect(ios.concurrency).toEqual({
      group:
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        "build-ios-${{ github.workflow }}-${{ github.event.pull_request.number || github.event_name == 'push' && github.sha || github.ref }}",
      'cancel-in-progress': true,
    });
    // The build job shares ONE group on push (one running, one pending, the
    // pending one replaced by a newer push) and never cancels in progress.
    expect(ios.jobs['build-ios-verification'].concurrency).toEqual({
      group:
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        "${{ github.event_name == 'push' && 'build-ios-main-post-merge' || format('build-ios-verification-{0}', github.run_id) }}",
      'cancel-in-progress': false,
    });
    const push = ios.on.push as { branches?: string[] } | null;
    expect(push?.branches).toEqual(['main']);
    // A push builds when the post-merge classifier says so; the guard is a
    // PR-event rule only.
    expect(
      evaluateJobIf(String(ios.jobs['build-ios-verification'].if), {
        github: { event_name: 'push', repository, event: {} },
        needs: relevantNeeds,
      }),
    ).toBe(true);
  });
});
