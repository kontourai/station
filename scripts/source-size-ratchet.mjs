#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import ts from 'typescript-api';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { mergeBaseWith, resolveRef } from './lib/git-ref.mjs';
import { isTestPath, trackedFiles } from './lib/hygiene/source-text.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const BASELINE = 'scripts/source-size-baseline.json';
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

function functionName(node, source) {
  if (node.name) {
    const name = node.name.getText(source);
    if (ts.isGetAccessorDeclaration(node)) return `get ${name}`;
    if (ts.isSetAccessorDeclaration(node)) return `set ${name}`;
    return name;
  }
  if (ts.isConstructorDeclaration(node)) return 'constructor';
  const { parent } = node;
  if (
    ts.isVariableDeclaration(parent) ||
    ts.isPropertyAssignment(parent) ||
    ts.isPropertyDeclaration(parent)
  )
    return parent.name.getText(source);
  if (ts.isCallExpression(parent)) {
    const callee = parent.expression;
    const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
    if (ts.isIdentifier(name)) {
      const [first] = parent.arguments;
      const call = ts.isStringLiteralLike(first)
        ? `${name.text}(${JSON.stringify(first.text)})`
        : name.text;
      return `${call} callback ${parent.arguments.indexOf(node) + 1}`;
    }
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
  const occurrences = new Map();
  function qualify(scope, label) {
    const key = `${scope} > ${label}`;
    const count = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, count);
    return count === 1 ? key : `${key} #${count}`;
  }
  function visit(node, scope) {
    if (ts.isClassLike(node) || ts.isModuleDeclaration(node)) {
      scope = qualify(scope, node.name?.getText(source) ?? '<anonymous class>');
    }
    if (ts.isFunctionLike(node) && node.body) {
      scope = qualify(scope, functionName(node, source));
      const start = source.getLineAndCharacterOfPosition(node.getStart(source));
      const end = source.getLineAndCharacterOfPosition(node.end - 1);
      const lines = end.line - start.line + 1;
      if (lines > LIMITS.functions) functions[scope] = lines;
    }
    ts.forEachChild(node, (child) => visit(child, scope));
  }
  visit(source, path);
}

function scan() {
  const files = Object.create(null);
  const functions = Object.create(null);
  let scanned = 0;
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
    scanned += 1;
    const rows = text.split(LINE_BREAK);
    const lines = rows.length - Number(rows.at(-1) === '');
    if (lines > LIMITS.files) files[path] = lines;
    if (script && lines > LIMITS.functions)
      scanFunctions(path, text, functions);
  }
  return { current: { files, functions }, scanned };
}

function readCeilings(entries, threshold, category) {
  if (
    !entries ||
    Array.isArray(entries) ||
    typeof entries !== 'object' ||
    Object.values(entries).some(
      (lines) => !Number.isSafeInteger(lines) || lines <= threshold,
    )
  )
    throw new Error(`Invalid source size baseline category ${category}`);
  return entries;
}

function readBaseBaseline() {
  const ref = mergeBaseWith('origin/main') ?? resolveRef('HEAD');
  if (!ref) return null;
  const gitOptions = { encoding: 'utf8', windowsHide: true };
  const path = execFileSyncBounded(
    'git',
    ['ls-tree', '--name-only', ref, '--', BASELINE],
    gitOptions,
  ).trim();
  if (!path) return null;
  return JSON.parse(
    execFileSyncBounded('git', ['show', `${ref}:${BASELINE}`], gitOptions),
  );
}

function main(args) {
  const update = args.length === 1 && args[0] === '--update';
  if (args.length && !update)
    throw new Error('Usage: node scripts/source-size-ratchet.mjs [--update]');
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
  const base = readBaseBaseline();
  const { current, scanned } = scan();
  const violations = [];
  const ordered = {};
  for (const [category, entries] of Object.entries(current)) {
    const threshold = LIMITS[category];
    const previous = readCeilings(baseline?.[category], threshold, category);
    if (base !== null) {
      const baseCeilings = readCeilings(base[category], threshold, category);
      for (const [key, lines] of Object.entries(previous)) {
        const limit = baseCeilings[key] ?? threshold;
        if (lines <= limit) continue;
        violations.push(
          `  Baseline ${key} (${lines} lines > ${limit} line limit)`,
        );
      }
    }
    const keys = Object.keys(entries).sort();
    ordered[category] = Object.fromEntries(
      keys.map((key) => [key, entries[key]]),
    );
    for (const key of keys) {
      const lines = entries[key];
      const limit = previous[key] ?? threshold;
      if (lines <= limit) continue;
      violations.push(`  ${key} (${lines} lines > ${limit} line limit)`);
    }
  }
  if (violations.length) {
    console.error(
      `Source size ratchet failed. Split oversized sources or restore increased ceilings:\n${violations.join('\n')}`,
    );
    process.exitCode = 1;
    return;
  }
  if (update) writeFileSync(BASELINE, `${JSON.stringify(ordered, null, 2)}\n`);
  console.log(
    `Source size ratchet passed. Scanned ${scanned} files. ${Object.keys(current.files).length} files exceed ${LIMITS.files} lines and ${Object.keys(current.functions).length} functions exceed ${LIMITS.functions} lines.`,
  );
}

if (invokedDirectly(import.meta.url)) main(process.argv.slice(2));
