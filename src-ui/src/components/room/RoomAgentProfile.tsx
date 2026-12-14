import { type ReactNode, useState } from 'react';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import type { Profile } from './RoomAgentProfileDetails';
import { RoomAvatar } from './RoomAvatar';
import './RoomAgentProfile.css';

const loadProfile = () => import('./RoomAgentProfileDetails');

export function RoomAgentProfile({
  name,
  children,
  onViewWork,
  ...profile
}: Profile & { name: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        className="room-agent-profile-trigger"
        aria-label={`View profile for ${name}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {children ?? <RoomAvatar name={name} agent />}
      </Button>
      {open && (
        <Dialog
          title="Agent profile"
          size="sm"
          closeLabel="Close agent profile"
          onClose={() => setOpen(false)}
        >
          <LazyBoundary
            load={loadProfile}
            componentProps={{
              ...profile,
              onViewWork:
                onViewWork &&
                (() => {
                  setOpen(false);
                  onViewWork();
                }),
            }}
            surface={{ id: 'room-agent-profile', label: 'agent profile' }}
            pending={<SkeletonBlock label="Loading agent profile" />}
            shareAcrossMounts
          />
        </Dialog>
      )}
    </>
  );
}
