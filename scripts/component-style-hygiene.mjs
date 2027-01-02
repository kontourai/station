import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript-api';
import { appearingMessage } from './lib/appearing-message.mjs';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { packageDialogRole } from './lib/literal-dialog-ratchet.mjs';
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
// A solid fill, or the foreground on one, that reads the kit's action role
// directly. A device accent choice is written onto the Station accent role
// (`--st-accent` and `--st-on-accent`, lib/accent-contrast.ts), not onto the
// kit token, so such a fill stays kit green under a custom accent.
const KIT_ACCENT_FILL =
  /(?:^|[;{\s])(?:background|background-color|fill):\s*(?:var\(\s*--k-action(?:-contrast)?(?![\w-])|color-mix\([^;]*var\(\s*--k-action(?![\w-]))/g;
// A callout offers at most one action, drawn as a link; a filled primary
// button or a second control in its `action` is a finding. The shared API is
// still a free-form node (step 3 changes it), so this refuses new sites.
const CALLOUT_TAG = /^PageCallout$/;
const CALLOUT_CONTROL =
  /^(?:button|Button|ActionControl|NoticeAction|InlineLink|a|Link)$/;
const STANDARD_ACTION =
  /(?:__action\b|__confirm\b|--(?:primary|secondary|danger)\b)/;
const ACTION_TAG = /^(?:button|Button|ActionControl|NoticeAction)$/;
const CONNECT_REACT_ROOT = 'packages/connect/src/react';
const DIALOG_OWNERS = new Set([
  // The shared surface owns the native dialog role for modal and inline frames.
  'src-ui/src/components/ResponsiveDialogSurface.tsx',
  'src-ui/src/components/ResponsiveDialogForm.tsx',
  'src-ui/src/components/ResponsiveDialogInline.tsx',
]);
const ALERT_OWNERS = new Set(['packages/sdk/src/components/ErrorState.tsx']);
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
// The buttons of all rows have one height and one inset, set on the shared
// Button (`views/page-layout.css`). A native button in a row's control brings
// its own and stands out of line. A switch is the Toggle's own element, and the
// options of the shared segmented control sit in a track of the row's height.
const ROW_TAG = /^PageRow$|\.PageRow$/;
const ROW_CONTROL_PART = /\bsegmented__option\b/;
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
  'kit-accent-fill':
    'a solid accent fill reads var(--st-accent) (and var(--st-on-accent) for its text), so a custom accent reaches it.',
  'callout-action':
    'a callout offers one link action (Button variant="ghost" tone="link"), never a filled primary button or a second control.',
  'raw-row-button':
    'a button in a row is the shared Button, so all rows have one button height.',
  'raw-checkbox':
    'use Toggle for a setting, a visual choice for layout, or Checkbox for multi-selection.',
  'raw-picker':
    'use TimeField for a time and DateField for a date or a date and time.',
  'raw-select':
    'use a shared choice menu or a segmented control with previews for a short list.',
  'kit-select':
    'the kit Select renders a native select. Use a shared choice menu, visual options or a searchable picker.',
  'alert-with-action':
    'use ErrorState with an action (variant="compact" inline). If the action is not a recovery (dismiss, conflict choice, navigation), baseline it with a reason in the PR.',
  'loose-message':
    'a message that appears after an action or event uses AttachedNotice on its control, WriteOutcome beside its button, or a toast. If it is there when the page opens and stays, put it inside <LastingState>.',
  'inserted-notice':
    'this block pushes the page when it appears. Use AttachedNotice on its control, or let it replace the content that failed (a list or its error). If it is there when the page opens and stays, put it inside <LastingState>.',
  'literal-alert': 'use ErrorState for errors or ReadFailure for failed reads.',
});

// Inputs the browser draws its own mark, spacing and text in.
const PICKER_TYPE = /^(?:time|date|datetime-local|month|week)$/i;
const PICKER_OWNERS = new Set([
  'src-ui/src/components/TimeField.tsx',
  'src-ui/src/components/DateField.tsx',
]);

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

const OTHER_DECLARATION = Object.freeze({ other: true });

/**
 * What a destructuring declaration binds `name` to: the member of an object
 * pattern (`const { Button } = UI`, `const { Button: Action } = UI`) when it is
 * a plain one, and any other binding (a nested pattern, a rest, an array) is
 * just some other declaration.
 */
function patternBinding(declaration, name) {
  const pattern = declaration.name;
  if (ts.isObjectBindingPattern(pattern))
    for (const element of pattern.elements)
      if (
        !element.dotDotDotToken &&
        ts.isIdentifier(element.name) &&
        element.name.text === name
      )
        return { other: true, binding: element, declaration };
  return OTHER_DECLARATION;
}

/** A `var` list: it is not block-scoped, so it belongs to the function. */
function isVarList(list) {
  return (list.flags & ts.NodeFlags.BlockScoped) === 0;
}

/**
 * The `var` declarations a function (or the file, or a namespace) holds
 * anywhere in its body, nested blocks and loops included, which is where a
 * `var` is scoped. A nested function keeps its own.
 */
function hoistedVar(root, name) {
  let found;
  const walk = (node) => {
    if (found) return;
    if (ts.isVariableDeclarationList(node) && isVarList(node)) {
      for (const declaration of node.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          if (declaration.name.text === name) {
            found = declaration;
            return;
          }
        } else if (boundNames(declaration.name).includes(name)) {
          found = patternBinding(declaration, name);
          return;
        }
      }
    }
    if (node !== root && (ts.isFunctionLike(node) || ts.isClassLike(node)))
      return;
    ts.forEachChild(node, walk);
  };
  walk(root);
  return found;
}

/** The identifiers a binding name (a name or a destructuring pattern) declares. */
function boundNames(name, out = []) {
  if (ts.isIdentifier(name)) out.push(name.text);
  else
    for (const element of name.elements)
      if (ts.isBindingElement(element)) boundNames(element.name, out);
  return out;
}

/**
 * The declaration of `name` that `scope` itself introduces: an import, a
 * variable, a function or class, or a parameter. Anything that is not an
 * import or a plain `const X = ...` is `OTHER_DECLARATION`, which still hides
 * an outer binding of the same name.
 */
function declarationIn(scope, name) {
  const fromList = (list) => {
    for (const declaration of list.declarations) {
      if (ts.isIdentifier(declaration.name)) {
        if (declaration.name.text === name) return declaration;
      } else if (boundNames(declaration.name).includes(name))
        return patternBinding(declaration, name);
    }
    return undefined;
  };
  // A `var` is the function's, not the block's: a nested block does not
  // declare it, and the function (or file) that holds it does.
  const holdsVars =
    ts.isSourceFile(scope) ||
    ts.isModuleBlock(scope) ||
    (ts.isBlock(scope) && ts.isFunctionLike(scope.parent));
  const fromStatements = (statements) => {
    for (const statement of statements) {
      if (ts.isVariableStatement(statement)) {
        if (isVarList(statement.declarationList) && !holdsVars) continue;
        const found = fromList(statement.declarationList);
        if (found) return found;
      } else if (
        ts.isFunctionDeclaration(statement) &&
        statement.name?.text === name
      )
        return { other: true, component: statement };
      else if (
        ts.isClassDeclaration(statement) &&
        statement.name?.text === name
      )
        return OTHER_DECLARATION;
      else if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause;
        if (clause?.name?.text === name)
          return {
            other: true,
            defaultImportFrom: statement.moduleSpecifier.text,
          };
        const bindings = clause?.namedBindings;
        if (!bindings) continue;
        if (ts.isNamespaceImport(bindings)) {
          if (bindings.name.text === name) return bindings;
        } else
          for (const element of bindings.elements)
            if (element.name.text === name) return element;
      }
    }
    return undefined;
  };
  if (
    ts.isSourceFile(scope) ||
    ts.isBlock(scope) ||
    ts.isModuleBlock(scope) ||
    ts.isCaseClause(scope) ||
    ts.isDefaultClause(scope)
  )
    return (
      fromStatements(scope.statements) ??
      (ts.isSourceFile(scope) || ts.isModuleBlock(scope)
        ? hoistedVar(scope, name)
        : undefined)
    );
  if (ts.isFunctionLike(scope)) {
    if (
      scope.parameters.some((parameter) =>
        boundNames(parameter.name).includes(name),
      )
    )
      return OTHER_DECLARATION;
    return scope.body ? hoistedVar(scope.body, name) : undefined;
  }
  if (
    (ts.isForStatement(scope) ||
      ts.isForInStatement(scope) ||
      ts.isForOfStatement(scope)) &&
    scope.initializer &&
    ts.isVariableDeclarationList(scope.initializer) &&
    !isVarList(scope.initializer)
  )
    return fromList(scope.initializer);
  if (ts.isCatchClause(scope) && scope.variableDeclaration)
    return fromList({ declarations: [scope.variableDeclaration] });
  return undefined;
}

