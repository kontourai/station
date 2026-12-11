import { readFileSync } from 'node:fs';
import ts from 'typescript-api';
import { expect, test } from 'vitest';

test('StreamingMessage leaves part-type dispatch to the shared transcript renderer', () => {
  const source = ts.createSourceFile(
    'StreamingMessage.tsx',
    readFileSync(
      new URL('../components/chat/StreamingMessage.tsx', import.meta.url),
      'utf8',
    ),
    ts.ScriptTarget.Latest,
    true,
  );
  const discriminantReads: string[] = [];
  function visit(node: ts.Node) {
    if (
      (ts.isPropertyAccessExpression(node) && node.name.text === 'type') ||
      (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) &&
        node.argumentExpression.text === 'type') ||
      (ts.isBindingElement(node) &&
        ts.isObjectBindingPattern(node.parent) &&
        (node.propertyName ?? node.name).getText(source) === 'type')
    ) {
      discriminantReads.push(node.getText(source));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  expect(discriminantReads).toEqual([]);
});
