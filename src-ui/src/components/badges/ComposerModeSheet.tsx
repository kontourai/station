import { engineDisplayLabel } from '@kontourai/station-contracts/engine-display';
import { QueryClientContext } from '@tanstack/react-query';
import type { ReactNode, RefObject } from 'react';
import { useContext, useId, useState } from 'react';
import { useAccountPreferences } from '../../contexts/AccountPreferencesContext';
import { useManagedApprovalCeiling } from '../../contexts/ManagedPolicyContext';
import { navigationStore } from '../../contexts/navigation-store';
import { interactiveApprovalEngine } from '../../lib/account-preference-values';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import {
  APPROVAL_MODE_OPTIONS,
  type ApprovalMode,
} from '../../utils/approvalMode';
import { approvalModeDescription } from '../../utils/approvalModeDescription';
import { DraftAutopilotSection } from '../../views/settings/AutopilotPostureControl';
import { Button } from '../Button';
import { Checkbox } from '../Checkbox';
import {
  ConversationManagedPolicyProvider,
  useOptionalConversationConnection,
} from '../conversation/ConversationConnectionContext';
import { EngineGlyph, HandGlyph, ReturnGlyph } from '../icons/Glyph';
import { ManagedApprovalCeilingNote } from '../managed/ManagedApprovalCeilingNote';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { StatusChipFrame } from '../StatusChipFrame';
import { Tag } from '../Tag';

/**
 * One glyph per approval posture, so the list is scannable before it is read.
 * The option's accessible name comes from its label and description, never
 * the aria-hidden glyph.
 */
const MODE_GLYPH: Record<ApprovalMode, ReactNode> = {
  'connection-default': <ReturnGlyph />,
  ask: <HandGlyph />,
  auto: '›_',
  never: <EngineGlyph />,
};

interface ComposerModeSheetProps {
  triggerRef: RefObject<HTMLButtonElement | null>;
  /** The next-turn effective mode the picker treats as selected. */
  effectiveMode: ApprovalMode;
  engineConnectionId?: string | null;
  onClose: () => void;
  onSelect: (mode: ApprovalMode) => void;
  sourceNote?: string;
  /** Whether Station's own approvals reach this engine's tool calls. */
  policyNote?: string;
  reviewerNote?: string;
  pendingNote?: string;
  /** The mode the engine reports it is running, as a label. */
  activeMode?: string;
  /** The selected mode is this chat's own pick, not an inherited default. */
  chatOverride?: boolean;
  isNewSession?: boolean;
  draftAutopilot?: { seconds?: number; onPick: (seconds?: number) => void };
  /**
   * `dialog` when the trigger sits in a dialog (the dock's New chat), so the
   * picker opens above it, as that dialog's other menus do.
   */
  layer?: 'dialog' | 'popover';
}

/**
 * Approval-mode picker, shared by every viewport.
 *
 * This replaces the native `<select>` the chip used to render, which
 * docs/design/chat-composer.md §2 flagged as the composer's least legible
 * control despite being its highest-consequence one: an option list gives every
 * posture its own description, and a `radio`-role row is a real named control
 * for keyboard, screen-reader, and agent callers alike (§1). Copy stays in
 * Station's own approval-mode vocabulary (docs/glossary.md) — the owner-supplied
 * mobile reference informed the shape of this surface, not its wording.
 *
 * `ResponsiveDialogSurface` already resolves to a desktop popover and a mobile
 * bottom sheet from one implementation, so there is no per-platform fork here.
 *
 * Escalating to `never` (full access) still takes a second, explicit
 * confirmation (archive#727) — but as an inline confirm step inside the
 * sheet rather than a chip that silently rewrites itself into a confirm button.
 * Backing out of the confirm leaves the session's mode untouched.
 *
 * #4518: under the machine's managed approval ceiling, the modes above it are
 * disabled and the sheet says whose policy limits them. The server refuses
 * them whatever this shows; until the policy is read (or if it cannot be),
 * nothing is disabled and a pick above the ceiling comes back refused with
 * the same sentence.
 */
