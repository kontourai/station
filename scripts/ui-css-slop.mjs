/**
 * UI CSS slop ratchet: stylesheets in `src-ui/src` may not gain decoration
 * the design system does not use, or values that bypass its tokens.
 *
 * Finding kinds, each counted per file by declaration:
 *
 * - `gradient`: a `linear-`, `radial-` or `conic-gradient(` (and their
 *   `repeating-` forms). DESIGN.md uses flat surfaces.
 * - `backdrop-blur`: a `backdrop-filter` with `blur(`.
 * - `infinite-animation`: `animation` or `animation-iteration-count` with
 *   `infinite`. Motion should settle; a spinner that must loop is a reviewed
 *   baseline entry.
 * - `numeric-z-index`: a literal `z-index` other than -1, 0 or 1, which only
 *   order siblings inside one stacking context. Anything higher invents a
 *   layer; use a `--layer-*` role from `src-ui/src/tokens.css`.
 * - `hex-color`: a `#rgb`/`#rrggbb`/`#rrggbbaa` color outside a custom
 *   property definition. Colors come from `--k-*` tokens. A hex that is only
 *   the fallback of a legacy-token `var(--text-primary, #hex)` is not
 *   counted: component-style-hygiene already counts that reference, and one
 *   edit should fail one gate. Any other fallback hex counts.
 *
 * - `font-size-literal`: a `font-size` (or the size in a `font` shorthand) in an
 *   absolute or viewport unit (`13px`, `0.8rem`, `4vw`), or a `calc`/`clamp`/
 *   `min`/`max` that carries one. Sizes are the `--st-*` type roles, which
 *   scale with the person's Text size (src-ui/src/tokens.css), so a literal
 *   size does not follow the setting. A math function built only from `var()`
 *   calls and unitless factors is allowed unless it scales text down. The
 *   baseline holds none of these: each exception is an exact declaration in
 *   `FONT_SIZE_ALLOWED` below, with its reason.
 * - `font-size-relative`: a `font-size` in `em` or `%`, relative to the parent
 *   text (inline code inside prose, a glyph inside its label), which follows
 *   the parent's role and so the Text size. These are allowed, and counted in
 *   the baseline so the set only shrinks: a new one needs a reviewed
 *   `--update`, and a size that is not meant to track its parent should be a
 *   role instead.
 * - `font-family-literal`: a `font-family` (or the family in a `font`
 *   shorthand) that is anything but `inherit` and its keywords or a `var()`
 *   call with no fallback of its own. Families are `--k-font-ui` and
 *   `--k-font-mono` (new CSS; `component-style-hygiene` retires the older
 *   `--font-sans` and `--font-mono`, which still work where they are read),
 *   and the Interface font and Code font settings change all four.
 * - `heavy-weight`: a `font-weight` (or the weight in a `font` shorthand) of
 *   650 or more, `bold` or `bolder`. The system has regular, medium and
 *   strong (400, 500, 600).
 * - `radius-literal`: a `border-radius` (or a corner longhand) with a length
 *   in it, even beside a token (`var(--st-radius-control) 17px`). Three radii
 *   are the system; `0` and a circle (`50%`) are not counted.
 * - `shadow-literal`: a `box-shadow` with anything in it but `none` and
 *   elevation tokens. Focus rings and inset lines are baselined, not exempt.
 * - A separate shrink-only baseline covers nonzero literal padding and gaps,
 *   uppercase transforms, letter spacing, em text sizes below 11px at
 *   the default Compact body size and shrinking a text size with CSS math.
 * - `uneven-padding`, in that same baseline: the left and right padding of one
 *   rule, or of one component's header and body, 1 to 6 px apart
 *   (`scripts/lib/uneven-padding.mjs`).
 * - `owner-type-override`, in that same baseline: a rule outside a shared
 *   owner's stylesheet that sets the size, weight, leading or face of the
 *   owner's element (`.settings__section .page-section__title { font-size }`).
 *   The token is a legal one, so no other kind sees it; the result is one role
 *   at two sizes. `TYPE_OWNERS` lists the owners.
 *
 * For these rules a literal in the fallback of a `var()` call counts too
 * (`var(--st-body, 17px)`): a fallback is still a value the role layer does
 * not own. They start at today's counts, so they only shrink: a rule that
 * moves to a role drops its finding, and a new literal fails.
 *
 * `mask`, `mask-image` and their `-webkit-` forms are skipped for `gradient`
 * and `hex-color`: a mask gradient is an alpha ramp (a fade at a scroll
 * edge), not decoration, and its colors are never painted.
 *
 * Not counted here: legacy (non `--k-*`) token references. That burn-down
 * (#1225, #4690) is already a growth-only ratchet, `legacy-token` in
 * `scripts/component-style-hygiene.mjs`, keyed per file and per token. A
 * second count of the same references would fail twice for one edit. Motion
 * literals belong to `scripts/motion-contract-ratchet.mjs`.
 *
 * Excluded files: the token sheet (`tokens.css`), font faces (`fonts.css`)
 * and generated theme CSS (`*.generated.css`), which define the values the
 * rest must reference. Test fixtures are excluded too.
 *
 * Ratchet semantics match ui-copy-length: the gate fails only when a file's
 * count for a kind grows or a new file appears with findings. A shrinking
 * count passes and prints a hint to tighten the baseline with `--update`.
 * Chip class roots have their own file/name baseline, which `--update` can
 * only shrink.
 *
 *   node scripts/ui-css-slop.mjs            # check
 *   node scripts/ui-css-slop.mjs --update   # rewrite the baseline
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript-api';
import { LEGACY_TOKEN } from './component-style-hygiene.mjs';
import { execFileSyncBounded } from './lib/bounded-capture.mjs';
import { cssDeclarations } from './lib/css-declarations.mjs';
import { literalSpacingFindings } from './lib/literal-style-advisory.mjs';
import { invokedDirectly } from './lib/module-entry.mjs';
import { unevenPadding } from './lib/uneven-padding.mjs';
import { compareUiCopy, parseUiSource } from './ui-copy-length.mjs';

export { cssDeclarations };

const ROOTS = ['src-ui/src'];
// The pane packages are UI scope but have their own baselines for the rest of
// this ratchet's kinds, so only the type kinds apply to them.
const CHIP_ONLY_ROOTS = ['packages/sdk', 'packages/connect'];
const TYPE_ONLY_ROOTS = ['packages/basis-pane', 'packages/board-pane'];
const TYPE_KINDS = new Set([
  'font-size-literal',
  'font-size-relative',
  'font-family-literal',
]);
const BASELINE_PATH = 'scripts/ui-css-slop-baseline.json';
const DETAIL_BASELINE_PATH = 'scripts/ui-css-detail-baseline.json';
const CHIP_ROOTS_BASELINE_PATH = 'scripts/ui-chip-roots-baseline.json';
const CASING_KINDS = new Set([
  'uppercase',
  'capitalize',
  'small-caps',
  'rendered-uppercase',
]);
const DETAIL_KINDS = new Set([
  'literal-spacing',
  'uneven-padding',
  ...CASING_KINDS,
  'letter-spacing',
  'font-size-small-em',
  'font-size-scaled-down',
  'owner-type-override',
]);
const EXCLUDED_FILE =
  /(?:^|\/)(?:__tests__|__fixtures__|__mocks__|node_modules|dist)\/|(?:^|\/)(?:tokens|fonts)\.css$|\.generated\.css$|\.(?:test|spec)\.[jt]sx?$/;

const GRADIENT = /\b(?:repeating-)?(?:linear|radial|conic)-gradient\(/i;
const BLUR = /\bblur\(/i;
const INFINITE = /\binfinite\b/i;
const HEX_COLOR = /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})\b/i;
const Z_INDEX_KEYWORD = /^(?:auto|inherit|initial|unset|revert(?:-layer)?)$/i;
const LOCAL_Z_INDEX = /^(?:-1|0|1)$/;
const MASK_PROPERTY = /^(?:-webkit-)?mask(?:-|$)/;
// CSS number syntax: an optional sign, digits with an optional fraction, and an
// optional exponent (`1e2`, `.5E-1`). An `e` that no digit follows starts the
// unit instead (`1em`), so the exponent group is tried first and may be empty.
const CSS_NUMBER = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?`;
// Units that do not follow the parent's text or the Text size: lengths and
// viewport/container units. `em`, `%` and the font-relative units do follow it.
const LENGTH_UNIT = '(?:px|rem|pt|pc|cm|mm|in|q)';
const VIEWPORT_UNIT = '(?:[sld]?v(?:w|h|i|b|min|max)|cq(?:w|h|i|b|min|max))';
// A bare size in either kind of unit ignores the Text size. Inside a math
// function only a length does: `clamp(var(--st-hero), 4vw, var(--st-display))`
// is fluid between two roles, which do follow it.
const ABSOLUTE_SIZE = new RegExp(
  `^${CSS_NUMBER}(?:${LENGTH_UNIT}|${VIEWPORT_UNIT})$`,
  'i',
);
const RELATIVE_SIZE = new RegExp(
  `^${CSS_NUMBER}(?:em|%|ex|ch|lh|rlh|cap|ic)$`,
  'i',
);
const MATH_FUNCTION = /^(?:calc|clamp|min|max)\(/i;
const EM_SIZE = new RegExp(`^(${CSS_NUMBER})em$`, 'i');
// Default Compact --st-body is 12.5px. The actual em size depends on its
// parent and the person's Text size.
const COMPACT_BODY_PX = 12.5;
const MIN_TEXT_PX = 11;
const MATH_SCALE = new RegExp(
  `([*/])\\s*[(]?\\s*(${CSS_NUMBER})(?![\\w.%+-])|(?<![\\w.%+-])(${CSS_NUMBER})\\s*[)]?\\s*\\*`,
  'gi',
);

function scalesSizeDown(value) {
  if (!MATH_FUNCTION.test(value)) return false;
  return Array.from(value.matchAll(MATH_SCALE)).some(
    ([, operator, right, left]) =>
      operator === '/'
        ? Number(right) > 1 || Number(right) < 0
        : Number(right ?? left) < 1,
  );
}

const CSS_VAR = /var\(\s*(--[\w-]+)(?=\s*[,)]|$)/gi;
const FONT_MATH_RISK =
  /\bmin\(|\s-\s|[*/]\s*\(*\s*(?:var|calc|min|max|clamp)\(/i;
const FONT_PREFERENCE_MULTIPLIER = /\s*\*\s*var\(--st-font-scale\)\s*\)$/i;
const NUMERIC_PX = new RegExp(`^(${CSS_NUMBER})px$`, 'i');

function cssVariables(declarations) {
  const values = new Map();
  for (const { property, value } of declarations) {
    if (!property.startsWith('--')) continue;
    if (!values.has(property)) values.set(property, new Set());
    values.get(property).add(value);
  }
  return values;
}

function splitMathArguments(value) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '(') depth++;
    if (value[i] === ')' && --depth < 0) return undefined;
    if (value[i] === ',' && depth === 0) {
      parts.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (depth !== 0) return undefined;
  return [...parts, value.slice(start).trim()];
}

function fontFloorChecker(local, tokens) {
  const values = (name) => [...(local.get(name) ?? tokens.get(name) ?? [])];
  function risky(value, seen = new Set(), token = false) {
    if (token && MATH_FUNCTION.test(value))
      value = value.replace(FONT_PREFERENCE_MULTIPLIER, ')');
    if (
      literalCandidates(value).some(scalesSizeDown) ||
      FONT_MATH_RISK.test(value)
    )
      return true;
    return [...value.matchAll(CSS_VAR)].some(
      ([, name]) =>
        !seen.has(name) &&
        values(name).some((candidate) =>
          risky(candidate, new Set([...seen, name]), !local.has(name)),
        ),
    );
  }

  // Prove explicit floors and bound min/max over the file's possible values.
  // Unsupported CSS math has no known lower bound.
  function lowerBound(value, seen = new Set()) {
    const px = NUMERIC_PX.exec(value);
    if (px) return Number(px[1]);
    const call = /^(var|max|min|clamp|calc)\(([\s\S]*)\)$/i.exec(value);
    if (!call) return -Infinity;
    const parts = splitMathArguments(call[2]);
    if (!parts) return -Infinity;
    switch (call[1].toLowerCase()) {
      case 'calc': {
        // The display preference multiplier can cancel the exact same divisor.
        const quotient =
          /^var\(\s*(--[\w-]+)\s*\)\s*\/\s*var\(--st-font-scale\)$/.exec(
            call[2],
          );
        if (!quotient || local.has(quotient[1])) return -Infinity;
        const sizes = values(quotient[1]);
        if (!sizes.length) return -Infinity;
        return Math.min(
          ...sizes.map((size) => {
            const unscaled =
              /^calc\(([\s\S]+)\*\s*var\(--st-font-scale\)\s*\)$/i.exec(size);
            return unscaled ? lowerBound(unscaled[1].trim(), seen) : -Infinity;
          }),
        );
      }
      case 'var': {
        const [name, fallback] = parts;
        if (seen.has(name)) return -Infinity;
        const alternatives = values(name);
        if (fallback) alternatives.push(fallback);
        if (!alternatives.length) return -Infinity;
        return Math.min(
          ...alternatives.map((part) =>
            lowerBound(part, new Set([...seen, name])),
          ),
        );
      }
      case 'max':
        return Math.max(...parts.map((part) => lowerBound(part, seen)));
      case 'min':
        return Math.min(...parts.map((part) => lowerBound(part, seen)));
      case 'clamp':
        return lowerBound(parts[0], seen);
    }
    return -Infinity;
  }
  return (value) => risky(value) && lowerBound(value) < MIN_TEXT_PX;
}

function smallEmSize(value) {
  const match = EM_SIZE.exec(value);
  return match !== null && Number(match[1]) < MIN_TEXT_PX / COMPACT_BODY_PX;
}
// `font-size: x-large` and `larger` are browser-chosen sizes that ignore the
// Text size as much as `13px` does.
const SIZE_KEYWORD =
  /^(?:xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|larger|smaller)$/i;
const HAS_VIEWPORT_SIZE = new RegExp(
  `(?:^|[^\\w.-])${CSS_NUMBER}${VIEWPORT_UNIT}(?![\\w-])`,
  'i',
);
const HAS_ABSOLUTE_SIZE = new RegExp(
  `(?:^|[^\\w.-])${CSS_NUMBER}${LENGTH_UNIT}(?![\\w-])`,
  'i',
);
const HAS_RELATIVE_SIZE = new RegExp(
  `(?:^|[^\\w.-])${CSS_NUMBER}(?:em|%|ex|ch|lh|rlh|cap|ic)(?![\\w-])`,
  'i',
);

/** `literal`, `relative` or `null` for one value that is not a `var()` call. */
function sizeKindOf(candidate) {
  if (ABSOLUTE_SIZE.test(candidate) || SIZE_KEYWORD.test(candidate))
    return 'literal';
  if (RELATIVE_SIZE.test(candidate)) return 'relative';
  if (MATH_FUNCTION.test(candidate)) {
    if (HAS_ABSOLUTE_SIZE.test(candidate)) return 'literal';
    if (HAS_RELATIVE_SIZE.test(candidate)) return 'relative';
  }
  return null;
}

/**
 * Exact `font-size` declarations that stay a literal, each in its own file and
 * with why. Text drawn inside a box of another size is the only reason: it is a
 * fraction of that box, or a fixed size inside a fixed-size frame, so it
 * follows the box, not the Text size. An entry matches that file only.
 */
export const FONT_SIZE_ALLOWED = [
  {
    file: 'src-ui/src/components/icons/BrandIcon.css',
    declaration: 'font-size: calc(var(--icon-size, 24px) * 0.72)',
    reason: 'a glyph that fills 72% of the icon box it sits in',
  },
  {
    file: 'src-ui/src/components/icons/BrandIcon.css',
    declaration: 'font-size: max(calc(var(--icon-size, 24px) * 0.42), 9px)',
    reason: 'initials at 42% of the icon box, never under 9px',
  },
  {
    file: 'src-ui/src/workspace-panes/device/DeviceToolsDrawer.css',
    declaration: 'font-size: 9px',
    reason:
      'the tag drawn over a device screenshot has a fixed 14px line; the label must stay inside it at every Text size',
  },
];
const fontSizeAllowed = (file, declaration) =>
  file !== undefined &&
  FONT_SIZE_ALLOWED.some(
    (entry) => entry.file === file && entry.declaration === declaration,
  );

const CSS_WIDE_KEYWORD = /^(?:inherit|initial|unset|revert|revert-layer)$/i;
const GENERIC_NAME =
  'serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+|emoji|math|fangsong';
const GENERIC_FAMILY = new RegExp(`\\b(?:${GENERIC_NAME})\\b`, 'i');
const GENERIC_ONLY = new RegExp(`^(?:${GENERIC_NAME})$`, 'i');

/**
 * A `font-family` that names a family itself: any top-level text but a CSS-wide
 * keyword (a quoted name was blanked to `""`), or a `var()` fallback that is
 * more than generic families and further `var()` calls. `var(--font-mono,
 * ui-monospace, monospace)` is a token with a safety net, not a literal.
 */
function familyIsLiteral(value) {
  const { rest, fallbacks } = splitVarCalls(value);
  const top = rest.trim();
  if (top && !CSS_WIDE_KEYWORD.test(top)) return true;
  return fallbacks.some((fallback) =>
    fallback.split(',').some((part) => {
      const name = part.trim();
      return name && !GENERIC_ONLY.test(name) && !name.startsWith('var(');
    }),
  );
}
const HEAVY_KEYWORD = /^(?:bold|bolder)$/i;
const NUMBER = new RegExp(`^${CSS_NUMBER}$`, 'i');
const HEAVY_FROM = 650;
const RADIUS_PROPERTY =
  /^border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius$/;
const RADIUS_NOT_COUNTED = /^(?:0|0px|50%|100%|inherit|initial|unset|none)$/i;
const SHADOW_KEYWORD = /^(?:none|inherit|initial|unset)$/i;

/**
 * A value with every `var(...)` call (balanced) replaced by a space, and the
 * fallbacks those calls carried: `{ rest, fallbacks }`.
 */
function splitVarCalls(value) {
  const fallbacks = [];
  let rest = '';
  let i = 0;
  for (;;) {
    const start = value.indexOf('var(', i);
    if (start === -1) return { rest: rest + value.slice(i), fallbacks };
    rest += `${value.slice(i, start)} `;
    let depth = 0;
    let comma = -1;
    let end = start + 3;
    for (; end < value.length; end++) {
      const char = value[end];
      if (char === '(') depth++;
      else if (char === ')' && --depth === 0) break;
      else if (char === ',' && depth === 1 && comma === -1) comma = end;
    }
    if (comma !== -1) fallbacks.push(value.slice(comma + 1, end).trim());
    i = end + 1;
  }
}

/**
 * Every part of a value that is not a `var()` call: the value with its calls
 * removed, then the same for each fallback, at any depth. A literal hiding in
 * a fallback is as much a literal as one written beside the call.
 */
function literalCandidates(value) {
  const { rest, fallbacks } = splitVarCalls(value);
  return [rest.trim(), ...fallbacks.flatMap(literalCandidates)].filter(Boolean);
}

/** Whitespace-separated parts of a value, outside any parentheses. */
function topLevelParts(value) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of value) {
    if (char === '(') depth++;
    else if (char === ')') depth--;
    if (/\s/.test(char) && depth === 0) {
      if (current) parts.push(current);
      current = '';
    } else current += char;
  }
  if (current) parts.push(current);
  return parts;
}

const isHeavyWeight = (part) =>
  HEAVY_KEYWORD.test(part) ||
  (NUMBER.test(part) && Number.parseFloat(part) >= HEAVY_FROM);

/**
 * The size kind, weight and family of a `font` shorthand: `bold 12px/1.4
 * Family`. `size` is `literal`, `relative` or `null`; `family` is true when a
 * quoted name or a generic family follows (names that are bare words are not
 * told from weight or style keywords here).
 */
function fontShorthandParts(candidate) {
  const parts = topLevelParts(candidate);
  const sizes = parts.map((part) => part.split(/\/(?![^()]*\))/)[0]);
  const sizeIndex = sizes.findIndex(
    (size) =>
      sizeKindOf(size) || MATH_FUNCTION.test(size) || /^var\(/i.test(size),
  );
  const size = sizes[sizeIndex] ?? '';
  return {
    size: sizeKindOf(size),
    smallEm: smallEmSize(size),
    sizeValue: size,
    heavy: parts
      .slice(0, sizeIndex === -1 ? parts.length : sizeIndex)
      .some(isHeavyWeight),
    family: /""/.test(candidate) || GENERIC_FAMILY.test(candidate),
  };
}

/**
 * A value with each legacy-token `var(...)` call removed, balanced, so a hex
 * that is only the fallback of a legacy reference is gone. Legacy means
 * component-style-hygiene's `LEGACY_TOKEN`, which already counts that
 * reference. A non-legacy call (`var(--k-text, #fff)`, a component-local
 * property) is kept, so its fallback hex still counts here; scanning
 * continues inside it, so a legacy call nested in its fallback is removed.
 */
