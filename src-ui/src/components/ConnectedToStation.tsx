/**
 * ConnectedToStation: what a device shows right after it connects, in the same
 * column and card as the connect screen it follows. It says whose Station this
 * is now and, in the sentence whoever added it read, what it may do there, so a
 * device that was paired by someone else's click is never left showing nothing.
 *
 * What the device may do comes from the one access table in
 * `@kontourai/station-connect`, read for what the Station resolved for this
 * device (its effective scope and owner standing), not for the raw grant. A
 * level that table does not describe shows its name alone, and a Station that
 * did not say gets only what the grant itself bounds.
 */

import {
  describeConnectedAccess,
  describeDevicePowers,
  type PairedDeviceSummary,
} from '@kontourai/station-connect';
import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { PAIRING_SCOPE_PRESETS } from '@kontourai/station-contracts/environment-security';
import { useState } from 'react';
import { Button } from './Button';
import { RememberDevice } from './RememberDevice';

const ALERT_SETTINGS = '/settings?view=alerts';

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
  // With only the grant known, its person's group may take the elevated part
  // away, so that part is only a "may", and nothing is denied either.
  const unsure = access.mayAlso !== undefined;
  const powers =
    describeDevicePowers(
      unsure
        ? PAIRING_SCOPE_PRESETS.standard.join(' ')
        : (paired.access?.effectiveScope ?? paired.scope),
      {
        managesDevices: paired.access?.ownerStanding === true,
        subject: currentDeviceNoun().sentenceStart,
        limits: !unsure,
      },
    ) ?? `Access: ${access.level}.`;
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
        <p className="connected-to-station__powers">
          {powers}
          {unsure
            ? ' It may also run commands directly and skip approvals, if its person’s group allows it.'
            : null}
        </p>
        {access.limitedFrom ? (
          <p className="connected-to-station__limit">
            Limited by its person’s group (asked for {access.limitedFrom}).
          </p>
        ) : null}
        {tabAccess && <RememberDevice onSaving={setSaving} />}
        <Button
          variant="primary"
          className="guided-connect__action guided-connect__action--primary"
          disabled={saving}
          onClick={onOpen}
        >
          Open Station
        </Button>
        <Button
          variant="ghost"
          tone="link"
          disabled={saving}
          onClick={() => {
            window.history.replaceState(null, '', ALERT_SETTINGS);
            onOpen();
          }}
        >
          Choose when to be told an agent needs you
        </Button>
      </div>
    </div>
  );
}
