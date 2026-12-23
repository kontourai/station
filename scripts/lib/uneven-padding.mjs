/**
 * Padding that nearly matches. A difference of 1 to 6 px between two sides, or
 * between a component's header and its body, is a slip: nobody chooses it, and
 * the eye sees two edges where there should be one. A larger difference can be
 * a choice (room for an icon), and top against bottom often is (a small heading
 * over its list), so neither is reported.
 */
import { cssDeclarations } from './css-declarations.mjs';

/** The spacing tokens in px at the default density; pinned by the guard's test. */
export const SPACING_PX = {
  '--k-space-1': 4,
  '--k-space-2': 8,
  '--k-space-3': 12,
  '--k-space-4': 16,
  '--k-space-5': 24,
  '--k-space-6': 32,
  '--space-1': 2,
  '--space-2': 4,
  '--space-3': 6,
  '--space-4': 8,
  '--space-5': 10,
  '--space-6': 12,
  '--space-8': 16,
  '--space-10': 20,
  '--space-12': 24,
  '--space-16': 32,
  '--space-20': 40,
  '--st-row-x': 12,
  '--st-row-y': 10,
  '--st-card-pad': 16,
};
const LENGTH = /^(\d*\.?\d+)(px|rem)$/;
const VARIABLE = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.+))?\)$/s;
const PART = /^\.([\w-]+?)__(header|body|content|footer)$/;

function sides(value) {
  const parts = [];
  let depth = 0;
  let part = '';
  for (const char of value.replace(/\s*!important$/i, '')) {
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (/\s/.test(char) && depth === 0) {
      if (part) parts.push(part);
      part = '';
    } else part += char;
  }
  return part ? [...parts, part] : parts;
}

/** A padding value in px, or undefined when the stylesheet alone can't say. */
function pixels(value, own, depth = 0) {
  if (value === undefined || depth > 4) return undefined;
  const length = LENGTH.exec(value.trim());
  if (length) return Number(length[1]) * (length[2] === 'rem' ? 16 : 1);
  const variable = VARIABLE.exec(value.trim());
  if (!variable) return undefined;
  return (
    SPACING_PX[variable[1]] ??
    pixels(own.get(variable[1]) ?? variable[2], own, depth + 1)
  );
}

const nearMiss = (a, b) =>
  a > 0 && b > 0 && Math.abs(a - b) >= 1 && Math.abs(a - b) <= 6;

/** `{ kind: 'uneven-padding', declaration }` for each near miss in a sheet. */
export function unevenPadding(source) {
  const declarations = cssDeclarations(source, { rules: true });
  // A custom property with one value in the sheet can be read; one that
  // changes between rules can't.
  const own = new Map();
  for (const { property, value } of declarations)
    if (property.startsWith('--'))
      own.set(
        property,
        own.has(property) && own.get(property) !== value ? undefined : value,
      );
  const rules = new Map();
  for (const { property, value, rule } of declarations) {
    if (!rule) continue;
    const found = rules.get(rule) ?? {};
    if (property === 'padding') {
      const [top, right = top, , left = right] = sides(value);
      found.left = left;
      found.right = right;
    } else if (property === 'padding-inline') {
      const [start, end = start] = sides(value);
      found.left = start;
      found.right = end;
    } else if (/^padding-(?:left|inline-start)$/.test(property))
      found.left = value;
    else if (/^padding-(?:right|inline-end)$/.test(property))
      found.right = value;
    else continue;
    rules.set(rule, found);
  }
  const findings = [];
  const parts = new Map();
  for (const [rule, found] of rules) {
    const left = pixels(found.left, own);
    const right = pixels(found.right, own);
    const selector = rule.selector.replace(/\s+/g, ' ');
    if (nearMiss(left, right))
      findings.push({
        kind: 'uneven-padding',
        declaration: `${selector} { left ${left}px, right ${right}px }`,
      });
    // Rules inside a media or container query describe another layout.
    const part = rule.parent ? null : PART.exec(selector);
    if (part && left)
      parts.set(part[1], [...(parts.get(part[1]) ?? []), [part[2], left]]);
  }
  for (const [block, list] of parts)
    for (let i = 1; i < list.length; i++)
      if (list[i][0] !== list[0][0] && nearMiss(list[0][1], list[i][1]))
        findings.push({
          kind: 'uneven-padding',
          declaration: `.${block}: ${list[0][0]} ${list[0][1]}px, ${list[i][0]} ${list[i][1]}px from the side`,
        });
  return findings;
}
