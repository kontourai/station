import { deriveShareUiOrigin } from '../utils/shareUiOrigin';
import { useCopyToClipboardToast } from './useCopyToClipboardToast';

/** Only canonical paths for items that can be reopened on this Station. */
export function rowLinkUrl(path: string | null) {
  if (!path || path.endsWith('/.') || path.endsWith('/..')) return null;
  const ui = deriveShareUiOrigin(window.location.origin);
  return ui.verified ? ui.origin + path : null;
}

export function useRowLinkActions() {
  const copy = useCopyToClipboardToast(true);
  return (path: string | null) => {
    const url = rowLinkUrl(path);
    if (!url) return [];
    return [
      {
        key: 'open-tab',
        label: 'Open in a new tab',
        onSelect: () => {
          window.open(url, '_blank', 'noopener,noreferrer');
        },
      },
      {
        key: 'copy-link',
        label: 'Copy link',
        onSelect: () => void copy(url),
      },
    ];
  };
}
