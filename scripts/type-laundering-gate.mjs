#!/usr/bin/env node
// Type-laundering gate: blocks NEW `as unknown as T` and `as any` casts in
// production surfaces. Existing sites live in the shrink-only baseline; a
// baseline entry may be removed, never added, and a covered site that
// disappears must drop its entry.
//
//   node scripts/type-laundering-gate.mjs                    # gate (exit 1 on new findings or baseline drift)
//   node scripts/type-laundering-gate.mjs --inventory        # JSON dump of current findings
//   node scripts/type-laundering-gate.mjs --update           # drop resolved entries from the baseline
//
// This syntax check does not infer types or follow aliases.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import ts from 'typescript-api';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { mergeBaseWith } from './lib/git-ref.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const BASELINE_PATH = 'scripts/type-laundering-baseline.json';
const UPSTREAM_BASELINE_REF = 'origin/main';
const SCAN_ROOTS = [
  'src-shared',
  'src-server',
  'src-ui',
  'packages',
  'scripts',
  'examples',
];
const SKIP_DIR_NAMES = new Set([
  '__tests__',
  '__test-utils__',
  'node_modules',
  'dist',
  'gen',
]);
export function fingerprintFor(rule, lineText) {
  return createHash('sha256')
    .update(`${rule}\n${lineText.trim()}`)
    .digest('hex');
}

function assertion(node) {
  return ts.isAsExpression(node) || ts.isTypeAssertionExpression(node);
}

function baseType(type) {
  while (ts.isParenthesizedTypeNode(type)) type = type.type;
  return type;
}

function assertsAny(type) {
  const target = baseType(type);
  if (ts.isArrayTypeNode(target)) return assertsAny(target.elementType);
  if (ts.isUnionTypeNode(target) || ts.isIntersectionTypeNode(target))
    return target.types.some(assertsAny);
  return target.kind === ts.SyntaxKind.AnyKeyword;
}

function assertionStart(node, source) {
  return ts.isAsExpression(node)
    ? node
        .getChildren(source)
        .find((token) => token.kind === ts.SyntaxKind.AsKeyword)
        .getStart(source)
    : node.getStart(source);
}

export function scanSource(text, file = 'source.ts', parsed = undefined) {
  if (!/\b(?:unknown|any)\b/.test(text)) return [];
  const source =
    parsed ?? ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const lines = text.split(/\r?\n/);
  const findings = [];
  function record(rule, first, last) {
    const start = source.getLineAndCharacterOfPosition(
      assertionStart(first, source),
    ).line;
    const end = source.getLineAndCharacterOfPosition(
      assertionStart(last, source),
    ).line;
    // Keep the existing fingerprints for both single-line and wrapped casts.
    const typeEnd = source.getLineAndCharacterOfPosition(first.type.end).line;
    const line = Math.min(start, end);
    const snippet = lines
      .slice(line, Math.max(start, end, typeEnd) + 1)
      .map((s) => s.trim())
      .join(' ');
    findings.push({
      rule,
      line: line + 1,
      text: snippet,
      fingerprint: fingerprintFor(rule, snippet),
    });
  }
  function visit(node) {
    if (assertion(node)) {
      if (assertsAny(node.type)) record('as-any', node, node);
      let inner = node.expression;
      while (
        ts.isParenthesizedExpression(inner) ||
        ts.isNonNullExpression(inner)
      )
        inner = inner.expression;
      if (
        assertion(inner) &&
        baseType(inner.type).kind === ts.SyntaxKind.UnknownKeyword
      )
        record('as-unknown', inner, node);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return findings.sort((left, right) => left.line - right.line);
}

export function isCastSource(path) {
  const [root, ...parts] = path.split('/');
  return (
    SCAN_ROOTS.includes(root) &&
    !parts.some((name) => SKIP_DIR_NAMES.has(name)) &&
    isScannedFile(path)
  );
}

function isScannedFile(name) {
  return (
    /\.[cm]?[jt]sx?$/.test(name) &&
    !/\.test\.[jt]sx?$/.test(name) &&
    !/\.d\.ts$/.test(name)
  );
}

export function collectFiles(root) {
  const files = [];
  for (const scanRoot of SCAN_ROOTS) {
    const absoluteRoot = join(root, scanRoot);
    if (!existsSync(absoluteRoot)) continue;
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (SKIP_DIR_NAMES.has(entry.name)) continue;
          walk(join(dir, entry.name));
        } else if (entry.isFile() && isScannedFile(entry.name)) {
          files.push(join(dir, entry.name));
        }
      }
    };
    walk(absoluteRoot);
  }
  return files.sort();
}

