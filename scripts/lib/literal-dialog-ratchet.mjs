import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import ts from 'typescript-api';
import { execFileSyncBounded } from './bounded-capture.mjs';

const ownerModules = new Set([
  'src-ui/src/components/Dialog',
  'src-ui/src/components/ResponsiveDialogSurface',
  'src-ui/src/components/ResponsiveDialogForm',
  'src-ui/src/components/ResponsiveDialogInline',
  'src-ui/src/components/modals/ConfirmModal',
]);

const anchoredRoleBindings = new Set([
  'src-ui/src/components/AnchoredMenu',
  'src-ui/src/components/project-sidebar/SidebarPopover',
]);

const preShellDialogCeilings = {
  // Connect supplies the pre-shell pairing modal. Its package is consumed by
  // the Station shell and cannot import the shell's dialog frame.
  'packages/connect/src/react/ConnectionManagerModalContent.tsx': 1,
};

const packageExemptions = new Set([
  // SDK auth renewal renders in plugin hosts that cannot import the Station shell.
  'packages/sdk/src/components/AuthStatusBadge.tsx',
  // The published SDK picker owns focus for hosts without Station shell imports.
  'packages/sdk/src/components/AutoSelectModal.tsx',
  // The example's event editor runs as a plugin and uses its local modal stack.
  'examples/enterprise-layout/src/CreateEventModal.tsx',
  // The plugin's three opportunity editors share the example's local modal stack.
  'examples/enterprise-layout/src/OpportunityModal.tsx',
  // The example's stacked confirmation uses the plugin's local modal stack.
  'examples/enterprise-layout/src/components/ConfirmModal.tsx',
  // The plugin's search modal uses the local stack alongside its editors.
  'examples/enterprise-layout/src/components/SearchModal.tsx',
]);

function ownerBindings(file, ast) {
  const bindings = new Set();
  for (const statement of ast.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier.text;
    const path = specifier.startsWith('@/')
      ? `src-ui/src/${specifier.slice(2)}`
      : posix.normalize(posix.join(posix.dirname(file), specifier));
    const module = path.replace(/\.[jt]sx?$/, '');
    if (!ownerModules.has(module) && !anchoredRoleBindings.has(module))
      continue;
    const imports = statement.importClause?.namedBindings;
    if (!imports || !ts.isNamedImports(imports)) continue;
    for (const binding of imports.elements) {
      if (
        (binding.propertyName ?? binding.name).text === posix.basename(module)
      )
        bindings.add(binding.name.text);
    }
  }
  return bindings;
}

function* expressionBranches(expression) {
  if (!expression) return;
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isTypeAssertionExpression(expression)
  ) {
    yield* expressionBranches(expression.expression);
  } else if (ts.isConditionalExpression(expression)) {
    yield* expressionBranches(expression.whenTrue);
    yield* expressionBranches(expression.whenFalse);
  } else {
    yield expression;
  }
}

function* spreadRoleValues(expression) {
  for (const branch of expressionBranches(expression)) {
    if (!ts.isObjectLiteralExpression(branch)) continue;
    for (const property of branch.properties) {
      if (ts.isSpreadAssignment(property)) {
        yield* spreadRoleValues(property.expression);
      } else if (
        ts.isPropertyAssignment(property) &&
        (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
        property.name.text === 'role'
      ) {
        yield* expressionBranches(property.initializer);
      }
    }
  }
}

function literalDialogRoles(file, source) {
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const owners = ownerBindings(file, ast);
  const findings = [];
  function visit(node) {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      !owners.has(node.tagName.getText(ast))
    ) {
      for (const attribute of node.attributes.properties) {
        let values;
        if (ts.isJsxSpreadAttribute(attribute)) {
          values = spreadRoleValues(attribute.expression);
        } else if (attribute.name.getText(ast) === 'role') {
          const initializer = attribute.initializer;
          values = expressionBranches(
            initializer && ts.isJsxExpression(initializer)
              ? initializer.expression
              : initializer,
          );
        } else {
          continue;
        }
        for (const value of values) {
          if (
            ts.isStringLiteralLike(value) &&
            (value.text === 'dialog' || value.text === 'alertdialog')
          ) {
            const line =
              ast.getLineAndCharacterOfPosition(value.getStart(ast)).line + 1;
            findings.push({ role: value.text, line });
            break;
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return findings;
}

export function checkLiteralDialogs() {
  const baseline = JSON.parse(
    readFileSync(
      new URL('../literal-dialog-baseline.json', import.meta.url),
      'utf8',
    ),
  );
  for (const [file, count] of Object.entries(baseline)) {
    if (!Number.isInteger(count) || count < 1) {
      throw new Error(`Invalid literal dialog ceiling for ${file}`);
    }
  }
  let total = 0;
  let passed = true;
  const paths = execFileSyncBounded(
    'git',
    ['ls-files', '-co', '--exclude-standard', '-z'],
    { encoding: 'utf8' },
  ).split('\0');
  for (const file of new Set(paths)) {
    if (
      !file.endsWith('.tsx') ||
      /(^|\/)(__tests__|tests|fixtures)\//.test(file) ||
      /\.(test|spec)\.tsx$/.test(file) ||
      ownerModules.has(file.slice(0, -4)) ||
      packageExemptions.has(file)
    )
      continue;
    const source = readFileSync(file, 'utf8');
    if (!source.includes('role')) continue;
    const findings = literalDialogRoles(file, source);
    total += findings.length;
    const ceiling = Object.hasOwn(preShellDialogCeilings, file)
      ? preShellDialogCeilings[file]
      : Object.hasOwn(baseline, file)
        ? baseline[file]
        : 0;
    if (findings.length <= ceiling) continue;
    passed = false;
    console.error(
      `FAIL: ${file} renders ${findings.length} literal dialog role(s), above its ceiling ${ceiling}. Use Dialog or ResponsiveDialogSurface.`,
    );
    for (const { line, role } of findings)
      console.error(`  ${file}:${line}: role="${role}"`);
  }
  if (passed)
    console.log(
      `OK: ${total} literal dialog roles within their per-file ceilings.`,
    );
  return passed;
}
