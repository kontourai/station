import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error -- Veritas publishes ESM without declarations.
import { loadRepoStandards } from '@kontourai/veritas';
import { afterEach, describe, expect, test } from 'vitest';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const gatePath = join(repoRoot, 'scripts/evidence-check-execution-gate.mjs');
const realRepoMap = JSON.parse(
  readFileSync(join(repoRoot, '.veritas/repo-map.json'), 'utf8'),
);
const realMapping = JSON.parse(
  readFileSync(join(repoRoot, 'scripts/evidence-check-execution.json'), 'utf8'),
);
const realStandards = loadRepoStandards(
  join(repoRoot, '.veritas/repo-standards/default.repo-standards.json'),
);
const temporaryRoots: string[] = [];

// Mirrors the real corpus shape the gate reads: a Vitest file that names the
// advisory check's script and spawns a child process. The real test spawns a
// COPY of the script's source, so the gate's signal is file-level
// co-occurrence, and this fixture keeps that shape rather than an argv match
// the real corpus never produces.
const CORPUS_TEST_PATH =
  'scripts/__tests__/proof-repo-guardrails-fail-closed.test.ts';
const SPAWNING_CORPUS_TEST = [
  "import { spawnSync } from 'node:child_process';",
  "const scriptPath = join(repoRoot, 'scripts/proof-repo-guardrails.mjs');",
  'const copy = join(root, "proof-repo-guardrails.mjs");',
  'const result = spawnSync(process.execPath, [copy], { cwd: repoRoot });',
].join('\n');
// False-positive control: the same path, named and read, with no spawn form.
const MENTIONING_CORPUS_TEST = [
  '// Documents scripts/proof-repo-guardrails.mjs; this test never runs it.',
  "import { readFileSync } from 'node:fs';",
  "const source = readFileSync('scripts/proof-repo-guardrails.mjs', 'utf8');",
].join('\n');
// The real mapping also acknowledges fallow-advisory's executor (#5080): the
// heavy-check slot test spawns scripts/run-fallow-audit.mjs to prove it queues.
const FALLOW_CORPUS_TEST_PATH = 'scripts/__tests__/heavy-check-slots.test.ts';
const FALLOW_SPAWNING_CORPUS_TEST = [
  "import { spawn } from 'node:child_process';",
  "const args = ['scripts/run-fallow-audit.mjs'];",
  'spawn(process.execPath, args, { cwd: repoRoot });',
].join('\n');
const DEFAULT_CORPUS: Record<string, string> = {
  [CORPUS_TEST_PATH]: SPAWNING_CORPUS_TEST,
  [FALLOW_CORPUS_TEST_PATH]: FALLOW_SPAWNING_CORPUS_TEST,
};
// The gate confirms the acknowledged executor is a classified child-process
// test, so the fixture carries the same declaration the real repository does.
const RESOURCE_MANIFEST_PATH = 'scripts/vitest-resource-manifest.mjs';
const CLASSIFYING_RESOURCE_MANIFEST = `export const PROCESS_HEAVY_VITEST_FILES = ['${CORPUS_TEST_PATH}', '${FALLOW_CORPUS_TEST_PATH}'];\n`;
const EMPTY_RESOURCE_MANIFEST =
  'export const PROCESS_HEAVY_VITEST_FILES = [];\n';

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

function baseScripts() {
  const pass = 'node -e "process.exit(0)"';
  const fail = 'node -e "process.exit(1)"';
  return {
    'full:regression:raw':
      'npm run proof:repo-governance && npm run proof:sdk-builds && npm run verify:static:raw && npm run proof:app-builds',
    // Mirrors the real script, whose body names `npm run lint:check` —
    // style-standard's lane-root reachability in the execution mapping.
    'lint:check': pass,
    // Mirrors the real verify:static:bootstrap step that runs
    // `npm run docs:truth:gate` — documentation-truth's reachability.
    'docs:truth:gate': pass,
    'lint:component-style': pass,
    'verify:static:raw': `${pass} && npm run lint:check && npm run docs:truth:gate && npm run lint:component-style`,
    'ci:fast': pass,
    'ci:fast:raw': pass,
    'test:prepush': pass,
    'test:prepush:raw': pass,
    verify: 'npm run verify:static',
    'verify:static': pass,
    'proof:repo-governance': pass,
    'verification:policy:gate': pass,
    'proof:repo-guardrails': 'node scripts/proof-repo-guardrails.mjs',
    'proof:architecture-boundaries': fail,
    'proof:ui-data-access': fail,
    'proof:runtime-contracts': fail,
    'proof:retired-surfaces': fail,
    'proof:migration-tombstones': fail,
    'test:connected-agents': pass,
    'proof:session-transition-contract': pass,
    'proof:bounded-work-contract': pass,
    'lint:hygiene': pass,
    'veritas:readiness': 'npm exec -- veritas readiness --working-tree',
    'proof:sdk-builds': pass,
    'proof:app-builds': pass,
    'veritas:fallow:advisory': 'node scripts/run-fallow-audit.mjs',
  };
}

