#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { methods } from '@agentclientprotocol/sdk/unstable';
import ts from 'typescript-api';
import { invokedDirectly } from './lib/module-entry.mjs';

const DIR = 'config/protocol-schemas/';
const ACP_SDK_ROOT = new URL(
  '../../../',
  import.meta.resolve('@agentclientprotocol/sdk/unstable'),
);

function visit(node, fn) {
  fn(node);
  ts.forEachChild(node, (child) => visit(child, fn));
}

function reference(node) {
  if (!node) return '';
  if (ts.isIdentifier(node)) return node.text;
  if (node.kind === ts.SyntaxKind.ThisKeyword) return 'this';
  if (ts.isPropertyAccessExpression(node))
    return `${reference(node.expression)}.${node.name.text}`;
  return '';
}

function literal(node) {
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

function acpMethod(node) {
  const parts = reference(node).split('.');
  if (parts.shift() !== 'methods') return literal(node);
  return parts.reduce((value, part) => value?.[part], methods);
}

function collectDispatch(owner, check) {
  const found = new Map();
  function add(names, statements) {
    if (names.some((name) => !name))
      throw new Error(`Nonliteral protocol discriminator in ${check.symbol}`);
    const fields = new Set();
    if (check.payload) {
      const aliases = new Set([check.payload]);
      for (const statement of statements)
        visit(statement, (node) => {
          if (
            ts.isVariableDeclaration(node) &&
            ts.isIdentifier(node.name) &&
            aliases.has(reference(node.initializer))
          )
            aliases.add(node.name.text);
          if (
            ts.isPropertyAccessExpression(node) &&
            aliases.has(reference(node.expression))
          )
            fields.add(node.name.text);
          if (
            ts.isElementAccessExpression(node) &&
            aliases.has(reference(node.expression))
          ) {
            const name = literal(node.argumentExpression);
            if (name) fields.add(name);
          }
        });
    }
    for (const name of names) found.set(name, { fields, names });
  }

  visit(owner, (node) => {
    if (
      !check.compare &&
      ts.isSwitchStatement(node) &&
      check.selector &&
      reference(node.expression) === check.selector
    ) {
      let cases = [];
      for (const clause of node.caseBlock.clauses) {
        if (ts.isCaseClause(clause)) cases.push(literal(clause.expression));
        if (clause.statements.length) {
          add(cases, clause.statements);
          cases = [];
        }
      }
      add(cases, []);
    } else if (
      check.compare &&
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken &&
      check.selector &&
      reference(node.left) === check.selector
    ) {
      add([acpMethod(node.right)], []);
    }
    if (
      check.call &&
      ts.isCallExpression(node) &&
      reference(node.expression).split('.').at(-1) === check.call
    ) {
      const name = acpMethod(node.arguments[check.argument ?? 0]);
      if (name && name !== '*') add([name], []);
    }
  });
  return found;
}

function getOwner(source, name) {
  const matches = [];
  visit(source, (node) => {
    if (
      (ts.isFunctionDeclaration(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isClassDeclaration(node)) &&
      node.name?.text === name
    )
      matches.push(node);
  });
  if (matches.length !== 1)
    throw new Error(`Expected one protocol owner ${source.fileName}#${name}`);
  return matches[0];
}

function validatePin(pin, adapter) {
  if (
    pin.source.version !== adapter.version ||
    !/^[0-9a-f]{64}$/.test(pin.source.sha256)
  )
    throw new Error(`Invalid upstream pin for ${adapter.protocol}`);
  if (adapter.protocol === 'acp') {
    const pkg = JSON.parse(
      readFileSync(new URL('package.json', ACP_SDK_ROOT), 'utf8'),
    );
    const schema = readFileSync(new URL(pin.source.file, ACP_SDK_ROOT));
    const digest = createHash('sha256').update(schema).digest('hex');
    if (pkg.version !== adapter.version || digest !== pin.source.sha256)
      throw new Error(
        'Installed ACP SDK differs from the reviewed schema pin.',
      );
  }
}

export function verifyProviderProtocolSchemas(
  read = (path) => readFileSync(path, 'utf8'),
) {
  const { adapters } = JSON.parse(read(`${DIR}tested-adapters.json`));
  const scoped = new Map();
  const findings = [];
  if (
    adapters
      .map(({ protocol }) => protocol)
      .sort()
      .join(',') !== 'acp,codex'
  )
    throw new Error('Expected ACP and Codex compatibility matrix entries.');
  for (const adapter of adapters) {
    const pin = JSON.parse(read(DIR + adapter.schema));
    validatePin(pin, adapter);
    if (!adapter.checks.length)
      throw new Error(`No dispatch checks for ${adapter.protocol}`);
    for (const check of adapter.checks) {
      const location = `${check.file}#${check.symbol}`;
      if (!scoped.has(check.file))
        scoped.set(
          check.file,
          ts.createSourceFile(
            check.file,
            read(check.file),
            ts.ScriptTarget.Latest,
          ),
        );
      const dispatch = collectDispatch(
        getOwner(scoped.get(check.file), check.symbol),
        check,
      );
      const shapes = pin.messages[check.kind];
      if (!check.messages.length || !shapes)
        throw new Error(`Missing pinned messages for ${location}`);
      const expected = new Set(check.messages);
      if (expected.size !== check.messages.length)
        throw new Error(`Duplicate matrix messages in ${location}`);
      for (const name of expected) {
        const contract = shapes[name];
        if (
          !contract?.required.every((field) =>
            Object.hasOwn(contract.properties, field),
          )
        )
          findings.push(
            location +
              ': ' +
              name +
              ' has no valid pinned ' +
              check.kind +
              ' schema',
          );
        if (!dispatch.has(name))
          findings.push(`${location}: missing handler for ${name}`);
      }
      for (const [name, { fields, names }] of dispatch) {
        if (!expected.has(name))
          findings.push(`${location}: unreviewed ${check.kind} ${name}`);
        const contract = shapes[name];
        if (!contract) continue;
        for (const field of fields)
          if (
            !names.some(
              (candidate) =>
                shapes[candidate] &&
                Object.hasOwn(shapes[candidate].properties, field),
            )
          )
            findings.push(`${location}: ${name} reads unpinned field ${field}`);
      }
    }
  }
  return findings;
}

if (invokedDirectly(import.meta.url)) {
  const findings = verifyProviderProtocolSchemas();
  if (findings.length)
    throw new Error(`Protocol compatibility drift:\n${findings.join('\n')}`);
  console.log(
    'ACP and Codex adapter dispatch match their pinned protocol schemas.',
  );
}
