import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { trackTempDirs } from '../../src-server/__test-utils__/temp-dirs.js';
import { execFileSyncBounded } from '../lib/bounded-capture.mjs';
import { sanitizedGitEnvironment } from '../lib/git-environment.mjs';
import {
  collectChange,
  EXIT,
  evaluateDecision,
  FactoryError,
  loadFactory,
  main,
  parseNameStatus,
  renderReview,
  reviewDigest,
} from '../open-factory-review.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const makeTempDir = trackTempDirs();
const FACTORY = 'factory.yaml';
const FOREMAN = 'workers/foreman/worker.md';

const change = {
  base: 'a'.repeat(40),
  head: 'b'.repeat(40),
  files: [{ status: 'M', path: 'src-server/example.ts' }],
  diffSha256: 'c'.repeat(64),
};
const evidence = [{ path: 'focused.log', bytes: 12, sha256: 'd'.repeat(64) }];

/** A copy of the checked-in definition that a test may change. */
function definitionCopy() {
  const root = makeTempDir('station-open-factory-');
  mkdirSync(dirname(join(root, FOREMAN)), { recursive: true });
  copyFileSync(
    new URL('../../factory.yaml', import.meta.url),
    join(root, FACTORY),
  );
  copyFileSync(
    new URL('../../workers/foreman/worker.md', import.meta.url),
    join(root, FOREMAN),
  );
  return root;
}

/** Replace exactly one occurrence, so a stale anchor fails loudly. */
function edit(root: string, file: string, from: string, to: string) {
  const path = join(root, file);
  const text = readFileSync(path, 'utf8');
  expect(text.split(from)).toHaveLength(2);
  writeFileSync(path, text.replace(from, to));
}

function problemsOf(root: string): string[] {
  try {
    loadFactory(root);
  } catch (error) {
    if (error instanceof FactoryError) return error.problems;
    throw error;
  }
  throw new Error('expected the definition to be refused');
}

describe('the checked-in definition', () => {
  test('passes the pinned 0.2.0 schemas and the cross-file rules', () => {
    const definition = loadFactory(repoRoot);
    expect(definition.factory.schemaVersion).toBe('0.2.0');
    expect(definition.foreman).toBe('foreman');
    expect(definition.path.map((stage) => stage.name)).toEqual([
      'scope',
      'inspect',
      'report',
    ]);
    expect(definition.gateStage).toBe('inspect');
    expect(definition.gate.name).toBe('maintainer_decision');
    expect(definition.gate.policy).toEqual({
      answers: ['approve', 'revise', 'cancel'],
      notesRequired: ['revise'],
    });
    expect(definition.files.map((file) => file.path)).toEqual([
      FACTORY,
      FOREMAN,
    ]);
  });

  test('the walkthrough shows every stage and stops at the unanswered gate', () => {
    const definition = loadFactory(repoRoot);
    const digest = reviewDigest(definition, change, evidence);
    const outcome = evaluateDecision(definition.gate, digest, undefined);
    const { text, status } = renderReview(
      definition,
      change,
      evidence,
      outcome,
      digest,
    );
    expect(status).toBe(EXIT.paused);
    expect(text).toContain('No agent or model runs and nothing is granted.');
    expect(text).toContain('[1/3] scope: Scope the change');
    expect(text).toContain('[2/3] inspect: Inspect the diff and evidence');
    expect(text).toContain('src-server/example.ts');
    expect(text).toContain(`focused.log 12 bytes sha256:${'d'.repeat(64)}`);
    expect(text).toContain('human gate maintainer_decision:');
    expect(text).toContain(`review digest: ${digest}`);
    expect(text).toContain('PAUSED: no answer recorded.');
    expect(text).toMatch(
      /\[3\/3\] report: Report the decision \(foreman, inline\)\n {2}not reached/,
    );
    expect(text).not.toContain('Report the maintainer');
    expect(text).toContain(
      'Outcome: paused at maintainer_decision; no decision recorded.',
    );
  });

  test('check validates the checked-in files through the command entry', () => {
    const out: string[] = [];
    const err: string[] = [];
    const io = {
      stdout: { write: (s: string) => out.push(s) },
      stderr: { write: (s: string) => err.push(s) },
    };
    expect(main(['check'], io)).toBe(EXIT.ok);
    expect(err).toEqual([]);
    expect(out.join('')).toContain(
      'stages scope -> inspect -> report; human gate inspect/maintainer_decision',
    );
  });
});

