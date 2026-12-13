import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import {
  TEXT_SIZE_DEFAULT,
  TEXT_SIZE_MAX,
  TEXT_SIZE_MIN,
  TEXT_SIZE_STEPS,
} from '@kontourai/station-contracts/device-settings';
import { describe, expect, it } from 'vitest';
import {
  applyCodeFont,
  applyInterfaceFont,
  applyTextSize,
  customFontChoice,
  FONT_PRESETS,
  resolveFont,
  resolveTextSize,
  sanitizeFontFamily,
  scaledPx,
  textScaleValue,
} from '../font-preferences';

const STARTUP_SCRIPT = readFileSync(
  resolve(import.meta.dirname, '../../../public/startup-theme.js'),
  'utf8',
);

/** A document root with just the style surface the module writes to. */
function fakeRoot() {
  const properties = new Map<string, string>();
  const root = {
    style: {
      getPropertyValue: (name: string) => properties.get(name) ?? '',
      setProperty: (name: string, value: string) => {
        properties.set(name, value);
      },
      removeProperty: (name: string) => {
        properties.delete(name);
      },
    },
  };
  return { root: root as unknown as HTMLElement, properties };
}

describe('sanitizeFontFamily', () => {
  it('accepts a plain family name and tidies its spacing', () => {
    expect(sanitizeFontFamily('Fira Code')).toBe('Fira Code');
    expect(sanitizeFontFamily('  Source   Code  Pro ')).toBe('Source Code Pro');
    expect(sanitizeFontFamily('IBM Plex Mono')).toBe('IBM Plex Mono');
    expect(sanitizeFontFamily('SF-Pro_Text+1.0')).toBe('SF-Pro_Text+1.0');
    expect(sanitizeFontFamily('微软雅黑')).toBe('微软雅黑');
    expect(sanitizeFontFamily('A'.repeat(64))).toBe('A'.repeat(64));
  });

  it('refuses anything that could leave a quoted CSS string or add a declaration', () => {
    for (const hostile of [
      'x"; } body { display: none',
      'Fira Code", Arial',
      "Fira Code', Arial",
      'a;b',
      'a{b}',
      'url(x)',
      'a\\b',
      'a/b',
      'a:b',
      'a,b',
      'a<b',
      'a@import',
      'a!important',
      'a\nb',
      'a\tb\u0000',
      'a b',
      '"',
      'x'.padEnd(65, 'y'),
      '',
      '   ',
      '-leading',
      '.leading',
    ])
      expect(sanitizeFontFamily(hostile), JSON.stringify(hostile)).toBeNull();
    for (const notText of [undefined, null, 12, {}, ['Fira Code']])
      expect(sanitizeFontFamily(notText)).toBeNull();
  });
});

describe('resolveFont', () => {
  it('resolves presets, custom names and the default', () => {
    expect(resolveFont('interface', 'default')).toEqual({ kind: 'default' });
    expect(resolveFont('interface', 'serif')).toMatchObject({
      kind: 'preset',
      stack: expect.stringMatching(/^Georgia/),
    });
    expect(resolveFont('code', 'courier')).toMatchObject({ kind: 'preset' });
    expect(resolveFont('interface', 'custom:Fira Code')).toEqual({
      kind: 'custom',
      family: 'Fira Code',
      stack: '"Fira Code", system-ui, sans-serif',
    });
    expect(resolveFont('code', 'custom:Fira Code')).toMatchObject({
      stack: '"Fira Code", ui-monospace, monospace',
    });
  });

  it('treats an unknown preset, a preset of the other role and a hostile name as the default', () => {
    for (const value of [
      'comic-sans',
      'courier', // a code preset is not an interface one
      'custom:x"; }',
      'custom:',
      'custom',
      undefined,
      null,
      7,
    ])
      expect(resolveFont('interface', value), String(value)).toEqual({
        kind: 'default',
      });
    expect(resolveFont('code', 'serif')).toEqual({ kind: 'default' });
  });

  it('keeps every preset stack free of anything that could end a declaration', () => {
    for (const presets of Object.values(FONT_PRESETS))
      for (const { stack } of presets) expect(stack).not.toMatch(/[;{}\\]/);
  });

  it('builds the stored choice for a custom name, or refuses it', () => {
    expect(customFontChoice(' Fira   Code ')).toBe('custom:Fira Code');
    expect(customFontChoice('a;b')).toBeNull();
  });
});

