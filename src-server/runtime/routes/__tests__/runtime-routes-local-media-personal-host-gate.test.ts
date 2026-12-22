/**
 * Walkthroughs and local speech exist only on personal (non-hosted) Station
 * hosts. Their catalog entries, which clients read as "this Station serves
 * it", are kept only there, and so are the media routes and the Walkthrough
 * service.
 *
 * A STRUCTURAL rule, proven structurally like the Browser pane's gate beside
 * this file: the catalog entries are kept once, inside `if (isPersonalHost)`,
 * and every media mount and the Walkthrough service sit inside that gate.
 * Making either unconditional or moving a mount out turns this red.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript-api';
import { describe, expect, test } from 'vitest';

const SOURCE_PATH = join(import.meta.dirname, '..', 'runtime-routes.ts');
const source = ts.createSourceFile(
  SOURCE_PATH,
  readFileSync(SOURCE_PATH, 'utf8'),
  ts.ScriptTarget.Latest,
  true,
);

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  node.forEachChild((child) => walk(child, visit));
}

function callsWith(callee: string, firstArg?: string): ts.CallExpression[] {
  const found: ts.CallExpression[] = [];
  walk(source, (node) => {
    if (!ts.isCallExpression(node)) return;
    if (node.expression.getText(source) !== callee) return;
    if (firstArg !== undefined) {
      const arg = node.arguments[0];
      if (!arg || !ts.isStringLiteralLike(arg) || arg.text !== firstArg) return;
    }
    found.push(node);
  });
  return found;
}

function isInsideMediaGate(node: ts.Node): boolean {
  let child: ts.Node = node;
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (
      ts.isIfStatement(parent) &&
      parent.thenStatement === child &&
      parent.expression.getText(source) === 'isPersonalHost'
    )
      return true;
    child = parent;
  }
  return false;
}

describe('runtime routes: local media personal-host gate', () => {
  test('the catalog entries are kept once, inside the personal-host gate', () => {
    const kept = callsWith('keepLocalMediaCatalogEntries');
    expect(kept).toHaveLength(1);
    expect(kept.filter((node) => !isInsideMediaGate(node))).toEqual([]);
  });

  test('every media mount and the Walkthrough service are inside the gate', () => {
    const constructions: ts.Node[] = [];
    walk(source, (node) => {
      if (
        ts.isNewExpression(node) &&
        node.expression.getText(source) === 'WalkthroughService'
      )
        constructions.push(node);
    });
    const mediaTools = callsWith('context.app.route', '/api/media-tools');
    const transcription = callsWith('context.app.route', '/api/transcription');
    const walkthroughRoutes = callsWith(
      'context.app.route',
      '/api/projects/:projectSlug/walkthroughs',
    );
    // Each exists exactly once (a rename must not make this vacuous).
    expect(mediaTools).toHaveLength(1);
    expect(transcription).toHaveLength(1);
    expect(walkthroughRoutes).toHaveLength(1);
    expect(constructions).toHaveLength(1);
    const mounts = [...mediaTools, ...transcription, ...walkthroughRoutes];
    const outside = [...mounts, ...constructions]
      .filter((node) => !isInsideMediaGate(node))
      .map((node) => {
        const { line } = source.getLineAndCharacterOfPosition(
          node.getStart(source),
        );
        return `${node.getText(source).slice(0, 60)} at runtime-routes.ts:${line + 1}`;
      });
    expect(outside).toEqual([]);
  });
});