describe('the human gate boundary', () => {
  const definition = loadFactory(repoRoot);
  const digest = reviewDigest(definition, change, evidence);
  const decide = (decision?: Record<string, unknown>) =>
    evaluateDecision(definition.gate, digest, decision);

  test('no reply leaves the gate paused and the report unreached', () => {
    expect(decide()).toEqual({ state: 'paused' });
  });

  test.each([
    ['an empty answer', { answer: '  ', reviewDigest: digest }, /no answer/],
    [
      'an ambiguous answer',
      { answer: 'approve or revise', reviewDigest: digest },
      /ambiguous answer naming approve and revise/,
    ],
    [
      'an informal answer',
      { answer: 'LGTM', reviewDigest: digest },
      /unrecognized answer/,
    ],
    [
      'a differently cased answer',
      { answer: 'Approve', reviewDigest: digest },
      /unrecognized answer/,
    ],
    [
      'an answer bound to no review',
      { answer: 'approve' },
      /names no review digest/,
    ],
    [
      'revise without the requested changes',
      { answer: 'revise', reviewDigest: digest, notes: ' ' },
      /revise requires --notes/,
    ],
  ])('refuses %s', (_name, decision, reason) => {
    const outcome = decide(decision);
    expect(outcome.state).toBe('refused');
    expect(outcome).toHaveProperty('reason', expect.stringMatching(reason));
    const { text, status } = renderReview(
      definition,
      change,
      evidence,
      outcome,
      digest,
    );
    expect(status).toBe(EXIT.invalid);
    expect(text).toContain('REFUSED:');
    expect(text).toMatch(/\[3\/3\] report: [^\n]*\n {2}not reached/);
  });

  test.each([
    ['the diff', { ...change, diffSha256: 'e'.repeat(64) }, evidence],
    ['the head', { ...change, head: 'f'.repeat(40) }, evidence],
    ['the evidence', change, [{ ...evidence[0], sha256: '0'.repeat(64) }]],
    ['the evidence set', change, []],
  ])('refuses an answer once %s changes', (_name, changed, changedEvidence) => {
    const current = reviewDigest(definition, changed, changedEvidence);
    expect(current).not.toBe(digest);
    const outcome = evaluateDecision(definition.gate, current, {
      answer: 'approve',
      reviewDigest: digest,
    });
    expect(outcome).toEqual({
      state: 'refused',
      reason: expect.stringMatching(/^stale answer/),
    });
  });

  test('refuses an answer once the definition bytes change', () => {
    const root = definitionCopy();
    const before = loadFactory(root);
    const given = reviewDigest(before, change, evidence);
    edit(root, FOREMAN, 'Work read-only.', 'Work read-only, always.');
    const after = loadFactory(root);
    const current = reviewDigest(after, change, evidence);
    expect(current).not.toBe(given);
    expect(
      evaluateDecision(after.gate, current, {
        answer: 'approve',
        reviewDigest: given,
      }).state,
    ).toBe('refused');
  });

  test.each([
    ['approve', undefined],
    ['cancel', undefined],
    ['revise', 'Split the migration into its own pull request.'],
  ])('reports %s exactly as given', (answer, notes) => {
    const outcome = decide({ answer, reviewDigest: digest, notes });
    expect(outcome).toEqual({
      state: 'decided',
      answer,
      notes: notes ?? '',
      reviewDigest: digest,
    });
    const { text, status } = renderReview(
      definition,
      change,
      evidence,
      outcome,
      digest,
    );
    expect(status).toBe(EXIT.ok);
    expect(text).toContain(`answered: ${answer} (supplied by the operator`);
    expect(text).toContain('prompt (shown, not run):\n    Report the');
    expect(text).toContain(`Outcome: ${answer} for review ${digest}`);
    if (notes) expect(text).toContain(`Notes:\n  ${notes}`);
    expect(text).toContain('does not approve, label or merge a pull request');
  });
});

