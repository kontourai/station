/**
 * Getting the user to a pending approval's own card, wherever it is.
 *
 * The chat pane's status pill points at this chat's requests. A card can be on
 * screen, scrolled out of view, or not mounted at all (a long transcript
 * virtualizes its rows), so a jump asks the transcript that owns the request
 * to bring its row in (`REVEAL_APPROVAL_EVENT`, handled by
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
  /** Set by the provider when it opens the sheet for this request. */
  presentedInSheet?: boolean;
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
  if (
    !target &&
    !reveal.presentedInSheet &&
    !card.querySelector('[data-approval-controls="omitted"]')
  )
    return false;

  if (reveal.positionTarget) reveal.positionTarget(target ?? card);
  else card.scrollIntoView?.({ block: 'nearest' });

  if (!reveal.presentedInSheet) {
    if (sheetTrigger) sheetTrigger.click();
    else target?.focus({ preventScroll: true });
  }
  return true;
}

let activeReveal: AbortController | undefined;

async function waitForApprovalControls(
  root: ParentNode,
  detail: RevealApprovalDetail,
  mountedCard: HTMLElement | undefined,
  ownerSignal?: AbortSignal,
): Promise<boolean | undefined> {
  if (ownerSignal?.aborted) return;
  activeReveal?.abort();
  const controller = new AbortController();
  activeReveal = controller;
  const cancel = () => controller.abort();
  ownerSignal?.addEventListener('abort', cancel, { once: true });
  const deadline = performance.now() + 450;
  try {
    const reveal = requestReveal(detail, mountedCard);
    return await new Promise<boolean | undefined>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stop = () => {
        clearTimeout(timer);
        document.removeEventListener('focusin', cancel);
        controller.signal.removeEventListener('abort', abort);
      };
      const abort = () => {
        stop();
        resolve(undefined);
      };
      const check = () => {
        // Focusing a decision or opening a sheet can itself move focus.
        document.removeEventListener('focusin', cancel);
        try {
          if (mountedCard && !mountedCard.isConnected) return abort();
          const card = cardFor(root, reveal);
          if (
            (card && isRendered(card) && focusCard(card, reveal)) ||
            reveal.presentedInSheet
          ) {
            stop();
            resolve(true);
            return;
          }
          const remaining = deadline - performance.now();
          if (remaining <= 0) {
            stop();
            resolve(false);
            return;
          }
          document.addEventListener('focusin', cancel);
          timer = setTimeout(check, Math.min(16, remaining));
        } catch (error) {
          stop();
          reject(error);
        }
      };
      if (controller.signal.aborted) return abort();
      controller.signal.addEventListener('abort', abort, { once: true });
      check();
    });
  } finally {
    ownerSignal?.removeEventListener('abort', cancel);
    if (activeReveal === controller) activeReveal = undefined;
  }
}

/**
 * Bring the request into view. False: its card can't be shown; undefined means
 * the reveal was interrupted.
 */
export function revealApprovalCard(
  detail: RevealApprovalDetail,
  root: ParentNode = document,
  signal?: AbortSignal,
): Promise<boolean | undefined> {
  const present = cardFor(root, detail);
  return waitForApprovalControls(
    root,
    detail,
    present && isRendered(present) ? present : undefined,
    signal,
  );
}

/**
 * The person asked to go to the chat that wants this approval. A chat dock
 * showing that chat under a cover (the phone's Chats list) uncovers it; the
 * request's card is then brought into view.
 */
export const OPEN_APPROVAL_CHAT_EVENT = 'station:open-approval-chat';

/** Uncover the chat that wants `detail`'s request, then reveal its card. */
export function openApprovalChat(
  detail: RevealApprovalDetail,
): Promise<boolean | undefined> {
  // No document, no chat to uncover (a toast built outside a browser).
  if (typeof window === 'undefined') return Promise.resolve(undefined);
  window.dispatchEvent(
    new CustomEvent<RevealApprovalDetail>(OPEN_APPROVAL_CHAT_EVENT, {
      detail,
    }),
  );
  return revealApprovalCard(detail);
}
