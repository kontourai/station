/** The browser gives a site only so much room; nothing was written. */
export function storageIsFull(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'QuotaExceededError';
}

/** For a box whose text is only in this window. */
export const TEXT_HAS_NO_ROOM = {
  tone: 'warning',
  text: 'Storage on this device is full. A reload would lose this text.',
  detail: 'Delete some under Saved drafts in any chat.',
} as const;
