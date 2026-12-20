import { useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { SearchGlyph } from '../../components/icons/Glyph';
import { LazyBoundary } from '../../components/LazyBoundary';
import { ErrorState, SkeletonBlock } from '../../components/state';

const loadSearch = () =>
  import('../../components/search/WorkspaceSearchPalette');

/** The preview shell handles the cancelable request when mounted. The standard Project dialog owns the fallback. */
export function ProjectSearch({ slug }: { slug: string }) {
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const [query, setQuery] = useState('');
  const dialog = {
    title: 'Search project',
    closeLabel: 'Close search',
    onClose: () => setTrigger(null),
    returnFocusTarget: trigger,
  };
  return (
    <>
      <Button
        onClick={(event) => {
          const request = new CustomEvent('open-project-search', {
            cancelable: true,
            detail: { projectId: slug, trigger: event.currentTarget },
          });
          if (window.dispatchEvent(request)) setTrigger(event.currentTarget);
        }}
      >
        <SearchGlyph /> Search
      </Button>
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
          unavailable={(retry) => (
            <Dialog {...dialog}>
              <ErrorState
                title="Search unavailable"
                action={<Button onClick={retry}>Retry</Button>}
              />
            </Dialog>
          )}
        />
      )}
    </>
  );
}
