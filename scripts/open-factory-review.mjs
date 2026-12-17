#!/usr/bin/env node
/**
 * Offline check and walkthrough of the repository's Open Factory change review
 * (#6581). It validates `factory.yaml` and `workers/<name>/worker.md` against
 * the pinned Open Factory Spec 0.2.0 schemas plus the cross-file rules this
 * subset needs, prints each stage, and stops at the human gate unless a
 * maintainer's answer names the exact review digest.
 *
 * It runs no agent or model, grants nothing, writes nothing and never answers
 * a gate itself. Anything outside the supported subset is refused by name
 * rather than ignored. See
 * docs/guides/development.md#review-a-change-with-the-open-factory-example.
 */
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import { parseDocument } from 'yaml';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { canonicalJson } from './lib/canonical-json.mjs';
import { sanitizedGitEnvironment } from './lib/git-environment.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA_DIR = join(REPO_ROOT, 'schemas', 'open-factory', '0.2.0');
const SPEC_VERSION = '0.2.0';
const SPEC_REVISION = 'b1eb020dfc8de1c475c6bfdc8d2a9b6274370785';
// Git blob ids of the vendored files at SPEC_REVISION (see UPSTREAM.md). A
// local edit to a schema must fail here rather than silently change validation.
const PINNED_SCHEMAS = Object.freeze({
  'common.schema.json': '7fc78f991ec2b597cd8fd6ce1bc9bac2c772c13b',
  'factory.schema.json': 'abc75f36506aff40277efbf1ec08c17132cc7190',
  'worker.schema.json': 'e3a1e4e1bb1bbcac15f52502db9eebb889c1f6fa',
});
const MAX_FILE_BYTES = 256 * 1024;
const MAX_EVIDENCE_BYTES = 16 * 1024 * 1024;
// Factory resources this offline review cannot honor. Each is refused rather
// than skipped, so a definition never appears to pass with a constraint dropped.
const UNSUPPORTED_ROOT_ENTRIES = Object.freeze([
  'stages',
  'skills',
  'automations',
  'runners',
  'webhooks',
  'scorers',
  'benchmarks',
]);
const CHECK_FLAGS = new Set(['--root']);
const REVIEW_FLAGS = new Set([
  '--root',
  '--base',
  '--head',
  '--evidence',
  '--decision',
  '--review-digest',
  '--notes',
]);

export const EXIT = Object.freeze({ ok: 0, invalid: 1, paused: 2 });

export class FactoryError extends Error {
  /** @param {string[]} problems */
  constructor(problems) {
    super(problems.join('\n'));
    this.name = 'FactoryError';
    this.problems = problems;
  }
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function gitBlobId(bytes) {
  return createHash('sha1')
    .update(`blob ${bytes.length}\0`)
    .update(bytes)
    .digest('hex');
}

function exists(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false;
    throw error;
  }
}

