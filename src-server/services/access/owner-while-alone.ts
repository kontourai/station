/**
 * When a record can only be the owner's because nobody else is, or was, on this
 * Station. One answer for whatever older Stations left behind: automations,
 * and chats.
 *
 * Two questions, because they need different proof:
 * - `alone`: nobody else is here now, the owner refused no waiting device
 *   and they have not said a login is somebody else's, also if they removed
 *   its name since.
 * - `aloneSoFar`: and nothing says that anybody ever was: no device or guest,
 *   and no login that isn't on record as the owner's or this computer's own. A
 *   record of a phone that has been deleted could be anybody's who had access
 *   before, so only this makes it the owner's. Otherwise the owner is asked.
 */
import type { PairedDevice } from '@kontourai/station-contracts/environment-security';
import { DEVICE_IDENTITY_PROVIDER } from '../identity/identity-source.js';
import {
  deviceIsAnothers,
  deviceLogin,
  type LoginOwners,
  loginMayBeAnothers,
  recordedLogin,
  type StationPeopleSources,
  stationHasOtherPeople,
} from './station-people.js';

export interface OwnerWhileAloneFacts {
  readonly people: StationPeopleSources;
  readonly pairing: LoginOwners & {
    /** Removed devices included, for as long as their record is kept. */
    listDevices(): readonly PairedDevice[];
    unconfirmedDeviceIds(): readonly string[];
    otherPeopleSeen(): boolean;
    /** The owner said so of a login whose name they have removed since. */
    anothersLoginRemoved(): boolean;
    /** Every Tailscale login that anything here came under. */
    loginsHere(): readonly string[];
    /** Absent for a device that is gone or was removed. */
    deviceOwner(deviceId: string): { readonly kind: string } | undefined;
    /** The login a device came under, also once its record is deleted. */
    loginOfDevice(deviceId: string): string | undefined;
    isOperatorOwnedPrincipalId(principalId: string): boolean;
    /** Not once a list of devices was lost. */
    earlierDevicesKnown(): boolean;
  };
}

/** Who made something, as recorded before a device acted as its person. */
const DEVICE_RECORD = `human:${DEVICE_IDENTITY_PROVIDER}:`;

export interface OwnerWhileAlone {
  alone(): boolean;
  aloneSoFar(): boolean;
  /** The Tailscale logins of chats and automations, as principal ids. */
  recordedLogins(): readonly string[];
  peopleHere(): { principalIds: readonly string[]; otherPeople: boolean };
  recordedUnder: StationPeopleSources['recordedUnder'];
  /**
   * Whether a recorded id can be the owner's although nothing says so: a device
   * Station no longer has, or a login nobody has answered for. Only with
   * `aloneSoFar` is it theirs, and otherwise the owner is asked.
   */
  mayBeOwners(principalId: string): boolean;
}

export function ownerWhileAlone(facts: OwnerWhileAloneFacts): OwnerWhileAlone {
  const { pairing, people } = facts;
  // Called on the object, which keeps private state.
  const logins: LoginOwners = {
    whoseLogin: (login) => pairing.whoseLogin(login),
    ownLogin: () => pairing.ownLogin(),
  };
  const alone = (includeEarlier = false) => {
    try {
      const devices = pairing.listDevices();
      if (
        pairing.anothersLoginRemoved() ||
        stationHasOtherPeople({ ...people, devices: () => devices, logins })
      )
        return false;
      // A login follows its own answer. Reconnecting the same client is
      // automatic, whereas removing a waiting phone by hand is “Not mine”.
      const waiting = new Set(pairing.unconfirmedDeviceIds());
      for (const device of devices) {
        if (!waiting.delete(device.id)) continue;
        if (
          deviceLogin(device) === undefined &&
          device.revocation.state === 'recorded' &&
          device.revocation.reason === 'owner-request'
        )
          return false;
      }
      // An id still waiting after its record disappeared has no login to ask about.
      if (waiting.size > 0) return false;
      if (
        pairing
          .loginsHere()
          .some((login) =>
            includeEarlier
              ? loginMayBeAnothers(logins, login)
              : pairing.whoseLogin(login) === 'anothers',
          )
      )
        return false;
      if (!includeEarlier) return true;
      return (
        !pairing.otherPeopleSeen() &&
        pairing.earlierDevicesKnown() &&
        !people.earlierGuests((id) => pairing.isOperatorOwnedPrincipalId(id)) &&
        !devices.some(
          // A connected Station works under a device id of its own.
          (device) =>
            device.kind !== 'device' || deviceIsAnothers(device, logins),
        )
      );
    } catch {
      return false;
    }
  };
  return {
    alone,
    recordedLogins: () => people.recordedLogins(),
    recordedUnder: people.recordedUnder,
    peopleHere: () => {
      const sharing = people.sharingHistory?.();
      return {
        principalIds: [
          ...people.groupPrincipalIds(),
          ...(sharing?.memberIds ?? people.memberPrincipalIds()),
        ],
        otherPeople: sharing
          ? sharing.invited || sharing.accounts > 0
          : people.earlierGuests(() => true),
      };
    },
    aloneSoFar: () => alone(true),
    mayBeOwners: (principalId) => {
      const id = principalId.startsWith(DEVICE_RECORD)
        ? principalId.slice(DEVICE_RECORD.length)
        : undefined;
      const login =
        id === undefined
          ? recordedLogin(principalId)
          : pairing.loginOfDevice(id);
      if (login !== undefined) return pairing.whoseLogin(login) === 'open';
      return id !== undefined && pairing.deviceOwner(id) === undefined;
    },
  };
}
