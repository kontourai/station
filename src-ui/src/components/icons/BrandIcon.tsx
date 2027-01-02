import type { EngineId } from '@kontourai/station-contracts/agent-identity';
import { type ReactNode, useState } from 'react';
import { idleAfterFirstView } from '../../app-shell/after-home-paint';
import { identiconHue } from '../../utils/identicon';
import { getInitials } from '../../utils/layout';
import { LazyBoundary } from '../LazyBoundary';
import { DatabaseGlyph, MicGlyph } from './Glyph';
import './BrandIcon.css';

const BRAND_KEYS = [
  'station',
  'claude',
  'codex',
  'pi',
  'kiro',
  'opencode',
  'muse',
  'cursor',
  'goose',
  'qwen',
  'hermes',
  'antigravity',
  'auggie',
  'cline',
  'copilot',
  'devin',
  'factory-droid',
  'gemini',
  'grok-build',
  'junie',
  'kilo',
  'kimi',
  'mistral-vibe',
] as const;

export type BrandKey = (typeof BRAND_KEYS)[number];

/** Exact engine-id-to-mark lookup. Engine display names never participate. */
export function resolveBrandKey(engineId: EngineId): BrandKey | undefined {
  if (
    engineId === 'station-agent' ||
    engineId === 'bedrock' ||
    engineId === 'ollama'
  ) {
    return 'station';
  }
  if (engineId === 'qwen-code') return 'qwen';
  if (engineId === 'kiro-kas' || engineId === 'kiro-kas-bundle') return 'kiro';
  return BRAND_KEYS.find((brand) => brand === engineId);
}

/**
 * Whether two engine ids draw the same picture: Station's own engine answers to
 * several (`station`, `station-agent`). Drawn side by side, one says nothing.
 */
export function sameEngineMark(
  one: EngineId | undefined,
  other: EngineId | undefined,
): boolean {
  if (!one || !other) return false;
  const mark = resolveBrandKey(one);
  return one === other || (!!mark && mark === resolveBrandKey(other));
}

/**
 * Whether this build ships a mark for the engine. Lets a caller choose an
 * engine as a stand-in only when the stand-in draws something more specific
 * than initials (#3355); `'acp'` and plugin engines answer `false`.
 */
export function hasBundledEngineMark(engineId: EngineId): boolean {
  return resolveBrandKey(engineId) !== undefined;
}

function explicitBrand(value: unknown): BrandKey | undefined {
  if (typeof value !== 'string' || !value.startsWith('brand:'))
    return undefined;
  const key = value.slice('brand:'.length);
  return BRAND_KEYS.find((candidate) => candidate === key);
}

function isGlyph(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 16 &&
    !/^(?:https?:|data:|\/|[A-Za-z]:[\\/])/.test(value) &&
    !/\.(?:png|jpe?g|webp|ico)$/i.test(value)
  );
}

/**
 * Whether a glyph is one grapheme (an emoji, even a ZWJ sequence, or one
 * letter) rather than a short text label such as an engine default's "MV".
 * Only a single grapheme may fill the tile; two letters at that size overflow
 * it. Without `Intl.Segmenter`, code points stand in, which can only
 * under-count a sequence as several and draw it at the smaller text size.
 */
function isSingleGrapheme(value: string): boolean {
  const Segmenter = (
    Intl as typeof Intl & {
      Segmenter?: new (
        locale?: string,
        options?: { granularity?: string },
      ) => { segment(input: string): Iterable<unknown> };
    }
  ).Segmenter;
  if (!Segmenter) return Array.from(value).length === 1;
  let count = 0;
  for (const _ of new Segmenter(undefined, { granularity: 'grapheme' }).segment(
    value,
  )) {
    count += 1;
    if (count > 1) return false;
  }
  return count === 1;
}

