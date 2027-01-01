import { describe, expect, it } from 'vitest';
import {
  cssDeclarations,
  FONT_SIZE_ALLOWED,
  inspectCssSlop,
  inspectInlineFontSizes,
  STRICT_KINDS,
  strictFindings,
} from '../ui-css-slop.mjs';

const kinds = (css: string, file?: string) =>
  inspectCssSlop(css, file).map(({ kind }) => kind);
const inlineKinds = (source: string) =>
  inspectInlineFontSizes(source).map(({ kind }) => kind);
// The decoration kinds, without the role-layer literals counted below.
const decoration = (css: string) =>
  kinds(css).filter(
    (kind) =>
      ![
        'font-size-literal',
        'font-size-relative',
        'font-family-literal',
        'heavy-weight',
        'radius-literal',
        'shadow-literal',
      ].includes(kind),
  );

describe('UI CSS slop policy', () => {
  it('reads declarations, never selectors, comments or strings', () => {
    expect(
      cssDeclarations(
        `/* .x { color: #fff; } */
.card:hover, #main > a[href="#top"] { color: var(--k-text); margin: 0 }
.card { &:focus-visible { outline: 1px solid var(--k-focus) } }
@media (max-width: 768px) { .card { padding: 0; } }
@import url("x.css");`,
      ),
    ).toEqual([
      { property: 'color', value: 'var(--k-text)' },
      { property: 'margin', value: '0' },
      { property: 'outline', value: '1px solid var(--k-focus)' },
      { property: 'padding', value: '0' },
    ]);
  });

  it('catches each kind', () => {
    expect(
      decoration('.a { background: linear-gradient(red, blue); }'),
    ).toEqual(['gradient']);
    expect(
      decoration(
        '.a { background-image: repeating-radial-gradient(circle, var(--k-bg), transparent); }',
      ),
    ).toEqual(['gradient']);
    expect(
      decoration('.a { background: conic-gradient(from 0deg, black, white) }'),
    ).toEqual(['gradient']);
    expect(decoration('.a { backdrop-filter: blur(8px); }')).toEqual([
      'backdrop-blur',
    ]);
    expect(
      decoration('.a { -webkit-backdrop-filter: saturate(1.2) blur(6px) }'),
    ).toEqual(['backdrop-blur']);
    expect(
      decoration('.a { animation: spin var(--motion-slow) linear infinite; }'),
    ).toEqual(['infinite-animation']);
    expect(decoration('.a { animation-iteration-count: infinite; }')).toEqual([
      'infinite-animation',
    ]);
    expect(decoration('.a { z-index: 40; }')).toEqual(['numeric-z-index']);
    expect(decoration('.a { z-index: 9999 !important; }')).toEqual([
      'numeric-z-index',
    ]);
    expect(decoration('.a { z-index: -2; }')).toEqual(['numeric-z-index']);
    expect(decoration('.a { color: #fff; }')).toEqual(['hex-color']);
    expect(decoration('.a { border: 1px solid #5B8CFFcc; }')).toEqual([
      'hex-color',
    ]);
    // A hex outside the var() call still counts.
    expect(
      decoration('.a { border: 1px solid var(--k-line); color: #5b8cff; }'),
    ).toEqual(['hex-color']);
    expect(
      decoration('.a { box-shadow: 0 0 0 1px var(--k-line), 0 0 2px #000; }'),
    ).toEqual(['hex-color']);
  });

  it('leaves a var() fallback hex to component-style-hygiene, and skips mask gradients', () => {
    // component-style-hygiene counts the legacy --accent reference; one edit
    // must not fail two gates.
    for (const css of [
      '.a { outline-color: var(--accent-primary, #5b8cff); }',
      '.a { color: var(--k-text, var(--text-primary, #fff)); }',
      // Nested parentheses inside a legacy fallback are matched, balanced.
      '.a{box-shadow: var(--shadow-x, 0 0 calc(2px) #000)}',
      '.a { mask-image: linear-gradient(to bottom, #000 80%, transparent); }',
      '.a { -webkit-mask-image: linear-gradient(#000, transparent); }',
      '.a { mask: radial-gradient(circle, #000 60%, transparent) }',
      '.a { -webkit-mask: conic-gradient(#000, transparent) }',
    ]) {
      expect(decoration(css), css).toEqual([]);
    }
    // A non-legacy fallback hex is a hard-coded color nothing else counts.
    for (const css of [
      '.a { color: var(--k-text, #fff); }',
      '.a { border-color: var(--my-local, #5b8cff); }',
      '.a { color: var(--k-text, var(--k-text-muted, #777)); }',
    ]) {
      expect(decoration(css), css).toEqual(['hex-color']);
    }
    // The mask exemption is for masks only.
    expect(
      decoration(
        '.a { background-image: linear-gradient(#000, transparent); }',
      ),
    ).toEqual(['gradient', 'hex-color']);
  });

  it('does not count tokens, local stacking, settled motion or definitions', () => {
    for (const css of [
      '.a { background: var(--k-panel); }',
      '.a { backdrop-filter: saturate(1.2); }',
      '.a { filter: blur(2px); }',
      '.a { animation: fade-in var(--motion-fast) var(--ease-out) 1; }',
      '.a { animation-iteration-count: 3; }',
      '.a { z-index: var(--layer-popover); }',
      '.a { z-index: calc(var(--layer-dialog) + 1); }',
      '.a { z-index: 1; } .b { z-index: 0 } .c { z-index: -1 } .d { z-index: auto }',
      ':root { --brand: #5b8cff; --panel-bg: #fff; }',
      '.a { --tint: #102030; color: var(--tint); }',
      '.a { background: url("img.svg#frag-ffffff"); }',
      '/* z-index: 9999; color: #fff; */ .a { color: inherit; }',
      '.a { grid-area: header; }',
    ]) {
      expect(decoration(css), css).toEqual([]);
    }
  });

  it('counts the type, weight, radius and shadow literals the role layer replaces', () => {
    expect(kinds('.a { font-size: 13px; } .b { font-size: 0.875rem }')).toEqual(
      ['font-size-literal', 'font-size-literal'],
    );
    expect(kinds('.a { font-size: clamp(1rem, 2vw, 2rem); }')).toEqual([
      'font-size-literal',
    ]);
    expect(kinds('.a { font-weight: 700; } .b { font-weight: bold }')).toEqual([
      'heavy-weight',
      'heavy-weight',
    ]);
    expect(kinds('.a { font-weight: 650 !important; }')).toEqual([
      'heavy-weight',
    ]);
    expect(kinds('.a { border-radius: 8px; }')).toEqual(['radius-literal']);
    expect(
      kinds('.a { border-top-left-radius: 4px; border-radius: 0 0 6px 6px }'),
    ).toEqual(['radius-literal', 'radius-literal']);
    expect(kinds('.a { box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1); }')).toEqual([
      'shadow-literal',
    ]);
    expect(kinds('.a { box-shadow: 0 0 0 3px var(--k-focus); }')).toEqual([
      'shadow-literal',
    ]);
  });

  it('does not count roles, tokens, keywords, circles or the system weights', () => {
    for (const css of [
      '.a { font-size: var(--st-meta); }',
      '.a { font-size: var(--k-text-sm); }',
      '.a { font-size: inherit; } .d { font-size: revert }',
      '.a { font-weight: 400; } .b { font-weight: 500 } .c { font-weight: 600 } .d { font-weight: inherit }',
      '.a { border-radius: var(--st-radius-card); }',
      '.a { border-radius: 0; } .b { border-radius: 50%; } .c { border-radius: inherit }',
      '.a { box-shadow: none; } .b { box-shadow: var(--st-elev-2); }',
      '.a { --size: 13px; --w: 700; --r: 8px; --s: 0 1px 2px #000; }',
    ]) {
      expect(
        kinds(css).filter((kind) => kind !== 'hex-color'),
        css,
      ).toEqual([]);
    }
  });

  it('counts the valid CSS forms that carry the same literals', () => {
    // A relative size, a heavier weight, a literal beside a token and a literal
    // in a var() fallback are each a value the role layer does not own.
    const cases: Array<[string, string[]]> = [
      [
        '.a { font-size: 1em; } .b { font-size: 120% }',
        ['font-size-relative', 'font-size-relative'],
      ],
      [
        '.a { font-size: .875REM; } .b { font-size: +12px }',
        ['font-size-literal', 'font-size-literal'],
      ],
      ['.a { font-size: var(--st-body, 17px); }', ['font-size-literal']],
      [
        '.a { font-size: var(--k-text-sm, var(--k-text-md, 1.1em)); }',
        ['font-size-relative'],
      ],
      [
        '.a { font-weight: 800; } .b { font-weight: 650.5 } .c { font-weight: BOLD }',
        ['heavy-weight', 'heavy-weight', 'heavy-weight'],
      ],
      ['.a { font-weight: var(--st-w-strong, 700); }', ['heavy-weight']],
      [
        '.a { font: bold 12px/1.4 Inter, sans-serif; }',
        ['font-size-literal', 'font-family-literal', 'heavy-weight'],
      ],
      [
        '.a { font: 400 var(--st-body)/1.5 var(--k-font-ui); } .b { font: 600 13px x }',
        ['font-size-literal'],
      ],
      [
        '.a { border-radius: var(--st-radius-control) 17px; }',
        ['radius-literal'],
      ],
      [
        '.a { border-radius: 4px / 8px; } .b { border-radius: calc(var(--st-radius-card) - 2px) }',
        ['radius-literal', 'radius-literal'],
      ],
      [
        '.a { border-radius: var(--st-radius-card, 12px); }',
        ['radius-literal'],
      ],
      [
        '.a { box-shadow: var(--st-elev-1, 0 2px 5px black); }',
        ['shadow-literal'],
      ],
      [
        '.a { box-shadow: var(--st-elev-1), 0 0 0 1px var(--k-line); }',
        ['shadow-literal'],
      ],
    ];
    for (const [css, expected] of cases)
      expect(kinds(css), css).toEqual(expected);
    // CSS number syntax allows an exponent: Chromium reads `1e2%` as a size of
    // 100% and `7e2` as a weight of 700, so both are literals.
    const exponents: Array<[string, string[]]> = [
      [
        '.a { font-size: 1e2%; } .b { font-size: .5E1rem } .c { font-size: 1.5e+1px }',
        ['font-size-relative', 'font-size-literal', 'font-size-literal'],
      ],
      [
        '.a { font-weight: 7e2; } .b { font-weight: 6.6E2 } .c { font-weight: 1e3 }',
        ['heavy-weight', 'heavy-weight', 'heavy-weight'],
      ],
      [
        '.a { font: 7e2 1e1px Inter; } .b { font: 1e1px Inter }',
        ['font-size-literal', 'heavy-weight', 'font-size-literal'],
      ],
      [
        '.a { font-size: var(--st-body, 1e2%); font-weight: var(--st-w-strong, 7e2); }',
        ['font-size-relative', 'heavy-weight'],
      ],
    ];
    for (const [css, expected] of exponents)
      expect(kinds(css), css).toEqual(expected);
    // An exponent that is not a heavy weight, a unitless size (not a valid
    // font-size) and an `e` that starts a unit are not the exponent forms
    // above, and tokens stay clean.
    for (const css of [
      '.a { font-weight: 6e2; } .b { font-weight: 5e1 } .c { font-weight: 4.5E2 }',
      '.a { font-size: 1e2; }',
      '.a { font-size: var(--st-body, var(--k-text-sm)); font-weight: var(--st-w-strong); }',
    ])
      expect(kinds(css), css).toEqual([]);
    // Tokens, with or without a token fallback, stay clean, and a legacy call
    // leaves its fallback to component-style-hygiene.
    for (const css of [
      '.a { font-size: var(--st-body, var(--k-text-sm)); }',
      '.a { font-weight: var(--st-w-strong, 600); }',
      '.a { font: 400 var(--st-body)/1.5 var(--k-font-ui); } .b { font: inherit }',
      '.a { border-radius: var(--st-radius-card, var(--k-radius-md)); }',
      '.a { box-shadow: var(--st-elev-1, none); } .b { box-shadow: var(--st-elev-1), var(--st-elev-2) }',
      '.a { font-size: var(--text-lg, 14px); border-radius: var(--radius-md, 6px); }',
    ])
      expect(kinds(css), css).toEqual([]);
  });

  it('refuses an absolute or viewport size, in a math function too, and allows unscaled and enlarged type roles', () => {
    for (const css of [
      '.a { font-size: 12px; }',
      '.a { font-size: 0.75rem; }',
      '.a { font-size: 4vw; }',
      '.a { font-size: 6cqh; }',
      '.a { font-size: calc(var(--k-text-xs) - 2px); }',
      '.a { font-size: clamp(28px, 4vw, 44px); }',
      '.a { font-size: max(16px, 1em); }',
      '.a { font-size: var(--st-body, 13px); }',
      '.a { font: 600 0.8rem var(--font-sans); }',
    ])
      expect(kinds(css), css).toContain('font-size-literal');
    expect(kinds('.a { font-size: calc(var(--st-label) * 0.8); }')).toEqual([
      'font-size-scaled-down',
    ]);
    for (const css of [
      '.a { font-size: calc(var(--st-label) * 1.2); }',
      '.a { font-size: max(var(--st-field-floor), var(--composer-font-size, var(--st-prose))); }',
      '.a { font-size: clamp(var(--st-hero), 4vw, var(--st-display)); }',
      '.a { font: 600 var(--k-text-sm) / var(--k-leading-normal) var(--k-font-ui); }',
    ])
      expect(kinds(css), css).toEqual([]);
  });

  it('keeps em and % as their own, baselined kind', () => {
    for (const css of [
      '.a { font-size: 0.88em; }',
      '.a { font-size: 90%; }',
      '.a { font-size: calc(1em + 2%); }',
    ])
      expect(kinds(css), css).toEqual(['font-size-relative']);
    expect(STRICT_KINDS).not.toContain('font-size-relative');
  });

  it('allows only the exact declarations on the font-size allowlist, in their own file', () => {
    expect(FONT_SIZE_ALLOWED.length).toBeGreaterThan(0);
    for (const { file, declaration, reason } of FONT_SIZE_ALLOWED) {
      expect(reason.length, declaration).toBeGreaterThan(20);
      expect(kinds(`.a { ${declaration}; }`, file), declaration).toEqual([]);
      // The same text in another file, or with no file, is still a literal.
      expect(
        kinds(`.a { ${declaration}; }`, 'src-ui/src/components/Other.css'),
        declaration,
      ).toContain('font-size-literal');
      expect(kinds(`.a { ${declaration}; }`), declaration).toContain(
        'font-size-literal',
      );
    }
    // A near miss is not the allowlisted declaration.
    const [first] = FONT_SIZE_ALLOWED;
    expect(
      kinds(
        '.a { font-size: calc(var(--icon-size, 24px) * 0.73); }',
        first.file,
      ),
    ).toContain('font-size-literal');
  });

  it('refuses absolute-size keywords and viewport-only math, and lets fluid sizes between roles through', () => {
    for (const css of [
      '.a { font-size: x-large; }',
      '.a { font-size: larger; }',
      '.a { font-size: smaller; }',
      '.a { font-size: medium; }',
      '.a { font-size: xxx-large; }',
      '.a { font-size: var(--st-body, large); }',
      '.a { font-size: calc(2vw + 1vh); }',
      '.a { font-size: clamp(1vw, 2vw, 3vw); }',
      '.a { font-size: max(2vh, 3vmin); }',
      '.a { font: 12px/1.4 serif; }',
      '.a { font: italic 600 large serif; }',
    ])
      expect(kinds(css), css).toContain('font-size-literal');
    for (const css of [
      '.a { font-size: clamp(var(--st-hero), 4vw, var(--st-display)); }',
      '.a { font-size: calc(var(--st-label) + 1vw); }',
      '.a { font-size: inherit; } .b { font-size: revert-layer }',
      '.a { font: italic 400 var(--st-body) var(--k-font-ui); }',
    ])
      expect(kinds(css), css).toEqual([]);
    expect(
      kinds('.a { font: small-caps 400 var(--st-body) var(--k-font-ui); }'),
    ).toEqual(['small-caps']);
  });

  it('refuses a family that is not a token, and lets tokens and generic fallbacks through', () => {
    for (const css of [
      '.a { font-family: "DM Sans", sans-serif; }',
      '.a { font-family: monospace; }',
      '.a { font-family: Georgia; }',
      '.a { font-family: var(--font-mono, "Fira Code", monospace); }',
      '.a { font: 12px "Fira Code", monospace; }',
    ])
      expect(kinds(css), css).toContain('font-family-literal');
    for (const css of [
      '.a { font-family: var(--font-sans); }',
      '.a { font-family: var(--font-mono, ui-monospace, monospace); }',
      '.a { font-family: var(--k-font-ui); }',
      '.a { font-family: inherit; } .b { font-family: initial }',
    ])
      expect(kinds(css), css).toEqual([]);
  });

  it('reads every kind of inline type in script: sizes, families, shorthand, assignments and setProperty', () => {
    const cases: Array<[string, string[]]> = [
      ["const s = { fontFamily: 'monospace' };", ['font-family-literal']],
      [
        'const s = { fontFamily: "Fira Code", color: 1 };',
        ['font-family-literal'],
      ],
      [
        "const s = { fontFamily: 'system-ui, sans-serif' };",
        ['font-family-literal'],
      ],
      ['<span style="font-family: Georgia">x</span>', ['font-family-literal']],
      ["const s = { fontSize: '.8rem' };", ['font-size-literal']],
      [
        "const s = { fontSize: '.75em' };",
        ['font-size-small-em', 'font-size-relative'],
      ],
      ["const s = { fontSize: 'x-large' };", ['font-size-literal']],
      ["const s = { fontSize: 'larger' };", ['font-size-literal']],
      ["const s = { fontSize: 'calc(2vw + 1vh)' };", ['font-size-literal']],
      ["el.style.fontSize = '13px';", ['font-size-literal']],
      ['el.style.fontSize = "0.8rem";', ['font-size-literal']],
      ["el.style.fontFamily = 'monospace';", ['font-family-literal']],
      ["node.style.setProperty('font-size', '13px');", ['font-size-literal']],
      [
        'node.style.setProperty("font-family", "Georgia");',
        ['font-family-literal'],
      ],
      [
        "const s = { font: '12px serif' };",
        ['font-size-literal', 'font-family-literal'],
      ],
      [
        '<b style="font: 600 13px monospace">x</b>',
        ['font-size-literal', 'font-family-literal'],
      ],
      [
        "const s = { font: '600 13px var(--font-sans)' };",
        ['font-size-literal'],
      ],
    ];
    for (const [source, expected] of cases)
      expect(inlineKinds(source), source).toEqual(expected);
    for (const source of [
      "const s = { fontFamily: 'var(--font-mono)' };",
      "const s = { fontFamily: 'var(--k-font-ui, system-ui, sans-serif)' };",
      "const s = { fontFamily: 'inherit' };",
      "el.style.fontSize = 'var(--st-meta)';",
      'el.style.fontSize = size;',
      ['el.style.fontSize = `', '$', '{px}px`;'].join(''),
      "node.style.setProperty('font-size', 'var(--st-meta)');",
      "node.style.setProperty('--st-font-scale', '1.25');",
      "const s = { font: 'var(--st-body) var(--k-font-ui)' };",
      'type Props = { fontFamily: string; fontSize?: number };',
      'const label = "font-size and font-family are settings";',
    ])
      expect(inlineKinds(source), source).toEqual([]);
  });

  it('reads literal inline sizes in script and skips computed ones', () => {
    expect(inlineKinds("<div style={{ fontSize: '13px' }} />")).toEqual([
      'font-size-literal',
    ]);
    expect(inlineKinds('const s = { fontSize: 12, color: "red" };')).toEqual([
      'font-size-literal',
    ]);
    expect(inlineKinds('const s = { fontSize: "0.8rem" };')).toEqual([
      'font-size-literal',
    ]);
    expect(
      inlineKinds('<span style="color: red; font-size: 14px">x</span>'),
    ).toEqual(['font-size-literal']);
    expect(inlineKinds("const s = { fontSize: '0.9em' };")).toEqual([
      'font-size-relative',
    ]);
    for (const source of [
      "const s = { fontSize: 'var(--st-meta)' };",
      "const s = { fontSize: 'inherit' };",
      'const s = { fontSize: chatFontSize };',
      ['const s = { fontSize: `', '$', '{size / 2}px` };'].join(''),
      '<Reader fontSize={14} />',
      '// fontSize: 12 stays in a comment',
      ' * font-size: 13px in a block comment',
    ])
      expect(inlineKinds(source), source).toEqual([]);
  });

  it('reports strict findings per file and ignores the baselined kinds', () => {
    expect(
      strictFindings({
        'a.css': { 'font-size-literal': 2, 'font-size-relative': 5 },
        'b.css': { 'hex-color': 1 },
        'c.tsx': { 'font-family-literal': 1 },
      }),
    ).toEqual([
      { file: 'a.css', key: 'font-size-literal', added: 2 },
      { file: 'c.tsx', key: 'font-family-literal', added: 1 },
    ]);
  });

  it('counts one finding per kind per declaration', () => {
    expect(
      decoration(
        '.a { background: linear-gradient(#fff, #000); } .b { z-index: 10; color: #222 }',
      ),
    ).toEqual(['gradient', 'hex-color', 'numeric-z-index', 'hex-color']);
  });

  it("counts a caller that sets the type of another sheet's owner, by any legal token", () => {
    const caller = 'src-ui/src/views/SettingsView.css';
    const overrides = (css: string, file = caller) =>
      inspectCssSlop(css, file)
        .filter(({ kind }) => kind === 'owner-type-override')
        .map(({ declaration }) => declaration);
    // Each type property, once per declaration, on the element the rule styles.
    expect(
      overrides(
        `.settings__section .page-section__title { font-size: var(--k-text-md); font-weight: var(--st-w-strong); color: var(--k-text) }
         .page-row__label:hover, .other { line-height: var(--st-leading) }
         @media (max-width: 768px) { .people > .button.people__compact { font: inherit; font-family: var(--k-font-ui) } }
         .page__header:has(.connect) .page__title { font-size: var(--st-title) }`,
      ),
    ).toEqual([
      '.settings__section .page-section__title { font-size: var(--k-text-md) }',
      '.settings__section .page-section__title { font-weight: var(--st-w-strong) }',
      '.page-row__label:hover, .other { line-height: var(--st-leading) }',
      '.people > .button.people__compact { font-family: var(--k-font-ui) }',
      '.page__header:has(.connect) .page__title { font-size: var(--st-title) }',
    ]);
    // Not the element styled: an ancestor, an excluded element, a longer name.
    expect(
      overrides(
        `.page-section__title svg { font-size: var(--st-body) }
         .bar button:not(.button) { font-weight: var(--st-w-medium) }
         .row:has(.tag) { font-size: var(--st-meta) }
         .button-group, .tag-list, .page-row__label-note { font-size: var(--st-meta) }
         .settings .page-section__title { margin: 0; font-size: inherit }`,
      ),
    ).toEqual([]);
    // The owner sets its own type, and only a Station stylesheet is read.
    const owner = '.page-section__title { font-size: var(--st-heading) }';
    expect(overrides(owner, 'src-ui/src/views/page-layout.css')).toEqual([]);
    expect(overrides(owner)).toHaveLength(1);
    expect(overrides(owner, 'packages/sdk/src/components/Pill.css')).toEqual(
      [],
    );
    // A button's type is the kit's, and the icon button is its one variant.
    const button = '.button.icon-button { font-size: var(--st-body) }';
    expect(overrides(button, 'src-ui/src/components/IconButton.css')).toEqual(
      [],
    );
    expect(overrides(button)).toHaveLength(1);
  });

  it('flags CSS capitalize, small-caps, uppercase, tracking and small-em declarations', () => {
    for (const [css, expected] of [
      ['.probe { text-transform: capitalize }', 'capitalize'],
      [
        '.probe { font: small-caps var(--st-label) var(--k-font-ui) }',
        'small-caps',
      ],
      ['.probe { font-variant: small-caps }', 'small-caps'],
      ['.probe { font-variant-caps: all-small-caps }', 'small-caps'],
      ['.probe { font-feature-settings: "smcp" }', 'small-caps'],
      ['.probe { font-feature-settings: "c2sc" 1 }', 'small-caps'],
      ['.probe { text-transform: uppercase }', 'uppercase'],
      ['.probe { letter-spacing: var(--st-label-tracking) }', 'letter-spacing'],
      ['.probe { font-size: 0.64em }', 'font-size-small-em'],
    ] as const) {
      expect(kinds(css), css).toContain(expected);
    }
    expect(
      kinds(
        '.probe { padding: 0 0px; gap: var(--k-space-1, 4px); text-transform: none; font-variant-caps: normal; font-feature-settings: "smcp" off, "c2sc" 0 }',
      ),
    ).toEqual([]);
  });

  it('flags inline text transforms and small-caps in script', () => {
    for (const [source, expected] of [
      ['<p style={{ textTransform: "capitalize" }} />', 'capitalize'],
      ['<p style={{ fontVariant: "small-caps" }} />', 'small-caps'],
      ['<p style={{ fontVariantCaps: "all-small-caps" }} />', 'small-caps'],
      [`<p style={{ fontFeatureSettings: '"smcp"' }} />`, 'small-caps'],
    ] as const) {
      expect(inlineKinds(source), source).toContain(expected);
    }
  });
});
