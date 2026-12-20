import type { SessionStateLabel } from '../../utils/session-state';
import { WORK_STATUS_WORDS } from '../../utils/work-status-words';
import { LiveStatusGlyph, workStatusGlyph } from './LiveStatusGlyph';
import './StatusGlyph.css';

interface StatusGlyphPresentation {
  glyph?: string;
  color: 'muted' | 'active' | 'attention' | 'warning' | 'danger';
  ariaLabel: string;
}

/**
 * The compact lifecycle vocabulary for surfaces that need a state glyph
 * without inventing another status-label fold. Consumers choose where it is
 * appropriate to render a lifecycle state; this module only owns the stable
 * visual/accessibility presentation for every contract state.
 */
const STATUS_GLYPH_BY_STATE = {
  'Needs attention': {
    color: 'attention',
    ariaLabel: WORK_STATUS_WORDS.needsYou,
  },
  Failed: { color: 'danger', ariaLabel: WORK_STATUS_WORDS.failed },
  Stopped: {
    color: 'muted',
    ariaLabel: WORK_STATUS_WORDS.canceled,
  },
  Running: {
    color: 'active',
    ariaLabel: WORK_STATUS_WORDS.working,
  },
  Ready: { color: 'muted', ariaLabel: WORK_STATUS_WORDS.idle },
  Draft: { glyph: '◇', color: 'muted', ariaLabel: 'Draft' },
  // archive#1783 vocabulary rule: 'Unanswerable' is the system's internal
  // term, never the user's word — the status ladder's word applies.
  Unanswerable: {
    glyph: '?',
    color: 'warning',
    ariaLabel: 'Read only',
  },
  Completed: {
    color: 'muted',
    ariaLabel: WORK_STATUS_WORDS.idle,
  },
} as const satisfies Record<SessionStateLabel, StatusGlyphPresentation>;

function statusGlyphPresentation(
  state: SessionStateLabel,
): StatusGlyphPresentation {
  return STATUS_GLYPH_BY_STATE[state];
}

export function StatusGlyph({ state }: { state: SessionStateLabel }) {
  const presentation = statusGlyphPresentation(state);
  const kind = workStatusGlyph(presentation.ariaLabel);
  return (
    <span
      className={`status-glyph status-glyph--${presentation.color}`}
      data-lifecycle-state={state}
      role="img"
      aria-label={presentation.ariaLabel}
    >
      {kind ? (
        <LiveStatusGlyph kind={kind} animate={kind === 'working'} />
      ) : (
        presentation.glyph
      )}
    </span>
  );
}
