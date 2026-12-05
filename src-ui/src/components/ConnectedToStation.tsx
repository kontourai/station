/**
 * ConnectedToStation: what a device shows right after it connects, in the same
 * column and card as the connect screen it follows. It says whose Station this
 * is now, what this device may do there, and where the Station's people can
 * change it, so a device that was paired by someone else's click is never left
 * showing nothing.
 *
 * What the device may do comes from the one access table in
 * `@kontourai/station-connect`; a level that table does not describe shows its
 * name alone.
 */

import {
  accessLevelCannot,
  describeAccessLevel,
  describeDeviceScope,
  type PairedDeviceSummary,
} from '@kontourai/station-connect';
import { Button } from './Button';

export function ConnectedToStation({
  paired,
  stationName,
  onOpen,
}: {
  paired: PairedDeviceSummary;
  /** The Station's own name when this device already knows one. */
  stationName?: string;
  onOpen: () => void;
}) {
  const station = stationName?.trim() || 'the Station';
  const level = describeAccessLevel(paired.scope);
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
        This device stays signed in until you remove it from {station}.
      </p>
      <div className="guided-connect__card">
        <dl className="connected-to-station__facts">
          <div>
            <dt>This device</dt>
            <dd>{paired.deviceName}</dd>
          </div>
          <div>
            <dt>Access</dt>
            <dd>{level?.label ?? describeDeviceScope(paired.scope)}</dd>
          </div>
          {level ? (
            <>
              <div>
                <dt>Can</dt>
                <dd>{level.can}</dd>
              </div>
              <div>
                <dt>Can’t</dt>
                <dd>{accessLevelCannot(level, stationName)}</dd>
              </div>
            </>
          ) : null}
          <div>
            <dt>Reaches it via</dt>
            <dd>
              <code>{reachedVia}</code>
            </dd>
          </div>
        </dl>
        <p className="guided-connect__footer">
          Someone on {station} can change this or remove the device in Station ›
          Devices with access.
        </p>
        <Button
          variant="primary"
          className="guided-connect__action guided-connect__action--primary"
          onClick={onOpen}
        >
          Open Station
        </Button>
      </div>
    </div>
  );
}