export function withoutLegacyVarCalls(value) {
  const legacy = new RegExp(LEGACY_TOKEN.source, 'y');
  let out = '';
  let i = 0;
  for (;;) {
    let start = value.indexOf('var(', i);
    while (start !== -1) {
      legacy.lastIndex = start;
      if (legacy.test(value)) break;
      start = value.indexOf('var(', start + 4);
    }
    if (start === -1) return out + value.slice(i);
    out += `${value.slice(i, start)} `;
    let depth = 0;
    let end = start + 3;
    for (; end < value.length; end++) {
      if (value[end] === '(') depth++;
      else if (value[end] === ')' && --depth === 0) break;
    }
    i = end + 1;
  }
}

const REMEDIES = Object.freeze({
  gradient: 'use a flat --k-* surface.',
  'backdrop-blur': 'use an opaque --k-* surface.',
  'infinite-animation':
    'let the motion settle, or keep a loading spinner in the baseline with a reason.',
  'numeric-z-index': 'use a --layer-* role from src-ui/src/tokens.css.',
  'hex-color': 'use a --k-* color token.',
  'font-size-literal':
    'use a type role (--st-label, --st-meta, --st-body, --st-prose, --st-heading, --st-lead, --st-title, --st-hero or --st-display); a literal size ignores the Text size setting.',
  'font-size-relative':
    'use a type role, or keep em/% only where the text must track its parent; the baseline lists the reviewed cases.',
  'font-size-small-em': 'use a readable Station type role such as --st-meta.',
  'font-size-scaled-down':
    'use a Station type role or a text calculation with a proven 11px floor.',
  'owner-type-override':
    "change the type in the owner's stylesheet (TYPE_OWNERS in scripts/ui-css-slop.mjs), or give the owner a variant; a caller's own size, weight, leading or face makes one role two.",
  'letter-spacing': 'inherit tracking from the shared typography role.',
  uppercase: 'keep sentence case outside the live-list label rule.',
  capitalize: 'write the label in sentence case.',
  'small-caps': 'display the label in sentence case.',
  'rendered-uppercase': 'render the label in sentence case.',
  'literal-spacing': 'use the owning layout recipe or a --k-space-* token.',
  'uneven-padding':
    'give both sides, or the header and the body, the same step; 1 to 6 px apart reads as a mistake.',
  'font-family-literal':
    'use var(--k-font-ui) or var(--k-font-mono), with no fallback of its own; a literal family ignores the Interface and Code font settings.',
  'heavy-weight': 'use --st-w-regular, --st-w-medium or --st-w-strong.',
  'radius-literal':
    'use --st-radius-control, --st-radius-card or --st-radius-pill.',
  'shadow-literal': 'use --st-elev-1 or --st-elev-2, or no shadow.',
});

