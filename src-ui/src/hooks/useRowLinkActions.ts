import { rowLinkUrl } from '../utils/shareUiOrigin';
import { useCopyToClipboardToast } from './useCopyToClipboardToast';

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
