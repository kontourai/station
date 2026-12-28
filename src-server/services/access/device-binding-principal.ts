import type {
  DevicePrincipalBinding,
  PairedDevice,
} from '@kontourai/station-contracts/environment-security';
import {
  humanPrincipal,
  type PrincipalRef,
} from '@kontourai/station-contracts/principal';
import { deploymentAccountPrincipal } from '../identity/deployment-authentication-service.js';
import { DEVICE_IDENTITY_PROVIDER } from '../identity/identity-source.js';
import { remoteStationPrincipal } from '../identity/principal-kinds.js';

/**
 * The person a paired device is tied to: an account binding resolves to its
 * deployment account principal, a verified Tailscale binding to that person.
 * The one derivation request principal resolution and Station groups share,
 * so the person a request acts as and the person whose group caps it agree.
 */
export function principalForDeviceBinding(
  binding: DevicePrincipalBinding,
): PrincipalRef {
  return 'kind' in binding
    ? deploymentAccountPrincipal(
        binding.issuer,
        binding.subject,
        binding.displayName,
      )
    : humanPrincipal(binding.provider, binding.subject, binding.subject);
}

/**
 * Whose a paired device is (RD-2: every device belongs to a principal).
 *
 * - A delegation credential belongs to the remote Station that holds it, a
 *   non-human `station:<id>` principal (RD-10).
 * - A device with a person binding belongs to that person.
 * - Every other device belongs to the operator. Approving a pairing without
 *   naming a person is "This is my device", and only the operator may give
 *   that answer (the approval route refuses it from anyone else). Devices
 *   paired before this rule, which carry no binding, are the operator's by
 *   the same reading on a Station with nobody else. On a Station with
 *   another person, the startup migration marks those without owner
 *   standing `unconfirmed` (`PairedDevice.ownerConfirmation`): such a device
 *   acts as itself (`human:device:<id>`, a non-operator with no Project
 *   access) until the operator confirms "This is my device" in Devices.
 *
 * Personal Stations only: a hosted Station has no operator to bind to, and
 * its callers keep their tenant rules.
 */
export type DeviceBoundPrincipal =
  | { readonly kind: 'operator' }
  | { readonly kind: 'person'; readonly principal: PrincipalRef }
  | { readonly kind: 'remote-station'; readonly principal: PrincipalRef }
  | { readonly kind: 'unconfirmed'; readonly principal: PrincipalRef };

export function deviceBoundPrincipal(
  device: Pick<
    PairedDevice,
    'id' | 'name' | 'kind' | 'principalBinding' | 'ownerConfirmation'
  >,
): DeviceBoundPrincipal {
  if (device.kind === 'delegation')
    return {
      kind: 'remote-station',
      principal: remoteStationPrincipal(device),
    };
  if (device.principalBinding)
    return {
      kind: 'person',
      principal: principalForDeviceBinding(device.principalBinding),
    };
  if (device.ownerConfirmation === 'unconfirmed')
    return {
      kind: 'unconfirmed',
      principal: unconfirmedDevicePrincipal(device),
    };
  return { kind: 'operator' };
}

/** An unconfirmed device acts as itself: its own retired device principal. */
export function unconfirmedDevicePrincipal(
  device: Pick<PairedDevice, 'id' | 'name'>,
): PrincipalRef {
  return humanPrincipal(
    DEVICE_IDENTITY_PROVIDER,
    device.id,
    device.name.trim() || device.id,
  );
}
