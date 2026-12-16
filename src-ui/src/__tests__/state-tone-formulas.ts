import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The five state tones, read back from the formulas in `tokens.css` rather
 * than restated, so a change to a weight or a base token reaches the contrast
 * tests that rate it. A tone is a dot (the kit token), an ink (text) and a
 * soft fill (the tone at a low alpha over whatever surface it sits on).
 */
export const STATE_TONES = [
  'success',
  'warning',
  'danger',
  'info',
  'neutral',
] as const;
export type StateTone = (typeof STATE_TONES)[number];

const TOKENS_CSS = readFileSync(
  resolve(import.meta.dirname, '../tokens.css'),
  'utf8',
);

function declaration(name: string): string {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(TOKENS_CSS);
  if (!match) throw new Error(`tokens.css has no ${name}`);
  return match[1]!.replace(/\s+/g, ' ').trim();
}

const channels = (hex: string) =>
  [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const toHex = (values: number[]) =>
  `#${values.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

/** `color-mix(in srgb, a weight%, b)` on #rrggbb. */
function mixSrgb(a: string, b: string, weight: number): string {
  const [x, y] = [channels(a), channels(b)];
  return toHex(x.map((c, i) => c * weight + y[i]! * (1 - weight)));
}

/** Splits `a, b` at the top-level comma, so a nested call stays whole. */
function splitArguments(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') depth--;
    else if (text[i] === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts;
}

/**
 * A colour expression from tokens.css as a hex value: `var(--k-token)`, the
 * `CanvasText` system colour, or an sRGB `color-mix` of two of those. The
 * palette names the value of each token, plus `CanvasText` (black in a light
 * scheme, white in a dark one).
 */
function resolveColour(
  expression: string,
  palette: Record<string, string>,
): string {
  const text = expression.trim();
  const variable = /^var\((--[\w-]+)\)$/.exec(text);
  if (variable) {
    const value = palette[variable[1]!];
    if (!value) throw new Error(`palette has no ${variable[1]}`);
    return value;
  }
  if (text === 'CanvasText') {
    const value = palette.CanvasText;
    if (!value) throw new Error('palette has no CanvasText');
    return value;
  }
  const mix = /^color-mix\(in srgb, (.*)\)$/.exec(text);
  if (mix) {
    const [first, second] = splitArguments(mix[1]!);
    const weighted = /^(.*) (\d+)%$/.exec(first!);
    if (!weighted || !second) throw new Error(`unreadable mix: ${text}`);
    return mixSrgb(
      resolveColour(weighted[1]!, palette),
      resolveColour(second, palette),
      Number(weighted[2]) / 100,
    );
  }
  throw new Error(`unreadable colour: ${text}`);
}

export interface StateToneColours {
  /** The dot or icon colour. */
  tone: string;
  /** The tone's ink: its text colour on its own soft fill. */
  ink: string;
  /** The page's text colour on a soft fill (`--st-on-soft`, a callout body). */
  onSoft: string;
  /** The soft fill composited over a surface, as the browser paints it. */
  softOn: (surface: string) => string;
}

/**
 * The tone's colours for a palette of `--k-*` hex values plus `CanvasText`.
 * The palette must hold every token the formulas name.
 */
export function stateToneColours(
  tone: StateTone,
  palette: Record<string, string>,
): StateToneColours {
  const soft = declaration(`--st-${tone}-soft`);
  const parsed =
    /^color-mix\(in oklab, (var\(--k-[\w-]+\)) (\d+)%, transparent\)$/.exec(
      soft,
    );
  if (!parsed) throw new Error(`unreadable --st-${tone}-soft: ${soft}`);
  const fill = resolveColour(parsed[1]!, palette);
  const alpha = Number(parsed[2]) / 100;
  return {
    tone: resolveColour(declaration(`--st-${tone}`), palette),
    ink: resolveColour(declaration(`--st-${tone}-ink`), palette),
    onSoft: resolveColour(declaration('--st-on-soft'), palette),
    softOn: (surface) => mixSrgb(fill, surface, alpha),
  };
}