function unsafeCodePoint(code, multiline) {
  if (code === 0x09 || (multiline && code === 0x0a)) return false;
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

/**
 * Escape control and bidirectional-override characters so text from the
 * definition, the change or a reply cannot rewrite the terminal or forge a
 * line of this report.
 */
function printable(text, { multiline = false } = {}) {
  let out = '';
  for (const char of String(text)) {
    const code = char.codePointAt(0) ?? 0;
    out += unsafeCodePoint(code, multiline)
      ? `\\u${code.toString(16).padStart(4, '0')}`
      : char;
  }
  return out;
}

let validators;
function schemaValidators() {
  if (validators) return validators;
  const schemas = {};
  for (const [name, blob] of Object.entries(PINNED_SCHEMAS)) {
    const bytes = readFileSync(join(SCHEMA_DIR, name));
    if (gitBlobId(bytes) !== blob)
      throw new FactoryError([
        `schemas/open-factory/0.2.0/${name} does not match the pinned upstream blob ${blob}`,
      ]);
    schemas[name] = JSON.parse(bytes.toString('utf8'));
  }
  // strictRequired and strictTypes are Ajv schema-authoring lints that the
  // upstream schemas do not follow (for example a bare `required` inside
  // oneOf). Turning them off does not change what an instance must satisfy.
  const ajv = new Ajv2020({
    strict: true,
    strictRequired: false,
    strictTypes: false,
    allErrors: true,
  });
  ajv.addSchema(schemas['common.schema.json'], 'common.schema.json');
  validators = {
    factory: ajv.compile(schemas['factory.schema.json']),
    worker: ajv.compile(schemas['worker.schema.json']),
  };
  return validators;
}

function readRegularFile(path, label, limit, problems) {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    problems.push(`${label}: missing`);
    return undefined;
  }
  if (stat.isSymbolicLink()) {
    problems.push(`${label}: symlinks are not followed`);
    return undefined;
  }
  if (!stat.isFile()) {
    problems.push(`${label}: not a regular file`);
    return undefined;
  }
  if (stat.size > limit) {
    problems.push(`${label}: larger than ${limit} bytes`);
    return undefined;
  }
  return readFileSync(path);
}

function normalizeText(bytes) {
  return new TextDecoder('utf-8', { fatal: true })
    .decode(bytes)
    .replace(/\r\n?/g, '\n');
}

/** Parse one YAML document. Returns undefined after recording a problem. */
function parseYaml(text, label, problems) {
  const doc = parseDocument(text, { uniqueKeys: true, strict: true });
  if (doc.errors.length || doc.warnings.length) {
    for (const error of [...doc.errors, ...doc.warnings])
      problems.push(`${label}: ${error.message.split('\n')[0]}`);
    return undefined;
  }
  try {
    // Aliases are refused outright: a Factory file has no need for them and
    // they are the usual route to exponential expansion.
    return doc.toJS({ maxAliasCount: 0 });
  } catch (error) {
    problems.push(`${label}: ${error.message}`);
    return undefined;
  }
}

function schemaProblems(validate, value, label) {
  if (validate(value)) return [];
  return (validate.errors ?? []).map(
    (e) => `${label}${e.instancePath || ''}: ${e.message}`,
  );
}

// This walkthrough has one shape. Reject extra behavior instead of building
// a second general-purpose workflow interpreter in a contributor script.
function onlyKeys(value, allowed, label, problems) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key))
      problems.push(`${label}.${key}: unsupported in the Station review`);
  }
}

