import { useCallback, useContext, useRef, useState } from 'react';
import {
  type ApprovalModeControlOptions,
  useApprovalModeControl,
} from '../../hooks/useApprovalModeControl';
import type { ApprovalMode } from '../../utils/approvalMode';
import { ComposerChoice } from '../ComposerChoice';
import {
  ComposerRunSetupClose,
  ComposerRunSetupTrigger,
} from '../ComposerChoiceSummary';
import { ConversationManagedPolicyProvider } from '../conversation/ConversationConnectionContext';
import { ShieldGlyph } from '../icons/Glyph';
import { LazyBoundary } from '../LazyBoundary';
import '../chat/chat.css';
import '../control-surfaces.css';

/**
 * The picker is an overlay behind a tap — nothing about first paint needs it, so
 * it stays out of the entry chunk (the same reason App.tsx lazy-loads its own
 * overlays). The entry bundle is held to a tight budget by
 * scripts/ui-bundle-budget.mjs, whose last change *reclaimed* headroom rather
 * than granting it.
 */
const loadComposerModeSheet = () =>
  import('./ComposerModeSheet').then((module) => ({
    default: module.ComposerModeSheet,
  }));

interface ApprovalModeChipProps
  extends Omit<ApprovalModeControlOptions, 'openPermissions'> {
  onChange: (mode: ApprovalMode) => void;
}

/**
 * Composer control for a session's approval posture (archive#727). Shows the
 * EFFECTIVE mode — a session override wins over the connection's default,
 * which wins over the adapter's own built-in default.
 *
 * For an engine whose adapter exposes no native knob (ACP, Muse, and any
 * plugin-contributed connected runtime) this component renders nothing.
 * A long inert "Set by engine" pill crowded the mobile composer without
 * giving the user a control (station#1933). Claiming a resolved mode there
 * was worse (archive#1010); omitting the chip is the remaining honest
 * option until that engine grows a mapping. ChatInputArea also skips the
 * mount for `executionMode !== 'external'`.
 *
 * The pill shows a SHORT label (`approvalModeChipLabel`); the full descriptive
 * label lives on `aria-label`/`title` (archive#1010).
 *
 * Escalating TO 'never' (full access) requires a second confirming click
 * (archive#727) — backing out of that confirm, or dismissing the sheet,
 * leaves the session's mode untouched. Downgrades and every other selection
 * apply immediately. The confirm step now lives inside `ComposerModeSheet`.
 *
 * Once confirmed, the override applies optimistically client-side — the
 * chip and picker follow the requested/effective mode immediately so a
 * pick is not indistinguishable from a no-op (station#1933) — but the
 * live adapter only evaluates it starting with the next turn (and Claude's
 * 'never' may even be rejected outright if the process wasn't spawned with
 * the required flag — see claude-adapter.ts). While the override says
 * 'never' but the adapter hasn't confirmed it yet, the chip shows
 * "Full access · pending" rather than the prior receipt (archive#727).
 * Render callers MUST remount this component (e.g. `key={sessionId}`)
 * when the active session changes — its local confirm state is not reset by
 * prop changes alone (archive#727).
 */
function ApprovalModeChipContent({
  engineConnectionId,
  isNewSession = false,
  onChange,
  ...options
}: ApprovalModeChipProps) {
  const closeRunSetup = useContext(ComposerRunSetupClose);
  const runSetupTrigger = useContext(ComposerRunSetupTrigger);
  const [sheetOpener, setSheetOpener] = useState<'chip' | 'palette' | null>(
    null,
  );
  const triggerRef = useRef<HTMLButtonElement>(null);
  const openPermissions = useCallback(() => setSheetOpener('palette'), []);
  const {
    supported,
    displayedMode,
    isOverride,
    sourceNote,
    policyExplanation,
    reviewerNote,
    pendingNote,
    appliedModeLabel,
    chipText,
    approvalLabel,
    title,
    indicators,
    hasPendingState,
  } = useApprovalModeControl({
    ...options,
    engineConnectionId,
    isNewSession,
    openPermissions,
  });

  if (!supported) return null;

  return (
    <>
      <ComposerChoice
        ref={triggerRef}
        {...indicators}
        className={`chat-input__approval-chip ${
          hasPendingState
            ? 'chat-input__approval-chip--pending'
            : isOverride
              ? 'chat-input__approval-chip--override'
              : 'chat-input__approval-chip--default'
        }`}
        aria-haspopup="dialog"
        aria-expanded={sheetOpener !== null}
        /* The visible chip text must be contained in the accessible name
           (WCAG 2.5.3 Label in Name) or a speech-input user cannot activate it
           by what they see. The pending state's short form ("Full access ·
           pending") is not a substring of the long form, so it is composed in
           explicitly rather than replaced. */
        aria-label={approvalLabel}
        title={title}
        onClick={() => setSheetOpener((open) => (open ? null : 'chip'))}
        caption="Approval"
        icon={<ShieldGlyph />}
        value={chipText}
        valueClassName="chat-input__approval-chip-label"
      />
      {sheetOpener && (
        <LazyBoundary
          load={loadComposerModeSheet}
          componentProps={{
            triggerRef:
              sheetOpener === 'palette'
                ? (runSetupTrigger ?? triggerRef)
                : triggerRef,
            effectiveMode: displayedMode,
            engineConnectionId,
            onClose: () => setSheetOpener(null),
            onSelect: (mode) => {
              if (mode === 'never') closeRunSetup?.();
              onChange(mode);
            },
            sourceNote,
            policyNote: policyExplanation,
            reviewerNote,
            pendingNote,
            chatOverride: isOverride,
            activeMode: appliedModeLabel,
            isNewSession,
          }}
          opens={{
            title: 'Approval mode',
            closeLabel: 'Close mode picker',
            anchor:
              sheetOpener === 'palette'
                ? (runSetupTrigger ?? triggerRef).current
                : triggerRef.current,
          }}
        />
      )}
    </>
  );
}

export function ApprovalModeChip(props: ApprovalModeChipProps) {
  return (
    <ConversationManagedPolicyProvider>
      <ApprovalModeChipContent {...props} />
    </ConversationManagedPolicyProvider>
  );
}
