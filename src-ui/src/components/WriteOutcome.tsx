import type { WriteState } from '../hooks/useConfirmedWrite';
import { Button } from './Button';
import { StatusChip } from './StatusChip';
import './WriteOutcome.css';

/**
 * One chip and, when a person can act on it, one action: the shape every
 * state beside a control takes. `hover` is the sentence that does not fit the
 * chip.
 */
export function OutcomeChip({
  tone,
  running,
  chip,
  hover,
  action,
  className,
}: {
  tone: 'positive' | 'caution' | 'negative' | 'active';
  running?: boolean;
  chip: string;
  hover?: string;
  action?: { label: string; onClick: () => void };
  className?: string;
}) {
  return (
    <span
      className={['write-outcome', className].filter(Boolean).join(' ')}
      role="status"
    >
      <span title={hover}>
        <StatusChip tone={tone} running={running}>
          {chip}
        </StatusChip>
      </span>
      {action && (
        <Button variant="ghost" size="sm" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </span>
  );
}

/**
 * How a write ended, beside its control: Saved, Saving…, Couldn't confirm ·
 * Check, Not saved · Retry, or the fix for a refusal a retry cannot change
 * (Name taken · Rename). Drive it with `useConfirmedWrite`.
 *
 * Station never says "failed" for an answer it did not get: a timeout is
 * "Couldn't confirm", which asks the person to Check, not to send it again.
 */
export function WriteOutcome({
  state,
  onCheck,
  onRetry,
  onFix,
  saved = 'Saved',
  className,
}: {
  state: WriteState;
  onCheck?: () => void;
  onRetry?: () => void;
  /** The action a refusal's `fix` names (Rename, Choose another). */
  onFix?: () => void;
  saved?: string;
  className?: string;
}) {
  switch (state.kind) {
    case 'idle':
      return null;
    case 'saving':
      return (
        <OutcomeChip
          tone="active"
          running
          chip="Saving…"
          className={className}
        />
      );
    case 'saved':
      return <OutcomeChip tone="positive" chip={saved} className={className} />;
    case 'unconfirmed':
      return (
        <OutcomeChip
          tone="caution"
          chip="Couldn't confirm"
          hover="Station couldn't confirm whether it was saved."
          action={onCheck && { label: 'Check', onClick: onCheck }}
          className={className}
        />
      );
    case 'refused':
      return state.fix ? (
        <OutcomeChip
          tone="caution"
          chip={state.fix.chip}
          hover={`It said: ${state.said}`}
          action={onFix && { label: state.fix.action, onClick: onFix }}
          className={className}
        />
      ) : (
        <OutcomeChip
          tone="negative"
          chip="Not saved"
          hover={`It said: ${state.said}`}
          action={
            state.retryable && onRetry
              ? { label: 'Retry', onClick: onRetry }
              : undefined
          }
          className={className}
        />
      );
  }
}
