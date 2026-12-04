import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript-api';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { reportLiteralStyles } from './lib/literal-style-advisory.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';

const ROOTS = [
  'src-ui/src',
  'packages/sdk/src/components',
  'packages/basis-pane/src',
  'packages/board-pane/src',
];
// Pre-`--k-*` token families. This is the growth-only guard for the token
// burn-down (#1225, folding #27; #4690 for font and radius): a file may not
// gain a reference to one. The status and shadow families map to
// `--k-negative`, `--k-caution`, `--k-positive` and `--k-shadow`, and now to
// the role layer's five state tones and two elevations (`--st-success`,
// `--st-warning`, `--st-danger`, `--st-info`, `--st-neutral`, `--st-elev-1`,
// `--st-elev-2`; `--health-*` and `--status-*` are state aliases too). Station's
// own role families (`--layer-*`, `--motion-*`, `--ease-*`) and
// component-scoped custom properties are not legacy and stay out.
export const LEGACY_TOKEN =
  /var\(\s*(--(?:space|text|radius|font|bg|border|accent|color|error|warning|success|shadow|health|status)-[\w-]+)/g;
const STANDARD_ACTION =
  /(?:__action\b|__confirm\b|--(?:primary|secondary|danger)\b)/;
const ACTION_TAG = /^(?:button|Button|ActionControl|NoticeAction)$/;
// The kit's Badge and StatusBadge are uppercase mono tags with a 128px floor.
// A state is a StatusChip, a kind or scope a Tag, a number a Count. Panes
// import published packages only, so the rule covers the shell.
const KIT_STATE_BADGE = /^(?:Badge|StatusBadge)$/;
// Button has four variants and two sizes. The retired ones still render (as
// secondary, danger and ghost with tone="link"), so a caller that has not
// moved keeps working, but a new one is refused.
const BUTTON_TAG = /^(?:Button|ActionControl)$/;
const RETIRED_BUTTON_PROPS = Object.freeze({
  variant: new Set(['link', 'danger-outline', 'success']),
  size: new Set(['lg', 'large']),
});
// One fix per finding kind, so a message never suggests the element that
// triggered it.
const REMEDIES = Object.freeze({
  'legacy-token': 'use the canonical --k-* token.',
  'bespoke-action': 'use Button (ActionControl in packages) or NoticeAction.',
  'bespoke-dialog': 'use Dialog or ConfirmModal (host.confirm in a pane).',
  'state-badge':
    'use StatusChip for a state, Tag for a kind or scope, Count for a number.',
  'retired-button':
    'use primary, secondary, ghost (tone="link" for a link) or danger, at size sm or md.',
  'alert-with-action':
    'use ErrorState with an action (variant="compact" inline). If the action is not a recovery (dismiss, conflict choice, navigation), baseline it with a reason in the PR.',
});

const KIT_MODULE = /^@kontourai\/ui(?:\/|$)/;
// The modules that own a Button: the shell's re-export, the SDK's control, the
// SDK package and the components barrel. A namespace import of one of these
// supplies `NS.Button`; any other module's `Button` is not this component.
const BUTTON_MODULE =
  /(?:^|\/)(?:Button|ActionControl|components)$|^@kontourai\/station-sdk(?:\/|$)/;

/** An expression without the parentheses and type assertions around it. */
function unwrapExpression(node) {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  )
    current = current.expression;
  return current;
}

/**
 * The local names a file gives the components these rules are about, so a
 * renamed import (`import { Badge as Marker }`), a namespace import
 * (`Kit.Badge`, `UI.Button`) and a one-hop alias (`const Action = Button`,
 * written at the top level or inside a function) are read as what they are. A
 * name the file does not import is still matched by its own spelling, as
 * before. `badge` maps a local name to the kit component.
 */
function componentBindings(ast) {
  const badge = new Map();
  const button = new Set();
  const kitNamespaces = new Set();
  // Namespace imports of a module that owns a Button (see BUTTON_MODULE).
  const namespaces = new Set();
  const aliases = [];
  for (const statement of ast.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const kit =
      ts.isStringLiteral(statement.moduleSpecifier) &&
      KIT_MODULE.test(statement.moduleSpecifier.text);
    const bindings = statement.importClause?.namedBindings;
    if (!bindings) continue;
    if (ts.isNamespaceImport(bindings)) {
      if (BUTTON_MODULE.test(statement.moduleSpecifier.text))
        namespaces.add(bindings.name.text);
      if (kit) kitNamespaces.add(bindings.name.text);
      continue;
    }
    for (const element of bindings.elements) {
      const imported = (element.propertyName ?? element.name).text;
      if (kit && KIT_STATE_BADGE.test(imported))
        badge.set(element.name.text, imported);
      if (BUTTON_TAG.test(imported)) button.add(element.name.text);
    }
  }
  const collectAliases = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      const target = unwrapExpression(node.initializer);
      if (
        ts.isIdentifier(target) ||
        (ts.isPropertyAccessExpression(target) &&
          ts.isIdentifier(target.expression))
      )
        aliases.push([node.name.text, target.getText(ast)]);
    }
    ts.forEachChild(node, collectAliases);
  };
  collectAliases(ast);
  for (let changed = true; changed; ) {
    changed = false;
    for (const [name, target] of aliases) {
      const [namespace, member] = target.split('.');
      const kitName =
        badge.get(target) ??
        (member !== undefined &&
        kitNamespaces.has(namespace) &&
        KIT_STATE_BADGE.test(member)
          ? member
          : undefined) ??
        (KIT_STATE_BADGE.test(target) ? target : undefined);
      if (kitName && !badge.has(name)) {
        badge.set(name, kitName);
        changed = true;
      }
      if (
        (button.has(target) ||
          BUTTON_TAG.test(target) ||
          (member !== undefined &&
            namespaces.has(namespace) &&
            BUTTON_TAG.test(member))) &&
        !button.has(name)
      ) {
        button.add(name);
        changed = true;
      }
    }
  }
  return { badge, button, kitNamespaces, namespaces };
}

