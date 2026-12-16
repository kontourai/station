import { useMemo } from 'react';
import type { OverflowAction } from '../components/ActionOverflowMenu';
import { GLOBAL_CONTEXT } from '../components/modals/new-chat-modal-utils';
import {
  PROMPT_LINKS_PREVIEW,
  promptLinkRefusal,
  promptLinkUrl,
} from '../lib/promptLink';
import { deriveShareUiOrigin } from '../utils/shareUiOrigin';
import { useCopyToClipboardToast } from './useCopyToClipboardToast';
import { useSurfaceVisibilityFlags } from './useSurfaceVisibilityFlags';

/**
 * A start composer's "Copy link to this draft" row. Empty while the Prompt
 * links preview is off. The link carries the text and the Project; the Agent,
 * the Model choice and attached files stay with this draft, so whoever opens
 * the link starts on their own choices.
 */
export function usePromptLinkActions(draft: {
  prompt: string;
  context: string;
}): OverflowAction[] {
  const enabled = useSurfaceVisibilityFlags().has(PROMPT_LINKS_PREVIEW);
  const copy = useCopyToClipboardToast(true);
  const { prompt, context } = draft;
  return useMemo(() => {
    if (!enabled) return [];
    const origin = deriveShareUiOrigin(window.location.origin);
    const refusal = origin.verified
      ? promptLinkRefusal(prompt)
      : 'Open Station in a browser to copy a link';
    const url = origin.verified
      ? promptLinkUrl(origin.origin, {
          prompt,
          ...(context !== GLOBAL_CONTEXT ? { projectSlug: context } : {}),
        })
      : null;
    return [
      {
        key: 'prompt-link',
        label: 'Copy link to this draft',
        disabled: !url,
        ...(refusal ? { disabledReason: refusal } : {}),
        onSelect: () => {
          if (url) void copy(url);
        },
      },
    ];
  }, [enabled, prompt, context, copy]);
}