/** The slop kinds one declaration carries. */
export function declarationKinds(
  { property, value },
  file,
  belowFloor = fontFloorChecker(new Map(), new Map()),
) {
  const kinds = [];
  const custom = property.startsWith('--');
  const mask = MASK_PROPERTY.test(property);
  if (!mask && GRADIENT.test(value)) kinds.push('gradient');
  if (/^(?:-webkit-)?backdrop-filter$/.test(property) && BLUR.test(value))
    kinds.push('backdrop-blur');
  if (
    (property === 'animation' || property === 'animation-iteration-count') &&
    INFINITE.test(value)
  )
    kinds.push('infinite-animation');
  if (property === 'z-index') {
    const literal = value.replace(/\s*!important$/i, '').trim();
    if (
      !/\bvar\(/.test(literal) &&
      !Z_INDEX_KEYWORD.test(literal) &&
      !LOCAL_Z_INDEX.test(literal)
    )
      kinds.push('numeric-z-index');
  }
  if (!custom && !mask && HEX_COLOR.test(withoutLegacyVarCalls(value)))
    kinds.push('hex-color');
  const literal = value.replace(/\s*!important$/i, '').trim();
  if (custom) return kinds;
  // A legacy-token call carries its fallback with it: component-style-hygiene
  // already counts that reference, so one edit fails one gate.
  const candidates = literalCandidates(withoutLegacyVarCalls(literal));
  if (property === 'text-transform') {
    const words = literalCandidates(literal).flatMap((part) =>
      part.toLowerCase().split(/\s+/),
    );
    if (words.includes('uppercase')) kinds.push('uppercase');
    if (words.includes('capitalize')) kinds.push('capitalize');
  }
  if (
    (/^font(?:-variant(?:-caps)?)?$/.test(property) &&
      /\b(?:all-)?(?:small|petite)-caps\b/i.test(literal)) ||
    (property === 'font-feature-settings' &&
      /(["'])(?:smcp|c2sc)\1(?!\s+(?:off|0)\b)/.test(literal))
  )
    kinds.push('small-caps');
  if (property === 'letter-spacing') kinds.push('letter-spacing');
  if (
    (property === 'font-size' &&
      literalCandidates(literal).some(smallEmSize)) ||
    (property === 'font' &&
      literalCandidates(literal).some(
        (part) => fontShorthandParts(part).smallEm,
      ))
  )
    kinds.push('font-size-small-em');
  if (
    (property === 'font-size' &&
      !fontSizeAllowed(file, `${property}: ${value}`) &&
      belowFloor(literal)) ||
    (property === 'font' && belowFloor(fontShorthandParts(literal).sizeValue))
  )
    kinds.push('font-size-scaled-down');
  // Math with a viewport unit and no `var()` role to scale it (`calc(2vw + 1vh)`)
  // ignores the Text size; fluid between roles (`clamp(var(--st-hero), 4vw, …)`)
  // does not.
  const viewportOnlyMath =
    property === 'font-size' &&
    MATH_FUNCTION.test(literal) &&
    HAS_VIEWPORT_SIZE.test(literal) &&
    !/\bvar\(/.test(literal);
  const sizeKinds =
    property === 'font-size' && !fontSizeAllowed(file, `${property}: ${value}`)
      ? [
          ...candidates.map(sizeKindOf),
          ...(viewportOnlyMath ? ['literal'] : []),
        ]
      : property === 'font'
        ? candidates.map((part) => fontShorthandParts(part).size)
        : [];
  if (sizeKinds.includes('literal')) kinds.push('font-size-literal');
  else if (sizeKinds.includes('relative')) kinds.push('font-size-relative');
  if (
    (property === 'font-family' && familyIsLiteral(literal)) ||
    (property === 'font' &&
      candidates.some((part) => fontShorthandParts(part).family))
  )
    kinds.push('font-family-literal');
  if (
    (property === 'font-weight' && candidates.some(isHeavyWeight)) ||
    (property === 'font' &&
      candidates.some((part) => fontShorthandParts(part).heavy))
  )
    kinds.push('heavy-weight');
  if (
    RADIUS_PROPERTY.test(property) &&
    candidates.some((part) =>
      part
        .split(/[\s/]+/)
        .some((piece) => /\d/.test(piece) && !RADIUS_NOT_COUNTED.test(piece)),
    )
  )
    kinds.push('radius-literal');
  if (
    property === 'box-shadow' &&
    candidates.some((part) => !SHADOW_KEYWORD.test(part) && /[^\s,]/.test(part))
  )
    kinds.push('shadow-literal');
  return kinds;
}

/**
 * The elements whose type one stylesheet owns: a page's title, a section's
 * title, a row's label, a button, a chip, a menu row. `files` are the sheets
 * that may set the type of an element carrying one of `classes`; the kit owns
 * `.button`, and Station's icon button is its one variant.
 */
export const TYPE_OWNERS = [
  {
    files: ['src-ui/src/components/page-frame/page-frame.css'],
    classes: ['page__title', 'page__subtitle', 'page__eyebrow'],
  },
  {
    files: ['src-ui/src/views/page-layout.css'],
    classes: [
      'page-section__title',
      'page-section__description',
      'page-row__label',
      'page-row__description',
    ],
  },
  { files: ['src-ui/src/components/IconButton.css'], classes: ['button'] },
  { files: ['src-ui/src/components/Tag.css'], classes: ['tag'] },
  { files: ['src-ui/src/components/StatusChip.css'], classes: ['status-chip'] },
  { files: ['src-ui/src/components/Count.css'], classes: ['count-pill'] },
  {
    files: ['src-ui/src/components/Segmented.css'],
    classes: ['segmented__option'],
  },
  {
    files: ['src-ui/src/index.css'],
    classes: [
      'station-dialog__title',
      'station-dialog__subtitle',
      'menu-row',
      'choice-trigger',
    ],
  },
  {
    files: ['src-ui/src/components/notifications/NotificationContainer.css'],
    classes: ['toast-card__message'],
  },
];
const TYPE_PROPERTY =
  /^(?:font|font-size|font-weight|font-family|line-height)$/;

/** A selector without its `:not(…)` and `:has(…)` arguments, which name other elements. */
function withoutNegations(selector) {
  let out = '';
  for (let i = 0; i < selector.length; i++) {
    const open = /^:(?:not|has)\(/.exec(selector.slice(i));
    if (!open) {
      out += selector[i];
      continue;
    }
    let depth = 0;
    for (i += open[0].length - 1; i < selector.length; i++) {
      if (selector[i] === '(') depth++;
      if (selector[i] === ')' && --depth === 0) break;
    }
  }
  return out;
}

/** The compound a selector styles: what follows its last combinator. */
function selectorSubject(selector) {
  const plain = withoutNegations(selector).trim();
  let depth = 0;
  let start = 0;
  for (let i = 0; i < plain.length; i++) {
    if (plain[i] === '(' || plain[i] === '[') depth++;
    else if (plain[i] === ')' || plain[i] === ']') depth--;
    else if (depth === 0 && /[\s>+~]/.test(plain[i])) start = i + 1;
  }
  return plain.slice(start);
}

/** Split a selector list on its top-level commas. */
function selectorList(selector) {
  return splitMathArguments(selector) ?? [selector];
}

/** Whether a rule in `file` sets the type of an element another sheet owns. */
function overridesOwnedType(selector, file) {
  return selectorList(selector).some((item) => {
    const subject = selectorSubject(item);
    return TYPE_OWNERS.some(
      ({ files, classes }) =>
        !files.includes(file) &&
        classes.some((name) =>
          new RegExp(`\\.${name}(?![\\w]|-(?!-))`).test(subject),
        ),
    );
  });
}

/** Every slop finding in one stylesheet: `{ kind, declaration }`. */
export function inspectCssSlop(source, file, tokens = new Map()) {
  const findings = [];
  const declarations = cssDeclarations(source, { rules: true });
  const belowFloor = fontFloorChecker(cssVariables(declarations), tokens);
  let usedListLabelException = false;
  for (const declaration of declarations) {
    for (const kind of declarationKinds(declaration, file, belowFloor)) {
      if (
        kind === 'uppercase' &&
        !usedListLabelException &&
        file === 'src-ui/src/index.css' &&
        declaration.rule?.selector === '.st-list-label' &&
        declaration.rule.declarations.some(
          ({ property, value }) =>
            property === 'font-size' && value === 'var(--st-label)',
        )
      ) {
        usedListLabelException = true;
        continue;
      }
      findings.push({
        kind,
        declaration: `${declaration.property}: ${declaration.value}`,
      });
    }
    if (
      file?.startsWith('src-ui/src/') &&
      declaration.rule &&
      TYPE_PROPERTY.test(declaration.property) &&
      !CSS_WIDE_KEYWORD.test(declaration.value) &&
      overridesOwnedType(declaration.rule.selector, file)
    )
      findings.push({
        kind: 'owner-type-override',
        declaration: `${declaration.rule.selector.replace(/\s+/g, ' ')} { ${declaration.property}: ${declaration.value} }`,
      });
  }
  return findings;
}

const CHIP_ROOT_EXEMPTIONS = new Map([
  // These selectors style interactive log filters and meet the mobile action floor.
  [
    'src-ui/src/views/MonitoringWidgets.css',
    new Set(['pill-button', 'pill-button-conversation', 'pill-button-tool']),
  ],
  // AuthStatusBadge opens a dialog with its own layout and action controls.
  [
    'packages/sdk/src/components/AuthStatusBadge.css',
    new Set(['auth-badge-modal', 'auth-badge-modal-overlay']),
  ],
]);

function inspectChipRoots(source, file) {
  const roots = new Set();
  const css = source.replace(
    /\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g,
    ' ',
  );
  for (const [, prelude] of css.matchAll(/(?:^|[{};])([^{};]+)(?=\{)/g)) {
    if (prelude.trimStart().startsWith('@')) continue;
    const selector = prelude.replace(/\[[^\]]*\]/g, '');
    for (const [, name] of selector.matchAll(/\.([\w-]+)/g)) {
      const root =
        name.match(
          /^((?:[\w-]+?[-_])?(?:pill|badge|chip)(?:-[a-z0-9_]+?)*?)(?=$|--|__)/i,
        )?.[1] ?? name.match(/^(\w+(?:Pill|Badge|Chip))(?=$|--|__)/)?.[1];
      if (
        root &&
        !CHIP_ROOT_EXEMPTIONS.get(file)?.has(root) &&
        root !== 'status-pill' &&
        root !== 'count-pill'
      )
        roots.add(root);
    }
  }
  return Object.fromEntries([...roots].sort().map((root) => [root, 1]));
}

/**
 * Inline text sizes in script: a React `fontSize: 13` or `fontSize: '0.8rem'`,
 * and a `font-size: 13px` inside a CSS string. Only literal values count: a
 * computed size (`fontSize: chatFontSize`, `${size / 2}px`) is not a literal.
 * A comment line is skipped. Returns the same `{ kind, declaration }` findings
 * as {@link inspectCssSlop}.
 */
const INLINE_PROPERTY = {
  fontSize: 'font-size',
  fontFamily: 'font-family',
  font: 'font',
  textTransform: 'text-transform',
  fontVariant: 'font-variant',
  fontVariantCaps: 'font-variant-caps',
  fontFeatureSettings: 'font-feature-settings',
};
// A quoted value (group 2 is its text) or a bare number (group 3).
// The quote is a named group so the closing quote does not depend on where the
// fragment sits in a larger pattern.
const QUOTED_OR_NUMBER =
  String.raw`(?:(?<quote>['"` +
  '`' +
  String.raw`])((?:(?!\k<quote>).)*)\k<quote>|(-?\d*\.?\d+)(?![\w.]))`;
const REACT_STYLE = new RegExp(
  String.raw`\b(fontSize|fontFamily|font|textTransform|fontVariant|fontVariantCaps|fontFeatureSettings)\s*:\s*` +
    QUOTED_OR_NUMBER,
  'g',
);
const STYLE_ASSIGN = new RegExp(
  String.raw`\.(fontSize|fontFamily|font|textTransform|fontVariant|fontVariantCaps|fontFeatureSettings)\s*=\s*` +
    QUOTED_OR_NUMBER,
  'g',
);
const SET_PROPERTY =
  /setProperty\(\s*(['"])(font-size|font-family|font|text-transform|font-variant(?:-caps)?|font-feature-settings)\1\s*,\s*(['"`])((?:(?!\3).)*)\3/g;
const CSS_STRING_DECLARATION =
  /(?<![\w-])(font-size|font-family|font|text-transform|font-variant(?:-caps)?|font-feature-settings)\s*:\s*((?:[^;"'`}\n]|"(?:smcp|c2sc)"|'(?:smcp|c2sc)')+)/gi;
const INLINE_KINDS = new Set([
  ...CASING_KINDS,
  'font-size-literal',
  'font-size-relative',
  'font-family-literal',
  'font-size-small-em',
  'font-size-scaled-down',
]);

/** The type kinds of one inline declaration; a computed value has none. */
function inlineKinds(property, value) {
  const text = value
    .replace(/\s*!important\s*$/i, '')
    .replace(/"[^"]*"|'[^']*'/g, (quoted) =>
      property === 'font-feature-settings' ? quoted : '""',
    )
    .trim();
  if (!text || text.includes('${')) return [];
  return declarationKinds({ property, value: text }).filter((kind) =>
    INLINE_KINDS.has(kind),
  );
}

export function inspectInlineFontSizes(source) {
  const findings = [];
  const add = (match, property, value) => {
    for (const kind of inlineKinds(property, value))
      findings.push({ kind, declaration: match[0] });
  };
  for (const line of source.split('\n')) {
    if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) continue;
    for (const pattern of [REACT_STYLE, STYLE_ASSIGN])
      for (const match of line.matchAll(pattern)) {
        const property = INLINE_PROPERTY[match[1]];
        // A bare number is px for a size and means nothing for the others.
        const bare = match[4];
        const value =
          bare === undefined
            ? match[3]
            : property === 'font-size'
              ? `${bare}px`
              : '';
        add(match, property, value);
      }
    for (const match of line.matchAll(SET_PROPERTY))
      add(match, match[2], match[4]);
    for (const match of line.matchAll(CSS_STRING_DECLARATION))
      add(match, match[1], match[2]);
  }
  return findings;
}

const COPY_PROPS =
  /^(?:aria-label|ariaLabel|aria-description|alt|caption|description|heading|label|placeholder|subtitle|text|title|tooltip)$/;
const NON_COPY_ELEMENTS = /^(?:code|pre|kbd|samp|script|style)$/;

function firstCharacterSource(node) {
  if (ts.isNonNullExpression(node) || ts.isParenthesizedExpression(node))
    return firstCharacterSource(node.expression);
  if (
    ts.isElementAccessExpression(node) &&
    node.argumentExpression.getText() === '0'
  )
    return node.expression;
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'charAt' &&
    node.arguments[0]?.getText() === '0'
  )
    return node.expression.expression;
}

function isSentenceStart(call, receiver) {
  const source = firstCharacterSource(receiver);
  if (!source) return false;
  const parent = call.parent;
  const next =
    ts.isTemplateSpan(parent) && parent.literal.text === ''
      ? parent.parent.templateSpans[
          parent.parent.templateSpans.indexOf(parent) + 1
        ]?.expression
      : ts.isBinaryExpression(parent) &&
          call === parent.left &&
          parent.operatorToken.kind === ts.SyntaxKind.PlusToken
        ? parent.right
        : undefined;
  return (
    next &&
    ts.isCallExpression(next) &&
    ts.isPropertyAccessExpression(next.expression) &&
    next.expression.name.text === 'slice' &&
    next.arguments.length === 1 &&
    next.arguments[0].getText() === '1' &&
    source.getText() === next.expression.expression.getText()
  );
}

function isInitials(receiver, slot, file, isString) {
  const element = slot.parent;
  if (!ts.isJsxElement(element)) return false;
  const className = element.openingElement.attributes.properties.find(
    (attr) => ts.isJsxAttribute(attr) && attr.name.getText() === 'className',
  )?.initializer;
  if (!className || !ts.isStringLiteral(className)) return false;
  if (
    file === 'src-ui/src/components/modals/UserDetailModal.tsx' &&
    className.text === 'user-detail-avatar-initial'
  )
    return (
      ts.isElementAccessExpression(receiver) &&
      receiver.argumentExpression.getText() === '0' &&
      isString(receiver.expression)
    );
  return (
    file === 'src-ui/src/components/coding-layout/CodingWorkbench.tsx' &&
    className.text === 'coding-workbench__rail-initials' &&
    ts.isCallExpression(receiver) &&
    ts.isPropertyAccessExpression(receiver.expression) &&
    receiver.expression.name.text === 'slice' &&
    receiver.arguments.map((arg) => arg.getText()).join(',') === '0,2'
  );
}

function renderedUppercase(file, source) {
  const ast = parseUiSource(file, source);
  const findings = [];
  let checker;
  function isString(node) {
    checker ??= ts
      .createProgram(
        [file],
        { noLib: true, noResolve: true },
        {
          ...ts.createCompilerHost({}),
          getSourceFile: (path) => (path === file ? ast : undefined),
        },
      )
      .getTypeChecker();
    return Boolean(
      checker.getTypeAtLocation(node).flags & ts.TypeFlags.StringLike,
    );
  }
  function inspectValue(node, slot) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      if (
        /^to(?:Locale)?UpperCase$/.test(node.expression.name.text) &&
        !isSentenceStart(node, node.expression.expression) &&
        !isInitials(node.expression.expression, slot, file, isString)
      )
        findings.push({
          kind: 'rendered-uppercase',
          declaration: node.getText(ast),
        });
    } else if (ts.isTemplateExpression(node)) {
      for (const span of node.templateSpans)
        inspectValue(span.expression, slot);
    } else if (ts.isConditionalExpression(node)) {
      inspectValue(node.whenTrue, slot);
      inspectValue(node.whenFalse, slot);
    } else if (
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node)
    ) {
      inspectValue(node.expression, slot);
    } else if (ts.isBinaryExpression(node)) {
      const operator = node.operatorToken.kind;
      if (
        [
          ts.SyntaxKind.PlusToken,
          ts.SyntaxKind.QuestionQuestionToken,
          ts.SyntaxKind.BarBarToken,
        ].includes(operator)
      )
        inspectValue(node.left, slot);
      if (
        [
          ts.SyntaxKind.PlusToken,
          ts.SyntaxKind.QuestionQuestionToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.AmpersandAmpersandToken,
        ].includes(operator)
      )
        inspectValue(node.right, slot);
    }
  }
  function visit(node) {
    if (
      (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) &&
      NON_COPY_ELEMENTS.test(
        (ts.isJsxElement(node) ? node.openingElement : node).tagName.getText(
          ast,
        ),
      )
    )
      return;
    if (
      ts.isJsxExpression(node) &&
      node.expression &&
      (!ts.isJsxAttribute(node.parent) ||
        COPY_PROPS.test(node.parent.name.getText(ast))) &&
      !ts.isJsxSpreadAttribute(node.parent)
    )
      inspectValue(node.expression, node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return findings;
}

/** Inline sizes that stay: a stylesheet written into a frame that has no Station tokens. */
export const INLINE_FONT_SIZE_ALLOWED = new Map([
  [
    'src-ui/src/lib/custom-appearance/keep-bar.ts',
    'the keep bar renders in its own isolated frame, which has none of the shell tokens',
  ],
  [
    'src-ui/src/components/chat/transcriptLayoutTracer.ts',
    'a developer diagnostics overlay drawn above the app at a fixed size, deliberately independent of display settings',
  ],
]);

export function cssSlopFiles(root) {
  const listed = (roots, test) =>
    execFileSyncBounded(
      'git',
      ['ls-files', '-co', '--exclude-standard', '-z', '--', ...roots],
      { cwd: root, encoding: 'utf8', windowsHide: true },
    )
      .split('\0')
      .filter((file) => test(file) && !EXCLUDED_FILE.test(file));
  const css = (file) => file.endsWith('.css');
  const script = (file) =>
    /\.(?:ts|tsx)$/.test(file) && !file.endsWith('.d.ts');
  const files = listed(ROOTS, css);
  if (!files.length) throw new Error('UI CSS scan found no stylesheets');
  return {
    css: [
      ...new Set([
        ...files,
        ...listed([...TYPE_ONLY_ROOTS, ...CHIP_ONLY_ROOTS], css),
      ]),
    ].sort(),
    script: [
      ...new Set(
        listed(
          [
            ...ROOTS,
            ...[...TYPE_ONLY_ROOTS, ...CHIP_ONLY_ROOTS].map((r) => `${r}/src`),
          ],
          script,
        ),
      ),
    ].sort(),
  };
}

/** Per-file kind counts, plus the declarations behind each count. */
export function cssSlopInventory(root = process.cwd()) {
  const counts = {};
  const detailCounts = {};
  const declarations = {};
  const chipRoots = {};
  const record = (file, findings) => {
    const typeOnly = TYPE_ONLY_ROOTS.some((prefix) =>
      file.startsWith(`${prefix}/`),
    );
    for (const { kind, declaration } of findings) {
      const detail = DETAIL_KINDS.has(kind);
      if (typeOnly && !detail && !TYPE_KINDS.has(kind)) continue;
      const inventory = detail ? detailCounts : counts;
      inventory[file] ??= {};
      declarations[file] ??= {};
      inventory[file][kind] = (inventory[file][kind] ?? 0) + 1;
      declarations[file][kind] ??= [];
      declarations[file][kind].push(declaration);
    }
  };
  const { css, script } = cssSlopFiles(root);
  const tokenFile = resolve(root, 'src-ui/src/tokens.css');
  const tokens = cssVariables(
    existsSync(tokenFile)
      ? cssDeclarations(readFileSync(tokenFile, 'utf8'))
      : [],
  );
  for (const file of css) {
    const source = readFileSync(resolve(root, file), 'utf8');
    const findings = inspectCssSlop(source, file, tokens);
    record(
      file,
      CHIP_ONLY_ROOTS.some((prefix) => file.startsWith(`${prefix}/`))
        ? findings.filter(({ kind }) => CASING_KINDS.has(kind))
        : findings,
    );
    record(file, unevenPadding(source));
    const roots = inspectChipRoots(source, file);
    if (Object.keys(roots).length) chipRoots[file] = roots;
  }
  for (const file of script) {
    const source = readFileSync(resolve(root, file), 'utf8');
    const findings = [
      ...inspectInlineFontSizes(source),
      ...(file.endsWith('.tsx') && /to(?:Locale)?UpperCase/.test(source)
        ? renderedUppercase(file, source)
        : []),
    ];
    record(
      file,
      INLINE_FONT_SIZE_ALLOWED.has(file) ||
        CHIP_ONLY_ROOTS.some((prefix) => file.startsWith(`${prefix}/`))
        ? findings.filter(({ kind }) => CASING_KINDS.has(kind))
        : findings,
    );
  }
  for (const [file, findings] of literalSpacingFindings(root))
    record(file, findings);
  return { counts, detailCounts, declarations, chipRoots };
}

/**
 * Kinds with no baseline: any finding fails, and `--update` cannot record one.
 * The only exceptions are `FONT_SIZE_ALLOWED` and `INLINE_FONT_SIZE_ALLOWED`,
 * each an exact entry with its reason, reviewed in the diff that adds it.
 */
export const STRICT_KINDS = ['font-size-literal', 'font-family-literal'];

/** The strict findings in an inventory: `{ file, key, added }` per file and kind. */
export function strictFindings(counts) {
  return Object.entries(counts).flatMap(([file, byKind]) =>
    STRICT_KINDS.filter((kind) => byKind[kind]).map((kind) => ({
      file,
      key: kind,
      added: byKind[kind],
    })),
  );
}

function readBaseline(path) {
  const baseline = JSON.parse(readFileSync(path, 'utf8'));
  if (baseline.version !== 1)
    throw new Error(`Unsupported UI CSS slop baseline version in ${path}`);
  return baseline.files;
}

function reportGrowth(added, declarations) {
  for (const finding of added) {
    console.error(
      `${finding.file}: ${finding.key} (+${finding.added}); ${REMEDIES[finding.key]} One of:`,
    );
    for (const declaration of declarations[finding.file][finding.key])
      console.error(`  ${declaration}`);
  }
}

function main() {
  const { counts, detailCounts, declarations, chipRoots } = cssSlopInventory();
  const update = process.argv.includes('--update');
  const detail = compareUiCopy(
    detailCounts,
    readBaseline(DETAIL_BASELINE_PATH),
    'UI CSS detail',
  );
  const chips = compareUiCopy(
    chipRoots,
    readBaseline(CHIP_ROOTS_BASELINE_PATH),
    'UI chip roots',
  );
  for (const { file, key } of chips.added)
    console.error(
      `${file}: new chip CSS root .${key}. Use StatusChip, Tag or Count.`,
    );
  const chipTotal = Object.values(chipRoots).reduce(
    (sum, roots) => sum + Object.keys(roots).length,
    0,
  );
  console.log(
    `UI chip roots: ${chipTotal} stylesheet/root pairs, ${chips.reduced.length} removed since baseline.`,
  );
  if (chips.added.length) process.exitCode = 1;
  const strict = strictFindings(counts);
  if (strict.length) {
    for (const finding of strict) {
      console.error(
        `${finding.file}: ${finding.key} (${finding.added}); ${REMEDIES[finding.key]} One of:`,
      );
      for (const declaration of declarations[finding.file][finding.key])
        console.error(`  ${declaration}`);
    }
    console.log(
      `UI CSS slop: ${strict.length} file(s) with literal type values, which have no baseline.`,
    );
    process.exitCode = 1;
    // Never recorded: the baseline holds none of these kinds.
    if (update) return;
    for (const { file, key } of strict) {
      delete counts[file][key];
      if (!Object.keys(counts[file]).length) delete counts[file];
    }
  }
  const { added, reduced } = compareUiCopy(
    counts,
    readBaseline(BASELINE_PATH),
    'UI CSS slop',
  );
  const growth = [...added, ...detail.added];
  reportGrowth(growth, declarations);
  if (update) {
    if (growth.length) {
      console.error('The UI CSS baseline may only shrink.');
      process.exitCode = 1;
      return;
    }
    if (chips.added.length) return;
    if (chips.reduced.length)
      writeFileSync(
        CHIP_ROOTS_BASELINE_PATH,
        `${JSON.stringify({ version: 1, files: chipRoots }, null, 2)}\n`,
      );
    if (detail.reduced.length)
      writeFileSync(
        DETAIL_BASELINE_PATH,
        `${JSON.stringify({ version: 1, files: detailCounts }, null, 2)}\n`,
      );
    const total = Object.values(counts)
      .flatMap((byKind) => Object.values(byKind))
      .reduce((sum, count) => sum + count, 0);
    writeFileSync(
      BASELINE_PATH,
      `${JSON.stringify({ version: 1, files: counts }, null, 2)}\n`,
    );
    console.log(
      `UI CSS slop: baseline rewritten, ${total} finding(s) in ${Object.keys(counts).length} file(s).`,
    );
    return;
  }
  const reductions = reduced.length + detail.reduced.length;
  if (reductions)
    console.log(
      `${reductions} file/kind count(s) are below the baseline; tighten it with \`node scripts/ui-css-slop.mjs --update\`.`,
    );
  console.log(`UI CSS slop: ${growth.length} new CSS slop finding(s).`);
  if (growth.length) process.exitCode = 1;
}

if (invokedDirectly(import.meta.url)) main();