describe('text size', () => {
  it('accepts a whole percent in range and reads anything else as 100%, as the registry does', () => {
    expect(resolveTextSize(100)).toBe(TEXT_SIZE_DEFAULT);
    expect(resolveTextSize(TEXT_SIZE_MIN)).toBe(TEXT_SIZE_MIN);
    expect(resolveTextSize(TEXT_SIZE_MAX)).toBe(TEXT_SIZE_MAX);
    expect(resolveTextSize(125)).toBe(125);
    // Out of range and fractional values are refused by the settings store, so
    // they are 100% here too, not clamped or rounded to a size it would not keep.
    for (const value of [
      124.6,
      112.4,
      TEXT_SIZE_MIN - 1,
      TEXT_SIZE_MAX + 1,
      10,
      400,
      NaN,
      Infinity,
      '125',
      null,
      undefined,
      {},
    ])
      expect(resolveTextSize(value)).toBe(TEXT_SIZE_DEFAULT);
  });

  it('offers steps that are all in range and include the default', () => {
    expect(TEXT_SIZE_STEPS).toContain(TEXT_SIZE_DEFAULT);
    for (const step of TEXT_SIZE_STEPS) {
      expect(step).toBeGreaterThanOrEqual(TEXT_SIZE_MIN);
      expect(step).toBeLessThanOrEqual(TEXT_SIZE_MAX);
    }
  });

  it('writes the multiplier without float noise and leaves nothing at 100%', () => {
    expect(textScaleValue(110)).toBe('1.1');
    expect(textScaleValue(125)).toBe('1.25');
    expect(textScaleValue(90)).toBe('0.9');
    const { root, properties } = fakeRoot();
    applyTextSize(root, 110);
    expect(properties.get('--st-font-scale')).toBe('1.1');
    applyTextSize(root, 125);
    expect(properties.get('--st-font-scale')).toBe('1.25');
    applyTextSize(root, 100);
    expect(properties.size).toBe(0);
    applyTextSize(root, undefined);
    expect(properties.size).toBe(0);
  });

  it('scales a size set in px through the same multiplier', () => {
    expect(scaledPx(14)).toBe('calc(14px * var(--st-font-scale, 1))');
  });
});

describe('applying fonts', () => {
  it('sets only the family the choice names, and removes it on reset', () => {
    const { root, properties } = fakeRoot();
    applyInterfaceFont(root, 'serif');
    // The kit's own token follows, so kit components change with it.
    expect([...properties.keys()].sort()).toEqual([
      '--k-font-ui',
      '--st-font-ui',
    ]);
    expect(properties.get('--k-font-ui')).toBe(properties.get('--st-font-ui'));
    applyCodeFont(root, 'custom:Fira Code');
    expect(properties.get('--st-font-mono')).toBe(
      '"Fira Code", ui-monospace, monospace',
    );
    expect(properties.get('--k-font-mono')).toBe(
      properties.get('--st-font-mono'),
    );
    applyInterfaceFont(root, 'default');
    applyCodeFont(root, 'x');
    expect(properties.size).toBe(0);
  });

  it('never writes a hostile family', () => {
    const { root, properties } = fakeRoot();
    applyInterfaceFont(root, 'custom:x"; } body { display: none');
    applyCodeFont(root, 'custom:a;b');
    expect(properties.size).toBe(0);
  });
});

/** Run the real startup script against a stored envelope and read what it set. */
function startupApplied(values: Record<string, unknown> | null | '{') {
  const properties = new Map<string, string>();
  const root = {
    dataset: {} as Record<string, string>,
    style: {
      setProperty: (name: string, value: string) => {
        properties.set(name, value);
      },
    },
  };
  const storage: Record<string, string> = {};
  if (values === '{') storage['station-device-settings-v1'] = '{';
  else if (values)
    storage['station-device-settings-v1'] = JSON.stringify({
      version: 1,
      values,
    });
  runInNewContext(STARTUP_SCRIPT, {
    document: { documentElement: root },
    localStorage: { getItem: (key: string) => storage[key] ?? null },
    window: { matchMedia: () => ({ matches: false }) },
  });
  return Object.fromEntries(
    [...properties].filter(
      ([name]) => name.startsWith('--st-font') || name.startsWith('--k-font'),
    ),
  );
}

/** What the module applies for the same stored values. */
function moduleApplied(values: Record<string, unknown> | null) {
  const { root, properties } = fakeRoot();
  applyTextSize(root, values?.textSize);
  applyInterfaceFont(root, values?.interfaceFont);
  applyCodeFont(root, values?.codeFont);
  return Object.fromEntries(properties);
}

describe('startup-theme.js and font-preferences.ts agree', () => {
  const cases: Array<[string, Record<string, unknown> | null | '{']> = [
    ['nothing saved', null],
    ['a malformed envelope', '{'],
    [
      'every default',
      { textSize: 100, interfaceFont: 'default', codeFont: 'default' },
    ],
    ['a larger size', { textSize: 125 }],
    ['a smaller size', { textSize: 90 }],
    ['a size over the maximum', { textSize: 999 }],
    ['a size under the minimum', { textSize: 1 }],
    ['a size that is not a number', { textSize: '125' }],
    ['a fractional size', { textSize: 112.4 }],
    ['presets', { interfaceFont: 'humanist', codeFont: 'system' }],
    [
      'a preset of the other role',
      { interfaceFont: 'courier', codeFont: 'serif' },
    ],
    [
      'custom families',
      { interfaceFont: 'custom:Fira Code', codeFont: 'custom:Cascadia  Mono' },
    ],
    [
      'a hostile family',
      {
        interfaceFont: 'custom:x"; } body { display: none',
        codeFont: 'custom:a;b',
      },
    ],
    ['a too-long family', { interfaceFont: `custom:${'A'.repeat(65)}` }],
    ['an unknown preset', { interfaceFont: 'comic-sans', codeFont: 7 }],
    [
      'an inherited object key as a preset',
      { interfaceFont: 'constructor', codeFont: '__proto__' },
    ],
  ];
  for (const [name, values] of cases)
    it(name, () => {
      expect(startupApplied(values)).toEqual(
        moduleApplied(values === '{' ? null : values),
      );
    });
});
