#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript-api';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { mergeBaseWith, resolveRef } from './lib/git-ref.mjs';
import { isTestPath, trackedFiles } from './lib/hygiene/source-text.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const BASELINE = 'scripts/source-size-baseline.json';
const GUIDE =
  'https://github.com/kontourai/station/blob/main/docs/guides/testing.md#source-size-ratchet';
const SEPARATOR = ' > ';
const GIT_OPTIONS = { encoding: 'utf8', windowsHide: true };
const LIMITS = { files: 1000, functions: 700 };
const ROOT = /^(?:src-ui\/src|src-server)\//;
const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const STYLESHEET = /\.(?:css|scss)$/;
const EXCLUDED_DIRECTORY =
  /\/(?:__fixtures__|__generated__|generated|test|tests|e2e)\//;
const GENERATED_NAME = /[.-](?:generated|gen)\.[^/]+$/;
const LEADING_COMMENTS = /^(?:\s|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)*/;
const GENERATED_HEADER =
  /^[ \t]*(?:\/\/|\/\*+|\*)[ \t]*(?:@generated\b|generated (?:by|from)\b|code generated\b|auto[ -]?generated\b|this file (?:is|was) (?:automatically )?generated\b)/im;
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/;

function readSource(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

function bindingName(node, source) {
  const { parent } = node;
  if (
    ts.isVariableDeclaration(parent) ||
    ts.isPropertyAssignment(parent) ||
    ts.isPropertyDeclaration(parent)
  )
    return parent.name.getText(source);
  if (
    ts.isBinaryExpression(parent) &&
    parent.right === node &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  )
    return parent.left.getText(source);
}

function functionName(node, source) {
  const binding = bindingName(node, source);
  if (binding) return binding;
  if (node.name) {
    const name = node.name.getText(source);
    if (ts.isGetAccessorDeclaration(node)) return `get ${name}`;
    if (ts.isSetAccessorDeclaration(node)) return `set ${name}`;
    return name;
  }
  if (ts.isConstructorDeclaration(node)) return 'constructor';
  const { parent } = node;
  if (ts.isCallExpression(parent)) {
    const callee = parent.expression.getText(source);
    const [first] = parent.arguments;
    const call = ts.isStringLiteralLike(first)
      ? `${callee}(${JSON.stringify(first.text)})`
      : callee;
    const callback = `${call} callback ${parent.arguments.indexOf(node) + 1}`;
    const result = bindingName(parent, source);
    return result ? `${result} (${callback})` : callback;
  }
  return '<anonymous>';
}

function scanFunctions(path, text, functions) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) {
    const diagnostic = source.parseDiagnostics[0];
    const { line } = source.getLineAndCharacterOfPosition(diagnostic.start);
    const message = ts.flattenDiagnosticMessageText(
      diagnostic.messageText,
      ' ',
    );
    throw new Error(`Cannot measure ${path}:${line + 1} — ${message}`);
  }
  const byName = new Map();
  function visit(node, scope) {
    if (ts.isClassLike(node) || ts.isModuleDeclaration(node)) {
      scope += SEPARATOR + (node.name?.getText(source) ?? '<anonymous class>');
    }
    if (ts.isFunctionLike(node) && node.body) {
      scope += SEPARATOR + functionName(node, source);
      const start = source.getLineAndCharacterOfPosition(node.getStart(source));
      const end = source.getLineAndCharacterOfPosition(node.end - 1);
      const sizes = byName.get(scope) ?? [];
      sizes.push(end.line - start.line + 1);
      byName.set(scope, sizes);
    }
    ts.forEachChild(node, (child) => visit(child, scope));
  }
  visit(source, path);
  // Only indistinguishable names share ceilings, matched largest to largest.
  for (const [key, sizes] of byName) {
    sizes.sort((left, right) => right - left);
    for (const [index, lines] of sizes.entries()) {
      functions.set(index === 0 ? key : `${key} #${index + 1}`, lines);
    }
  }
}

function functionFile(key) {
  return key.split(SEPARATOR, 1)[0];
}

function scan(previousFunctionFiles) {
  const files = new Map();
  const functions = new Map();
  for (const path of new Set(trackedFiles(process.cwd()))) {
    const script = SCRIPT.test(path);
    if (
      !ROOT.test(path) ||
      (!script && !STYLESHEET.test(path)) ||
      isTestPath(path) ||
      EXCLUDED_DIRECTORY.test(path) ||
      GENERATED_NAME.test(path)
    )
      continue;
    const text = readSource(path);
    if (
      text === undefined ||
      GENERATED_HEADER.test(text.match(LEADING_COMMENTS)[0])
    )
      continue;
    const rows = text.split(LINE_BREAK);
    const lines = rows.length - Number(rows.at(-1) === '');
    files.set(path, lines);
    if (script && (lines > LIMITS.functions || previousFunctionFiles.has(path)))
      scanFunctions(path, text, functions);
  }
  return { files, functions };
}

