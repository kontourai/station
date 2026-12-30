import { useCallback } from 'react';
import { useToast } from '../contexts/ToastContext';
import { copyToClipboard } from '../lib/clipboard';

/**
 * The toast half of archive#3341's copy affordance, shared by the two surfaces
 * that report a copy through a toast rather than an inline label (the chat
 * transcript's per-message copy and Monitoring's tool-result copy). Both wrote
 * "Copied to clipboard" unconditionally; a single hook keeps the success and
 * failure sentences from drifting apart the next time one of them is edited.
 */

export const COPY_TOAST_SUCCESS = 'Copied to clipboard';
export const COPY_TOAST_FAILURE = "Couldn't copy to the clipboard";

export function useCopyToClipboardToast(
  optional = false,
): (text: string) => Promise<boolean> {
  const showToast = useToast(true)?.showToast;
  if (!optional && !showToast)
    throw new Error(
      'useCopyToClipboardToast must be used within ToastProvider',
    );
  return useCallback(
    async (text: string) => {
      const copied = await copyToClipboard(text);
      showToast?.(copied ? COPY_TOAST_SUCCESS : COPY_TOAST_FAILURE, {
        tone: copied ? 'success' : 'error',
      });
      return copied;
    },
    [showToast],
  );
}
