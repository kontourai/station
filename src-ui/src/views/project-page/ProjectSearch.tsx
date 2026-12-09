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
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  return (
    <>
      <Button
        onClick={(event) => {
          const request = new CustomEvent('open-project-search', {
            cancelable: true,
            detail: { projectId: slug, trigger: event.currentTarget },
          });
          if (window.dispatchEvent(request)) setOpen(true);
        }}
      >
        <SearchGlyph /> Search
      </Button>
      {open && (
        <LazyBoundary
          load={loadSearch}
          componentProps={{
            projectId: slug,
            query,
            onQueryChange: setQuery,
            onClose: () => setOpen(false),
          }}
          pending={
            <Dialog
              title="Search project"
              closeLabel="Close search"
              onClose={() => setOpen(false)}
            >
              <SkeletonBlock label="Opening search" />
            </Dialog>
          }
          unavailable={(retry) => (
            <Dialog
              title="Search project"
              closeLabel="Close search"
              onClose={() => setOpen(false)}
            >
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
