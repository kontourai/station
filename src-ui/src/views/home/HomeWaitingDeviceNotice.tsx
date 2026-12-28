import { AttachedNotice } from '../../components/state/AttachedNotice';
import { Empty } from '../../components/state/Empty';
import './HomeWaitingDeviceNotice.css';

export default function SidebarWaitingDeviceRow() {
  return (
    <Empty
      variant="compact"
      mark="glyph"
      label="This device isn’t set up as yours yet"
      description="If this is your Station, confirm it on the computer Station runs on, in Manage Station › Devices with access."
    />
  );
}

/**
 * RD-2: a device the owner has not confirmed acts as itself and sees none of
 * the owner's work. Home says so at the top, and what helps. Loaded only while
 * such a device is signed in, so the start package carries none of it.
 */
export function HomeWaitingDeviceNotice() {
  return (
    <div className="home-waiting-device-notice">
      <AttachedNotice
        notice={{
          tone: 'info',
          text: 'This device isn’t set up as yours yet.',
          detail:
            'If this is your Station, confirm it on its computer in Manage Station › Devices with access. If you’re a guest, ask the owner to connect it.',
        }}
      />
    </div>
  );
}
