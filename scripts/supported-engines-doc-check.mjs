import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript-api';
import { invokedDirectly } from './lib/module-entry.mjs';

/**
 * Binds the public "Supported engines" page to the engines Station can
 * launch. The page is a hand-written table, so on its own it could list an
 * engine Station dropped, or miss one it added. This reads the built-in
 * catalogue and the native adoption list from source and refuses either
 * drift. It is a source consistency check over string literals, independent
 * of installed provider types and of a full typecheck.
 */

const cataloguePath = 'src-server/providers/llm/builtin-acp-engines.ts';
const adoptionPath = 'src-server/runtime/bootstrap/native-engine-adoption.ts';
const displayPath = 'packages/contracts/src/engine-display.ts';
export const enginesDocPath = 'docs/user/engines.md';

function parseSource(path, text) {
  const file = resolve(path);
  const options = {
    noResolve: true,
    noLib: true,
    types: [],
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name, languageVersionOrOptions) =>
    resolve(name) === file
      ? ts.createSourceFile(name, text, languageVersionOrOptions, true)
      : undefined;
  const source = ts.createProgram([file], options, host).getSourceFile(file);
  for (const diagnostic of source.parseDiagnostics) {
    throw new Error(
      `${path}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')}`,
    );
  }
  return source;
}

function unwrap(node) {
  while (
    node &&
    (ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isTypeAssertionExpression(node) ||
      ts.isNonNullExpression(node))
  )
    node = node.expression;
  return node;
}

function propertyName(node) {
  return node && (ts.isIdentifier(node) || ts.isStringLiteral(node))
    ? node.text
    : undefined;
}

function fail(path, node, message) {
  const source = node.getSourceFile();
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  throw new Error(`${path}:${line + 1} ${message}`);
}

function stringProperty(item, key, path) {
  const properties = item.properties.filter(
    (property) =>
      ts.isPropertyAssignment(property) && propertyName(property.name) === key,
  );
  if (properties.length !== 1)
    fail(path, item, `${path}: each list item needs exactly one '${key}'`);
  const value = unwrap(properties[0].initializer);
  if (!value || !ts.isStringLiteral(value))
    fail(
      path,
      properties[0].initializer,
      `${path}: '${key}' must be a string literal`,
    );
  return value.text;
}

/** A `const` array of object literals, read as `{ [key]: string }[]`. */
function constObjectList(source, path, name, keys) {
  let initializer;
  ts.forEachChild(source, (node) => {
    if (
      ts.isVariableStatement(node) &&
      node.declarationList.flags & ts.NodeFlags.Const &&
      node.declarationList.declarations.length === 1
    ) {
      const [declaration] = node.declarationList.declarations;
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name)
        initializer = unwrap(declaration.initializer);
    }
  });
  if (!initializer || !ts.isArrayLiteralExpression(initializer))
    throw new Error(`${path}: missing const ${name} array`);
  return initializer.elements.map((element) => {
    const item = unwrap(element);
    if (!item || !ts.isObjectLiteralExpression(item))
      fail(path, element, `${path}: ${name} items must be object literals`);
    return Object.fromEntries(
      keys.map((key) => [key, stringProperty(item, key, path)]),
    );
  });
}

/** The built-in Agent Client Protocol catalogue: id -> shown name. */
export function catalogueEngines(source) {
  return new Map(
    constObjectList(source, cataloguePath, 'BUILTIN_ACP_ENGINES', [
      'id',
      'name',
    ]).map(({ id, name }) => [id, name]),
  );
}

/** `engineDisplayLabel`: engine id -> the name people see. */
export function displayLabels(source) {
  let declaration;
  ts.forEachChild(source, (node) => {
    if (
      ts.isFunctionDeclaration(node) &&
      node.name?.text === 'engineDisplayLabel'
    )
      declaration = node;
  });
  const statement = declaration?.body?.statements.find(ts.isSwitchStatement);
  if (!statement)
    throw new Error(`${displayPath}: missing switch in engineDisplayLabel`);
  const labels = new Map();
  let pending = [];
  for (const clause of statement.caseBlock.clauses) {
    if (ts.isCaseClause(clause) && ts.isStringLiteral(clause.expression))
      pending.push(clause.expression.text);
    const returned = clause.statements.find(
      (node) => ts.isReturnStatement(node) && node.expression,
    );
    if (!returned) continue;
    const value = unwrap(returned.expression);
    // `default: return null` names no engine; only a listed engine must
    // resolve to a shown name.
    if (!value || !ts.isStringLiteral(value)) {
      if (pending.length)
        fail(
          displayPath,
          returned,
          `${displayPath}: each engine case must return a string literal`,
        );
      continue;
    }
    for (const id of pending) labels.set(id, value.text);
    pending = [];
  }
  return labels;
}