function safeSameOriginImage(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  if (
    /^data:image\/(?:png|jpe?g|webp|x-icon);base64,[A-Za-z0-9+/=]+$/i.test(
      value,
    )
  ) {
    return value;
  }
  if (
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\')
  ) {
    return undefined;
  }
  try {
    const browserOrigin =
      typeof window === 'undefined' ? undefined : window.location.origin;
    const base =
      !browserOrigin || browserOrigin === 'null'
        ? 'http://station.local'
        : browserOrigin;
    const parsed = new URL(value, base);
    return parsed.origin === base && !parsed.username && !parsed.password
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

/** Module-level: a shared `LazyBoundary` keys its lazy component on it. */
const loadBrandMarks = () =>
  import('./BrandMarks').then(({ BrandMark }) => ({ default: BrandMark }));

/**
 * The same marks, fetched in the first idle period after the person's first
 * view (`idleAfterFirstView`): in a document that opened on Home's composer,
 * once it has painted; in any other (a chat or the dock opened over Home),
 * at once. The tile keeps its size until then, so the mark moves nothing
 * when it arrives.
 */
const loadBrandMarksAfterHomePaint = () =>
  new Promise<void>((resolve) => {
    idleAfterFirstView(resolve);
  }).then(loadBrandMarks);

/**
 * The mark is decorative, so a failed chunk (a stale tab after an upgrade)
 * leaves the tile's box without it instead of reaching an ancestor boundary
 * and replacing the dock or route that contains the icon. Later mounts
 * re-request the chunk; a browser that caches the failed import replays it
 * until reload.
 */
const noMark = () => null;

function Mark({ brand, held }: { brand: BrandKey; held?: boolean }) {
  switch (brand) {
    case 'muse':
    case 'cursor':
    case 'goose':
    case 'qwen':
      return <img src={`/provider-icons/${brand}.svg`} alt="" />;
    default:
      return (
        <LazyBoundary
          load={held ? loadBrandMarksAfterHomePaint : loadBrandMarks}
          componentProps={{ brand }}
          pending={null}
          unavailable={noMark}
          shareAcrossMounts
        />
      );
  }
}

interface BrandIconProps {
  name: string;
  id?: string;
  engineId?: EngineId;
  icon?: unknown;
  /** Output-only same-origin URL issued by Station's local icon route. */
  iconUrl?: string;
  /** Preserve existing agent/project artwork without permitting remote hotlinks. */
  allowSafeImageIcon?: boolean;
  size?: number;
  className?: string;
  style?: React.CSSProperties;
  alt?: string;
  /**
   * Deterministic identicon seed (archive#1424) — when set, the plain-text
   * initials fallback (no glyph/brand mark/image resolved) renders with a
   * seed-derived hue instead of the flat default swatch, so two different
   * unbranded identities are visually distinguishable. Omitted callers
   * (project icons, integration glyphs) keep today's flat fallback exactly
   * as before — this is opt-in per call site, never a default behavior
   * change to `BrandIcon` itself.
   */
  identiconSeed?: string;
  fallback?: ReactNode;
  /**
   * Fetches an inline mark only after Home's start composer has painted
   * (`loadBrandMarksAfterHomePaint`). For marks that paint beside that
   * composer on a cold start, the first-run engine cards, so the marks chunk
   * is not one of the requests Home's first view waits on.
   */
  markAfterHomePaint?: boolean;
}

/**
 * Shared identity renderer. It never uses a manifest URL: explicit glyphs win,
 * then a same-origin local integration image, then a bundled mark, then initials.
 */
export function BrandIcon({
  name,
  id,
  engineId,
  icon,
  iconUrl,
  allowSafeImageIcon = false,
  size = 24,
  className,
  style,
  alt = '',
  identiconSeed,
  fallback: fallbackContent,
  markAfterHomePaint,
}: BrandIconProps) {
  const [failedImageSource, setFailedImageSource] = useState<string>();
  const explicitBrandKey = explicitBrand(icon);
  const brand =
    explicitBrandKey ?? (engineId ? resolveBrandKey(engineId) : undefined);
  const localUrl =
    typeof iconUrl === 'string' &&
    /^\/(?:api\/)?integrations\/[A-Za-z0-9._-]+\/icon$/.test(iconUrl)
      ? iconUrl
      : undefined;
  const safeImageIcon = allowSafeImageIcon
    ? safeSameOriginImage(icon)
    : undefined;
  const imageSource = localUrl ?? safeImageIcon;
  const hasLocalImage = imageSource && failedImageSource !== imageSource;
  const content = !explicitBrandKey && isGlyph(icon) ? icon : undefined;
  const isIdenticon = Boolean(
    identiconSeed && !content && !hasLocalImage && !brand,
  );

  return (
    <span
      className={`brand-icon${brand ? ` brand-icon--${brand}` : ''}${isIdenticon ? ' brand-icon--identicon' : ''}${className ? ` ${className}` : ''}`}
      style={
        {
          width: size,
          height: size,
          // archive#1424: `.brand-icon__initials`'s
          // font-size is a percentage of THIS custom property, not of `size`
          // directly — a bare percentage font-size resolves against the
          // inherited ambient text size, not this element's own box
          // dimensions, so without this the initials never actually scaled
          // with the icon (always ~the same few px regardless of a 20px vs
          // 48px icon). Always set, not just for the identicon path — every
          // initials fallback benefits, and it's inert (unused) on every
          // other content branch.
          '--icon-size': `${size}px`,
          ...(isIdenticon
            ? ({
                '--identicon-hue': identiconHue(identiconSeed!),
                // White letters are only readable on their own tile, so both
                // stand here: a place that draws marks without a tile, as a
                // phone's message box does, can't take it away.
                background:
                  'hsl(var(--identicon-hue) var(--identicon-saturation) var(--identicon-lightness))',
                color: '#fff',
              } as React.CSSProperties)
            : undefined),
          ...style,
        } as React.CSSProperties
      }
      data-brand-key={brand}
      {...(alt ? { role: 'img', 'aria-label': alt } : { 'aria-hidden': true })}
    >
      {content ? (
        <span
          className={`brand-icon__glyph${isSingleGrapheme(content) ? '' : ' brand-icon__glyph--text'}`}
        >
          {content}
        </span>
      ) : explicitBrandKey ? (
        <Mark brand={explicitBrandKey} held={markAfterHomePaint} />
      ) : hasLocalImage ? (
        <img
          src={imageSource}
          alt=""
          onError={() => setFailedImageSource(imageSource)}
        />
      ) : brand ? (
        <Mark brand={brand} held={markAfterHomePaint} />
      ) : (
        (fallbackContent ?? (
          <span className="brand-icon__initials">
            {getInitials(name || id || '?')}
          </span>
        ))
      )}
    </span>
  );
}

interface LayoutIconProps {
  layout: { name: string; icon?: string };
  size?: number;
  style?: React.CSSProperties;
  fallback?: ReactNode;
}

/** Resolve layout tokens here so every surface, including the app bar,
 * uses the same artwork. Never fetch third-party artwork from a manifest. */
export function LayoutIcon({
  layout,
  size = 24,
  style,
  fallback,
}: LayoutIconProps) {
  const icon = layout.icon?.trim();
  const mark =
    icon === 'mic' ? (
      <MicGlyph />
    ) : icon === 'library' ? (
      <DatabaseGlyph />
    ) : undefined;
  // An unknown icon name is not a text label. Preserve short initials,
  // symbols, emoji and local artwork supported by BrandIcon.
  const artwork =
    icon && !/^[a-z][a-z0-9_-]{2,}$/i.test(icon) ? icon : undefined;
  return (
    <BrandIcon
      className="brand-icon--layout"
      name={layout.name}
      icon={artwork}
      allowSafeImageIcon
      size={size}
      style={style}
      identiconSeed={fallback ? undefined : layout.name}
      fallback={mark ?? fallback}
    />
  );
}
