import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import './StatusGlyph.css';
import type { SessionStateLabel } from '../../utils/session-state';

interface StatusGlyphPresentation {
  glyph: string;
  color: 'muted' | 'active' | 'attention' | 'warning' | 'success' | 'danger';
  ariaLabel: string;
}

/**
 * The compact lifecycle vocabulary for surfaces that need a state glyph
 * without inventing another status-label fold. Consumers choose where it is
 * appropriate to render a lifecycle state; this module only owns the stable
 * visual/accessibility presentation for every contract state.
 */
export const STATUS_GLYPH_BY_STATE = {
  'Needs attention': {
    glyph: '!',
    color: 'attention',
    ariaLabel: WORK_STATUS_WORDS.needsYou,
  },
  Failed: { glyph: '×', color: 'danger', ariaLabel: WORK_STATUS_WORDS.failed },
  Stopped: {
    glyph: '■',
    color: 'muted',
    ariaLabel: WORK_STATUS_WORDS.canceled,
  },
  Running: {
    glyph: '●',
    color: 'active',
    ariaLabel: WORK_STATUS_WORDS.working,
  },
  Ready: { glyph: '○', color: 'muted', ariaLabel: WORK_STATUS_WORDS.idle },
  Draft: { glyph: '◇', color: 'muted', ariaLabel: 'Draft' },
  // archive#1783 vocabulary rule: 'Unanswerable' is the system's internal
  // term, never the user's word — the status ladder's word applies.
  Unanswerable: {
    glyph: '?',
    color: 'warning',
    ariaLabel: 'Read only',
  },
  Completed: {
    glyph: '○',
    color: 'muted',
    ariaLabel: WORK_STATUS_WORDS.idle,
  },
} as const satisfies Record<SessionStateLabel, StatusGlyphPresentation>;

type StatusGlyphExhaustive =
  SessionStateLabel extends keyof typeof STATUS_GLYPH_BY_STATE
    ? true
    : [
        'STATUS_GLYPH_BY_STATE is missing a SessionStateLabel member:',
        Exclude<SessionStateLabel, keyof typeof STATUS_GLYPH_BY_STATE>,
      ];
true satisfies StatusGlyphExhaustive;

export function statusGlyphPresentation(
  state: SessionStateLabel,
): StatusGlyphPresentation {
  return STATUS_GLYPH_BY_STATE[state];
}

export function StatusGlyph({ state }: { state: SessionStateLabel }) {
  const presentation = statusGlyphPresentation(state);
  return (
    <span
      className={`status-glyph status-glyph--${presentation.color}`}
      data-lifecycle-state={state}
      role="img"
      aria-label={presentation.ariaLabel}
    >
      {presentation.glyph}
    </span>
  );
}
