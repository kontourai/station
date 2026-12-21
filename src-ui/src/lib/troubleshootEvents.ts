/**
 * Support entry points dispatch window events. The hosts under
 * `DeferredAppOverlays` open a troubleshooting conversation or a report dialog.
 * TroubleshootHost converts error facts into a sanitized, bounded seed.
 */

export const OPEN_TROUBLESHOOT_EVENT = 'station:open-troubleshoot';

/** What an error surface knows about the failure it shows. */
export interface TroubleshootRequest {
  /** A short machine code: an HTTP status, a runtime error code, a pane state. */
  code?: string | number;
  /** The error message the person saw. Only its first line is used. */
  message?: string;
  /** The conversation a failed turn or rated reply belongs to. */
  conversationId?: string;
  /** The failed or rated turn, when known. */
  turnId?: string;
}

export function requestTroubleshoot(request?: TroubleshootRequest): void {
  window.dispatchEvent(
    new CustomEvent<TroubleshootRequest | undefined>(OPEN_TROUBLESHOOT_EVENT, {
      detail: request,
    }),
  );
}

export const OPEN_REPORT_PROBLEM_EVENT = 'station:open-report-problem';

export function requestReportProblem(): void {
  window.dispatchEvent(new CustomEvent(OPEN_REPORT_PROBLEM_EVENT));
}