/** The CLIs Station adopts on its own: id -> shown name. */
export function nativeEngines(adoptionSource, displaySource) {
  const labels = displayLabels(displaySource);
  return new Map(
    constObjectList(adoptionSource, adoptionPath, 'NATIVE_ENGINE_CANDIDATES', [
      'id',
      'cli',
    ]).map(({ id }) => {
      if (!labels.has(id))
        throw new Error(
          `${displayPath}: engineDisplayLabel has no name for adopted engine '${id}'`,
        );
      return [id, labels.get(id)];
    }),
  );
}

/** First-cell names of the "Built-in engines" table on the public page. */
export function documentedEngines(markdown) {
  const section = markdown.match(
    /^## Built-in engines\s*\r?\n([\s\S]*?)(?=^#{1,2} |$(?![\s\S]))/m,
  )?.[1];
  if (section === undefined)
    throw new Error(`${enginesDocPath}: missing "## Built-in engines" section`);
  const lines = section.split(/\r?\n/);
  const header = lines.findIndex((line) => /^\| Engine \|/.test(line));
  const columns = lines[header]?.trim().slice(1, -1).split('|').length ?? 0;
  if (header < 0 || !/^\|(?:\s*:?-+:?\s*\|)+\s*$/.test(lines[header + 1] ?? ''))
    throw new Error(
      `${enginesDocPath}: missing engines table with an "Engine" first column`,
    );
  const names = new Set();
  for (const line of lines.slice(header + 2)) {
    if (!line.trim().startsWith('|')) break;
    const cells = line
      .trim()
      .slice(1, -1)
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim());
    const name = cells[0];
    if (cells.length !== columns || !name || /[*`]/.test(name))
      throw new Error(`${enginesDocPath}: invalid engine row: ${line}`);
    if (names.has(name))
      throw new Error(`${enginesDocPath}: duplicate engine row '${name}'`);
    names.add(name);
  }
  return names;
}

/**
 * @param {{ catalogue: Map<string, string>, native: Map<string, string>, documented: Set<string> }} input
 */
export function engineDocProblems({ catalogue, native, documented }) {
  const shown = new Set([...catalogue.values(), ...native.values()]);
  return [
    ...[...shown]
      .filter((name) => !documented.has(name))
      .map((name) => `Missing engine row '${name}' in ${enginesDocPath}`),
    ...[...documented]
      .filter((name) => !shown.has(name))
      .map(
        (name) =>
          `Stale engine row '${name}' in ${enginesDocPath}: Station has no built-in engine with that name`,
      ),
  ];
}

export function readEngineDocState(
  root,
  read = (path) => readFileSync(path, 'utf8'),
) {
  return {
    catalogue: catalogueEngines(
      parseSource(join(root, cataloguePath), read(join(root, cataloguePath))),
    ),
    native: nativeEngines(
      parseSource(join(root, adoptionPath), read(join(root, adoptionPath))),
      parseSource(join(root, displayPath), read(join(root, displayPath))),
    ),
    documented: documentedEngines(read(join(root, enginesDocPath))),
  };
}

if (invokedDirectly(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length > 1)
      throw new Error(
        'Usage: supported-engines-doc-check.mjs [repository-root]',
      );
    const root = resolve(
      args[0] ?? fileURLToPath(new URL('../', import.meta.url)),
    );
    const state = readEngineDocState(root);
    const problems = engineDocProblems(state);
    if (problems.length) throw new Error(problems.join('\n'));
    console.log(
      `Supported engines docs match ${state.documented.size} built-in engine(s).`,
    );
  } catch (error) {
    console.error(`Supported engines docs check FAILED: ${error.message}`);
    process.exitCode = 1;
  }
}
