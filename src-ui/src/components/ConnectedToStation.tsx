/**
 * ConnectedToStation: what a device shows right after it connects, in the same
 * column and card as the connect screen it follows. It says whose Station this
 * is now, what this device may do there, and where the Station's people can
 * change it, so a device that was paired by someone else's click is never left
 * showing nothing.
 *
 * What the device may do comes from the one access table in
 * `@kontourai/station-connect`, read for what the Station resolved for this
 * device (its effective scope and owner standing), not for the raw grant. A
 * level that table does not describe shows its name alone, and a Station that
 * did not say gets only what the grant itself bounds.
 */

import {
  describeConnectedAccess,
  type PairedDeviceSummary,
} from '@kontourai/station-connect';
import { useState } from 'react';
import { Button } from './Button';
import { RememberDevice } from './RememberDevice';

export function ConnectedToStation({
  paired,
  stationName,
  tabAccess = false,
  onOpen,
}: {
  paired: PairedDeviceSummary;
  /** The Station's own name when this device already knows one. */
  stationName?: string;
  tabAccess?: boolean;
  onOpen: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const station =
    stationName?.trim() || paired.access?.stationName?.trim() || 'the Station';
  const access = describeConnectedAccess({
    grantedScope: paired.scope,
    effectiveScope: paired.access?.effectiveScope,
    ownerStanding: paired.access?.ownerStanding,
  });
  let reachedVia = paired.endpoint;
  try {
    reachedVia = new URL(paired.endpoint).host;
  } catch {
    // An address that is not a URL is shown as it came.
  }
  return (
    <div className="guided-connect__inner connected-to-station">
      <img src="/favicon.png" alt="" className="guided-connect__logo" />
      <h1 className="guided-connect__title">Connected to {station}</h1>
      <p className="guided-connect__description">
        {tabAccess ? (
          'You’re signed in to this tab.'
        ) : (
          <>This device stays signed in until you remove it from {station}.</>
        )}
      </p>
      <div className="guided-connect__card">
        <dl className="connected-to-station__facts">
          <div>
            <dt>This device</dt>
            <dd>{paired.deviceName}</dd>
          </div>
          <div>
            <dt>Access</dt>
            <dd>
              {access.level}
              {access.limitedFrom ? (
                <small className="connected-to-station__limit">
                  Limited by its person’s group (asked for {access.limitedFrom}
                  ).
                </small>
              ) : null}
            </dd>
          </div>
          {access.can ? (
            <div>
              <dt>Can</dt>
              <dd>{access.can}</dd>
            </div>
          ) : null}
          {access.cannot ? (
            <div>
              <dt>Can’t</dt>
              <dd>{access.cannot}</dd>
            </div>
          ) : null}
          {access.mayAlso ? (
            <div>
              <dt>May also</dt>
              <dd>{access.mayAlso}</dd>
            </div>
          ) : null}
          <div>
            <dt>Reaches it via</dt>
            <dd>
              <code>{reachedVia}</code>
            </dd>
          </div>
        </dl>
        {tabAccess && <RememberDevice onSaving={setSaving} />}
        <p className="guided-connect__footer">
          Someone on {station} can change this or remove the device in Station ›
          Devices with access.
        </p>
        <Button
          variant="primary"
          className="guided-connect__action guided-connect__action--primary"
          disabled={saving}
          onClick={onOpen}
        >
          Open Station
        </Button>
      </div>
    </div>
  );
}
