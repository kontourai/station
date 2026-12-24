import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript-api';
import { describe, expect, it } from 'vitest';

// The Gallery leaves each screen's page before its cleanup runs, so a cleanup
// must not use the page. The capture refuses that while it runs, but only a
// capture of that very screen shows it, and a cleanup that runs after a failed
// capture may never show it. This reads the scenes instead. It follows every
// function a cleanup reaches: helpers, aliases, and methods of fixtures.

const SPEC = 'tests/screenshots.spec.ts';
const HELPERS = 'tests/helpers/';

/** Needs an app on the page; `evaluate` on stored values does not. */
const PAGE_USE = new Set(
  `blur boundingBox check clear click dblclick dispatchEvent dragTo fill focus
  getAttribute goBack goForward goto hover innerText inputValue isVisible press
  pressSequentially reload screenshot scrollIntoViewIfNeeded selectOption
  setChecked setInputFiles tap textContent toBeHidden toBeVisible toHaveCount
  toHaveText type uncheck waitFor waitForEvent waitForFunction
  waitForLoadState waitForRequest waitForResponse waitForSelector
  waitForTimeout waitForURL`.split(/\s+/),
);

const isScope = (node: ts.Node) =>
  ts.isBlock(node) ||
  ts.isSourceFile(node) ||
  ts.isFunctionLike(node) ||
  ts.isForOfStatement(node) ||
  ts.isForStatement(node) ||
  ts.isCatchClause(node);
function scopeOf(node: ts.Node): ts.Node {
  let at = node.parent;
  while (!isScope(at)) at = at.parent;
  return at;
}

/** `file:line method <- path from the cleanup`, for each use of the page. */
function pageUseInCleanups(texts: Record<string, string>): string[] {
  const sources = Object.entries(texts).map(([file, text]) =>
    ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true),
  );
  /** A scope's names, and every value each one is given. */
  const scopes = new Map<ts.Node, Map<string, ts.Node[]>>();
  /** What an object property of that name can be, in any of the files. */
  const members = new Map<string, ts.Node[]>();
  const roots: ts.Node[] = [];
  const put = (map: Map<string, ts.Node[]>, name: string, value?: ts.Node) =>
    map.set(name, [...(map.get(name) ?? []), ...(value ? [value] : [])]);
  const declare = (scope: ts.Node, name: string, value?: ts.Node) => {
    if (!scopes.has(scope)) scopes.set(scope, new Map());
    put(scopes.get(scope)!, name, value);
  };
  const resolve = (name: ts.Identifier): ts.Node[] | undefined => {
    for (let at: ts.Node | undefined = name.parent; at; at = at.parent) {
      const values = scopes.get(at)?.get(name.text);
      if (values) return values;
    }
    // Imported from a helper.
    for (const source of sources) {
      const values = scopes.get(source)?.get(name.text);
      if (values) return values;
    }
  };
  const each = (node: ts.Node, visit: (node: ts.Node) => void) => {
    visit(node);
    ts.forEachChild(node, (child) => each(child, visit));
  };

  for (const source of sources) {
    each(source, (node) => {
      if (ts.isFunctionDeclaration(node) && node.name)
        declare(scopeOf(node), node.name.text, node);
      else if (ts.isParameter(node) && ts.isIdentifier(node.name))
        declare(node.parent, node.name.text);
      else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name))
        declare(scopeOf(node), node.name.text, node.initializer);
      else if (ts.isBindingElement(node) && ts.isIdentifier(node.name))
        // `{ cleanup: release }` is whatever a `cleanup` property can be.
        declare(scopeOf(node), node.name.text, node);
      else if (
        ts.isShorthandPropertyAssignment(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isPropertyAssignment(node)
      ) {
        const name = node.name.getText(source);
        const value = ts.isPropertyAssignment(node) ? node.initializer : node;
        put(members, name, value);
        if (name === 'cleanup' && source.fileName === SPEC) roots.push(value);
      }
    });
  }
  // Assignments last, once every name is declared.
  for (const source of sources)
    each(source, (node) => {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isIdentifier(node.left)
      )
        resolve(node.left)?.push(node.right);
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'push' &&
        ts.isIdentifier(node.expression.expression)
      )
        resolve(node.expression.expression)?.push(...node.arguments);
    });

  const found = new Map<string, string>();
  const seen = new Set<ts.Node>();
  const follow = (start: ts.Node, path: string[]) => {
    if (seen.has(start)) return;
    seen.add(start);
    if (ts.isBindingElement(start)) {
      const name = (start.propertyName ?? start.name).getText();
      for (const value of members.get(name) ?? []) follow(value, path);
      return;
    }
    each(start, (node) => {
      if (!ts.isIdentifier(node)) return;
      const { parent } = node;
      if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
        if (!ts.isCallExpression(parent.parent)) return;
        // `Array.from(…).fill(0)` is not a form field.
        if (
          ts.isCallExpression(parent.expression) ||
          ts.isNewExpression(parent.expression)
        )
          if (/^(new )?Array\b/.test(parent.expression.getText())) return;
        if (PAGE_USE.has(node.text)) {
          const file = node.getSourceFile();
          const { line } = file.getLineAndCharacterOfPosition(node.getStart());
          const where = `${file.fileName}:${line + 1} ${node.text}`;
          if (!found.has(where)) found.set(where, path.join(' > '));
          return;
        }
        for (const value of members.get(node.text) ?? [])
          follow(value, [...path, `.${node.text}`]);
        return;
      }
      if (
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isBinaryExpression(parent) &&
          parent.left === node &&
          parent.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      )
        return;
      // A plain value (a page, a row, a name) runs nothing by itself.
      for (const value of resolve(node) ?? [])
        if (
          ts.isFunctionLike(value) ||
          ts.isIdentifier(value) ||
          ts.isBindingElement(value) ||
          ts.isArrayLiteralExpression(value)
        )
          follow(value, [...path, node.text]);
    });
  };
  for (const root of roots) follow(root, ['cleanup']);
  return [...found].map(([where, path]) => `${where} <- ${path}`);
}