function createFixture(
  mutate: (fixture: {
    repoMap: typeof realRepoMap;
    standards: typeof realStandards;
    mapping: typeof realMapping;
    packageJson: { scripts: ReturnType<typeof baseScripts> };
  }) => void,
  corpus: Record<string, string> = DEFAULT_CORPUS,
) {
  const root = mkdtempSync(join(tmpdir(), 'station-evidence-execution-'));
  temporaryRoots.push(root);
  const fixture = {
    repoMap: structuredClone(realRepoMap),
    standards: structuredClone(realStandards),
    mapping: structuredClone(realMapping),
    packageJson: { scripts: baseScripts() },
  };
  mutate(fixture);

  mkdirSync(join(root, '.veritas'), { recursive: true });
  mkdirSync(join(root, '.veritas/repo-standards'), { recursive: true });
  mkdirSync(join(root, '.githooks'), { recursive: true });
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, '.github/workflows'), { recursive: true });
  writeFileSync(
    join(root, '.veritas/repo-map.json'),
    JSON.stringify(fixture.repoMap),
  );
  writeFileSync(
    join(root, '.veritas/repo-standards/default.repo-standards.json'),
    JSON.stringify(fixture.standards),
  );
  writeFileSync(
    join(root, 'scripts/run-ci-fast.mjs'),
    "const gate = ['run', 'veritas:readiness'];\n",
  );
  writeFileSync(
    join(root, '.githooks/pre-push'),
    '# readiness belongs to required hosted fast-checks\n',
  );
  writeFileSync(
    join(root, 'scripts/evidence-check-execution.json'),
    JSON.stringify(fixture.mapping),
  );
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify(fixture.packageJson),
  );
  writeFileSync(
    join(root, '.github/workflows/evidence.yml'),
    [
      'name: Evidence',
      'jobs:',
      '  checks:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: npm run verification:policy:gate',
      '      - run: npm run test:connected-agents',
    ].join('\n'),
  );
  if (!Object.hasOwn(corpus, RESOURCE_MANIFEST_PATH))
    corpus = {
      ...corpus,
      [RESOURCE_MANIFEST_PATH]: CLASSIFYING_RESOURCE_MANIFEST,
    };
  for (const [path, contents] of Object.entries(corpus)) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  }
  return root;
}

function runGate(root?: string, options: string[] = []) {
  const result = spawnSync(
    process.execPath,
    [...options, gatePath, ...(root ? ['--repo-root', root] : [])],
    {
      cwd: repoRoot,
      encoding: 'utf8',
    },
  );
  return {
    status: result.status,
    output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  };
}

