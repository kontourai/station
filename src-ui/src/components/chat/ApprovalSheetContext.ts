import { toolRequestNeedsPerson } from '@kontourai/station-shared/tool-request-preview';
import { createContext, useContext } from 'react';
import type { PendingApprovalRequest } from '../../hooks/orchestration/pendingRequestRows';
import type { RevealApprovalDetail } from '../status/approvalReveal';

export const ApprovalSheetContext = createContext<{
  apiBase?: string;
  insideSheet: boolean;
  review?: {
    first: (RevealApprovalDetail & { requestEventId?: string }) | undefined;
    approvalCount: number;
    requiresIndividualApproval: typeof requiresIndividualApproval;
  };
  show(request: RevealApprovalDetail): boolean;
  check(request: RevealApprovalDetail): Promise<'pending' | 'already-settled'>;
} | null>(null);

export function useApprovalSheet() {
  return useContext(ApprovalSheetContext);
}

export function requiresIndividualApproval(
  request: Pick<
    PendingApprovalRequest,
    'approvalToolName' | 'toolName' | 'toolKind' | 'approvalContentEvent'
  >,
) {
  return (
    Boolean(request.approvalContentEvent) ||
    toolRequestNeedsPerson(
      request.approvalToolName ?? request.toolName,
      request.toolKind,
    )
  );
}
