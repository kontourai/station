import {
  captureReturnFocus,
  restoreReturnFocus,
} from '@kontourai/station-shared/return-focus';
import {
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { KERNEL_RESERVED_SHORTCUTS } from '../contexts/kernelReservedShortcuts';
import { useKeyboardShortcut } from '../hooks/useKeyboardShortcut';
import { useSurfaceVisibilityFlags } from '../hooks/useSurfaceVisibilityFlags';
import { useLocale } from '../i18n/LocaleContext';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { LazyBoundary } from './LazyBoundary';
import { ErrorState, SkeletonBlock } from './state';

const loadCommandPalette = () => import('./CommandPalette');

export type PaletteRequest = {
  projectId?: string;
  messagesOnly: boolean;
  query: string;
};

export function CommandPaletteHost() {
  const locale = useLocale();
  const [request, setRequest] = useState<PaletteRequest | null>();
  const returnFocusRef = useRef<HTMLElement[]>([]);
  const globalFind = useSurfaceVisibilityFlags().has('global-find');
  const openPalette = useCallback(
    (event?: Event) => {
      const detail = event instanceof CustomEvent ? event.detail : undefined;
      const projectId = detail?.projectId;
      if (projectId && !globalFind) return;
      if (projectId) event?.preventDefault();
      const messagesOnly = event?.type === 'open-message-search';
      const trigger =
        detail?.trigger instanceof HTMLElement ? detail.trigger : null;
      returnFocusRef.current = captureReturnFocus(trigger);
      setRequest({
        projectId,
        messagesOnly,
        query:
          messagesOnly && typeof detail?.query === 'string' ? detail.query : '',
      });
    },
    [globalFind],
  );

  const { id, binding } = KERNEL_RESERVED_SHORTCUTS.commandPalette;
  useKeyboardShortcut(
    id,
    binding.key,
    [...binding.modifiers],
    'Open command palette',
    () => openPalette(),
  );

  // The toolbar can dispatch its opener as soon as the shell paints.
  useLayoutEffect(() => {
    const events = [
      'open-command-palette',
      'open-project-search',
      'open-message-search',
    ];
    for (const event of events) window.addEventListener(event, openPalette);
    return () => {
      for (const event of events)
        window.removeEventListener(event, openPalette);
    };
  }, [openPalette]);

  const close = useCallback(() => {
    const opener = returnFocusRef.current;
    returnFocusRef.current = [];
    if (opener.length) restoreReturnFocus(opener);
    setRequest(null);
  }, []);

  if (request === undefined) return null;
  const frame = (children: ReactNode) => (
    <Dialog
      title={locale.ui('Search or run a command')}
      closeLabel={locale.ui('Close search')}
      historyMode="none"
      onClose={close}
    >
      {children}
    </Dialog>
  );
  return (
    <LazyBoundary
      load={loadCommandPalette}
      componentProps={{ request, onClose: close }}
      pending={
        request &&
        frame(<SkeletonBlock count={1} label={locale.ui('Opening search')} />)
      }
      unavailable={(retry) =>
        request &&
        frame(
          <ErrorState
            title={locale.ui("Couldn't load search")}
            action={
              <Button {...locale.textProps} onClick={retry}>
                {locale.ui('Retry')}
              </Button>
            }
          />,
        )
      }
    />
  );
}
