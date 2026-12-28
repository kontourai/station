import { useRegistryLayoutActionMutation } from '@kontourai/station-sdk';
import { useState } from 'react';
import { Button } from '../components/Button';
import { InlineLink } from '../components/InlineLink';
import { ResponsiveSurfaceActions } from '../components/ResponsiveDialogSurface';
import { AttachedNotice } from '../components/state/AttachedNotice';
import {
  describeFailedAction,
  describeStationFailure,
} from '../utils/stationFailure';
import './TurnOnLayout.css';
import { usePluginManagementAuthority } from '../views/plugin-management/usePluginManagementAuthority';

/**
 * Turns a layout on again from a pane it switched off: Browse layouts' Enable.
 * The pane comes back by itself when Station announces the change.
 *
 * The layout catalog is the operator's (authority model E-3), so only the
 * operator, or one of their own devices, is offered it; anyone else, and
 * anyone while that answer is still unknown, sees the pane's explanation alone.
 */
export function TurnOnLayout({
  layout,
}: {
  layout: { id: string; name: string };
}) {
  const action = useRegistryLayoutActionMutation();
  const [tries, setTries] = useState(0);
  if (usePluginManagementAuthority() !== true) return null;
  return (
    <div className="turn-on-layout">
      <ResponsiveSurfaceActions>
        <Button
          pending={action.isPending}
          onClick={() => {
            setTries((count) => (action.error ? count + 1 : 1));
            action.mutate({ id: layout.id, action: 'enable' });
          }}
        >
          Turn on {layout.name}
        </Button>
      </ResponsiveSurfaceActions>
      <AttachedNotice
        place="over"
        notice={
          action.error
            ? {
                tone: 'warning',
                text: describeFailedAction(
                  `${layout.name} wasn’t turned on.`,
                  describeStationFailure(action.error),
                ),
                attempt: tries,
              }
            : null
        }
      />
    </div>
  );
}

/** Why a pane is off, with the way to its app for whoever can turn it on. */
export function TurnedOffReason({
  reasonLabel,
  turnedOff,
}: {
  reasonLabel: string;
  turnedOff?: { app?: string };
}) {
  const canManage = usePluginManagementAuthority() === true;
  if (!turnedOff?.app || !canManage) return <>{reasonLabel}</>;
  return (
    <>
      You can turn it on in{' '}
      <InlineLink to={`/apps/library/${encodeURIComponent(turnedOff.app)}`}>
        Apps › Library
      </InlineLink>
      .
    </>
  );
}