/**
 * Every string a JSX attribute value can evaluate to. Only operands that can
 * supply the value are read: both branches of a conditional, both sides of
 * `||` and `??`, the right side of `&&` and of a comma. A comparison, the
 * condition of a conditional and the left side of `&&` (a guard, or a truthy
 * literal that the right side replaces) never become the prop's value, so
 * `mode === "link" && "primary"` is `primary`.
 */
function literalAttributeValues(initializer) {
  const values = [];
  const walk = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      values.push(node.text);
    else if (ts.isJsxExpression(node) && node.expression) walk(node.expression);
    else if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node)
    )
      walk(node.expression);
    else if (ts.isConditionalExpression(node)) {
      walk(node.whenTrue);
      walk(node.whenFalse);
    } else if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (
        operator === ts.SyntaxKind.BarBarToken ||
        operator === ts.SyntaxKind.QuestionQuestionToken
      ) {
        walk(node.left);
        walk(node.right);
      } else if (
        operator === ts.SyntaxKind.AmpersandAmpersandToken ||
        operator === ts.SyntaxKind.CommaToken
      )
        walk(node.right);
    }
  };
  walk(initializer);
  return values;
}

/** The literal text of a string-valued JSX attribute initializer, if any. */
function literalAttributeText(initializer) {
  const literal = ts.isStringLiteral(initializer)
    ? initializer
    : ts.isJsxExpression(initializer) &&
        initializer.expression &&
        (ts.isStringLiteral(initializer.expression) ||
          ts.isNoSubstitutionTemplateLiteral(initializer.expression))
      ? initializer.expression
      : undefined;
  return literal?.text;
}

function hasLiteralRole(opening, ast, pattern) {
  return opening.attributes.properties.some(
    (attribute) =>
      ts.isJsxAttribute(attribute) &&
      attribute.initializer &&
      attribute.name.getText(ast) === 'role' &&
      pattern.test(literalAttributeText(attribute.initializer) ?? ''),
  );
}