function ComposerModeSheetContent({
  triggerRef,
  effectiveMode,
  engineConnectionId,
  onClose,
  onSelect,
  sourceNote,
  policyNote,
  reviewerNote,
  pendingNote,
  activeMode,
  chatOverride,
  isNewSession,
  draftAutopilot,
  layer = 'popover',
}: ComposerModeSheetProps) {
  // #4390: the engine's product name, never its raw id.
  const engineProduct = engineConnectionId
    ? engineDisplayLabel(engineConnectionId)
    : null;
  const engineCaveat = APPROVAL_MODE_OPTIONS.find(
    ({ value }) => value === effectiveMode,
  );
  const activeCaveat =
    engineConnectionId &&
    engineCaveat &&
    approvalModeDescription(effectiveMode, engineConnectionId) !==
      engineCaveat.description;
  const account = useAccountPreferences();
  const queryClient = useContext(QueryClientContext);
  const target = useOptionalConversationConnection();
  const personalDefaults =
    !target?.station ||
    target.station.capabilities.personalDefaults.state === 'allowed';
  const { aboveCeiling } = useManagedApprovalCeiling();
  const [saveAsDefault, setSaveAsDefault] = useState(false);
  const defaultEngine = interactiveApprovalEngine(engineConnectionId);
  const canSaveDefault = personalDefaults && account.status === 'account';
  const apply = (mode: ApprovalMode) => {
    if (canSaveDefault && saveAsDefault) {
      const value = mode === 'connection-default' ? null : mode;
      account.save(
        defaultEngine
          ? { interactiveApprovalModes: { [defaultEngine]: value } }
          : { interactiveApprovalDefault: value },
      );
    }
    onSelect(mode);
    onClose();
  };
  const [pendingEscalation, setPendingEscalation] = useState(false);
  const escalationTitleId = useId();
  const escalationDescriptionId = useId();

  const choose = (mode: ApprovalMode) => {
    if (aboveCeiling(mode)) return;
    if (mode === effectiveMode && !saveAsDefault) {
      onClose();
      return;
    }
    if (mode === 'never' && (effectiveMode !== 'never' || saveAsDefault)) {
      setPendingEscalation(true);
      return;
    }
    apply(mode);
  };

  return (
    <ResponsiveDialogSurface
      layer={layer}
      role={pendingEscalation ? 'alertdialog' : 'dialog'}
      preserveComposerFocus
      sheetGesture
      ariaLabel={pendingEscalation ? undefined : 'Approval mode'}
      ariaLabelledBy={pendingEscalation ? escalationTitleId : undefined}
      ariaDescribedBy={pendingEscalation ? escalationDescriptionId : undefined}
      onClose={onClose}
      historyMode="entry"
      returnFocusTarget={triggerRef.current}
      anchorRef={triggerRef}
      overlayClassName="composer-popover-overlay composer-popover-overlay--start"
      panelClassName="composer-popover-panel composer-mode-sheet"
    >
      <ResponsiveDialogHeader
        title="Approval mode"
        subtitle="Mode · what the agent may do without asking"
        closeLabel="Close mode picker"
        onClose={onClose}
      />
      <div className="composer-mode-sheet__notes">
        <ManagedApprovalCeilingNote className="composer-mode-sheet__confirm-body" />
        {/* What is running now, then what Station's rules cover, then when
            a change lands: one fact per line. */}
        {activeMode ? (
          <p className="composer-mode-sheet__status">
            In effect: <strong>{activeMode}</strong>, confirmed by{' '}
            {engineProduct ?? 'the engine'}
          </p>
        ) : sourceNote ? (
          <p className="composer-mode-sheet__status">{sourceNote}</p>
        ) : null}
        {policyNote && (
          <p className="composer-mode-sheet__confirm-body">{policyNote}</p>
        )}
        {reviewerNote && (
          <p className="composer-mode-sheet__confirm-body">{reviewerNote}</p>
        )}
        <p className="composer-mode-sheet__confirm-body">
          {pendingNote?.includes('restart')
            ? 'Takes effect after the chat restarts'
            : isNewSession
              ? 'Applies when the chat starts'
              : chatOverride
                ? 'Set for this chat · changes apply next turn'
                : 'Changes apply next turn'}
        </p>
        {canSaveDefault && (
          <div className="composer-mode-sheet__save-default">
            <Checkbox checked={saveAsDefault} onChange={setSaveAsDefault}>
              {defaultEngine
                ? `Save as my ${engineProduct ?? (defaultEngine === 'antigravity' ? 'Antigravity' : 'engine')} default`
                : 'Save as my default for all engines'}
            </Checkbox>
          </div>
        )}
        {saveAsDefault && canSaveDefault && (
          <Button onClick={() => choose(effectiveMode)}>
            Save current mode as my default
          </Button>
        )}
      </div>

      {pendingEscalation ? (
        <div className="composer-mode-sheet__confirm">
          <p
            id={escalationTitleId}
            className="composer-mode-sheet__confirm-title"
          >
            Turn on full access?
          </p>
          <p
            id={escalationDescriptionId}
            className="composer-mode-sheet__confirm-body"
          >
            {approvalModeDescription('never', engineConnectionId)}
          </p>
          <div className="composer-mode-sheet__confirm-actions">
            <button
              type="button"
              className="composer-mode-sheet__confirm-cancel"
              onClick={() => setPendingEscalation(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="composer-mode-sheet__confirm-accept"
              onClick={() => {
                setPendingEscalation(false);
                apply('never');
              }}
            >
              Enable full access
            </button>
          </div>
        </div>
      ) : (
        <div
          className="composer-actions-menu__list"
          role="radiogroup"
          aria-label="Approval mode"
        >
          {APPROVAL_MODE_OPTIONS.filter(
            (option) =>
              option.value !== 'never' ||
              !target?.station ||
              target.station.capabilities.fullAccess.state === 'allowed',
          ).map((option) => {
            const isSelected = option.value === effectiveMode;
            const managed = aboveCeiling(option.value);
            return (
              <label
                key={option.value}
                className={`composer-actions-menu__item composer-mode-sheet__option${
                  managed ? ' composer-mode-sheet__option--managed' : ''
                }`}
              >
                <input
                  type="radio"
                  name="composer-mode-sheet-option"
                  value={option.value}
                  checked={isSelected}
                  aria-checked={isSelected}
                  disabled={managed}
                  className="composer-mode-sheet__option-input"
                  // Native change fires only for a real selection transition,
                  // suppressing duplicate/no-op mode events by construction.
                  onChange={() => choose(option.value)}
                />
                <span
                  className="composer-mode-sheet__option-glyph"
                  aria-hidden="true"
                >
                  {MODE_GLYPH[option.value]}
                </span>
                <span className="composer-mode-sheet__option-body">
                  <strong>
                    {option.label}
                    {/* The sentence above names whose policy; the badge only
                        marks which rows it covers (one fact per surface). */}
                    {managed ? (
                      <>
                        {' '}
                        <Tag>Managed</Tag>
                      </>
                    ) : null}
                    {option.value === 'never' && (
                      <>
                        {' '}
                        <StatusChipFrame tone="caution">
                          Caution
                        </StatusChipFrame>
                      </>
                    )}
                  </strong>{' '}
                  <small>
                    {option.description}
                    {option.value === 'never' && ' Stays until you change it.'}
                  </small>
                </span>
                <span
                  className="composer-mode-sheet__option-mark"
                  aria-hidden="true"
                />
              </label>
            );
          })}
        </div>
      )}
      {!pendingEscalation && (
        <>
          {isNewSession &&
            queryClient &&
            (!target?.station || target.station.routeKind === 'host') && (
              <DraftAutopilotSection
                selection={draftAutopilot}
                blocked={aboveCeiling('never')}
              />
            )}
          {engineConnectionId && (
            <details
              className="composer-mode-sheet__notes"
              open={Boolean(activeCaveat)}
            >
              <summary>{engineProduct} permissions and safety limits</summary>
              {APPROVAL_MODE_OPTIONS.map(({ value, label, description }) => {
                const detail = approvalModeDescription(
                  value,
                  engineConnectionId,
                );
                return detail === description ? null : (
                  <p key={value}>
                    <strong>{label}.</strong> {detail}
                  </p>
                );
              })}
            </details>
          )}
          {(!target?.station || target.station.routeKind === 'host') && (
            <div className="composer-mode-sheet__notes">
              <span>New chats start from</span>
              <Button
                variant="ghost"
                tone="link"
                onClick={() => {
                  navigationStore.navigate('/settings?view=permissions');
                  onClose();
                }}
              >
                Settings › Permissions and safety
              </Button>
            </div>
          )}
        </>
      )}
    </ResponsiveDialogSurface>
  );
}

export function ComposerModeSheet(props: ComposerModeSheetProps) {
  useDecisionSurface('approval-mode');
  return (
    <ConversationManagedPolicyProvider>
      <ComposerModeSheetContent {...props} />
    </ConversationManagedPolicyProvider>
  );
}
