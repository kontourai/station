import { type ReactNode, useState } from 'react';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import type { ToolApprovalHandler } from './ToolApprovalControls';
import type { ToolCallData } from './ToolCallDisplay';
import { isToolCallAwaitingApproval } from './tool-call-labels';
import type { ApprovalContentGate } from './useApprovalContent';

const loadToolApprovalControls = () => import('./ToolApprovalControls');

/**
 * A pending call's Allow and Deny, loaded on demand: the controls arrive in
 * their own chunk the first time a request needs answering.
 */
export function ToolCallApproval({
  toolCall,
  onApprove,
  contentGate,
  summary,
  details,
}: {
  toolCall: ToolCallData;
  onApprove: ToolApprovalHandler;
  contentGate: ApprovalContentGate;
  summary: string;
  details: ReactNode;
}) {
  return (
    <div className="tool-call__actions">
      <LazyBoundary
        load={loadToolApprovalControls}
        shareAcrossMounts
        surface={{
          id: 'tool-approval-controls',
          label: 'approval controls',
        }}
        pending={<SkeletonBlock count={1} label="Loading approval controls" />}
        componentProps={{
          request: {
            requestId: toolCall.approvalId ?? '',
            threadId: toolCall.approvalThreadId,
            requestEventId: toolCall.approvalEventId,
          },
          onApprove,
          toolCall,
          contentGate,
          allowedDecisions:
            contentGate.status === 'ready'
              ? contentGate.allowedDecisions
              : toolCall.allowedDecisions,
          summary,
          details,
        }}
      />
    </div>
  );
}

/**
 * The row's expand/collapse choice: `null` until the user toggles it, so the
 * row follows its own default. A toggle on a pending request is remembered
 * by request, so it survives the strip card becoming the transcript row (a
 * different component instance).
 */
export function useRememberedApprovalToggle(
  toolCall: ToolCallData,
): [boolean | null, (expanded: boolean) => void] {
  const toggleKey =
    toolCall.needsApproval && toolCall.approvalId
      ? `${toolCall.approvalThreadId ?? ''}:${toolCall.approvalId}`
      : undefined;
  // Only a request still awaiting its answer restores a remembered toggle:
  // a call that went on to fail (or settle at all) opens collapsed, like
  // every other settled row, even if its approval card had been expanded.
  const [userExpanded, setUserExpanded] = useState<boolean | null>(() =>
    toggleKey && isToolCallAwaitingApproval(toolCall)
      ? (approvalToggles.get(toggleKey) ?? null)
      : null,
  );
  const setExpanded = (expanded: boolean) => {
    setUserExpanded(expanded);
    if (toggleKey) rememberToggle(toggleKey, expanded);
  };
  return [userExpanded, setExpanded];
}

/** Remembered expand/collapse choices on pending requests, by request. */
const approvalToggles = new Map<string, boolean>();
const MAX_REMEMBERED_TOGGLES = 100;

function rememberToggle(key: string, expanded: boolean): void {
  approvalToggles.delete(key);
  approvalToggles.set(key, expanded);
  if (approvalToggles.size > MAX_REMEMBERED_TOGGLES) {
    const oldest = approvalToggles.keys().next().value;
    if (oldest !== undefined) approvalToggles.delete(oldest);
  }
}
