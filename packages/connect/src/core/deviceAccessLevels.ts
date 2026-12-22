import {
  PAIRING_SCOPE_ACCESS_APPROVE,
  PAIRING_SCOPE_ACCESS_DEVICES,
  pairingScopeIncludes,
} from '@kontourai/station-contracts/environment-security';
import { describeDeviceScope } from './deviceActivity';

/**
 * The names and the choice-time descriptions of a device's access levels.
 *
 * Three pickers (the Station page's access editor, the device scope editor and
 * the invitation's access choice) read the same names and `detail` lines from
 * here, so a level never reads one way where it is chosen and another where it
 * is shown. `label` is exactly what `describeDeviceScope` returns for the
 * level. `detail` describes the choice being made; what a device that holds a
 * level may do is {@link describeConnectedAccess}'s, which reads the access
 * the Station resolved for it, not the choice.
 */
interface DeviceAccessLevel {
  label: string;
  /** What choosing it means, where it is chosen. */
  detail: string;
  accountDetail?: string;
}

export const DEVICE_ACCESS_LEVELS = {
  'read-only': {
    label: 'Read-only',
    detail: 'Can view and stream state. Cannot change anything.',
  },
  delegation: {
    label: 'Delegation',
    detail: 'Can read and operate. No terminal.',
  },
  standard: {
    label: 'Standard',
    detail: 'Can read, operate, and open a terminal.',
    accountDetail:
      'Includes terminal permission, which guest accounts can’t use.',
  },
  'full-device': {
    label: 'Full device access',
    detail: 'Can run commands and use full access without approval prompts.',
  },
  'collaborator-management': {
    label: 'Participate in shared Projects',
    detail:
      'Applies to every shared Project in this browser. Each role controls replies and other actions.',
  },
} as const satisfies Record<string, DeviceAccessLevel>;

/** What a device that just connected may be told about its own access. */
interface ConnectedAccess {
  /** The access row: the level the device holds now. */
  level: string;
  /** The level it asked for, when the Station holds it below that. */
  limitedFrom?: string;
  /** What it can do, or absent when the level is one this does not describe. */
  can?: string;
  /** What it cannot, or absent when nothing here can be claimed. */
  cannot?: string;
  /** What it may also do, depending on a limit this device cannot see. */
  mayAlso?: string;
}

const READ_ONLY = 'Read-only';
const DELEGATION = 'Delegation';
const STANDARD = 'Standard';
const FULL = 'Full device access';

/**
 * What the screen a device shows right after it connects may say about its
 * access, and no more than the known scope proves.
 *
 * The access levels change in two ways. Owner standing (device management on a
 * personal Station, for a device tied to no person) widens Standard and Full;
 * the Member ceiling narrows Full to Standard for a device tied to a person.
 * Neither touches Read-only or Delegation, and neither adds one-off commands
 * or skipping approval prompts. So:
 *
 * - With the effective scope (the Station's receipt, or the authority read),
 *   the lines follow that level and its owner standing, and a device held
 *   below its grant says what it asked for.
 * - With only the grant, the lines are only what the grant itself bounds: a
 *   Full grant cannot promise what its person's group may take away.
 * - A level this does not describe (Standard with device management, Custom,
 *   anything unknown) shows its name alone.
 */
export function describeConnectedAccess(input: {
  grantedScope: string;
  effectiveScope?: string;
  ownerStanding?: boolean;
}): ConnectedAccess {
  const granted = describeDeviceScope(input.grantedScope);
  if (input.effectiveScope === undefined) return grantOnly(granted);
  const effective = describeDeviceScope(input.effectiveScope);
  const limitedFrom = effective !== granted ? granted : undefined;
  const manage =
    input.ownerStanding === true ||
    pairingScopeIncludes(input.effectiveScope, PAIRING_SCOPE_ACCESS_DEVICES);
  const approve = pairingScopeIncludes(
    input.effectiveScope,
    PAIRING_SCOPE_ACCESS_APPROVE,
  );
  const withApprove = (can: string) =>
    approve ? `${can}, and approve access requests` : can;
  const base = { level: effective, ...(limitedFrom ? { limitedFrom } : {}) };
  switch (effective) {
    case READ_ONLY:
      return {
        ...base,
        can: 'See chats, files and activity',
        cannot: 'Change anything',
      };
    case DELEGATION:
      return {
        ...base,
        can: 'Chat, start and follow work',
        cannot: 'Open a terminal',
      };
    case STANDARD:
      return {
        ...base,
        can: withApprove(
          manage
            ? 'Chat, start and follow work, open a terminal, and connect and remove devices'
            : 'Chat, start and follow work, open a terminal',
        ),
        cannot: manage
          ? 'Skip approval prompts'
          : 'Skip approval prompts, or connect and remove devices',
      };
    case FULL:
      return {
        ...base,
        can: withApprove(
          manage
            ? 'Everything Standard can, run one-off commands, skip approval prompts, and connect and remove devices'
            : 'Everything Standard can, run one-off commands, and skip approval prompts',
        ),
        ...(manage ? {} : { cannot: 'Connect or remove devices' }),
      };
    default:
      return base;
  }
}

function grantOnly(granted: string): ConnectedAccess {
  switch (granted) {
    case READ_ONLY:
      return {
        level: granted,
        can: 'See chats, files and activity',
        cannot: 'Change anything',
      };
    case DELEGATION:
      return {
        level: granted,
        can: 'Chat, start and follow work',
        cannot: 'Open a terminal',
      };
    case STANDARD:
      return {
        level: granted,
        can: 'Chat, start and follow work, open a terminal',
        cannot: 'Skip approval prompts',
      };
    case FULL:
      return {
        level: granted,
        can: 'Chat, start and follow work, open a terminal',
        mayAlso:
          'Run one-off commands and skip approval prompts, if its person’s group allows it',
      };
    default:
      return { level: granted };
  }
}