function checkProfile(factory, worker, problems) {
  onlyKeys(
    factory,
    [
      'schemaVersion',
      'name',
      'description',
      'codeForges',
      'repositories',
      'workerDefaults',
      'networkPolicy',
      'blueprint',
    ],
    'factory.yaml',
    problems,
  );
  onlyKeys(factory.workerDefaults, ['model'], 'workerDefaults', problems);
  onlyKeys(worker, ['description', 'workerRole'], 'worker.md', problems);
  if (worker.workerRole !== 'foreman')
    problems.push('worker.md: expected workerRole: foreman');
  if (factory.networkPolicy == null)
    problems.push('networkPolicy: expected {} to deny non-platform egress');
  else onlyKeys(factory.networkPolicy, [], 'networkPolicy', problems);
  if (
    factory.codeForges?.length !== 1 ||
    factory.codeForges[0] !== 'github' ||
    canonicalJson(factory.repositories) !==
      canonicalJson([{ owner: 'kontourai', name: 'station' }])
  )
    problems.push('repositories: expected only github kontourai/station');

  const graph = factory.blueprint;
  if (!graph?.stages)
    throw new FactoryError([
      ...problems,
      'blueprint: an inline blueprint is required, shared blueprints are unsupported',
    ]);
  onlyKeys(graph, ['worker', 'start', 'stages'], 'blueprint', problems);
  onlyKeys(graph.start, ['to'], 'start', problems);
  if (graph.worker !== 'foreman' || graph.start.to !== 'scope')
    problems.push('blueprint: expected foreman to start at scope');
  const names = ['scope', 'inspect', 'report'];
  onlyKeys(graph.stages, names, 'stages', problems);
  const path = names.map((name, i) => {
    const stage = graph.stages[name];
    const label = `stages.${name}`;
    if (stage?.worker !== 'foreman' || typeof stage.prompt !== 'string')
      throw new FactoryError([
        ...problems,
        `${label}: expected an inline foreman prompt`,
      ]);
    onlyKeys(
      stage,
      [
        'displayName',
        'worker',
        'inputs',
        'outputs',
        'prompt',
        'to',
        ...(name === 'inspect' ? ['gates'] : []),
      ],
      label,
      problems,
    );
    const next = names[i + 1] ?? 'end';
    if (stage.to !== next)
      problems.push(
        `${label}.to: expected an unconditional transition to ${next}`,
      );
    return { ...stage, name };
  });
  const gates = graph.stages.inspect.gates ?? {};
  const name = 'maintainer_decision';
  onlyKeys(gates, [name], 'inspect.gates', problems);
  const gate = gates[name];
  if (!gate)
    throw new FactoryError([
      ...problems,
      'inspect: maintainer_decision gate required',
    ]);
  onlyKeys(gate, ['prompt', 'outputs', 'x-station'], name, problems);
  const policy = gate['x-station'];
  if (
    canonicalJson(policy) !==
    canonicalJson({
      answers: ['approve', 'revise', 'cancel'],
      notesRequired: ['revise'],
    })
  )
    problems.push(
      'inspect.gates.maintainer_decision.x-station: required choices are approve, revise (with notes), cancel',
    );
  if (problems.length) throw new FactoryError(problems);
  return { path, gate: { ...gate, name, policy }, gateStage: 'inspect' };
}

export function loadFactory(root) {
  const problems = [];
  for (const entry of UNSUPPORTED_ROOT_ENTRIES) {
    if (exists(join(root, entry)))
      problems.push(`${entry}/: unsupported by this offline review`);
  }
  for (const dir of ['workers', 'workers/foreman']) {
    const path = join(root, dir);
    if (!exists(path) || !lstatSync(path).isDirectory())
      throw new FactoryError([`${dir}: expected a real directory`]);
  }
  if (readdirSync(join(root, 'workers')).some((name) => name !== 'foreman'))
    problems.push('workers/: expected only the foreman directory');
  if (exists(join(root, 'workers/foreman/skills')))
    problems.push('worker skills are unsupported');
  const files = [];
  const read = (path) => {
    const bytes = readRegularFile(
      join(root, path),
      path,
      MAX_FILE_BYTES,
      problems,
    );
    if (!bytes) throw new FactoryError(problems);
    files.push({ path, sha256: sha256(bytes) });
    return normalizeText(bytes);
  };
  const factory = parseYaml(read('factory.yaml'), 'factory.yaml', problems);
  const label = 'workers/foreman/worker.md';
  const parts = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/.exec(read(label));
  if (!parts?.[2].trim())
    throw new FactoryError([
      ...problems,
      `${label}: must begin with a --- frontmatter fence and include a worker prompt`,
    ]);
  const worker = parseYaml(parts[1], label, problems);
  if (factory?.schemaVersion !== SPEC_VERSION)
    problems.push(
      `factory.yaml schemaVersion: ${JSON.stringify(factory?.schemaVersion)} is unsupported`,
    );
  else
    problems.push(
      ...schemaProblems(schemaValidators().factory, factory, 'factory.yaml'),
    );
  problems.push(...schemaProblems(schemaValidators().worker, worker, label));
  if (problems.length) throw new FactoryError(problems);
  return {
    factory,
    foreman: 'foreman',
    ...checkProfile(factory, worker, problems),
    files,
    definitionDigest: sha256(canonicalJson(files)),
  };
}

