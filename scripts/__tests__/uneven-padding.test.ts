import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { cssDeclarations } from '../lib/css-declarations.mjs';
import { SPACING_PX, unevenPadding } from '../lib/uneven-padding.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const found = (css: string) =>
  unevenPadding(css).map(({ declaration }) => declaration);

describe('padding that nearly matches', () => {
  test('reports the standard card as it was: header 24 px, body 20 px', () => {
    expect(
      found(`
        .page-section { --page-section-inset: 1.25rem; }
        .page-section__header { padding: var(--k-space-4) var(--page-section-header-inset, var(--k-space-5)); }
        .page-section__body { padding: var(--page-section-inset); }
      `),
    ).toEqual(['.page-section: header 24px, body 20px from the side']);
  });

  test('is quiet about the card as it is', () => {
    expect(
      unevenPadding(
        readFileSync(resolve(ROOT, 'src-ui/src/views/page-layout.css'), 'utf8'),
      ),
    ).toEqual([]);
  });

  test.each([
    ['.row { padding: 10px 8px 10px 14px; }', 'left 14px, right 8px'],
    [
      '.row { padding-inline: var(--k-space-4) var(--k-space-3); }',
      'left 16px, right 12px',
    ],
    [
      '.row { padding: 8px 12px; padding-right: 0.5rem; }',
      'left 12px, right 8px',
    ],
    [
      '@media (max-width: 640px) { .row { padding: 0 4px 0 8px; } }',
      'left 8px, right 4px',
    ],
  ])('reports two sides of one rule: %s', (css, expected) => {
    expect(found(css)).toEqual([`.row { ${expected} }`]);
  });

  test.each([
    ['equal sides', '.a { padding: 8px 12px; }'],
    ['room for an icon', '.a { padding: 0 12px 0 36px; }'],
    ['one side only', '.a { padding: 0 8px 0 0; }'],
    [
      'a small heading over its list',
      '.a { padding: var(--k-space-2) var(--k-space-2) var(--k-space-1); }',
    ],
    ['a value it cannot know', '.a { padding: 0 4cqi 0 var(--inset); }'],
    [
      'a property that changes between rules',
      '.a { --x: 8px; } .b { --x: 12px; } .c { padding: 0 var(--x) 0 14px; }',
    ],
    [
      'a header and body that share their inset',
      '.a__header { padding: 16px; } .a__body { padding: 8px 16px; }',
    ],
    [
      'another layout of the header',
      '.a__body { padding: 0 16px; } @media (max-width: 640px) { .a__header { padding: 0 12px; } }',
    ],
    [
      'two different components',
      '.a__header { padding: 0 16px; } .b__body { padding: 0 12px; }',
    ],
  ])('is quiet about %s', (_, css) => {
    expect(found(css)).toEqual([]);
  });

  test('knows the spacing scale as the stylesheets define it', () => {
    const defined = new Map<string, string>();
    for (const file of [
      'node_modules/@kontourai/ui/tokens/tokens.css',
      'src-ui/src/tokens.css',
    ])
      // The first definition is the default density.
      for (const { property, value } of cssDeclarations(
        readFileSync(resolve(ROOT, file), 'utf8'),
      ))
        if (property in SPACING_PX && !defined.has(property))
          defined.set(property, value);
    const pixels = (value: string): number => {
      const expression = value
        .replace(/var\(\s*(--[\w-]+)\s*\)/g, (_, name) =>
          String(pixels(defined.get(name) ?? 'missing')),
        )
        .replace(/^calc/, '');
      const product =
        /^\(?\s*([\d.]+)(?:px)?\s*(?:([*/])\s*([\d.]+))?\s*\)?$/.exec(
          expression,
        );
      if (!product) throw new Error(`cannot read ${value}`);
      const [, base, operator, factor] = product;
      return operator === '*'
        ? Number(base) * Number(factor)
        : operator === '/'
          ? Number(base) / Number(factor)
          : Number(base);
    };
    expect(
      Object.fromEntries(
        [...defined].map(([name, value]) => [name, pixels(value)]),
      ),
    ).toEqual(SPACING_PX);
  });
});