/** New standard actions use shared controls; composite widget buttons remain valid. */
export function inspectComponentStyle(file, source) {
  const findings = [];
  if (file.endsWith('.css')) {
    const css = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '');
    for (const match of css.matchAll(LEGACY_TOKEN)) {
      findings.push({ kind: 'legacy-token', key: match[1] });
    }
    return findings;
  }
  const ast = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const bindings = componentBindings(ast);
  /** The kit component a tag names (`Badge` or `StatusBadge`), by any local name. */
  const kitBadge = (tag) => {
    const named = bindings.badge.get(tag);
    if (named) return named;
    const [namespace, member, ...more] = tag.split('.');
    if (more.length === 0 && member !== undefined)
      return bindings.kitNamespaces.has(namespace) &&
        KIT_STATE_BADGE.test(member)
        ? member
        : undefined;
    return KIT_STATE_BADGE.test(tag) ? tag : undefined;
  };
  const isButton = (tag) => {
    if (bindings.button.has(tag) || BUTTON_TAG.test(tag)) return true;
    const [namespace, member, ...more] = tag.split('.');
    return (
      more.length === 0 &&
      member !== undefined &&
      bindings.namespaces.has(namespace) &&
      BUTTON_TAG.test(member)
    );
  };
  // `alert` is the nearest enclosing role="alert" element, if any.
  function visit(node, alert = undefined) {
    // A hand-rolled error surface with its own retry/recovery action is the
    // job ErrorState owns (`variant="compact"` for inline use). Each action
    // belongs to its NEAREST alert, and each alert that receives one counts
    // once: nesting around one action is one finding, independent actions in
    // independent alerts are separate findings.
    if (
      ts.isJsxElement(node) &&
      hasLiteralRole(node.openingElement, ast, /^alert$/)
    ) {
      const own = { hit: false };
      visit(node.openingElement, alert);
      for (const child of node.children) visit(child, own);
      visit(node.closingElement, alert);
      if (own.hit)
        findings.push({
          kind: 'alert-with-action',
          key: node.openingElement.tagName.getText(ast),
        });
      return;
    }
    if (
      alert &&
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ACTION_TAG.test(node.tagName.getText(ast))
    )
      alert.hit = true;
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(ast);
      if (tag === 'dialog') {
        findings.push({ kind: 'bespoke-dialog', key: tag });
      }
      const badgeName = kitBadge(tag);
      if (badgeName && file.startsWith('src-ui/')) {
        // The key names the kit component, not the local alias.
        findings.push({ kind: 'state-badge', key: badgeName });
      }
      if (isButton(tag)) {
        for (const attribute of node.attributes.properties) {
          if (!ts.isJsxAttribute(attribute) || !attribute.initializer) continue;
          const name = attribute.name.getText(ast);
          if (!RETIRED_BUTTON_PROPS[name]) continue;
          for (const value of literalAttributeValues(attribute.initializer))
            if (RETIRED_BUTTON_PROPS[name].has(value))
              findings.push({
                kind: 'retired-button',
                key: `${name}="${value}"`,
              });
        }
      }
      if (/^[a-z]/.test(tag) && !tag.includes('.')) {
        for (const attribute of node.attributes.properties) {
          if (!ts.isJsxAttribute(attribute) || !attribute.initializer) continue;
          const name = attribute.name.getText(ast);
          const value = attribute.initializer.getText(ast);
          if (
            tag === 'button' &&
            name === 'className' &&
            STANDARD_ACTION.test(value)
          ) {
            findings.push({ kind: 'bespoke-action', key: value });
          }
          if (
            name === 'role' &&
            /^(?:alert)?dialog$/.test(
              literalAttributeText(attribute.initializer) ?? '',
            )
          ) {
            findings.push({ kind: 'bespoke-dialog', key: tag });
          }
        }
      }
    }
    ts.forEachChild(node, (child) => visit(child, alert));
  }
  visit(ast);
  return findings;
}

function inventory(files, readFile) {
  const counts = {};
  for (const file of files) {
    if (
      /(?:^|\/)(?:__tests__|__fixtures__)\//.test(file) ||
      /\.(?:test|spec)\./.test(file)
    )
      continue;
    const findings = inspectComponentStyle(file, readFile(file));
    if (findings.length === 0) continue;
    counts[file] = {};
    for (const finding of findings) {
      const key = `${finding.kind}:${finding.key}`;
      counts[file][key] = (counts[file][key] ?? 0) + 1;
    }
  }
  return counts;
}

export function compareComponentStyle(current, baseline) {
  for (const inventory of [current, baseline]) {
    if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory))
      throw new Error('Component/style inventory must be an object');
    for (const counts of Object.values(inventory)) {
      if (
        !counts ||
        typeof counts !== 'object' ||
        Array.isArray(counts) ||
        Object.values(counts).some(
          (count) => !Number.isSafeInteger(count) || count < 0,
        )
      )
        throw new Error('Component/style counts must be nonnegative integers');
    }
  }
  const added = [];
  for (const [file, counts] of Object.entries(current)) {
    for (const [key, count] of Object.entries(counts)) {
      const inherited = baseline[file]?.[key] ?? 0;
      if (count > inherited)
        added.push({ file, key, added: count - inherited });
    }
  }
  return added;
}

export function componentStyleInventory(root = process.cwd()) {
  const files = execFileSyncBounded(
    'git',
    ['ls-files', '-co', '--exclude-standard', '-z', '--', ...ROOTS],
    {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
    },
  )
    .split('\0')
    .filter((file) => /\.(?:tsx|css)$/.test(file));
  if (!files.length)
    throw new Error('Component/style scan found no source files');
  return inventory([...new Set(files)], (file) =>
    readFileSync(resolve(root, file), 'utf8'),
  );
}

if (invokedDirectly(import.meta.url)) {
  const baseline = JSON.parse(
    readFileSync('scripts/component-style-hygiene-baseline.json', 'utf8'),
  );
  if (baseline.version !== 1)
    throw new Error('Unsupported component/style baseline version');
  const added = compareComponentStyle(
    componentStyleInventory(),
    baseline.files,
  );
  for (const finding of added) {
    console.error(
      `${finding.file}: ${finding.key} (+${finding.added}); ${REMEDIES[finding.key.split(':', 1)[0]]}`,
    );
  }
  console.log(
    `Component/style hygiene: ${added.length} new legacy-token, bespoke-action, bespoke-dialog, state-badge, retired-button or alert-with-action finding(s).`,
  );
  if (added.length) process.exitCode = 1;
  try {
    reportLiteralStyles();
  } catch (error) {
    console.warn('Literal style advisory could not complete:', error.message);
  }
}
