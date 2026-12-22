import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript-api';
import { invokedDirectly } from './lib/module-entry.mjs';

const BASELINE = 'scripts/anchored-menu-baseline.json';
const SOURCE = 'src-ui/src';
const OWNERS = new Set([
  'components/AnchoredMenu.tsx',
  'components/Dialog.tsx',
  'components/ResponsiveDialogSurface.tsx',
  'hooks/useMenuFocus.ts',
]);

function* sources(root, directory = '') {
  for (const entry of readdirSync(join(root, SOURCE, directory), {
    withFileTypes: true,
  }).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    const file = directory ? `${directory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (entry.name !== '__tests__') yield* sources(root, file);
    } else if (
      entry.isFile() &&
      /\.[jt]sx?$/.test(file) &&
      !/\.(?:test|spec|d)\.[jt]sx?$/.test(file) &&
      !OWNERS.has(file)
    ) {
      yield file;
    }
  }
}

export function countAnchoredMenuDebt(filename, source) {
  if (
    !source.includes('createPortal') &&
    !source.includes('Escape') &&
    !/\\(?:[xu0-7]|\r?\n)/.test(source)
  ) {
    return { portals: 0, escape: 0 };
  }
  const tree = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest);
  const portals = new Set(['createPortal']);
  for (const statement of tree.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      statement.moduleSpecifier.text !== 'react-dom'
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const specifier of bindings.elements) {
      if (specifier.propertyName?.text === 'createPortal')
        portals.add(specifier.name.text);
    }
  }

  const isEscape = (node) =>
    ts.isStringLiteralLike(node) && node.text === 'Escape';
  const isKey = (node) =>
    (ts.isIdentifier(node) && (node.text === 'key' || node.text === 'code')) ||
    (ts.isPropertyAccessExpression(node) &&
      (node.name.text === 'key' || node.name.text === 'code'));
  const counts = { portals: 0, escape: 0 };
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (
        (ts.isIdentifier(callee) && portals.has(callee.text)) ||
        (ts.isPropertyAccessExpression(callee) &&
          callee.name.text === 'createPortal')
      )
        counts.portals++;
    }
    if (
      ts.isBinaryExpression(node) &&
      [
        ts.SyntaxKind.EqualsEqualsToken,
        ts.SyntaxKind.EqualsEqualsEqualsToken,
        ts.SyntaxKind.ExclamationEqualsToken,
        ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ].includes(node.operatorToken.kind) &&
      ((isEscape(node.left) && isKey(node.right)) ||
        (isEscape(node.right) && isKey(node.left)))
    ) {
      counts.escape++;
    }
    if (ts.isSwitchStatement(node) && isKey(node.expression)) {
      counts.escape += node.caseBlock.clauses.filter(
        (clause) => ts.isCaseClause(clause) && isEscape(clause.expression),
      ).length;
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return counts;
}

export function checkAnchoredMenuDebt({
  root = process.cwd(),
  update = false,
} = {}) {
  const path = join(root, BASELINE);
  const baseline = JSON.parse(readFileSync(path, 'utf8'));
  const current = {};
  const increases = [];
  const totals = { portals: 0, escape: 0 };
  for (const file of sources(root)) {
    const counts = countAnchoredMenuDebt(
      file,
      readFileSync(join(root, SOURCE, file), 'utf8'),
    );
    if (counts.portals || counts.escape) current[file] = counts;
    for (const kind of Object.keys(totals)) {
      totals[kind] += counts[kind];
      const ceiling = baseline[file]?.[kind] ?? 0;
      if (counts[kind] > ceiling)
        increases.push(`${file}: ${kind} ${counts[kind]} > ${ceiling}`);
    }
  }
  if (increases.length) {
    throw new Error(
      `Use AnchoredMenu or the dialog primitives for new overlays.\n${increases.join('\n')}`,
    );
  }
  if (update) writeFileSync(path, `${JSON.stringify(current, null, 2)}\n`);
  console.log(
    `Anchored menu ratchet: ${totals.portals} createPortal calls and ${totals.escape} Escape checks outside the primitives.`,
  );
}

if (invokedDirectly(import.meta.url)) {
  checkAnchoredMenuDebt({ update: process.argv.includes('--update') });
}
