import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

/**
 * Chrome keeps ONE descendant invalidation set for every `:has()` that sits
 * outside its selector's subject (`.a:has(.b) .c`). Whenever any element's
 * `:has()` state may have changed, it recalculates every descendant that
 * matches a feature in that shared set. And because `:has()` arguments here
 * use attribute selectors (`[data-region]`, `[role]`), inserting or removing
 * ANY element, or a textarea's text node, schedules that invalidation on every
 * `:has()`-affected ancestor up to the root.
 *
 * So one such rule whose subject is only a tag (`.a:has(.b) span`) or has no
 * feature at all (`> :not(.x)`) makes every DOM insertion in the app restyle
 * every span (or every element) in the document. Measured on the reply
 * composer (400 turns, 4x CPU): each keystroke inserted and removed the
 * draft's measuring mirror and React rewrote the textarea's text, and each of
 * those recalculated ~360 elements; tag-free subjects cut that to ~45.
 *
 * The rule pinned here: a subject that follows an out-of-subject `:has()`
 * names a class, an id or an attribute. Shared-set cost grows with the DOM, so
 * a new exception needs a measured reason.
 */
const ROOTS = [
  path.resolve(import.meta.dirname, '..'),
  path.resolve(import.meta.dirname, '..', '..', '..', 'packages'),
];

/** Lazy, reviewed: the live surface's children vary with its state and
 *  only a picture-beside-talk layout loads this sheet. */
const ALLOWED = new Set([
  'components/visual-assistance/LiveConversation.css|.live-surface[data-side-by-side]:has(> .view-talk) > :not(.live-surface__stage)',
]);

function cssFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) cssFiles(full, out);
    else if (entry.name.endsWith('.css')) out.push(full);
  }
  return out;
}

/** Splits at top-level occurrences of `separators` (outside () and []). */
function splitTop(text: string, separators: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of text) {
    if (char === '(' || char === '[') depth++;
    if (char === ')' || char === ']') depth--;
    if (depth === 0 && separators.includes(char)) {
      if (current.trim()) parts.push(current.trim());
      current = '';
    } else current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/** Resolves CSS nesting into flat style-rule selectors. */
function flatSelectors(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"[^"]*"/g, '""');
  const selectors: string[] = [];
  const stack: (string[] | null)[] = [];
  let prelude = '';
  const parent = () => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i]) return stack[i];
    return null;
  };
  for (const char of text) {
    if (char === '{') {
      const head = prelude.trim();
      prelude = '';
      if (head.startsWith('@') || /^(from|to|\d+%)/.test(head)) {
        stack.push(null);
        continue;
      }
      const outer = parent();
      const own = splitTop(head, ',');
      const resolved = outer
        ? outer.flatMap((p) =>
            own.map((c) =>
              c.includes('&') ? c.replaceAll('&', p) : `${p} ${c}`,
            ),
          )
        : own;
      selectors.push(...resolved);
      stack.push(resolved);
    } else if (char === '}') {
      stack.pop();
      prelude = '';
    } else if (char === ';') prelude = '';
    else prelude += char;
  }
  return selectors;
}

/** The selector's compounds, split at combinators outside () and []. */
function compounds(selector: string): string[] {
  return splitTop(selector.replace(/\s*([>+~])\s*/g, ' $1 '), ' >+~');
}

/** Contents of a functional pseudo-class, e.g. the list inside `:is(...)`. */
function functional(compound: string, name: string): string[] {
  const found: string[] = [];
  let at = compound.indexOf(`:${name}(`);
  while (at >= 0) {
    let depth = 0;
    let end = at + name.length + 1;
    for (; end < compound.length; end++) {
      if (compound[end] === '(') depth++;
      if (compound[end] === ')' && --depth === 0) break;
    }
    found.push(compound.slice(at + name.length + 2, end));
    at = compound.indexOf(`:${name}(`, end);
  }
  return found;
}

/** Whether Chrome can pick a class, id or attribute feature out of it. */
function hasFeature(compound: string): boolean {
  const own = compound.replace(/\((?:[^()]|\([^()]*\))*\)/g, '()');
  if (/[.#[]/.test(own)) return true;
  const lists = [
    ...functional(compound, 'is'),
    ...functional(compound, 'where'),
  ];
  return (
    lists.length > 0 &&
    lists.every((list) =>
      splitTop(list, ',').every((arg) => hasFeature(compounds(arg).at(-1)!)),
    )
  );
}

function broadHasSubjects(css: string): string[] {
  return flatSelectors(css).flatMap((list) =>
    splitTop(list, ',').filter((selector) => {
      const parts = compounds(selector);
      const before = parts.slice(0, -1);
      return (
        before.some((part) => part.includes(':has(')) &&
        !hasFeature(parts.at(-1)!)
      );
    }),
  );
}

describe(':has() invalidation scope', () => {
  test('the scanner resolves nesting and recognises a broad subject', () => {
    expect(
      broadHasSubjects(
        '.a:has(.b) { .c > span { x: 1 } > .d { x: 1 } } .e:has(.f) :is(.g, .h) { x: 1 } .i:has(.j) > :not(.k) { x: 1 } .l span:has(.m) { x: 1 }',
      ),
    ).toEqual(['.a:has(.b) .c > span', '.i:has(.j) > :not(.k)']);
  });

  test('every subject after an out-of-subject :has() names a class, id or attribute', () => {
    const broad = ROOTS.flatMap((root) =>
      cssFiles(root).flatMap((file) =>
        broadHasSubjects(readFileSync(file, 'utf8')).map(
          (selector) =>
            `${path
              .relative(ROOTS[0], file)
              .split(path.sep)
              .join('/')
              .replace(/^(\.\.\/)+/, '')}|${selector.replace(/\s+/g, ' ')}`,
        ),
      ),
    );
    expect(broad.filter((entry) => !ALLOWED.has(entry))).toEqual([]);
    // An exception that no longer exists leaves the list.
    expect([...ALLOWED].filter((entry) => !broad.includes(entry))).toEqual([]);
  });
});
