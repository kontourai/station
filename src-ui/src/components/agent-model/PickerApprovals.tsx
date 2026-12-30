import { useRef, useState } from 'react';
import type { useApprovalModeControl } from '../../hooks/useApprovalModeControl';
import type { ApprovalMode } from '../../utils/approvalMode';
import { Button } from '../Button';
import { LazyBoundary } from '../LazyBoundary';

const loadSheet = () =>
  import('../badges/ComposerModeSheet').then((module) => ({
    default: module.ComposerModeSheet,
  }));

export function PickerApprovals({
  control,
  engineConnectionId,
  isNewSession,
  onChange,
}: {
  control: ReturnType<typeof useApprovalModeControl>;
  engineConnectionId?: string | null;
  isNewSession?: boolean;
  onChange: (mode: ApprovalMode) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (!control.supported) return null;
  return (
    <>
      <Button
        ref={trigger}
        variant="secondary"
        className="choice-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={control.approvalLabel}
        onClick={() => setOpen(true)}
      >
        Approval · {control.chipText}
      </Button>
      {open && (
        <LazyBoundary
          load={loadSheet}
          opens={{
            title: 'Approval mode',
            closeLabel: 'Close mode picker',
            anchor: trigger.current,
          }}
          componentProps={{
            triggerRef: trigger,
            effectiveMode: control.displayedMode,
            engineConnectionId,
            sourceNote: control.sourceNote,
            policyNote: control.policyExplanation,
            reviewerNote: control.reviewerNote,
            pendingNote: control.pendingNote,
            chatOverride: control.isOverride,
            activeMode: control.appliedModeLabel,
            isNewSession,
            onClose: () => setOpen(false),
            onSelect: onChange,
          }}
        />
      )}
    </>
  );
}
