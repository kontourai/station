import ts from 'typescript-api';

// A message that comes and goes with an action or event belongs to a shared
// piece that moves nothing (docs/patterns/frontend.md, "A message that appears
// must look like one"). This finds the two ways around that: a bare element
// rendered on a condition, and a shared error block inserted into the page by
// one. A state that is there when the page opens says so by name, inside
// `<LastingState>`.
//
// It reads structure and names, so it cannot see a text chosen inside one
// permanent element (the Task plan's status line), a small component that
// returns nothing until it has a message, or whether a screen really moves.
// `expectNothingMoves` (tests/helpers/no-movement.ts) covers those.

/** The pieces themselves, and the toasts and banners that lie over the page. */
const OWNERS =
  /^(?:src-ui\/src\/components\/(?:state\/|notifications\/(?:Toast|NotificationContainer|NoticeAction)|(?:WriteOutcome|PageCallout)\.tsx$)|packages\/sdk\/src\/components\/ErrorState\.tsx$)/;
const BARE = /^(?:p|div|span|section|aside|small|strong|em|li|output)$/;
/** Blocks that take new space where they are inserted. */
const BLOCK = /^(?:ErrorState|ReadFailure|WarningNote|PageCallout)$/;
/** Whole words of a condition, so `isStatusBarOpen` alone is not a message. */
const MESSAGE_WORD =
  /^(?:error|errors|err|failed|failure|failures|refusal|refused|rejected|warning|warnings|notice|note|message|feedback|outcome|saved|copied|problem)$/;

function skipParentheses(node) {
  let child = node;
  while (ts.isParenthesizedExpression(child.parent)) child = child.parent;
  return child;
}

function isNothing(expression) {
  let node = expression;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  return (
    node.kind === ts.SyntaxKind.NullKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    (ts.isIdentifier(node) && node.text === 'undefined')
  );
}

/**
 * The condition that inserts `node` where otherwise nothing is. A choice
 * between two contents (a list or its error) replaces and is not an insertion.
 */
function insertedBy(node) {
  const child = skipParentheses(node);
  const parent = child.parent;
  if (
    ts.isBinaryExpression(parent) &&
    parent.right === child &&
    parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
  )
    return parent.left;
  if (ts.isConditionalExpression(parent) && parent.condition !== child) {
    const other =
      parent.whenTrue === child ? parent.whenFalse : parent.whenTrue;
    return isNothing(other) ? parent.condition : undefined;
  }
  return undefined;
}

function namesMessage(condition) {
  let found = false;
  const walk = (node) => {
    if (found) return;
    if (ts.isIdentifier(node))
      found = node.text
        .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .some((word) => MESSAGE_WORD.test(word));
    ts.forEachChild(node, walk);
  };
  walk(condition);
  return found;
}

function attributeText(opening, name) {
  for (const attribute of opening.attributes.properties)
    if (
      ts.isJsxAttribute(attribute) &&
      attribute.name.getText() === name &&
      attribute.initializer
    )
      return attribute.initializer.getText();
  return '';
}

/** Whether an element shows words of its own, not only other components. */
function hasWords(element) {
  return element.children.some(
    (child) =>
      (ts.isJsxText(child) && child.text.trim()) ||
      (ts.isJsxExpression(child) && child.expression) ||
      (ts.isJsxElement(child) &&
        BARE.test(child.openingElement.tagName.getText()) &&
        hasWords(child)),
  );
}

/**
 * What an inserted wrapper always brings along: a shared block or an announced
 * element inside it. Something with a condition of its own is its own finding.
 */
function brings(node) {
  let block;
  let announced = false;
  const walk = (child) => {
    if (ts.isJsxExpression(child) || ts.isJsxAttributes(child)) return;
    const opening = ts.isJsxElement(child)
      ? child.openingElement
      : ts.isJsxSelfClosingElement(child)
        ? child
        : undefined;
    if (opening) {
      const tag = opening.tagName.getText();
      if (BLOCK.test(tag)) block ??= tag;
      if (BARE.test(tag) && announces(opening)) announced = true;
    }
    ts.forEachChild(child, walk);
  };
  node.children.forEach(walk);
  return { block, announced };
}

function announces(opening) {
  return (
    !/\bsr-only\b/.test(attributeText(opening, 'className')) &&
    (/\b(?:alert|status)\b/.test(attributeText(opening, 'role')) ||
      /\b(?:polite|assertive)\b/.test(attributeText(opening, 'aria-live')))
  );
}

/** Named by its author as a state that is there from the start. */
function lasting(node) {
  for (let up = node.parent; up; up = up.parent) {
    if (
      ts.isJsxElement(up) &&
      up.openingElement.tagName.getText() === 'LastingState'
    )
      return true;
    if (ts.isFunctionLike(up) && !ts.isArrowFunction(up)) return false;
  }
  return false;
}

/** The finding for one JSX node, or `undefined`. */
export function appearingMessage(node, file) {
  if (OWNERS.test(file)) return undefined;
  const opening = ts.isJsxElement(node)
    ? node.openingElement
    : ts.isJsxSelfClosingElement(node)
      ? node
      : undefined;
  if (!opening || lasting(node)) return undefined;
  const tag = opening.tagName.getText();
  if (BLOCK.test(tag))
    return insertedBy(node) ? { kind: 'inserted-notice', key: tag } : undefined;
  if (!BARE.test(tag) || !ts.isJsxElement(node)) return undefined;
  // Only for screen readers: it takes no space.
  if (/\bsr-only\b/.test(attributeText(opening, 'className'))) return undefined;
  const condition = insertedBy(node);
  if (!condition) return undefined;
  const { block, announced } = brings(node);
  if (block) return { kind: 'inserted-notice', key: block };
  return announced ||
    (hasWords(node) && (announces(opening) || namesMessage(condition)))
    ? { kind: 'loose-message', key: tag }
    : undefined;
}
