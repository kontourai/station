import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import ts from 'typescript-api';
import {
  isCastSource,
  scanSource,
  unmatched,
} from '../type-laundering-gate.mjs';
import { isTestPath } from './hygiene/source-text.mjs';

const fingerprint = (text) => createHash('sha256').update(text).digest('hex');

function forwardedCall(node) {
  if (!ts.isFunctionDeclaration(node) && !ts.isArrowFunction(node))
    return false;
  if (!node.body || node.type || node.typeParameters || !node.parameters.length)
    return false;
  let call = node.body;
  if (ts.isBlock(call)) {
    if (
      call.statements.length !== 1 ||
      !ts.isReturnStatement(call.statements[0])
    )
      return false;
    call = call.statements[0].expression;
  }
  return (
    call &&
    ts.isCallExpression(call) &&
    ts.isIdentifier(call.expression) &&
    call.arguments.length === node.parameters.length &&
    node.parameters.every(
      (p, i) =>
        ts.isIdentifier(p.name) &&
        !p.initializer &&
        ts.isIdentifier(call.arguments[i]) &&
        p.name.text === call.arguments[i].text,
    )
  );
}

function inLoop(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isIterationStatement(parent, false)) return true;
    if (ts.isFunctionLike(parent)) return false;
  }
  return false;
}

function reviewSource(file, text, paths) {
  const signals = [];
  const edges = new Set();
  if (!text) return { signals, edges, casts: [] };
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const add = (rule, node) =>
    signals.push({
      file,
      rule,
      line:
        source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      fingerprint: fingerprint(rule + '\n' + node.getText(source)),
    });
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const target = runtimeImport(node, file, paths);
      if (target) edges.add(target);
    }
    if (
      ts.isCatchClause(node) &&
      !node.block.statements.length &&
      !node.block.getText(source).includes('/')
    )
      add('empty-catch', node);
    if (forwardedCall(node)) add('forwarding-wrapper', node);
    if (
      ts.isFunctionLike(node) &&
      node.body &&
      ts.isBlock(node.body) &&
      node.body.statements.length >= 4
    )
      add('duplicate-body', node.body);
    if (ts.isCallExpression(node)) reviewCall(node, source, add);
    ts.forEachChild(node, visit);
  }
  visit(source);
  return {
    signals,
    edges,
    casts: isCastSource(file) ? scanSource(text, file, source) : [],
  };
}

function reviewCall(node, source, add) {
  const name = node.expression.getText(source);
  if (
    /^(?:setInterval|(?:window|globalThis)\.setInterval)$/.test(name) &&
    ts.isExpressionStatement(node.parent)
  )
    add('unowned-interval', node);
  if (
    /^(?:fetch|readFileSync|.*\.(?:prepare|query|readFileSync|fetch))$/.test(
      name,
    ) &&
    inLoop(node)
  )
    add('loop-io', node);
  if (
    /^(?:console|logger|log)\.(?:log|info|debug|warn|error)$/.test(name) &&
    node.arguments.some((arg) =>
      /\b(?:authorization|cookie|password|secret|(?:access|refresh)?token)\b/i.test(
        arg.getText(source),
      ),
    )
  )
    add('sensitive-log', node);
}

function reviewPackages({ file, before, after }) {
  function manifest(text) {
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`Invalid manifest ${JSON.stringify(file)}`);
    }
  }
  const previous = before ? manifest(before) : {};
  const current = manifest(after);
  const checks = [];
  for (const section of [
    'dependencies',
    'optionalDependencies',
    'devDependencies',
    'peerDependencies',
  ]) {
    for (const [name, value] of Object.entries(current[section] ?? {})) {
      if (previous[section]?.[name] !== value)
        checks.push({ file, rule: 'dependency', name });
    }
  }
  for (const name of ['preinstall', 'install', 'postinstall', 'prepare']) {
    const script = current.scripts?.[name];
    if (script !== undefined && script !== previous.scripts?.[name])
      checks.push({ file, rule: 'install-script', name });
  }
  return checks;
}

/**
 * Only compare substantial bodies across this change. Repository-wide
 * clone and unused-export analysis belongs to the code-health gate.
 * @param {Array<{file:string, before:string, after:string}>} changes
 * @returns {Array<{file:string, rule:string, line?:number, blocking?:boolean, related?:string, name?:string}>}
 */
export function reviewChanges(changes) {
  const findings = [];
  const bodies = new Map();
  const imports = new Map();
  const paths = new Set(changes.map((c) => c.file));
  for (const change of changes) {
    const { file, before, after } = change;
    if (posix.basename(file) === 'package.json') {
      findings.push(...reviewPackages(change));
      continue;
    }
    if (isTestPath(file) && !isCastSource(file)) continue;
    const previous = reviewSource(file, before, paths);
    const next = reviewSource(file, after, paths);
    for (const { line, rule } of unmatched(next.casts, previous.casts))
      findings.push({ file, line, rule, blocking: true });
    imports.set(file, { edges: next.edges, previous: previous.edges });
    compareSignals(previous.signals, next.signals, bodies, findings);
  }
  for (const [file, { edges, previous }] of imports) {
    for (const target of edges.difference(previous)) {
      if (reaches(imports, target, file))
        findings.push({ file, rule: 'import-cycle', related: target });
    }
  }
  return findings;
}

function compareSignals(previous, next, bodies, findings) {
  const added = new Set(unmatched(next, previous));
  for (const signal of next) {
    const { fingerprint: key, ...at } = signal;
    if (signal.rule === 'duplicate-body') {
      const other = bodies.get(key);
      if (other && (other.added || added.has(signal)))
        findings.push({
          ...at,
          related: other.at.file + ':' + other.at.line,
        });
      else bodies.set(key, { at, added: added.has(signal) });
    } else if (added.has(signal)) findings.push(at);
  }
}

// Only follow static value edges in this change. Dynamic and type-only
// references don't require the other module to initialize on import.
function runtimeImport(node, file, paths) {
  const specifier = node.moduleSpecifier;
  if (
    !specifier ||
    !ts.isStringLiteral(specifier) ||
    !specifier.text.startsWith('.')
  )
    return;
  const clause = ts.isImportDeclaration(node) ? node.importClause : node;
  if (clause?.isTypeOnly) return;
  const bindings = ts.isImportDeclaration(node)
    ? clause?.namedBindings
    : node.exportClause;
  if (
    !clause?.name &&
    bindings?.elements?.length &&
    bindings.elements.every((item) => item.isTypeOnly)
  )
    return;
  const path = posix.join(posix.dirname(file), specifier.text);
  const base = path.replace(/\.js$/, '');
  return [
    path,
    base + '.ts',
    base + '.tsx',
    base + '.js',
    base + '.mjs',
    base + '/index.ts',
  ].find((p) => paths.has(p));
}

function reaches(imports, start, end) {
  const seen = new Set([start]);
  for (const file of seen) {
    if (file === end) return true;
    for (const next of imports.get(file)?.edges ?? []) seen.add(next);
  }
  return false;
}
