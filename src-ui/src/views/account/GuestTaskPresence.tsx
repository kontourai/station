import { useState } from 'react';
import { Button } from '../../components/Button';
import { Dialog } from '../../components/Dialog';
import { CheckGlyph, PeopleGlyph } from '../../components/icons/Glyph';
import { RoomAvatar } from '../../components/room/RoomAvatar';
import { StatusChip } from '../../components/StatusChip';
import { useIsMobile } from '../../hooks/useIsMobile';
import type { GuestPresenceView } from './guest-task-presence';
import './GuestTaskPresence.css';

export function GuestTaskPresence({ view }: { view: GuestPresenceView }) {
  const [open, setOpen] = useState(false);
  const {
    roster: { people, canPublish, selfLabel },
    visible,
    pending,
  } = view;
  const count = people.length;
  const compact = useIsMobile();
  const label = count
    ? `Here now · ${count}`
    : visible
      ? 'Visible here'
      : 'Show me here';
  return (
    <>
      <Button
        variant="ghost"
        className="guest-presence__trigger"
        aria-haspopup="dialog"
        aria-label={visible && count ? `${label}, visible here` : label}
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span className="guest-presence__summary" aria-hidden="true">
          {compact || (!count && !visible) ? (
            <PeopleGlyph />
          ) : (
            people
              .slice(0, 3)
              .map((person) => (
                <RoomAvatar key={person.key} name={person.label} />
              ))
          )}
          {compact ? count || null : label}
        </span>
        {visible && <CheckGlyph />}
      </Button>
      {open && (
        <Dialog
          size="sm"
          title="Here now"
          closeLabel="Close presence"
          onClose={() => setOpen(false)}
          subtitle="Visible to people who can open this shared Task."
          footer={
            canPublish ? (
              <Button
                className="guest-presence__action"
                variant={visible ? 'secondary' : 'primary'}
                pending={!!pending}
                pendingLabel={pending === 'hide' ? 'Hiding…' : 'Showing…'}
                disabled={!!pending}
                onClick={visible ? view.hide : view.show}
              >
                {visible ? 'Hide me' : 'Show me here'}
              </Button>
            ) : undefined
          }
        >
          <div className="content-stack">
            {count > 0 && (
              <ul
                className="guest-presence__people"
                aria-label="Other participants"
              >
                {people.map((person) => (
                  <li key={person.key}>
                    <RoomAvatar name={person.label} />
                    {person.label}
                  </li>
                ))}
              </ul>
            )}
            {canPublish && selfLabel && (
              <div className="guest-presence__self">
                <RoomAvatar name={selfLabel} />
                <span>{selfLabel} · You</span>
                <StatusChip
                  role="status"
                  tone={visible ? 'positive' : 'neutral'}
                >
                  {visible ? 'Visible here' : 'Hidden'}
                </StatusChip>
              </div>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}