describe('evidence-check execution gate', () => {
  test('positive control: the real repository passes', () => {
    const { status, output } = runGate();

    expect(output).toContain('Evidence-check execution gate passed.');
    expect(status).toBe(0);
  });

  test('removing component style from the executed UI group breaks enforcement', () => {
    // Mutate the real group in the gate child only. Keep the package script
    // and enforcement mapping intact, as they would be after a lost member.
    const url = new URL('../independent-gates.mjs', import.meta.url).href;
    const remove = `
      import { INDEPENDENT_GATES } from ${JSON.stringify(url)};
      const group = 'gate:ui-contracts';
      INDEPENDENT_GATES[group] = INDEPENDENT_GATES[group].filter(
        name => name !== 'lint:component-style',
      );
    `;
    const { status, output } = runGate(undefined, [
      '--import',
      `data:text/javascript,${encodeURIComponent(remove)}`,
    ]);
    expect(status).toBe(1);
    expect(output).toContain(
      'evidence check "component-style-hygiene" is enforced but "npm run lint:component-style" is unreachable',
    );
  });

  test('a mention of the group runner cannot stand in for execution', () => {
    const root = createFixture(({ packageJson }) => {
      packageJson.scripts['verify:static:raw'] =
        'npm run lint:check && npm run docs:truth:gate && echo node scripts/independent-gates.mjs gate:ui-contracts';
    });
    const { status, output } = runGate(root);
    expect(status).toBe(1);
    expect(output).toContain(
      'is enforced but "npm run lint:component-style" is unreachable',
    );
  });

  test('a repo-map id missing from the execution mapping fails by name', () => {
    const root = createFixture(({ mapping }) => {
      delete mapping['architecture-boundaries'];
    });

    const { status, output } = runGate(root);
    expect(output).toContain(
      'execution mapping is missing repo-map evidence-check id "architecture-boundaries"',
    );
    expect(status).toBe(1);
  });

  test('an execution-mapping id missing from the repo-map fails by name', () => {
    const root = createFixture(({ mapping }) => {
      mapping['not-a-real-check'] = 'advisory';
    });

    const { status, output } = runGate(root);
    expect(output).toContain(
      'execution mapping has unknown evidence-check id "not-a-real-check"',
    );
    expect(status).toBe(1);
  });

  test('an enforced check unreachable from every lane root fails', () => {
    const root = createFixture(({ mapping }) => {
      mapping['fallow-advisory'] = 'enforced';
    });

    const { status, output } = runGate(root);
    expect(output).toContain(
      'evidence check "fallow-advisory" is enforced but "npm run veritas:fallow:advisory" is unreachable',
    );
    expect(status).toBe(1);
  });

  test('scoped checks require a Require rule that names the check', () => {
    const root = createFixture(({ standards }) => {
      const rule = standards.rules.find(
        (item: { id: string }) =>
          item.id === 'session-lifecycle-recovery-contract',
      );
      rule.enforcementLevel = 'Guide';
    });

    const { status, output } = runGate(root);
    expect(status).toBe(1);
    expect(output).toContain(
      'evidence check "session-transition-contract" is scoped but no Require rule binds it through evidenceCheckIds',
    );
  });

  test('scoped checks require readiness in the fast lane', () => {
    const root = createFixture(() => {});
    writeFileSync(
      join(root, 'scripts/run-ci-fast.mjs'),
      '// readiness removed\n',
    );

    const { status, output } = runGate(root);
    expect(status).toBe(1);
    expect(output).toContain(
      'evidence check "session-transition-contract" is scoped but Veritas readiness is not wired to ci:fast',
    );
  });

  test('recognizes the readiness wrapper only when it invokes Veritas readiness', () => {
    const root = createFixture(({ packageJson }) => {
      packageJson.scripts['veritas:readiness'] =
        'node scripts/run-veritas-readiness.mjs --working-tree';
    });
    const wrapper = join(root, 'scripts/run-veritas-readiness.mjs');
    const source = readFileSync(
      join(repoRoot, 'scripts/run-veritas-readiness.mjs'),
      'utf8',
    );
    writeFileSync(wrapper, source);
    expect(runGate(root).status).toBe(0);
    const invocation =
      "[entry, 'readiness', ...branchScopedArgs(process.argv.slice(2))]";
    // The negative case must mutate the real wrapper, not a stale anchor.
    expect(source).toContain(invocation);
    writeFileSync(wrapper, source.replace(invocation, '[entry]'));
    const broken = runGate(root);
    expect(broken.status).toBe(1);
    expect(broken.output).toContain(
      'Veritas readiness is not wired to ci:fast',
    );
  });
  test('a candidate check reachable from a lane root fails', () => {
    const root = createFixture(({ packageJson }) => {
      packageJson.scripts['verify:static:raw'] +=
        ' && npm run proof:architecture-boundaries';
    });

    const { status, output } = runGate(root);
    expect(output).toContain(
      'evidence check "architecture-boundaries" is candidate but "npm run proof:architecture-boundaries" is reachable',
    );
    expect(status).toBe(1);
  });

  test('a candidate check whose command exits zero fails', () => {
    const root = createFixture(({ packageJson }) => {
      packageJson.scripts['proof:architecture-boundaries'] =
        'node -e "process.exit(0)"';
    });

    const { status, output } = runGate(root);
    expect(output).toContain(
      'evidence check "architecture-boundaries" is candidate but "npm run proof:architecture-boundaries" exited 0',
    );
    expect(status).toBe(1);
  });

  test('an unacknowledged advisory check the corpus runs fails by test file', () => {
    const root = createFixture(({ mapping }) => {
      delete mapping._corpusExecution;
    });

    const { status, output } = runGate(root);
    expect(output).toContain(
      'evidence check "repo-guardrails" is advisory but the Vitest corpus reaches it',
    );
    expect(output).toContain(
      `${CORPUS_TEST_PATH} names scripts/proof-repo-guardrails.mjs and spawns a child process`,
    );
    expect(status).toBe(1);
  });

  test('a corpus file that names the script without a spawn form is not counted', () => {
    const root = createFixture(
      ({ mapping }) => {
        delete mapping._corpusExecution;
      },
      { [CORPUS_TEST_PATH]: MENTIONING_CORPUS_TEST },
    );

    const { status, output } = runGate(root);
    expect(output).toContain('Evidence-check execution gate passed.');
    expect(output).not.toContain('repo-guardrails');
    expect(status).toBe(0);
  });

  test('deleting the named executor fails even while other files co-name the script', () => {
    // The decisive case: a second file still names the script and spawns, so
    // the co-occurrence scan alone would stay satisfied.
    const root = createFixture(() => {}, {
      'scripts/__tests__/unrelated-spawner.test.ts': SPAWNING_CORPUS_TEST,
    });

    const { status, output } = runGate(root);
    expect(output).toContain(
      `evidence check "repo-guardrails" names ${CORPUS_TEST_PATH} as its corpus executor, but that file does not exist`,
    );
    expect(status).toBe(1);
  });

  test('an acknowledgement pointing at a file that does not spawn fails', () => {
    const root = createFixture(() => {}, {
      [CORPUS_TEST_PATH]: MENTIONING_CORPUS_TEST,
    });

    const { status, output } = runGate(root);
    expect(output).toContain(
      `evidence check "repo-guardrails" names ${CORPUS_TEST_PATH} as its corpus executor, but that file does not name a script "npm run proof:repo-guardrails" runs while spawning a child process`,
    );
    expect(status).toBe(1);
  });

  test('an executor the resource manifest does not classify fails', () => {
    const root = createFixture(() => {}, {
      [CORPUS_TEST_PATH]: SPAWNING_CORPUS_TEST,
      [RESOURCE_MANIFEST_PATH]: EMPTY_RESOURCE_MANIFEST,
    });

    const { status, output } = runGate(root);
    expect(output).toContain(
      `evidence check "repo-guardrails" names ${CORPUS_TEST_PATH} as its corpus executor, but ${RESOURCE_MANIFEST_PATH} does not classify it as a child-process test`,
    );
    expect(status).toBe(1);
  });

  test('an acknowledgement on a non-advisory classification fails', () => {
    const root = createFixture(({ mapping, packageJson }) => {
      mapping['repo-guardrails'] = 'enforced';
      packageJson.scripts['verify:static:raw'] +=
        ' && npm run proof:repo-guardrails';
    });

    const { status, output } = runGate(root);
    expect(output).toContain(
      'evidence check "repo-guardrails" is enforced but _corpusExecution acknowledges it',
    );
    expect(status).toBe(1);
  });

  test('an unknown _corpusExecution id fails by name', () => {
    const root = createFixture(({ mapping }) => {
      mapping._corpusExecution = { 'not-a-check': 'acknowledged' };
    });

    const { status, output } = runGate(root);
    expect(output).toContain(
      'execution mapping _corpusExecution has unknown evidence-check id "not-a-check"',
    );
    expect(status).toBe(1);
  });

  test('a _corpusExecution value that is not a test file path fails', () => {
    const root = createFixture(({ mapping }) => {
      mapping._corpusExecution = { 'repo-guardrails': 'acknowledged' };
    });

    const { status, output } = runGate(root);
    expect(output).toContain(
      'execution mapping _corpusExecution."repo-guardrails" must name the repository-relative test file that runs the check, not "acknowledged"',
    );
    expect(status).toBe(1);
  });

  // The note is unchecked prose as far as the gate is concerned — it
  // validates only that `_note` is a non-empty string. It said
  // repo-guardrails "currently passes with 104 baselined violations" for as
  // long as it took station#2765 to burn the baseline down and nobody to
  // notice: right when written, wrong ever after.
  //
  // The first version of this reconciliation only matched DIGITS, and the
  // corrected note says "zero" and "EMPTY" — words. So it matched nothing,
  // and the direction that actually matters from here (the baseline grows,
  // the note still says empty) was not computed at all. It failed only on the
  // historical shape, which no longer exists on the tree.
  const WORD_COUNTS = new Map([
    ['zero', 0],
    ['no', 0],
    ['none', 0],
    ['one', 1],
    ['two', 2],
    ['three', 3],
  ]);

  /** Every violation count the note states, digits and words alike. */
  function statedViolationCounts(note: string): number[] {
    const counts: number[] = [];
    for (const [, token] of note.matchAll(
      /\b(\d+|zero|no|none|one|two|three)\s+baselined violation/gi,
    )) {
      const word = WORD_COUNTS.get(token.toLowerCase());
      counts.push(word ?? Number(token));
    }
    return counts;
  }

  /**
   * Reconcile the prose against the list, in both directions, and return the
   * reasons it does not hold. A pure function of (note, length) so the cases
   * below can drive it with a baseline the repository does not have — the
   * regression to guard against is a baseline that GROWS, and there is no way
   * to observe that against the real file, which is empty and pinned empty by
   * `proof-repo-guardrails-fail-closed.test.ts`.
   */
  function reconcileNote(note: string, baselined: number): string[] {
    const problems: string[] = [];
    const stated = statedViolationCounts(note);
    if (stated.length === 0) {
      problems.push('states no violation count at all, in digits or words');
    }
    for (const count of stated) {
      if (count !== baselined) {
        problems.push(`states ${count}; the baseline holds ${baselined}`);
      }
    }
    // The phrase and the fact, tied together. Without this a note could drop
    // its count entirely and keep asserting an empty baseline.
    const claimsEmpty = note.includes('is EMPTY');
    if (claimsEmpty && baselined !== 0) {
      problems.push(`says the baseline "is EMPTY" while it holds ${baselined}`);
    }
    if (!claimsEmpty && baselined === 0) {
      problems.push('does not say the baseline "is EMPTY" while it is');
    }
    return problems;
  }

  test('the _note reconciles against the baseline the repository has', () => {
    const note = realMapping._note as string;
    const baselined = (
      JSON.parse(
        readFileSync(
          join(repoRoot, 'scripts/proof-repo-guardrails-baseline.json'),
          'utf8',
        ),
      ).knownViolations as string[]
    ).length;

    expect(reconcileNote(note, baselined), note).toEqual([]);
    // Pin the direction the real file cannot exercise: the same note against
    // a baseline that has grown must fail. Without this the case above is
    // green for a reconciliation that computes nothing.
    expect(reconcileNote(note, 2)).not.toEqual([]);
  });

  test('the reconciliation fails on a stale note in either direction', () => {
    const emptyBaselineNote =
      'The baseline is EMPTY, so the proof passes with zero baselined violations.';
    expect(reconcileNote(emptyBaselineNote, 0)).toEqual([]);

    // Prose claims a tolerated set; the list is empty. The historical shape,
    // in words rather than the digits the first version looked for.
    expect(
      reconcileNote('The proof passes with one baselined violation.', 0).join(
        '; ',
      ),
    ).toContain('states 1; the baseline holds 0');

    // The list grew; the prose did not. This is the live risk, and the one
    // the digit-only version could not see.
    expect(reconcileNote(emptyBaselineNote, 2).join('; ')).toContain(
      'says the baseline "is EMPTY" while it holds 2',
    );
    expect(reconcileNote(emptyBaselineNote, 2).join('; ')).toContain(
      'states 0; the baseline holds 2',
    );

    // A note that grew with its baseline is fine.
    expect(
      reconcileNote('The proof passes with 2 baselined violations.', 2),
    ).toEqual([]);

    // The case only the phrase check can see: the COUNT is right and the
    // claim about the list is not. Without the iff, this reads as agreement.
    expect(
      reconcileNote(
        'The baseline is EMPTY. The proof passes with 2 baselined violations.',
        2,
      ).join('; '),
    ).toContain('says the baseline "is EMPTY" while it holds 2');

    // Silence is not agreement.
    expect(
      reconcileNote('repo-guardrails remains advisory.', 0).join('; '),
    ).toContain('states no violation count at all');
  });

  test('an advisory check reachable from a lane root fails', () => {
    const root = createFixture(({ packageJson }) => {
      packageJson.scripts['verify:static:raw'] +=
        ' && npm run veritas:fallow:advisory';
    });

    const { status, output } = runGate(root);
    expect(output).toContain(
      'evidence check "fallow-advisory" is advisory but "npm run veritas:fallow:advisory" is reachable',
    );
    expect(status).toBe(1);
  });
});