function validateCeilings(entries, threshold, category) {
  if (
    !entries ||
    Array.isArray(entries) ||
    typeof entries !== 'object' ||
    Object.values(entries).some(
      (lines) => !Number.isSafeInteger(lines) || lines <= threshold,
    )
  )
    throw new Error(`Invalid source size baseline category ${category}`);
}

function readBaseline(json) {
  const baseline = JSON.parse(json);
  if (typeof baseline?.enforced !== 'boolean')
    throw new Error('Source size baseline requires a boolean enforced flag');
  for (const [category, threshold] of Object.entries(LIMITS)) {
    validateCeilings(baseline[category], threshold, category);
  }
  return baseline;
}

function readBaseBaseline(ref) {
  if (!ref) {
    console.log(
      'Source size ratchet skipped the baseline comparison because the merge base with origin/main is unavailable.',
    );
    return null;
  }
  const path = execFileSyncBounded(
    'git',
    ['ls-tree', '--name-only', ref, '--', BASELINE],
    GIT_OPTIONS,
  ).trim();
  if (!path) return null;
  return readBaseline(
    execFileSyncBounded('git', ['show', `${ref}:${BASELINE}`], GIT_OPTIONS),
  );
}

function gitPathChanges(ref) {
  if (!ref) return { renames: new Map(), added: new Set() };
  const fields = execFileSyncBounded(
    'git',
    [
      'diff',
      '--name-status',
      '-z',
      '--find-renames',
      '--diff-filter=AR',
      ref,
      '--',
      'src-ui/src',
      'src-server',
    ],
    GIT_OPTIONS,
  ).split('\0');
  const renames = new Map();
  const added = new Set();
  for (let index = 0; index < fields.length - 1; ) {
    const status = fields[index++];
    const path = fields[index++];
    if (status === 'A') added.add(path);
    else renames.set(path, fields[index++]);
  }
  return { renames, added };
}

/**
 * The scanned sources this branch changes since its common ancestor with
 * origin/main (#6136). Only they can fail the ratchet: a file already over its
 * ceiling that a pull request leaves alone is someone else's work. Without a
 * common ancestor every source counts.
 */
function changedSources(ref) {
  if (!ref) return null;
  return new Set(
    execFileSyncBounded(
      'git',
      ['diff', '--name-only', '-z', ref, '--', 'src-ui/src', 'src-server'],
      GIT_OPTIONS,
    )
      .split('\0')
      .filter(Boolean),
  );
}

/** The measured entries whose source this change touches. */
function touched(entries, changed) {
  if (!changed) return entries;
  return new Map(
    [...entries].filter(([key]) => changed.has(functionFile(key))),
  );
}

function functionIdentity(key) {
  return key.slice(functionFile(key).length);
}

