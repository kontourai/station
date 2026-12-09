import { useConnections } from '@kontourai/station-connect';
import type { ReactNode } from 'react';
import {
  useActiveStationName,
  useCachedStationStatus,
} from '../../hooks/useActiveStationName';
import { openConnectionsModal } from '../../lib/connectionModalEvents';
import { Button } from '../Button';
import { Dialog } from '../Dialog';

export default function StationDetailsDialog({
  children,
  showManage,
  onClose,
}: {
  children: ReactNode[];
  showManage: boolean;
  onClose: () => void;
}) {
  const { activeConnection, apiBase } = useConnections();
  const name = useActiveStationName();
  const build = useCachedStationStatus()?.build;
  return (
    <Dialog
      title="Station details"
      closeLabel="Close Station details"
      onClose={onClose}
      size="sm"
      footer={
        showManage && (
          <Button onClick={() => openConnectionsModal({ mode: 'list' })}>
            Manage Stations
          </Button>
        )
      }
    >
      <p>{name || 'Selected Station'}</p>
      <p className="station-condition__detail">
        {activeConnection?.url ?? apiBase}
      </p>
      {build?.shortSha && (
        <p className="station-condition__detail">
          {`Build ${build.channel ? `${build.channel} · ` : ''}${build.shortSha}`}
        </p>
      )}
      {children.length ? children : <p>No additional Station notices.</p>}
    </Dialog>
  );
}
