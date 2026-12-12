import {
  CheckGlyph,
  CloseGlyph,
  glyph,
  RefreshGlyph,
  WarningGlyph,
} from '../icons/Glyph';
import './live-status.css';

import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { ArchiveGlyph } from '../icons/Glyph';

const CanceledGlyph = /* @__PURE__ */ glyph('M4 4h8v8H4z');
const NeedsYouGlyph = /* @__PURE__ */ glyph('M8 3v6m0 3v1');

const WORK_GLYPHS = {
  [WORK_STATUS_WORDS.working]: 'working',
  [WORK_STATUS_WORDS.needsYou]: 'needs-you',
  [WORK_STATUS_WORDS.idle]: 'idle',
  [WORK_STATUS_WORDS.archived]: 'archived',
  [WORK_STATUS_WORDS.canceled]: 'canceled',
  [WORK_STATUS_WORDS.failed]: 'failed',
  [WORK_STATUS_WORDS.cutOff]: 'cut-off',
} as const satisfies Record<
  (typeof WORK_STATUS_WORDS)[keyof typeof WORK_STATUS_WORDS],
  LiveStatusGlyphKind
>;

export function workStatusGlyph(word: string): LiveStatusGlyphKind | undefined {
  return Object.hasOwn(WORK_GLYPHS, word)
    ? WORK_GLYPHS[word as keyof typeof WORK_GLYPHS]
    : undefined;
}

export type LiveStatusGlyphKind =
  | 'working'
  | 'needs-you'
  | 'archived'
  | 'canceled'
  | 'reconnecting'
  | 'attention'
  | 'cut-off'
  | 'done'
  | 'failed'
  | 'idle';

export type LiveStatusTone = 'active' | 'attention' | 'broken' | 'neutral';

export function LiveStatusGlyph({
  kind,
  animate = true,
  className,
}: {
  kind: LiveStatusGlyphKind;
  /** False draws the resting frame: a row that is not current does not orbit. */
  animate?: boolean;
  className?: string;
}) {
  return (
    <span
      className={
        className ? `live-status-glyph ${className}` : 'live-status-glyph'
      }
      data-kind={kind}
      data-animate={animate ? 'true' : 'false'}
      aria-hidden="true"
    >
      {kind === 'working' && (
        <>
          <span className="live-status-glyph__ring" />
          <span className="live-status-glyph__orbit" />
        </>
      )}
      {kind === 'reconnecting' && (
        <span className="live-status-glyph__turn">
          <RefreshGlyph />
        </span>
      )}
      {kind === 'needs-you' && <NeedsYouGlyph />}
      {kind === 'archived' && <ArchiveGlyph />}
      {kind === 'canceled' && <CanceledGlyph />}
      {(kind === 'attention' || kind === 'cut-off') && <WarningGlyph />}
      {kind === 'done' && (
        <span className="live-status-glyph__settle">
          <CheckGlyph />
        </span>
      )}
      {kind === 'failed' && <CloseGlyph />}
      {kind === 'idle' && <span className="live-status-glyph__dot" />}
    </span>
  );
}

let hiddenTracking = false;
/**
 * Pause every status animation while the page is hidden: a backgrounded tab
 * or a locked phone should cost nothing. One listener for the whole app.
 */
export function trackPageVisibilityForStatusMotion() {
  if (hiddenTracking || typeof document === 'undefined') return;
  hiddenTracking = true;
  const sync = () => {
    if (document.hidden) document.documentElement.dataset.pageHidden = 'true';
    else delete document.documentElement.dataset.pageHidden;
  };
  document.addEventListener('visibilitychange', sync);
  sync();
}