function groupByIdentity(keys) {
  const groups = new Map();
  for (const key of keys) {
    const identity = functionIdentity(key).replace(/ #\d+$/, '');
    const group = groups.get(identity) ?? [];
    group.push(key);
    groups.set(identity, group);
  }
  return groups;
}

function reconcileCeilings(
  category,
  recorded,
  measured,
  targets,
  renames,
  moves,
) {
  const ceilings = new Map(Object.entries(recorded));
  const missing = [];
  function transfer(from, to) {
    if (!targets.has(to) || ceilings.has(to)) return false;
    ceilings.set(to, ceilings.get(from));
    ceilings.delete(from);
    return true;
  }
  for (const key of Object.keys(recorded)) {
    if (measured.has(key)) continue;
    const path = category === 'files' ? key : functionFile(key);
    const renamedPath = renames.get(path);
    const renamedKey =
      category === 'files' ? renamedPath : renamedPath + functionIdentity(key);
    if (renamedPath && measured.has(renamedKey)) {
      transfer(key, renamedKey);
    } else {
      missing.push(key);
    }
  }
  if (category === 'functions' && missing.length) {
    const newKeys = [...measured]
      .filter(([key, lines]) => lines > LIMITS.functions && !ceilings.has(key))
      .map(([key]) => key);
    const candidates = groupByIdentity(newKeys);
    for (const [identity, keys] of groupByIdentity(missing)) {
      const destinations = candidates.get(identity);
      if (keys.length !== 1 || destinations?.length !== 1) continue;
      const [from] = keys;
      const [to] = destinations;
      if (transfer(from, to)) moves.set(to, from);
    }
  }
  return ceilings;
}

function reconcileSnapshot(recorded, measured, targets, renames, added) {
  const moves = new Map();
  const functions = reconcileCeilings(
    'functions',
    recorded.functions,
    measured.functions,
    targets.functions,
    renames,
    moves,
  );
  const files = reconcileCeilings(
    'files',
    recorded.files,
    measured.files,
    targets.files,
    renames,
  );
  // A new file may inherit its largest moved function's ceiling. Taking the
  // maximum keeps nested functions from granting the same lines twice.
  const grants = new Map();
  for (const [key, from] of moves) {
    const path = functionFile(key);
    if (!added.has(path) || Object.hasOwn(recorded.files, path)) continue;
    const limit = functions.get(key);
    if (limit > (grants.get(path)?.limit ?? LIMITS.files))
      grants.set(path, { limit, source: functionFile(from) });
  }
  // Transferring a ceiling must not let the original file refill those lines.
  for (const [path, { limit, source }] of grants) {
    files.set(path, limit);
    const original = renames.get(source) ?? source;
    const remaining = (files.get(original) ?? LIMITS.files) - limit;
    if (remaining > LIMITS.files) files.set(original, remaining);
    else files.delete(original);
  }
  return { files, functions };
}

function overages(entries, ceilings, threshold, label = '') {
  const results = [];
  const size = label ? 'proposed ceiling' : 'current';
  for (const [key, lines] of entries) {
    const recorded = ceilings.has(key);
    const limit = ceilings.get(key) ?? threshold;
    if (lines > limit) {
      const cut = lines - limit;
      let remedy = `cut ${cut} ${cut === 1 ? 'line' : 'lines'}`;
      if (label) {
        remedy = recorded
          ? `lower the ceiling in ${BASELINE} to ${limit} or less`
          : `remove the ceiling from ${BASELINE}`;
      }
      results.push(
        `  ${label}${key} — ${recorded ? 'recorded' : 'default'} limit ${limit} lines, ${size} ${lines} lines, ${remedy}`,
      );
    }
  }
  return results;
}

function main(args) {
  const update = args.length === 1 && args[0] === '--update';
  if (args.length && !update)
    throw new Error('Usage: node scripts/source-size-ratchet.mjs [--update]');
  const baseline = readBaseline(readFileSync(BASELINE, 'utf8'));
  const ref = mergeBaseWith('origin/main');
  const base = readBaseBaseline(ref);
  const mainRef = resolveRef('origin/main');
  if (
    mainRef &&
    mainRef !== ref &&
    !base?.enforced &&
    readBaseBaseline(mainRef)?.enforced
  )
    throw new Error(
      ref
        ? 'Merge origin/main to apply its enforced source size baseline.'
        : 'Fetch enough history to resolve the merge base with origin/main before checking its enforced source size baseline.',
    );
  const enforced = baseline.enforced || Boolean(base?.enforced);
  const head = resolveRef('HEAD');
  const { renames: baseRenames, added } = gitPathChanges(ref ?? head);
  const renames =
    !ref || head === ref
      ? baseRenames
      : new Map([...baseRenames, ...gitPathChanges(head).renames]);
  const functionFiles = new Set(
    [
      ...Object.keys(baseline.functions),
      ...Object.keys(base?.functions ?? {}),
    ].map(functionFile),
  );
  for (const path of functionFiles) {
    const renamed = renames.get(path);
    if (renamed) functionFiles.add(renamed);
  }
  const current = scan(functionFiles);
  const changed = changedSources(ref);
  const violations = [];
  if (base?.enforced && !baseline.enforced)
    violations.push(
      `  Baseline enforced — keep "enforced": true in ${BASELINE}`,
    );
  const ordered = { enforced };
  const entries = Object.fromEntries(
    Object.entries(LIMITS).map(([category, threshold]) => [
      category,
      new Map([...current[category]].filter(([, lines]) => lines > threshold)),
    ]),
  );
  const ceilings = reconcileSnapshot(
    baseline,
    current,
    entries,
    renames,
    added,
  );
  const proposed = Object.fromEntries(
    Object.keys(LIMITS).map((category) => [
      category,
      new Map(Object.entries(baseline[category])),
    ]),
  );
  const baseCeilings = base?.enforced
    ? reconcileSnapshot(base, current, proposed, baseRenames, added)
    : null;
  for (const [category, threshold] of Object.entries(LIMITS)) {
    if (baseCeilings) {
      violations.push(
        ...overages(
          proposed[category],
          baseCeilings[category],
          threshold,
          'Baseline ',
        ),
      );
    }
    const keys = [...entries[category].keys()].sort();
    ordered[category] = Object.fromEntries(
      keys.map((key) => [key, entries[category].get(key)]),
    );
    violations.push(
      ...overages(
        touched(entries[category], changed),
        ceilings[category],
        threshold,
      ),
    );
  }
  const mode = enforced ? 'ENFORCED' : 'ADVISORY';
  if (violations.length) {
    const next = enforced
      ? '--update only lowers or transfers existing ceilings. Baseline rows flag edits to ceilings compared with the branch base.'
      : '--update records current sizes as ceilings, including increases. Advisory overages allow the build to continue.';
    const message = `\n=== SOURCE SIZE RATCHET | ${mode} | ${violations.length} OVERAGES ===\n${violations.join('\n')}\n${next}\n${GUIDE}\n`;
    if (enforced) {
      console.error(message);
      process.exitCode = 1;
      return;
    }
    console.log(message);
  }
  if (update) writeFileSync(BASELINE, `${JSON.stringify(ordered, null, 2)}\n`);
  console.log(
    `Source size ratchet (${mode.toLowerCase()}): ${violations.length} overages. Scanned ${current.files.size} files. ${Object.keys(ordered.files).length} files exceed ${LIMITS.files} lines and ${Object.keys(ordered.functions).length} functions exceed ${LIMITS.functions} lines.`,
  );
}

if (invokedDirectly(import.meta.url)) main(process.argv.slice(2));
