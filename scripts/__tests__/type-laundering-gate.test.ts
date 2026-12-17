import { describe, expect, it } from 'vitest';
import {
  evaluate,
  fingerprintFor,
  scanSource,
} from '../type-laundering-gate.mjs';

describe('scanSource', () => {
  it.each([
    ['as-unknown', 'const row = value as unknown as Row;', 'as-unknown'],
    ['as-any', 'const meta = payload as any;', 'as-any'],
    ['as-any spaced', 'return input as  any;', 'as-any'],
    ['split cast', 'const key = input as\n any;', 'as-any'],
    ['comment between tokens', 'send(value as /* raw */ any)', 'as-any'],
    ['parenthesized type', 'send(value as (any))', 'as-any'],
    ['angle cast', 'send(<any>value)', 'as-any'],
    ['array cast', 'send(value as any[])', 'as-any'],
    ['union cast', 'send(value as Row | any)', 'as-any'],
    ['angle double cast', 'send(<Row><unknown>value)', 'as-unknown'],
    ['grouped assertion', 'send((value as unknown) as Row)', 'as-unknown'],
    ['non-null assertion', 'send((value as unknown)! as Row)', 'as-unknown'],
    [
      'split double assertion',
      'return value as\n unknown as Row;',
      'as-unknown',
    ],
  ])('catches %s', (_name, source, rule) => {
    expect(scanSource(source).map((finding) => finding.rule)).toContain(rule);
  });

  it('counts repeated assertions on a single line independently', () => {
    expect(scanSource('send(a as any,b as any)').map((f) => f.rule)).toEqual([
      'as-any',
      'as-any',
    ]);
  });

  it('is a false-positive control for legitimate code', () => {
    expect(
      scanSource(
        [
          'const value: unknown = load();',
          'if (typeof value === "string") use(value);',
          'const row = parseRow(value);',
          'type Maybe<T> = T | unknown;',
          'import type { any } from "./util";',
          'const message = "as any";',
          'const description = `as unknown as Row`;',
          'const count = 1; /* as any */',
        ].join('\n'),
      ),
    ).toEqual([]);
  });

  it('skips comment lines', () => {
    expect(
      scanSource('// uses `as any` here on purpose\n/* as unknown as T */'),
    ).toEqual([]);
  });

  it('is stable under line moves (fingerprint covers rule + trimmed text)', () => {
    const first = fingerprintFor('as-any', 'const meta = payload as any;');
    const second = fingerprintFor('as-any', '  const meta = payload as any;  ');
    expect(first).toBe(second);
  });
});

describe('evaluate', () => {
  const root = process.cwd();

  it('reports the real tree without new-cast errors (baseline covers origin/main)', () => {
    const result = evaluate({ root });
    expect(result.errors).toEqual([]);
  }, 30_000);
});