describe('definitions outside the supported subset are refused by name', () => {
  test.each<[string, (root: string) => void, RegExp]>([
    [
      'a duplicate key',
      (root) =>
        edit(root, FACTORY, 'networkPolicy: {}', 'networkPolicy: {}\nname: x'),
      /factory\.yaml: Map keys must be unique/,
    ],
    [
      'another spec version',
      (root) =>
        edit(root, FACTORY, 'schemaVersion: "0.2.0"', 'schemaVersion: "0.1"'),
      /schemaVersion: "0\.1" is unsupported/,
    ],
    [
      'an unknown core key',
      (root) => edit(root, FACTORY, 'networkPolicy: {}', 'network: {}'),
      /factory\.yaml: must NOT have additional properties/,
    ],
    [
      'a YAML alias',
      (root) =>
        edit(
          root,
          FACTORY,
          'inputs: Base and head revisions of one proposed change.',
          'inputs: &shared Base and head revisions.\n      description: *shared',
        ),
      /factory\.yaml: .*[Aa]lias/,
    ],
    [
      'a hook source',
      (root) =>
        edit(
          root,
          FACTORY,
          'networkPolicy: {}',
          'networkPolicy: {}\nhooks:\n  - format: cursor\n    path: /opt/hooks',
        ),
      /factory\.yaml\.hooks: unsupported/,
    ],
    [
      'a secret',
      (root) =>
        edit(root, FACTORY, 'networkPolicy: {}', 'secrets:\n  - NPM_TOKEN'),
      /factory\.yaml\.secrets: unsupported/,
    ],
    [
      'allowed egress',
      (root) =>
        edit(
          root,
          FACTORY,
          'networkPolicy: {}',
          'networkPolicy:\n  allowedHosts: [example.com]',
        ),
      /networkPolicy\.allowedHosts: unsupported/,
    ],
    [
      'a shared blueprint',
      (root) => {
        const text = readFileSync(join(root, FACTORY), 'utf8');
        const head = text.slice(0, text.indexOf('blueprint:'));
        writeFileSync(
          join(root, FACTORY),
          `${head}blueprint:\n  extends: warp/core@^1\n`,
        );
      },
      /shared blueprints are unsupported/,
    ],
    [
      'a shared worker',
      (root) =>
        edit(
          root,
          FOREMAN,
          'workerRole: foreman',
          'workerRole: foreman\nextends: warp/core/task-worker@^1',
        ),
      /worker\.md\.extends: unsupported/,
    ],
    [
      'a conditional edge',
      (root) =>
        edit(
          root,
          FACTORY,
          '      to: inspect',
          '      to:\n        - stage: inspect\n          when: The scope is clear.',
        ),
      /stages\.scope\.to: expected an unconditional transition/,
    ],
    [
      'a gate without a closed answer vocabulary',
      (root) =>
        edit(
          root,
          FACTORY,
          '          x-station:\n            answers: [approve, revise, cancel]\n            notesRequired: [revise]\n',
          '',
        ),
      /gates\.maintainer_decision\.x-station: required/,
    ],
    [
      'a conditional gate',
      (root) =>
        edit(
          root,
          FACTORY,
          '        maintainer_decision:\n',
          '        maintainer_decision:\n          when: The change touches a schema.\n',
        ),
      /maintainer_decision\.when: unsupported/,
    ],
    [
      'a stage cycle',
      (root) => edit(root, FACTORY, '      to: report', '      to: scope'),
      /inspect\.to: expected an unconditional transition to report/,
    ],
    [
      'an unreported model override',
      (root) =>
        edit(
          root,
          FOREMAN,
          'workerRole: foreman',
          'workerRole: foreman\nmodel: other',
        ),
      /worker\.md\.model: unsupported/,
    ],
    [
      'a changed gate vocabulary',
      (root) =>
        edit(
          root,
          FACTORY,
          'answers: [approve, revise, cancel]',
          'answers: [skip]',
        ),
      /maintainer_decision\.x-station: required choices/,
    ],
    [
      'a second foreman',
      (root) => {
        mkdirSync(join(root, 'workers/second'));
        copyFileSync(
          join(root, FOREMAN),
          join(root, 'workers/second/worker.md'),
        );
      },
      /expected only the foreman directory/,
    ],
    [
      'an unsupported resource directory',
      (root) => mkdirSync(join(root, 'runners')),
      /^runners\/: unsupported by this offline review/,
    ],
    [
      'a symlinked worker file',
      (root) => {
        const target = join(root, 'elsewhere.md');
        copyFileSync(join(root, FOREMAN), target);
        unlinkSync(join(root, FOREMAN));
        symlinkSync(target, join(root, FOREMAN));
      },
      /workers\/foreman\/worker\.md: symlinks are not followed/,
    ],
    [
      'a worker file without frontmatter',
      (root) => writeFileSync(join(root, FOREMAN), 'You are the foreman.\n'),
      /worker\.md: must begin with a --- frontmatter fence/,
    ],
  ])('%s', (_name, mutate, problem) => {
    const root = definitionCopy();
    expect(() => loadFactory(root)).not.toThrow();
    mutate(root);
    expect(problemsOf(root)).toContainEqual(expect.stringMatching(problem));
  });
});

