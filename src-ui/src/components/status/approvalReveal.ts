/**
 * Getting the user to a pending approval's own card, wherever it is.
 *
 * Two surfaces point at approvals: the chat pane's status pill (this chat's
 * requests) and the app-wide "Approval needed" queue (every request). A card
 * can be on screen, scrolled out of view, or not mounted at all (a long
 * transcript virtualizes its rows), so a jump asks the transcript that owns
 * the request to bring its row in (`REVEAL_APPROVAL_EVENT`, handled by
 * `ChatMessageList`), then focuses the card's first decision button.
 */
export const REVEAL_APPROVAL_EVENT = 'station:reveal-approval';

export interface RevealApprovalDetail {
  requestId: string;
  /** The request's thread, when known; request ids are already unique. */
  threadId?: string;
}

export interface RevealApprovalEventDetail extends RevealApprovalDetail {
  mountedCard?: HTMLElement;
  /** Set by the owning transcript so it can position the control without scrolling its ancestors. */
  positionTarget?: (target: HTMLElement) => void;
}

function requestReveal(
  detail: RevealApprovalDetail,
  mountedCard?: HTMLElement,
): RevealApprovalEventDetail {
  const reveal: RevealApprovalEventDetail = { ...detail, mountedCard };
  window.dispatchEvent(
    new CustomEvent(REVEAL_APPROVAL_EVENT, { detail: reveal }),
  );
  return reveal;
}

function cardFor(
  root: ParentNode,
  { requestId, threadId }: RevealApprovalDetail,
): HTMLElement | undefined {
  return Array.from(
    root.querySelectorAll<HTMLElement>('[data-approval-id]'),
  ).find(
    (element) =>
      element.dataset.approvalId === requestId &&
      (threadId === undefined || element.dataset.approvalThread === threadId),
  );
}

/** Mounted and laid out (a hidden or collapsed card has no box). */
function isRendered(element: HTMLElement): boolean {
  const box = element.getBoundingClientRect();
  return box.width > 0 && box.height > 0;
}

function focusCard(
  card: HTMLElement,
  reveal: RevealApprovalEventDetail,
): boolean {
  const sheetTrigger = card.querySelector<HTMLButtonElement>(
    '.request-sheet-trigger:not(:disabled)',
  );
  const decisions = card.querySelector('.approval-decision-row');
  const decisionButton =
    decisions?.querySelector<HTMLButtonElement>(
      'button.button--primary:not(:disabled)',
    ) ?? decisions?.querySelector<HTMLButtonElement>('button:not(:disabled)');
  const target = sheetTrigger ?? decisionButton;
  if (!target) return false;

  if (reveal.positionTarget) reveal.positionTarget(target);
  else card.scrollIntoView?.({ block: 'nearest' });

  if (sheetTrigger) sheetTrigger.click();
  else target.focus({ preventScroll: true });
  return true;
}

async function waitForApprovalControls(
  root: ParentNode,
  reveal: RevealApprovalEventDetail,
): Promise<boolean> {
  // Allow for Suspense to commit before the transcript releases its pinned row.
  const deadline = performance.now() + 450;
  do {
    const card = cardFor(root, reveal);
    if (card && isRendered(card) && focusCard(card, reveal)) return true;
    await new Promise((resolve) => setTimeout(resolve, 16));
  } while (performance.now() < deadline);
  return false;
}

/** Bring the request's row into view and activate its decision controls. */
export function revealApprovalCard(
  detail: RevealApprovalDetail,
  root: ParentNode = document,
): Promise<boolean> {
  const present = cardFor(root, detail);
  return waitForApprovalControls(
    root,
    requestReveal(detail, present && isRendered(present) ? present : undefined),
  );
}

// ── Which threads' approvals a visible chat pane is presenting ─────────────
// A chat pane that shows its own approval in its status pill claims that
// chat's threads, so the app-wide queue does not float a second copy of the
// same decision over the pane (it used to sit on the pane header's `…`).

const claims = new Map<symbol, readonly string[]>();
const listeners = new Set<() => void>();
let snapshot: ReadonlySet<string> = new Set();

function publish() {
  snapshot = new Set([...claims.values()].flat());
  for (const listener of listeners) listener();
}

export function claimApprovalThreads(threadIds: readonly string[]): () => void {
  const key = Symbol('approval-claim');
  claims.set(key, threadIds);
  publish();
  return () => {
    claims.delete(key);
    publish();
  };
}

export function subscribeApprovalClaims(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getApprovalClaims(): ReadonlySet<string> {
  return snapshot;
}

/** Wait for the controls of an already rendered card, if there is one. */
export function focusRenderedApprovalCard(
  detail: RevealApprovalDetail,
  root: ParentNode = document,
): Promise<boolean> | undefined {
  const card = cardFor(root, detail);
  if (!card || !isRendered(card)) return;
  return waitForApprovalControls(root, requestReveal(detail, card));
}

/** Ask the app-wide approval queue to open, listing every request. */
export const OPEN_APPROVAL_QUEUE_EVENT = 'station:open-approval-queue';
