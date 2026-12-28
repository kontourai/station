import { useEffect } from 'react';
import { Dialog } from '../Dialog';
import { LazyBoundary, MissingPart } from '../LazyBoundary';
import { SkeletonBlock } from '../state';

const loadWhatsNew = () =>
  import('./WhatsNewDialog').then((module) => ({
    default: module.WhatsNewDialog,
  }));

export function PostUpdateChangelog({
  version,
  nativeApp,
  name,
  updatesOpen,
  paused = false,
  onClose,
}: {
  version: string | null;
  nativeApp: boolean;
  name: string;
  updatesOpen: boolean;
  paused?: boolean;
  onClose: () => void;
}) {
  useEffect(() => {
    if (updatesOpen) onClose();
  }, [updatesOpen, onClose]);
  if (!version || updatesOpen || paused) return null;
  const title = `${name} updated to ${version}`;
  return (
    <LazyBoundary
      load={loadWhatsNew}
      pending={
        <Dialog title={title} closeLabel="Close what’s new" onClose={onClose}>
          <SkeletonBlock count={1} label="Loading what’s new" />
        </Dialog>
      }
      unavailable={(retry, gone) => (
        <Dialog title={title} closeLabel="Close what’s new" onClose={onClose}>
          <MissingPart
            title="Couldn't load the changelog"
            retryLabel="Retry changelog"
            gone={gone}
            onRetry={retry}
          />
        </Dialog>
      )}
      componentProps={{
        version,
        nativeApp,
        title,
        onClose,
      }}
    />
  );
}
