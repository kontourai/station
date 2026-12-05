import { describeDeviceScope } from './deviceActivity';

/**
 * The one table of what a device's access level means, in a person's words.
 *
 * Three pickers (the Station page's access editor, the Paired devices scope
 * editor and the invitation's access choice) and the screen a device shows
 * after it connects all read the same names and lines from here, so a level
 * never reads one way where it is chosen and another where it is shown.
 *
 * `label` is exactly what `describeDeviceScope` returns for the level, so a
 * granted scope finds its row with {@link describeAccessLevel}. A level not in
 * this table (a custom scope, fleet inference, a legacy grant) has no row and
 * so no "can" or "can't" lines: it shows its name alone rather than a claim
 * the table cannot back.
 */
export interface DeviceAccessLevel {
  label: string;
  /** What choosing it means, where it is chosen. */
  detail: string;
  /** What a device at this level can do. */
  can: string;
  /** What it cannot, with `{Station}` for the Station's name (or "the Station"). */
  cannot: string;
}

export const DEVICE_ACCESS_LEVELS = {
  'read-only': {
    label: 'Read-only',
    detail: 'Can view and stream state. Cannot change anything.',
    can: 'See chats, files and activity',
    cannot: 'Change anything',
  },
  delegation: {
    label: 'Delegation',
    detail: 'Can read and operate. No terminal.',
    can: 'Chat, start and follow work',
    cannot: 'Open a terminal, or change {Station}’s settings',
  },
  standard: {
    label: 'Standard',
    detail: 'Can read, operate, and open a terminal.',
    can: 'Chat, start and follow work, open a terminal',
    cannot: 'Change {Station}’s settings or add devices',
  },
  'full-device': {
    label: 'Full device access',
    detail: 'Can run commands and use full access without approval prompts.',
    can: 'Everything Standard can, run commands, and skip approval prompts',
    cannot: 'Change {Station}’s settings or add devices',
  },
  'collaborator-management': {
    label: 'Participate in shared Projects',
    detail:
      'Lets this browser send replies and take actions its person’s Project role allows.',
    can: 'Send replies and take actions your Project role allows',
    cannot: 'Open a terminal, or change {Station}’s settings',
  },
} as const satisfies Record<string, DeviceAccessLevel>;

/**
 * The row for a granted scope, or undefined when its level is not one the
 * table describes. The collaborator level has the same tokens as Delegation,
 * so a scope alone never names it: only a picker that chose it shows it.
 */
export function describeAccessLevel(
  scope: string,
): DeviceAccessLevel | undefined {
  const label = describeDeviceScope(scope);
  return Object.values(DEVICE_ACCESS_LEVELS).find(
    (level: DeviceAccessLevel) => level.label === label,
  );
}

/** A level's "can't" line, naming the Station by its name or "the Station". */
export function accessLevelCannot(
  level: DeviceAccessLevel,
  stationName?: string,
): string {
  return level.cannot.replace(
    '{Station}',
    stationName?.trim() || 'the Station',
  );
}
