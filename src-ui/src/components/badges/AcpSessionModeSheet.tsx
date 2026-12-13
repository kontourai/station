import { type RefObject, useId } from 'react';
import { useManagedApprovalCeiling } from '../../contexts/ManagedPolicyContext';
import { useDecisionSurface } from '../../lib/custom-appearance/decision-surfaces';
import type { AdvertisedAcpMode } from '../../utils/acpSessionMode';
import { ManagedApprovalCeilingNote } from '../managed/ManagedApprovalCeilingNote';
import {
  ResponsiveDialogHeader,
  ResponsiveDialogSurface,
} from '../ResponsiveDialogSurface';
import { Tag } from '../Tag';

interface AcpSessionModeSheetProps {
  triggerRef: RefObject<HTMLButtonElement | null>;
  modes: AdvertisedAcpMode[];
  currentModeId?: string;
  pendingName?: string;
  onClose: () => void;
  onSelect: (modeId: string) => void;
}

export function AcpSessionModeSheet({
  triggerRef,
  modes,
  currentModeId,
  pendingName,
  onClose,
  onSelect,
}: AcpSessionModeSheetProps) {
  return (
    <ResponsiveDialogSurface
      layer="popover"
      preserveComposerFocus
      ariaLabel="Session mode"
      onClose={onClose}
      historyMode="entry"
      returnFocusTarget={triggerRef.current}
      anchorRef={triggerRef}
      overlayClassName="composer-popover-overlay composer-popover-overlay--start"
      panelClassName="composer-popover-panel composer-mode-sheet"
    >
      <ResponsiveDialogHeader
        title="Session mode"
        closeLabel="Close session mode picker"
        onClose={onClose}
      />
      <AcpSessionModeFields
        modes={modes}
        currentModeId={currentModeId}
        pendingName={pendingName}
        appliesOnSend
        onSelect={(mode) => {
          onSelect(mode);
          onClose();
        }}
      />
    </ResponsiveDialogSurface>
  );
}

export function AcpSessionModeFields({
  modes,
  currentModeId,
  pendingName,
  appliesOnSend,
  disabledReason,
  feedback,
  onSelect,
}: Pick<
  AcpSessionModeSheetProps,
  'modes' | 'currentModeId' | 'pendingName' | 'onSelect'
> & { appliesOnSend?: boolean; disabledReason?: string; feedback?: string }) {
  useDecisionSurface('acp-session-mode');
  const name = useId();
  const { acpModeAboveCeiling } = useManagedApprovalCeiling();
  return (
    <>
      <div className="composer-mode-sheet__notes">
        {modes.some((mode) => acpModeAboveCeiling(mode.id)) && (
          <ManagedApprovalCeilingNote className="composer-mode-sheet__confirm-body" />
        )}
        <p className="composer-mode-sheet__confirm-body">
          {disabledReason ??
            (appliesOnSend
              ? pendingName
                ? `Station will request ${pendingName} on your next send.`
                : 'Station requests a new mode when you send your next message.'
              : pendingName
                ? `Requested: ${pendingName}`
                : 'Changes apply to this session immediately.')}
        </p>
      </div>
      {feedback && <p role="status">{feedback}</p>}
      <div role="radiogroup" aria-label="Session mode">
        {modes.map((mode) => {
          const isSelected = mode.id === currentModeId;
          // #4518: a recognized full-access mode is above a managed ceiling
          // below Full access; the server refuses it, so it is not offered.
          const managed = acpModeAboveCeiling(mode.id) && !isSelected;
          return (
            <label
              key={mode.id}
              className={`composer-actions-menu__item composer-mode-sheet__option${
                managed ? ' composer-mode-sheet__option--managed' : ''
              }`}
            >
              <input
                type="radio"
                name={name}
                value={mode.id}
                checked={isSelected}
                aria-checked={isSelected}
                disabled={
                  managed ||
                  Boolean(disabledReason || (pendingName && !appliesOnSend))
                }
                className="composer-mode-sheet__option-input"
                onChange={() => {
                  if (managed || disabledReason) return;
                  if (mode.id !== currentModeId) onSelect(mode.id);
                }}
              />
              <span className="composer-mode-sheet__option-body">
                <strong>
                  {mode.name}
                  {managed ? (
                    <>
                      {' '}
                      <Tag>Managed</Tag>
                    </>
                  ) : null}
                </strong>
                {mode.description ? <small>{mode.description}</small> : null}
              </span>
              <span
                className="composer-mode-sheet__option-mark"
                aria-hidden="true"
              />
            </label>
          );
        })}
      </div>
    </>
  );
}
