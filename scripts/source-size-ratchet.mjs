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

function gitRenames(ref) {
  if (!ref) return new Map();
  const fields = execFileSyncBounded(
    'git',
    [
      'diff',
      '--name-status',
      '-z',
      '--find-renames',
      '--diff-filter=R',
      ref,
      '--',
      'src-ui/src',
      'src-server',
    ],
    GIT_OPTIONS,
  ).split('\0');
  const renames = new Map();
  for (let index = 0; index < fields.length - 1; index += 3) {
    renames.set(fields[index + 1], fields[index + 2]);
  }
  return renames;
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

function reconcileCeilings(category, recorded, measured, targets, renames) {
  const ceilings = new Map(Object.entries(recorded));
  const missing = [];
  function transfer(from, to) {
    if (!targets.has(to) || ceilings.has(to)) return;
    ceilings.set(to, ceilings.get(from));
    ceilings.delete(from);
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
    const newKeys = [...measured.keys()].filter((key) => !ceilings.has(key));
    const candidates = groupByIdentity(newKeys);
    for (const [identity, keys] of groupByIdentity(missing)) {
      const destinations = candidates.get(identity);
      if (keys.length === 1 && destinations?.length === 1)
        transfer(keys[0], destinations[0]);
    }
  }
  return ceilings;
}

function overages(entries, ceilings, threshold, label = '') {
  const results = [];
  const size = label ? 'proposed ceiling' : 'current';
  for (const [key, lines] of entries) {
    const limit = ceilings.get(key) ?? threshold;
    if (lines > limit) {
      const cut = lines - limit;
      results.push(
        `  ${label}${key} — recorded limit ${limit} lines, ${size} ${lines} lines, cut ${cut} ${cut === 1 ? 'line' : 'lines'}`,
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
  const { enforced } = baseline;
  const ref = mergeBaseWith('origin/main');
  const base = readBaseBaseline(ref);
  const baseRenames = gitRenames(ref);
  const head = resolveRef('HEAD');
  const renames =
    head === ref ? baseRenames : new Map([...baseRenames, ...gitRenames(head)]);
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
  const violations = [];
  const ordered = { enforced };
  for (const [category, threshold] of Object.entries(LIMITS)) {
    const measured = current[category];
    const entries = new Map(
      [...measured].filter(([, lines]) => lines > threshold),
    );
    const recorded = baseline[category];
    if (base?.enforced) {
      const previous = new Map(Object.entries(recorded));
      const baseCeilings = reconcileCeilings(
        category,
        base[category],
        measured,
        previous,
        baseRenames,
      );
      violations.push(
        ...overages(previous, baseCeilings, threshold, 'Baseline '),
      );
    }
    const keys = [...entries.keys()].sort();
    ordered[category] = Object.fromEntries(
      keys.map((key) => [key, entries.get(key)]),
    );
    const ceilings = reconcileCeilings(
      category,
      recorded,
      measured,
      entries,
      renames,
    );
    violations.push(...overages(entries, ceilings, threshold));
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
