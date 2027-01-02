import type { DataFolderDisclosure } from '@kontourai/station-contracts/system-status';
import { useEffect } from 'react';
import {
  BANNER_IDS,
  BANNER_PRIORITY,
  bannerStore,
} from '../../contexts/banner-store';

const IN_IT = 'Your chats, settings and saved keys are in it';
const AS_YOU =
  'Whoever uses that account can read them and sign in to this Station as you.';
const OPEN = 'Other accounts on Station’s computer can open its data folder.';

/** What is wrong, and what that means or what helps. */
const SAYS: Record<
  DataFolderDisclosure['reason'],
  (name: string) => readonly [string, string]
> = {
  keys: (name) => [
    `Your saved keys are in a folder that belongs to ${name}.`,
    AS_YOU,
  ],
  someone: (name) => [
    `Station’s data folder belongs to ${name}.`,
    `${IN_IT}. ${AS_YOU}`,
  ],
  network: () => [
    'Station’s data folder is on a network drive.',
    'Station can’t check who can open it there, and your chats can be damaged. A folder on Station’s own computer is safer.',
  ],
  drive: () => [
    'Station’s data folder is on a drive that can’t keep others out.',
    `${IN_IT}. Whoever can use the drive can read them. A folder on another drive is safer.`,
  ],
  owner: () => [
    OPEN,
    `${IN_IT}. Station couldn’t close it, because it belongs to another account. Make it yours; Station closes it at its next start.`,
  ],
  refused: () => [
    OPEN,
    `${IN_IT}, and Station couldn’t close it. Check who may open it; Station tries again at its next start.`,
  ],
  unsure: () => [
    'Station couldn’t verify who can open its data folder.',
    `${IN_IT}. Station looks again by itself.`,
  ],
  others: () => [
    '',
    'They stay as they are. Whoever uses such an account can read and change them.',
  ],
};

/** What `DataFolderBannerSource` shows, loaded only once there is something to say. */
export default function DataFolderNotice({
  folder,
  onHide,
}: {
  folder: DataFolderDisclosure;
  onHide?: () => void;
}) {
  const { reason, path, others } = folder;
  const name = folder.name ?? 'another account';
  const theirs =
    others &&
    `${others.files ?? 'Some'} files or folders in Station’s data folder belong to ${others.name ?? 'other accounts'}.${others.changed ? ' Closing the folder changed who may open one of them.' : ''}`;
  useEffect(() => {
    const [message, detail] = SAYS[reason](name);
    bannerStore.present({
      id: BANNER_IDS.dataFolder,
      priority: BANNER_PRIORITY.setup,
      tone: 'warning',
      badge: 'Data folder',
      dismissible: false,
      message: reason === 'others' ? (theirs ?? '') : message,
      // Beside something bigger, never instead of it.
      detail: reason !== 'others' && theirs ? `${detail} ${theirs}` : detail,
      more: others?.changed ? `${path}\n${others.changed}` : path,
      actions: onHide
        ? [{ label: 'Hide until it changes', onClick: onHide }]
        : [],
    });
    return () => bannerStore.clear(BANNER_IDS.dataFolder);
  }, [reason, path, name, theirs, others?.changed, onHide]);
  return null;
}