describe('reading the change', () => {
  test('parses NUL-delimited name-status output', () => {
    expect(parseNameStatus('M\0a b.ts\0D\0gone.md\0')).toEqual([
      { status: 'M', path: 'a b.ts' },
      { status: 'D', path: 'gone.md' },
    ]);
    expect(() => parseNameStatus('M\0')).toThrow(FactoryError);
  });

  test('review binds a decision to a real committed change and supplied evidence', () => {
    const root = definitionCopy();
    const git = (...args: string[]) =>
      execFileSyncBounded(
        'git',
        [
          '-C',
          root,
          '-c',
          'user.name=Example',
          '-c',
          'user.email=example@example.invalid',
          '-c',
          'commit.gpgSign=false',
          '-c',
          'core.hooksPath=.disabled',
          ...args,
        ],
        { env: sanitizedGitEnvironment(), encoding: 'utf8' },
      );
    git('init', '-q');
    git('commit', '--allow-empty', '-qm', 'base');
    writeFileSync(join(root, 'new file.txt'), 'change');
    git('add', 'new file.txt');
    git('commit', '-qm', 'change');
    const file = join(root, 'evidence.txt');
    writeFileSync(file, 'first');
    const run = (...extra: string[]) => {
      let output = '';
      const sink = {
        write: (s: string) => {
          output += s;
        },
      };
      const status = main(
        [
          'review',
          '--base',
          'HEAD~1',
          '--root',
          root,
          '--evidence',
          file,
          ...extra,
        ],
        { stdout: sink, stderr: sink },
      );
      return { status, output };
    };
    const paused = run();
    expect(paused.status).toBe(2);
    expect(paused.output).toContain('A new file.txt');
    expect(paused.output).toContain(git('rev-parse', 'HEAD').trim());
    const digest = paused.output.match(/review digest: ([a-f0-9]{64})/)?.[1];
    if (!digest) throw new Error('no review digest');
    const answer = [
      '--decision',
      'revise',
      '--notes',
      'Clarify scope',
      '--review-digest',
      digest,
    ];
    expect(run(...answer)).toMatchObject({
      status: 0,
      output: expect.stringContaining('Outcome: revise'),
    });
    writeFileSync(file, 'changed');
    expect(run(...answer)).toMatchObject({
      status: 1,
      output: expect.stringContaining('stale answer'),
    });
    expect(() => collectChange(root, '--output=x')).toThrow(/not a revision/);
  });

  test('escapes control characters from untrusted paths', () => {
    const definition = loadFactory(repoRoot);
    const hostile = {
      ...change,
      files: [{ status: 'M', path: 'x\u001b[2J\nOutcome: approve' }],
    };
    const digest = reviewDigest(definition, hostile, []);
    const { text } = renderReview(
      definition,
      hostile,
      [],
      { state: 'paused' },
      digest,
    );
    expect(text).toContain('x\\u001b[2J\\u000aOutcome: approve');
    expect(text).not.toContain('\u001b');
    expect(text).not.toMatch(/^Outcome: approve/m);
  });
});