export function findFindings(root) {
  const findings = [];
  for (const file of collectFiles(root)) {
    const relativePath = relative(root, file).split(sep).join('/');
    for (const finding of scanSource(
      readFileSync(file, 'utf8'),
      relativePath,
    )) {
      findings.push({ file: relativePath, ...finding });
    }
  }
  return findings;
}

function readJsonFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * The baseline this change started from: the one at the merge base with
 * origin/main, not at origin/main's tip. Against the tip, an unmerged branch
 * still listing an entry that main has since removed would read as adding it
 * (#3101). The tip is the fallback only when no merge base resolves.
 */
function readUpstreamBaseline(root) {
  const git = (args) =>
    execFileSyncBounded('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  const ref =
    mergeBaseWith(UPSTREAM_BASELINE_REF, git) ?? UPSTREAM_BASELINE_REF;
  return JSON.parse(git(['show', `${ref}:${BASELINE_PATH}`])).entries;
}

// Identical lines in different scopes share a fingerprint. Each occurrence
// needs its own allowance, both in the checkout and at the merge base.
export function unmatched(entries, allowances) {
  const key = (entry) => `${entry.file}::${entry.fingerprint}`;
  const counts = new Map();
  for (const entry of allowances) {
    const id = key(entry);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return entries.filter((entry) => {
    const id = key(entry);
    const remaining = counts.get(id);
    if (!remaining) return true;
    counts.set(id, remaining - 1);
    return false;
  });
}

export function evaluate({ root, update = false }) {
  const errors = [];
  const warnings = [];
  const baselinePath = join(root, BASELINE_PATH);
  const current = findFindings(root);
  const baseline = existsSync(baselinePath)
    ? readJsonFile(baselinePath)
    : { version: 1, entries: [] };

  for (const finding of unmatched(current, baseline.entries)) {
    errors.push(
      `type-laundering: ${finding.rule} at ${finding.file}:${finding.line} is not in the baseline; fix the cast`,
    );
  }
  const stale = new Set(unmatched(baseline.entries, current));
  if (update) {
    baseline.entries = baseline.entries.filter((entry) => !stale.has(entry));
  } else {
    for (const entry of stale) {
      errors.push(
        `stale baseline entry for ${entry.file} (${entry.rule}); remove it from ${BASELINE_PATH}`,
      );
    }
  }
  if (baseline.entries.length) {
    let upstream;
    try {
      upstream = readUpstreamBaseline(root);
    } catch (error) {
      errors.push(
        `cannot verify baseline against ${UPSTREAM_BASELINE_REF}: ${error.message}`,
      );
      return { errors, warnings, findings: current };
    }
    for (const entry of unmatched(baseline.entries, upstream)) {
      errors.push(
        `baseline entry cannot be added: ${entry.file} (${entry.rule}); a baseline entry may only shrink`,
      );
    }
  }
  if (update && !errors.length && stale.size) {
    writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
  }
  if (baseline.entries.length === 0) {
    warnings.push('baseline is empty; this gate currently finds every cast');
  }
  return { errors, warnings, findings: current };
}

function main(argv) {
  const root = process.cwd();
  const flags = new Set(argv);
  const result = evaluate({ root, update: flags.has('--update') });
  if (flags.has('--inventory')) {
    console.log(JSON.stringify(result, null, 2));
  }
  for (const warning of result.warnings) console.warn(`WARN: ${warning}`);
  for (const error of result.errors) console.error(`FAIL: ${error}`);
  console.log(
    `[type-laundering] ${result.errors.length ? 'FAIL' : 'PASS'}; findings=${result.findings.length} errors=${result.errors.length}`,
  );
  if (result.errors.length) process.exitCode = 1;
}

if (invokedDirectly(import.meta.url)) {
  main(process.argv.slice(2));
}
