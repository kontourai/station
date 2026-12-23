import { type ReactNode, useState } from 'react';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import { LazyBoundary } from '../LazyBoundary';
import { SkeletonBlock } from '../state';
import type { Profile } from './RoomAgentProfileDetails';
import './RoomAgentProfile.css';

const loadProfile = () => import('./RoomAgentProfileDetails');

export function AgentProfileTrigger({
  name,
  children,
  onViewWork,
  onMessage,
  onInvite,
  onAssign,
  ...profile
}: Profile & { name: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const closing = (action: (() => void) | undefined) =>
    action &&
    (() => {
      setOpen(false);
      action();
    });
  return (
    <>
      <Button
        variant="ghost"
        className="room-agent-profile-trigger"
        aria-label={`View profile for ${name}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {children}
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
              onViewWork: closing(onViewWork),
              onMessage: closing(onMessage),
              onInvite: closing(onInvite),
              onAssign: closing(onAssign),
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