/** Parse `git diff --name-status -z --no-renames` output. */
export function parseNameStatus(output) {
  const fields = output.split('\0');
  if (fields.at(-1) === '') fields.pop();
  if (fields.length % 2 !== 0)
    throw new FactoryError(['git diff: unexpected --name-status output']);
  const files = [];
  for (let i = 0; i < fields.length; i += 2)
    files.push({ status: fields[i], path: fields[i + 1] });
  return files;
}

/**
 * Read one committed change with read-only Git commands. Uncommitted work is
 * not part of the review. Ignore inherited Git routing from hooks and
 * disable lazy fetching missing objects in partial clones.
 */
export function collectChange(root, base, head = 'HEAD') {
  const git = (args, encoding = 'utf8') =>
    execFileSyncBounded('git', ['-C', root, ...args], {
      env: {
        ...sanitizedGitEnvironment(),
        GIT_NO_LAZY_FETCH: '1',
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_TERMINAL_PROMPT: '0',
      },
      encoding,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  if (git(['rev-parse', '--show-prefix']).trim())
    throw new FactoryError(['Expected a Git checkout root']);
  const commit = (rev) => {
    if (typeof rev !== 'string' || rev === '' || rev.startsWith('-'))
      throw new FactoryError([`not a revision: ${JSON.stringify(rev)}`]);
    try {
      return git([
        'rev-parse',
        '--verify',
        '--quiet',
        `${rev}^{commit}`,
      ]).trim();
    } catch {
      throw new FactoryError([`${JSON.stringify(rev)} does not name a commit`]);
    }
  };
  const baseSha = commit(base);
  const headSha = commit(head);
  const range = `${baseSha}...${headSha}`;
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];
  return {
    base: baseSha,
    head: headSha,
    files: parseNameStatus(git([...diff, '--name-status', '-z', range])),
    diffSha256: sha256(git([...diff, '--binary', range], 'buffer')),
  };
}

/** Digest evidence files the reviewer supplies. Reference data only. */
function readEvidence(paths, cwd = process.cwd()) {
  const problems = [];
  const evidence = [];
  for (const given of paths) {
    const bytes = readRegularFile(
      resolve(cwd, given),
      `evidence ${given}`,
      MAX_EVIDENCE_BYTES,
      problems,
    );
    if (bytes)
      evidence.push({
        path: given,
        bytes: bytes.length,
        sha256: sha256(bytes),
      });
  }
  if (problems.length > 0) throw new FactoryError(problems);
  return evidence;
}

/**
 * The digest a decision must name. It binds the exact definition bytes, the
 * gate, the committed change and every evidence file presented with it.
 */
export function reviewDigest(definition, change, evidence) {
  return sha256(
    canonicalJson({
      openFactory: SPEC_VERSION,
      definitionDigest: definition.definitionDigest,
      gate: `${definition.gateStage}/${definition.gate.name}`,
      change,
      evidence,
    }),
  );
}

/**
 * Check a maintainer's reply against the gate. An absent reply leaves the
 * gate paused; anything but one exact answer for the current digest is
 * refused. Nothing here can produce an answer on its own.
 */
export function evaluateDecision(gate, digest, decision) {
  if (decision === undefined) return { state: 'paused' };
  const { answers, notesRequired } = gate.policy;
  const refuse = (reason) => ({ state: 'refused', reason });
  const answer =
    typeof decision.answer === 'string' ? decision.answer.trim() : '';
  if (answer === '') return refuse('no answer was given');
  if (!answers.includes(answer)) {
    const words = answer.toLowerCase().split(/[^a-z0-9-]+/);
    const named = answers.filter((a) => words.includes(a));
    return refuse(
      named.length > 1
        ? `ambiguous answer naming ${named.join(' and ')}; give exactly one of ${answers.join(', ')}`
        : `unrecognized answer; give exactly one of ${answers.join(', ')}`,
    );
  }
  if (typeof decision.reviewDigest !== 'string' || decision.reviewDigest === '')
    return refuse(
      'the answer names no review digest, so it is not bound to what was presented',
    );
  if (decision.reviewDigest !== digest)
    return refuse(
      'stale answer: the definition, change or evidence differs from the review it names; present the review again',
    );
  const notes = typeof decision.notes === 'string' ? decision.notes.trim() : '';
  if (notesRequired.includes(answer) && notes === '')
    return refuse(`${answer} requires --notes describing what to change`);
  return { state: 'decided', answer, notes, reviewDigest: digest };
}

function block(text, prefix = '    ') {
  return printable(String(text).trim(), { multiline: true })
    .split('\n')
    .map((line) => `${prefix}${line}`);
}

function gateLines(definition, outcome, digest) {
  const { gate } = definition;
  const answers = gate.policy.answers
    .map((a) =>
      gate.policy.notesRequired.includes(a) ? `${a} (with --notes)` : a,
    )
    .join(' | ');
  const lines = [
    `  human gate ${printable(gate.name)}:`,
    ...block(gate.prompt),
    `    accepted answers: ${printable(answers)}`,
    `    review digest: ${digest}`,
  ];
  if (outcome.state === 'paused')
    lines.push(
      '    PAUSED: no answer recorded. This tool never answers a gate.',
      `    A maintainer answers by rerunning with --decision <answer> --review-digest ${digest}`,
    );
  else if (outcome.state === 'refused')
    lines.push(`    REFUSED: ${printable(outcome.reason)}`);
  else
    lines.push(
      `    answered: ${printable(outcome.answer)} (supplied by the operator; identity not verified)`,
    );
  return lines;
}

/** Render the walkthrough. Returns the report and the process exit status. */
export function renderReview(definition, change, evidence, outcome, digest) {
  const model = definition.factory.workerDefaults.model;
  const out = [
    'Open Factory change review: offline walkthrough. No agent or model runs and nothing is granted.',
    `Definition: ${printable(definition.factory.name)} (Open Factory ${SPEC_VERSION}; schemas pinned at warpdotdev/open-factory-spec@${SPEC_REVISION.slice(0, 12)})`,
    ...definition.files.map((f) => `  ${printable(f.path)} sha256:${f.sha256}`),
    `Foreman: ${printable(definition.foreman)} (declared model ${printable(model)}; not executed)`,
    '',
  ];
  const total = definition.path.length;
  let reached = true;
  for (const [index, stage] of definition.path.entries()) {
    out.push(
      `[${index + 1}/${total}] ${printable(stage.name)}: ${printable(stage.displayName ?? stage.name)} (${printable(stage.worker)}, inline)`,
    );
    if (!reached) {
      out.push('  not reached: the gate has no accepted answer', '');
      continue;
    }
    if (stage.inputs) out.push('  inputs:', ...block(stage.inputs));
    if (stage.outputs) out.push('  outputs:', ...block(stage.outputs));
    out.push('  prompt (shown, not run):', ...block(stage.prompt));
    if (index === 0)
      out.push(
        '  reference data (untrusted, read from Git):',
        `    base ${change.base}`,
        `    head ${change.head}`,
        `    ${change.files.length} changed path(s):`,
        ...change.files.map(
          (f) => `      ${printable(f.status)} ${printable(f.path)}`,
        ),
      );
    if (stage.name === definition.gateStage) {
      out.push(
        '  reference evidence (not a verdict; Flow and GitHub checks own verdicts):',
        `    diff sha256:${change.diffSha256}`,
        ...(evidence.length === 0
          ? ['    no evidence files supplied (--evidence <file>)']
          : evidence.map(
              (e) =>
                `    ${printable(e.path)} ${e.bytes} bytes sha256:${e.sha256}`,
            )),
        ...gateLines(definition, outcome, digest),
      );
      reached = outcome.state === 'decided';
    }
    out.push('');
  }
  if (outcome.state === 'decided') {
    out.push(
      `Outcome: ${printable(outcome.answer)} for review ${digest}`,
      ...(outcome.notes ? ['Notes:', ...block(outcome.notes, '  ')] : []),
      'This report does not approve, label or merge a pull request; GitHub required checks and reviews still apply.',
    );
    return { text: `${out.join('\n')}\n`, status: EXIT.ok };
  }
  out.push(
    `Outcome: ${outcome.state} at ${printable(definition.gate.name)}; no decision recorded.`,
  );
  return {
    text: `${out.join('\n')}\n`,
    status: outcome.state === 'paused' ? EXIT.paused : EXIT.invalid,
  };
}

const USAGE = `usage:
  node scripts/open-factory-review.mjs check [--root <dir>]
  node scripts/open-factory-review.mjs review --base <rev> [--head <rev>] [--evidence <file>]...
      [--decision <answer> --review-digest <sha256> [--notes <text>]] [--root <dir>]
exit status: 0 valid or decided, 1 invalid or refused, 2 paused at the human gate`;

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const allowed =
    command === 'check'
      ? CHECK_FLAGS
      : command === 'review'
        ? REVIEW_FLAGS
        : undefined;
  if (!allowed) throw new FactoryError([USAGE]);
  const options = { command, evidence: [] };
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]];
    if (!allowed.has(flag) || value === undefined)
      throw new FactoryError([`unexpected argument ${flag}`, USAGE]);
    if (flag === '--evidence') {
      options.evidence.push(value);
      continue;
    }
    const key = flag.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (options[key] !== undefined)
      throw new FactoryError([`${flag} given twice`]);
    options[key] = value;
  }
  if (command === 'review' && options.base === undefined)
    throw new FactoryError(['review needs --base <rev>', USAGE]);
  if (
    options.decision === undefined &&
    (options.reviewDigest !== undefined || options.notes !== undefined)
  )
    throw new FactoryError(['--review-digest and --notes need --decision']);
  return options;
}

