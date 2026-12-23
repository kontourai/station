import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { contrastRatio } from '../lib/accent-contrast';
import { STATE_TONES, stateToneColours } from './state-tone-formulas';

const STATION_CSS = readFileSync(
  resolve(process.cwd(), 'src-ui/src/index.css'),
  'utf8',
);
const KIT_TOKENS = readFileSync(
  resolve(process.cwd(), 'node_modules/@kontourai/ui/tokens/tokens.css'),
  'utf8',
);

const KIT_STYLES = readFileSync(
  resolve(process.cwd(), 'node_modules/@kontourai/ui/react/styles.css'),
  'utf8',
);

type Theme = 'dark' | 'light';
type Channel = 'default' | 'nightly';
type Tone = 'positive' | 'caution' | 'negative' | 'active';

const THEMES: Theme[] = ['dark', 'light'];
const CHANNELS: Channel[] = ['default', 'nightly'];

function hexValues(source: string, token: string): string[] {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...source.matchAll(new RegExp(`${escaped}:\\s*(#[0-9a-f]{6})`, 'gi'))]
    .map((match) => match[1])
    .filter((value): value is string => Boolean(value));
}

/**
 * The kit's own block for a mode, selected by its selector. Occurrence order
 * is not a contract: @kontourai/ui 1.17 added a dark-island block
 * (`[data-theme="dark"]:where([data-theme="light"] *)`) between `:root` and
 * the light block, so "the second occurrence" of a token became a dark value.
 */
function kitBlock(theme: Theme): string {
  const selector = theme === 'dark' ? ':root {' : '[data-theme="light"] {';
  // At the start of a line, so a longer selector ending the same way (or the
  // dark-island selector, which contains the light one) cannot match.
  const start = KIT_TOKENS.search(
    new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm'),
  );
  if (start < 0) throw new Error(`kit tokens have no "${selector}" block`);
  return KIT_TOKENS.slice(start, KIT_TOKENS.indexOf('\n}', start));
}

function themedHex(token: string, theme: Theme): string {
  const [value] = hexValues(kitBlock(theme), token);
  if (!value) throw new Error(`kit ${theme} block does not set ${token}`);
  return value;
}

const TONES: Record<
  Tone,
  {
    background: [source: string, token: string];
    foreground: [source: string, token: string];
    border: string;
  }
> = {
  positive: {
    background: [STATION_CSS, '--success-bg'],
    foreground: [STATION_CSS, '--success-text'],
    border: '--success-border',
  },
  caution: {
    background: [STATION_CSS, '--warning-bg'],
    foreground: [STATION_CSS, '--warning-text'],
    border: '--warning-border',
  },
  negative: {
    background: [STATION_CSS, '--error-bg'],
    foreground: [STATION_CSS, '--error-text'],
    border: '--error-border',
  },
  active: {
    background: [KIT_TOKENS, '--k-panel-raised'],
    foreground: [KIT_TOKENS, '--k-text'],
    border: '--k-active',
  },
};

describe('StatusBadge tone contrast (station#923)', () => {
  test('the kit fills each tone behind its own readable text color', () => {
    // Until ui 1.18 a filled tone used the brand's text color, which failed AA.
    // Station's quiet `.tone-*` pairs are now a choice of look. If the kit goes
    // back, a badge that Station does not repaint would be unreadable.
    for (const tone of ['positive', 'caution', 'negative', 'active'] as const) {
      const rule = KIT_STYLES.match(
        new RegExp(`^\\.tone-${tone} {[^}]+}`, 'm'),
      )?.[0];
      expect(rule, tone).toContain('color: var(--k-status-contrast)');
      expect(rule, tone).toContain(`background: var(--k-${tone})`);
      for (const theme of THEMES)
        expect(
          contrastRatio(
            themedHex(`--k-${tone}`, theme),
            themedHex('--k-status-contrast', theme),
          ),
          `${tone}/${theme}`,
        ).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('the five state tones clear AA in every channel and theme', () => {
    // The role layer's tones (--st-*, tokens.css) read the kit's tone tokens,
    // so they are rated from the kit's own values, in the formulas the CSS
    // declares. Every pair clears AA in both modes, so a reader that returned
    // the dark block for light would pass unnoticed (it did, for the kit-backed
    // active tone, after @kontourai/ui 1.17): the modes must really differ.
    const palette = (theme: Theme) =>
      Object.fromEntries([
        // The system text colour follows the scheme the mode sets.
        ['CanvasText', theme === 'light' ? '#000000' : '#ffffff'],
        ...[
          '--k-bg',
          '--k-panel',
          '--k-panel-raised',
          '--k-text',
          '--k-text-muted',
          '--k-positive',
          '--k-caution',
          '--k-negative',
          '--k-active',
          '--k-neutral',
        ].map((token) => [token, themedHex(token, theme)]),
      ]);
    for (const tone of STATE_TONES) {
      const dark = stateToneColours(tone, palette('dark'));
      const light = stateToneColours(tone, palette('light'));
      expect(light.ink, tone).not.toBe(dark.ink);
      expect(light.tone, tone).not.toBe(dark.tone);
      for (const theme of THEMES) {
        const colours = theme === 'dark' ? dark : light;
        const surfaces = palette(theme);
        // The a11y render ratchet only exercises the DEFAULT channel. A
        // channel recolours the accent, never a state tone, so both channels
        // rate the same pair; they stay explicit so a tone that starts to
        // read the accent fails for the channel that breaks it.
        for (const channel of CHANNELS) {
          for (const surface of [
            '--k-bg',
            '--k-panel',
            '--k-panel-raised',
          ] as const) {
            const background = surfaces[surface]!;
            expect(
              contrastRatio(colours.softOn(background), colours.ink),
              `${tone} ink on soft on ${surface}/${channel}/${theme}`,
            ).toBeGreaterThanOrEqual(4.5);
            expect(
              contrastRatio(background, colours.ink),
              `${tone} ink on ${surface}/${channel}/${theme}`,
            ).toBeGreaterThanOrEqual(4.5);
            expect(
              contrastRatio(background, colours.tone),
              `${tone} dot on ${surface}/${channel}/${theme}`,
            ).toBeGreaterThanOrEqual(3);
          }
        }
      }
    }
  });

  test('the legacy tone classes still paint from the status aliases', () => {
    for (const [tone, config] of Object.entries(TONES) as [
      Tone,
      (typeof TONES)[Tone],
    ][]) {
      const rule = STATION_CSS.match(
        new RegExp(`\\.tone-${tone}\\s*{[^}]+}`),
      )?.[0];
      expect(rule).toContain(`background: var(${config.background[1]})`);
      expect(rule).toContain(`color: var(${config.foreground[1]})`);
      expect(rule).toContain(`border-color: var(${config.border})`);
    }
  });
});
