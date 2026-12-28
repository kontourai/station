import { type MouseEvent, useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { IconButton } from '../../components/IconButton';
import { SearchGlyph } from '../../components/icons/Glyph';
import { LazyBoundary, MissingPart } from '../../components/LazyBoundary';
import { SkeletonBlock } from '../../components/state';

const loadSearch = () =>
  import('../../components/search/WorkspaceSearchPalette');

/** The preview shell handles the cancelable request when mounted. The standard Project dialog owns the fallback. */
export function ProjectSearch({
  slug,
  compact,
}: {
  slug: string;
  compact?: boolean;
}) {
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const [query, setQuery] = useState('');
  const dialog = {
    title: 'Search project',
    closeLabel: 'Close search',
    onClose: () => setTrigger(null),
    returnFocusTarget: trigger,
  };
  function open(event: MouseEvent<HTMLButtonElement>) {
    const request = new CustomEvent('open-project-search', {
      cancelable: true,
      detail: { projectId: slug, trigger: event.currentTarget },
    });
    if (window.dispatchEvent(request)) setTrigger(event.currentTarget);
  }
  return (
    <>
      {compact ? (
        <IconButton aria-label="Search project" onClick={open}>
          <SearchGlyph />
        </IconButton>
      ) : (
        <Button onClick={open}>
          <SearchGlyph /> Search
        </Button>
      )}
      {trigger && (
        <LazyBoundary
          load={loadSearch}
          componentProps={{
            projectId: slug,
            query,
            onQueryChange: setQuery,
            onClose: dialog.onClose,
            returnFocusTarget: trigger,
          }}
          pending={
            <Dialog {...dialog}>
              <SkeletonBlock label="Opening search" />
            </Dialog>
          }
          unavailable={(retry, gone) => (
            <Dialog {...dialog}>
              <MissingPart
                title="Search unavailable"
                gone={gone}
                onRetry={retry}
              />
            </Dialog>
          )}
        />
      )}
    </>
  );
}