describe('Gallery cleanups', () => {
  it('never use the page they have already left', () => {
    const spec = readFileSync(SPEC, 'utf8');
    const helpers = readdirSync(HELPERS).filter(
      (file) =>
        file.endsWith('.ts') &&
        // It defines the refusal itself.
        file !== 'gallery-leave-page.ts' &&
        spec.includes(`'./helpers/${file.slice(0, -3)}'`),
    );
    const texts = Object.fromEntries(
      [SPEC, ...helpers.map((file) => HELPERS + file)].map((file) => [
        file,
        readFileSync(file, 'utf8'),
      ]),
    );
    expect(helpers.length).toBeGreaterThan(5);
    expect(pageUseInCleanups(texts)).toEqual([]);
  });

  it('are followed through helpers, fixtures, lists and variables', () => {
    const uses = (spec: string, helper = '') =>
      pageUseInCleanups({ [SPEC]: spec, 'tests/helpers/room.ts': helper });
    // As the pairing screens did, which only a full capture showed.
    expect(
      uses(`async function fixture(page) {
        const reset = async () => { await page.goto('/reset'); };
        const cleanup = async () => { await reset(); };
        return { cleanup };
      }
      const screen = () => {
        let cleanup;
        return {
          beforeGoto: async (page) => {
            const { cleanup: release } = await fixture(page);
            cleanup = release;
          },
          cleanup: async () => cleanup?.(),
        };
      };`),
    ).toEqual([expect.stringContaining(`${SPEC}:2 goto`)]);
    // As the map did.
    expect(
      uses(`const cleanups = [];
      const open = async (expand) => { cleanups.push(() => expand.click()); };
      const screen = { cleanup: async () => { await runCleanups(cleanups.splice(0)); } };`),
    ).toEqual([expect.stringContaining(`${SPEC}:2 click`)]);
    // As the room dialogs did: caught, and only after a failed capture.
    expect(
      uses(
        `let close;
        const open = (page) => { close = () => closeDialogs(page); };
        const screen = { async cleanup() { await close?.().catch(() => {}); } };`,
        `export async function closeDialogs(page) { await page.keyboard.press('Escape'); }`,
      ),
    ).toEqual([expect.stringContaining('tests/helpers/room.ts:1 press')]);
  });

  it('may put back stored values, routes and server data', () => {
    expect(
      pageUseInCleanups({
        [SPEC]: `let close;
        const screen = {
          async afterAudit(page) { close = () => page.click('x'); await close(); },
          async cleanup() {
            close = undefined;
            await page.evaluate(() => localStorage.clear());
            await page.unroute('**/x', answer);
            expect((await request.delete('/api/x')).ok()).toBe(true);
          },
        };`,
      }),
    ).toEqual([]);
  });
});
