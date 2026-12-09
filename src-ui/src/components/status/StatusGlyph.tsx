import { Spinner } from '@kontourai/ui/react';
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
    ariaLabel: 'Needs you',
  },
  Failed: { glyph: '×', color: 'danger', ariaLabel: 'Failed' },
  Stopped: { glyph: '■', color: 'muted', ariaLabel: 'Stopped' },
  Running: { glyph: '●', color: 'active', ariaLabel: 'Running' },
  Ready: { glyph: '○', color: 'muted', ariaLabel: 'Idle' },
  Draft: { glyph: '◇', color: 'muted', ariaLabel: 'Draft' },
  // archive#1783 vocabulary rule: 'Unanswerable' is the system's internal
  // term, never the user's word — the status ladder's word applies.
  Unanswerable: {
    glyph: '?',
    color: 'warning',
    ariaLabel: 'Read only',
  },
  Completed: { glyph: '✓', color: 'success', ariaLabel: 'Done' },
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

const setupStatus = {
  done: { state: 'Completed', label: 'Done' },
  waiting: { state: 'Ready', label: 'Not started' },
  failed: { state: 'Failed', label: "Didn't finish" },
} as const;

export function StatusGlyph(
  props:
    | { state: SessionStateLabel }
    | { step: keyof typeof setupStatus | 'running' },
) {
  let state: SessionStateLabel;
  let label: string | undefined;
  if ('step' in props) {
    if (props.step === 'running')
      return <Spinner size={16} label="In progress" />;
    ({ state, label } = setupStatus[props.step]);
  } else {
    state = props.state;
  }
  const presentation = statusGlyphPresentation(state);
  return (
    <span
      className={`status-glyph status-glyph--${presentation.color}`}
      data-lifecycle-state={state}
      role="img"
      aria-label={label ?? presentation.ariaLabel}
    >
      {presentation.glyph}
    </span>
  );
}