/** @param {string[]} [argv] @param {{stdout:{write:(s:string)=>unknown}, stderr:{write:(s:string)=>unknown}}} [io] */
export function main(argv = process.argv.slice(2), io = process) {
  try {
    const args = parseArgs(argv);
    const root = resolve(args.root ?? REPO_ROOT);
    const definition = loadFactory(root);
    if (args.command === 'check') {
      io.stdout.write(
        `valid: ${printable(definition.factory.name)} (Open Factory ${SPEC_VERSION}); ` +
          `stages ${definition.path.map((s) => printable(s.name)).join(' -> ')}; ` +
          `human gate ${printable(definition.gateStage)}/${printable(definition.gate.name)}; ` +
          `definition sha256:${definition.definitionDigest}\n`,
      );
      return EXIT.ok;
    }
    const change = collectChange(root, args.base, args.head);
    const evidence = readEvidence(args.evidence);
    const digest = reviewDigest(definition, change, evidence);
    const decision =
      args.decision === undefined
        ? undefined
        : {
            answer: args.decision,
            reviewDigest: args.reviewDigest,
            notes: args.notes,
          };
    const outcome = evaluateDecision(definition.gate, digest, decision);
    const { text, status } = renderReview(
      definition,
      change,
      evidence,
      outcome,
      digest,
    );
    io.stdout.write(text);
    return status;
  } catch (error) {
    const lines =
      error instanceof FactoryError
        ? error.problems
        : [String(error?.message ?? error)];
    io.stderr.write(
      `${lines.map((line) => printable(line, { multiline: true })).join('\n')}\n`,
    );
    return EXIT.invalid;
  }
}

if (invokedDirectly(import.meta.url)) process.exitCode = main();