/**
 * Reads what a JSX tag is, in the scope it is written in, so a renamed import
 * (`import { Badge as Marker }`), a namespace import (`Kit.Badge`, `UI.Button`)
 * and an alias (`const Action = Button`, `const Action = UI . Button`, at the
 * top level or inside a function) are read as what they are. A name resolves
 * through the nearest enclosing declaration of it, so an alias in one function
 * does not reach a same-named parameter or variable in another, and an inner
 * declaration hides an outer one. A name the file does not declare is still
 * matched by its own spelling, as before. Namespace and member names come from
 * the syntax tree, so spacing never matters.
 */
const NOT_A_COMPONENT = Object.freeze({
  badge: undefined,
  button: false,
  namespace: undefined,
});

function createResolver() {
  const spelled = (name) => ({
    badge: KIT_STATE_BADGE.test(name) ? name : undefined,
    button: BUTTON_TAG.test(name),
    namespace: undefined,
  });
  const resolveName = (name, from, seen = new Set()) => {
    for (let scope = from; scope; scope = scope.parent) {
      const found = declarationIn(scope, name);
      if (!found) continue;
      if (ts.isNamespaceImport(found)) {
        const module = found.parent.parent.moduleSpecifier.text;
        return {
          ...spelled(name),
          namespace: {
            button: BUTTON_MODULE.test(module),
            kit: KIT_MODULE.test(module),
          },
        };
      }
      if (ts.isImportSpecifier(found)) {
        // The imported symbol and its module say what it is; the local name
        // does not (`import { Field as Button }` is a Field).
        const imported = (found.propertyName ?? found.name).text;
        const module = found.parent.parent.parent.moduleSpecifier.text;
        const kit = KIT_MODULE.test(module);
        return {
          badge:
            kit && KIT_STATE_BADGE.test(imported)
              ? imported
              : spelled(name).badge,
          kitSelect: kit && imported === 'Select',
          button: BUTTON_TAG.test(imported) && BUTTON_MODULE.test(module),
          namespace: undefined,
        };
      }
      if (found.defaultImportFrom !== undefined)
        // A default import is a Button only when its module owns one.
        return {
          badge: undefined,
          button: BUTTON_MODULE.test(found.defaultImportFrom),
          namespace: undefined,
        };
      if (found.binding) {
        // `const { Button } = UI`: the member of a namespace, read as `UI.Button`.
        if (seen.has(found.declaration)) return NOT_A_COMPONENT;
        seen.add(found.declaration);
        const source = found.declaration.initializer
          ? unwrapExpression(found.declaration.initializer)
          : undefined;
        const member = found.binding.propertyName ?? found.binding.name;
        if (source && ts.isIdentifier(source) && ts.isIdentifier(member))
          return resolveMember(
            source.text,
            member.text,
            found.declaration,
            seen,
          );
        return NOT_A_COMPONENT;
      }
      if (found.component) {
        // A local component is the shared Button when it passes its props on
        // to one.
        if (seen.has(found.component)) return NOT_A_COMPONENT;
        seen.add(found.component);
        return forwardsButton(found.component, seen)
          ? { badge: undefined, button: true, namespace: undefined }
          : NOT_A_COMPONENT;
      }
      if (ts.isVariableDeclaration(found)) {
        if (seen.has(found)) return NOT_A_COMPONENT;
        seen.add(found);
        if (!found.initializer) return resolveAssigned(found, name, seen);
        const target = unwrapExpression(found.initializer);
        let initial = NOT_A_COMPONENT;
        if (ts.isIdentifier(target))
          initial = resolveName(target.text, found, seen);
        else if (
          ts.isPropertyAccessExpression(target) &&
          ts.isIdentifier(target.expression) &&
          ts.isIdentifier(target.name)
        )
          initial = resolveMember(
            target.expression.text,
            target.name.text,
            found,
            seen,
          );
        else if (ts.isArrowFunction(target) || ts.isFunctionExpression(target))
          initial = forwardsButton(target, seen)
            ? { badge: undefined, button: true, namespace: undefined }
            : NOT_A_COMPONENT;
        // A `let` or `var` can be assigned again: `let Action = Link;
        // Action = Button;` can hold the shared Button, whatever it started as.
        if (found.parent.flags & ts.NodeFlags.Const) return initial;
        const later = resolveAssigned(found, name, seen);
        return {
          badge: initial.badge ?? later.badge,
          kitSelect: initial.kitSelect || later.kitSelect,
          button: initial.button || later.button,
          namespace: undefined,
        };
      }
      // Declared here as something else (a parameter, a destructured binding,
      // a local function or class, a variable of another kind): it is not the
      // shared component, whatever it is called.
      return NOT_A_COMPONENT;
    }
    // Spelling stands in only for a name the file never declares.
    return spelled(name);
  };
  const resolveMember = (namespace, member, from, seen = new Set()) => {
    const owner = resolveName(namespace, from, seen).namespace;
    return {
      badge: owner?.kit && KIT_STATE_BADGE.test(member) ? member : undefined,
      kitSelect: owner?.kit && member === 'Select',
      button: Boolean(owner?.button && BUTTON_TAG.test(member)),
      namespace: undefined,
    };
  };
  /**
   * What `name` is when its declaration has no value (`var Action;`) and the
   * code assigns it later (`Action = Button`): any value it can hold counts.
   */
  const resolveAssigned = (declaration, name, seen) => {
    const list = declaration.parent;
    let root = list.parent;
    if (isVarList(list))
      while (root.parent && !ts.isFunctionLike(root) && !ts.isSourceFile(root))
        root = root.parent;
    else root = root.parent ?? root;
    const result = { badge: undefined, button: false, namespace: undefined };
    const walk = (node) => {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(node.left) &&
        node.left.text === name &&
        // A write counts for this variable only when it is the binding the
        // write resolves to: a `let Action` in a nested block or function
        // takes its own assignments.
        bindingOf(name, node) === declaration
      ) {
        const value = unwrapExpression(node.right);
        let assigned = NOT_A_COMPONENT;
        if (ts.isIdentifier(value))
          assigned = resolveName(value.text, node, seen);
        else if (
          ts.isPropertyAccessExpression(value) &&
          ts.isIdentifier(value.expression) &&
          ts.isIdentifier(value.name)
        )
          assigned = resolveMember(
            value.expression.text,
            value.name.text,
            node,
            seen,
          );
        result.kitSelect ||= assigned.kitSelect;
        result.button ||= assigned.button;
        result.badge ??= assigned.badge;
      }
      ts.forEachChild(node, walk);
    };
    walk(root);
    return result;
  };
  /** The declaration `name` refers to where `from` is written, if any. */
  const bindingOf = (name, from) => {
    for (let scope = from; scope; scope = scope.parent) {
      const found = declarationIn(scope, name);
      if (found) return found.declaration ?? found;
    }
    return undefined;
  };
  /** What the tag of a JSX element names, resolved where the element is. */
  const resolveOpening = (opening, seen = new Set()) => {
    const tag = opening.tagName;
    if (ts.isIdentifier(tag)) return resolveName(tag.text, opening, seen);
    if (
      ts.isPropertyAccessExpression(tag) &&
      ts.isIdentifier(tag.expression) &&
      ts.isIdentifier(tag.name)
    )
      return resolveMember(tag.expression.text, tag.name.text, opening, seen);
    return { badge: undefined, button: false, namespace: undefined };
  };
  /**
   * Whether a component passes its props on to the shared Button: it renders
   * one with the props it was given spread onto it (`<Button {...props} />`,
   * or the rest of a destructured parameter).
   */
  const forwardsButton = (component, seen) => {
    const parameter = component.parameters[0]?.name;
    const passed = new Set();
    // The names a destructured parameter binds, by the prop they read.
    const bound = new Map();
    if (parameter && ts.isIdentifier(parameter)) passed.add(parameter.text);
    else if (parameter && ts.isObjectBindingPattern(parameter))
      for (const element of parameter.elements) {
        if (!ts.isIdentifier(element.name)) continue;
        if (element.dotDotDotToken) passed.add(element.name.text);
        else {
          // The prop a binding reads, by its value: `{ variant }`,
          // `{ variant: choice }` and `{ "variant": choice }` all read
          // `variant`. A computed key is not read.
          const key = element.propertyName;
          const prop = !key
            ? element.name.text
            : ts.isIdentifier(key) ||
                ts.isStringLiteral(key) ||
                ts.isNumericLiteral(key)
              ? key.text
              : undefined;
          if (prop !== undefined) bound.set(element.name.text, prop);
        }
      }
    if ((passed.size === 0 && bound.size === 0) || !component.body)
      return false;
    // A name passes the component's own props on only where it still means
    // the parameter: a local of the same name in a nested scope is another
    // value, and passing it forwards nothing.
    const isParameter = (name, from) => {
      for (let scope = from; scope; scope = scope.parent)
        if (declarationIn(scope, name)) return scope === component;
      return false;
    };
    // `variant={props.variant}` and `variant={variant}` pass the prop on by
    // name, exactly as a spread would.
    const passesProp = (attribute) => {
      if (!ts.isJsxAttribute(attribute) || !attribute.initializer) return false;
      const expression = ts.isJsxExpression(attribute.initializer)
        ? attribute.initializer.expression
        : undefined;
      const value = expression ? unwrapExpression(expression) : undefined;
      if (!value) return false;
      const prop = attribute.name.getText();
      if (ts.isIdentifier(value))
        return bound.get(value.text) === prop && isParameter(value.text, value);
      return (
        ts.isPropertyAccessExpression(value) &&
        ts.isIdentifier(value.expression) &&
        passed.has(value.expression.text) &&
        isParameter(value.expression.text, value) &&
        value.name.text === prop
      );
    };
    let forwards = false;
    const walk = (node) => {
      if (forwards) return;
      if (
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        node.attributes.properties.some(
          (attribute) =>
            (ts.isJsxSpreadAttribute(attribute) &&
              ts.isIdentifier(attribute.expression) &&
              passed.has(attribute.expression.text) &&
              isParameter(attribute.expression.text, attribute)) ||
            passesProp(attribute),
        ) &&
        resolveOpening(node, seen).button
      ) {
        forwards = true;
        return;
      }
      ts.forEachChild(node, walk);
    };
    walk(component.body);
    return forwards;
  };
  return resolveOpening;
}

