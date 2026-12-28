import { useConnections } from '@kontourai/station-connect';
import type { DataFolderDisclosure } from '@kontourai/station-contracts/system-status';
import { useSystemStatusForApiBaseQuery } from '@kontourai/station-sdk';
import { useEffect, useRef } from 'react';
import {
  BANNER_IDS,
  BANNER_PRIORITY,
  bannerStore,
} from '../../contexts/banner-store';
import { LazyBoundary } from '../LazyBoundary';
import { useWarningVisibility } from './hidden-warnings';

const loadNotice = () => import('./DataFolderNotice');

/** Stands in while the notice itself can't be loaded, so it has to be true for every reason. */
function PlainNotice({ path, onRetry }: { path: string; onRetry: () => void }) {
  const retry = useRef(onRetry);
  retry.current = onRetry;
  useEffect(() => {
    bannerStore.present({
      id: BANNER_IDS.dataFolder,
      priority: BANNER_PRIORITY.setup,
      tone: 'warning',
      badge: 'Data folder',
      dismissible: false,
      message: 'Station’s data folder may be open to others.',
      detail: 'Try again to see who can open it and what helps.',
      more: path,
      actions: [{ label: 'Try again', onClick: () => retry.current() }],
    });
    return () => bannerStore.clear(BANNER_IDS.dataFolder);
  }, [path]);
  return null;
}

/**
 * Tells the owner when other accounts can open Station's data folder. Station
 * closes it at every start, so this is said only when that didn't work, and
 * only then its sentences are loaded. Whether the warning is hidden, and that a
 * recovery forgets that, is decided here at every start.
 */
export function DataFolderBannerSource() {
  const { apiBase } = useConnections();
  const query = useSystemStatusForApiBaseQuery(apiBase);
  const known = query.isFetchedAfterMount && !query.isError;
  // A question that got no answer doesn't take back what this Station said.
  const last = useRef<{ apiBase: string; folder?: DataFolderDisclosure }>(null);
  if (known) last.current = { apiBase, folder: query.data?.dataFolder };
  const folder =
    last.current?.apiBase === apiBase ? last.current.folder : undefined;
  const others = folder?.others;
  const { hidden, onHide } = useWarningVisibility(
    BANNER_IDS.dataFolder,
    folder
      ? {
          label: 'Data folder open to other accounts',
          fingerprint: `${folder.reason}:${folder.path}:${folder.name ?? ''}:${others?.name ?? ''}:${others?.changed ?? ''}`,
        }
      : known
        ? null
        : undefined,
  );
  if (!folder || hidden) return null;
  return (
    <LazyBoundary
      load={loadNotice}
      shareAcrossMounts
      pending={null}
      componentProps={{ folder, onHide }}
      unavailable={(onRetry) => (
        <PlainNotice path={folder.path} onRetry={onRetry} />
      )}
    />
  );
}