/**
 * Every string a JSX attribute value can evaluate to. Only operands that can
 * supply the value are read: both branches of a conditional, both sides of
 * `||` and `??`, the right side of `&&` and of a comma. A comparison, the
 * condition of a conditional and the left side of `&&` (a guard, or a truthy
 * literal that the right side replaces) never become the prop's value, so
 * `mode === "link" && "primary"` is `primary`.
 */
function visitValueLeaves(initializer, visit, resolveIdentifier) {
  const seen = new Set();
  const walk = (expression) => {
    const node = unwrapExpression(expression);
    if (ts.isIdentifier(node) && resolveIdentifier) {
      const value = resolveIdentifier(node);
      if (!value || seen.has(value)) return;
      seen.add(value);
      walk(value);
      seen.delete(value);
    } else if (ts.isJsxExpression(node) && node.expression)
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
    } else visit(node);
  };
  walk(initializer);
}

function literalAttributeValues(initializer, resolveIdentifier) {
  const values = [];
  visitValueLeaves(
    initializer,
    (node) => {
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
        values.push(node.text);
    },
    resolveIdentifier,
  );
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

/** The source of an element's `className`, or nothing. */
function classText(opening, ast) {
  const attribute = opening.attributes.properties.find(
    (candidate) =>
      ts.isJsxAttribute(candidate) &&
      candidate.name.getText(ast) === 'className',
  );
  return attribute?.initializer?.getText(ast) ?? '';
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

function constantInitializer(identifier) {
  for (let scope = identifier.parent; scope; scope = scope.parent) {
    const declaration = declarationIn(scope, identifier.text);
    if (!declaration) continue;
    return ts.isVariableDeclaration(declaration) &&
      declaration.parent.flags & ts.NodeFlags.Const
      ? declaration.initializer
      : undefined;
  }
}

function alertValues(initializer) {
  return literalAttributeValues(initializer, constantInitializer);
}

function setsAlertRole(initializer) {
  return alertValues(initializer).includes('alert');
}

function spreadSetsAlertRole(expression, seen = new Set()) {
  if (seen.has(expression)) return false;
  seen.add(expression);
  let found = false;
  visitValueLeaves(
    expression,
    (node) => {
      if (!ts.isObjectLiteralExpression(node)) return;
      found ||= node.properties.some((property) => {
        if (ts.isSpreadAssignment(property))
          return spreadSetsAlertRole(property.expression, seen);
        if (ts.isShorthandPropertyAssignment(property))
          return property.name.text === 'role' && setsAlertRole(property.name);
        if (!ts.isPropertyAssignment(property)) return false;
        const name = property.name;
        const role = ts.isComputedPropertyName(name)
          ? alertValues(name.expression).includes('role')
          : (ts.isIdentifier(name) || ts.isStringLiteral(name)) &&
            name.text === 'role';
        return role && setsAlertRole(property.initializer);
      });
    },
    constantInitializer,
  );
  seen.delete(expression);
  return found;
}

function hasAlertRole(opening) {
  return opening.attributes.properties.some((attribute) =>
    ts.isJsxSpreadAttribute(attribute)
      ? spreadSetsAlertRole(attribute.expression)
      : ts.isIdentifier(attribute.name) &&
        attribute.name.text === 'role' &&
        attribute.initializer &&
        setsAlertRole(attribute.initializer),
  );
}

function alertRoleWrite(node) {
  if (ts.isCallExpression(node) && node.arguments.length >= 2) {
    const callee = unwrapExpression(node.expression);
    const method = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
    if (!ts.isIdentifier(method)) return;
    const [name, value] = node.arguments;
    if (method.text === 'createElement' && spreadSetsAlertRole(value))
      return 'createElement';
    if (
      method.text === 'assign' &&
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === 'Object' &&
      node.arguments.slice(1).some((source) => spreadSetsAlertRole(source))
    )
      return 'Object.assign';
    if (
      method.text === 'setAttribute' &&
      ts.isPropertyAccessExpression(callee) &&
      alertValues(name).includes('role') &&
      setsAlertRole(value)
    )
      return 'setAttribute';
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    ((ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === 'role') ||
      (ts.isElementAccessExpression(node.left) &&
        alertValues(node.left.argumentExpression).includes('role'))) &&
    setsAlertRole(node.right)
  )
    return 'role-assignment';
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
    for (const _fill of css.matchAll(KIT_ACCENT_FILL))
      findings.push({ kind: 'kit-accent-fill', key: '--k-action' });
    return findings;
  }
  const ast = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.TSX,
  );
  const alertOnly =
    file.endsWith('.ts') || file.startsWith(`${CONNECT_REACT_ROOT}/`);
  const countAlerts = !ALERT_OWNERS.has(file);
  const countDialogs = !DIALOG_OWNERS.has(file);
  let usedPackagePanel = false;
  const resolveTag = createResolver();
  // `alert` is the nearest enclosing role="alert" element, if any.
  function visit(node, alert = undefined) {
    const write = countAlerts && alertRoleWrite(node);
    if (write) findings.push({ kind: 'literal-alert', key: write });
    const message = appearingMessage(node, file);
    if (message) findings.push(message);
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      if (countAlerts && hasAlertRole(node))
        findings.push({
          kind: 'literal-alert',
          key: node.tagName.getText(ast),
        });
    }
    if (alertOnly) {
      ts.forEachChild(node, (child) => visit(child));
      return;
    }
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
      if (countDialogs && tag === 'dialog') {
        findings.push({ kind: 'bespoke-dialog', key: tag });
      }
      if (CALLOUT_TAG.test(tag)) {
        const action = node.attributes.properties.find(
          (attribute) =>
            ts.isJsxAttribute(attribute) &&
            attribute.name.getText(ast) === 'action' &&
            attribute.initializer,
        );
        if (action) {
          let controls = 0;
          let primary = false;
          const count = (child) => {
            if (
              ts.isJsxOpeningElement(child) ||
              ts.isJsxSelfClosingElement(child)
            ) {
              if (CALLOUT_CONTROL.test(child.tagName.getText(ast))) {
                controls += 1;
                for (const attribute of child.attributes.properties)
                  if (
                    ts.isJsxAttribute(attribute) &&
                    attribute.name.getText(ast) === 'variant' &&
                    attribute.initializer &&
                    literalAttributeValues(attribute.initializer).includes(
                      'primary',
                    )
                  )
                    primary = true;
              }
            }
            ts.forEachChild(child, count);
          };
          count(action.initializer);
          // Counted independently, so an inherited filled primary cannot
          // absorb a new control: a baselined callout that gains a second
          // control raises `:extra` and fails, though its `:primary` is the
          // same one the baseline already holds.
          if (primary)
            findings.push({ kind: 'callout-action', key: `${tag}:primary` });
          for (let extra = 1; extra < controls; extra += 1)
            findings.push({ kind: 'callout-action', key: `${tag}:extra` });
        }
      }
      if (ROW_TAG.test(tag) && file.startsWith('src-ui/src/')) {
        const control = node.attributes.properties.find(
          (attribute) =>
            ts.isJsxAttribute(attribute) &&
            attribute.name.getText(ast) === 'control' &&
            attribute.initializer,
        );
        const buttons = (child) => {
          if (
            (ts.isJsxOpeningElement(child) ||
              ts.isJsxSelfClosingElement(child)) &&
            child.tagName.getText(ast) === 'button' &&
            !hasLiteralRole(child, ast, /^switch$/) &&
            !ROW_CONTROL_PART.test(classText(child, ast))
          )
            findings.push({ kind: 'raw-row-button', key: 'button' });
          ts.forEachChild(child, buttons);
        };
        if (control) buttons(control.initializer);
      }
      // The kit wraps a native select. Count it separately so replacing a
      // raw select with the wrapper cannot consume a raw-select allowance.
      const resolved = resolveTag(node);
      if (tag === 'select') {
        findings.push({ kind: 'raw-select', key: tag });
      } else if (resolved.kitSelect && file.startsWith('src-ui/src/')) {
        findings.push({ kind: 'kit-select', key: 'Select' });
      }
      const badgeName = resolved.badge;
      if (badgeName && file.startsWith('src-ui/')) {
        // The key names the kit component, not the local alias.
        findings.push({ kind: 'state-badge', key: badgeName });
      }
      if (resolved.button) {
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
      if (
        /^input$/i.test(tag) &&
        file.startsWith('src-ui/src/') &&
        !PICKER_OWNERS.has(file)
      )
        for (const attribute of node.attributes.properties) {
          if (
            ts.isJsxAttribute(attribute) &&
            attribute.initializer &&
            attribute.name.getText(ast) === 'type'
          )
            for (const type of literalAttributeValues(attribute.initializer))
              if (PICKER_TYPE.test(type))
                findings.push({ kind: 'raw-picker', key: type.toLowerCase() });
        }
      if (/^[a-z]/.test(tag) && !tag.includes('.')) {
        for (const attribute of node.attributes.properties) {
          if (!ts.isJsxAttribute(attribute) || !attribute.initializer) continue;
          const name = attribute.name.getText(ast);
          const value = attribute.initializer.getText(ast);
          if (
            tag === 'input' &&
            name === 'type' &&
            file.startsWith('src-ui/src/') &&
            file !== 'src-ui/src/components/Checkbox.tsx' &&
            literalAttributeValues(attribute.initializer).some(
              (type) => type.toLowerCase() === 'checkbox',
            )
          ) {
            findings.push({ kind: 'raw-checkbox', key: 'input' });
          }
          if (
            tag === 'button' &&
            name === 'className' &&
            STANDARD_ACTION.test(value)
          ) {
            findings.push({ kind: 'bespoke-action', key: value });
          }
          if (
            countDialogs &&
            name === 'role' &&
            /^(?:alert)?dialog$/.test(
              literalAttributeText(attribute.initializer) ?? '',
            )
          ) {
            if (
              !usedPackagePanel &&
              attribute === packageDialogRole(node, file)
            ) {
              usedPackagePanel = true;
            } else {
              findings.push({ kind: 'bespoke-dialog', key: tag });
            }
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
    [
      'ls-files',
      '-co',
      '--exclude-standard',
      '-z',
      '--',
      ...ROOTS,
      CONNECT_REACT_ROOT,
    ],
    {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
    },
  )
    .split('\0')
    .filter((file) =>
      file.startsWith(`${CONNECT_REACT_ROOT}/`)
        ? /\.tsx?$/.test(file)
        : /\.(?:tsx?|css)$/.test(file),
    );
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
  const current = componentStyleInventory();
  const added = compareComponentStyle(current, baseline.files);
  for (const finding of added) {
    console.error(
      `${finding.file}: ${finding.key} (+${finding.added}); ${REMEDIES[finding.key.split(':', 1)[0]]}`,
    );
  }
  console.log(`Component/style hygiene: ${added.length} new finding(s).`);
  const countKind = (files, kinds) =>
    Object.values(files).reduce(
      (total, counts) =>
        total +
        Object.entries(counts).reduce(
          (count, [key, value]) =>
            kinds.includes(key.split(':', 1)[0]) ? count + value : count,
          0,
        ),
      0,
    );
  for (const [label, ...kinds] of [
    ['Literal alerts outside state owners', 'literal-alert'],
    [
      'Appearing messages outside shared pieces',
      'loose-message',
      'inserted-notice',
    ],
  ])
    console.log(
      `${label}: ${countKind(current, kinds)} (baseline ${countKind(baseline.files, kinds)}).`,
    );
  if (added.length) process.exitCode = 1;
  try {
    reportLiteralStyles();
  } catch (error) {
    console.warn('Literal style advisory could not complete:', error.message);
  }
}
