import type { StationSection } from '../../types';

/**
 * The Station page's sections: their addresses, words and scope. The left
 * list, the routes and the phone's section list all read this one table.
 *
 * "This Station" sections are kept on the Station and the same for everyone;
 * "On this device" holds what this browser saved. The two are never listed
 * together.
 */
export const STATION_PATH = '/station';
export const STATION_FLEET_PATH = `${STATION_PATH}/fleet`;
export const STATION_FLEET_PREVIEW = 'station-fleet-dashboard';
export const STATION_FLEET_LABEL = 'Stations (Execution hosts)';

export type StationScope = 'station' | 'device';

interface StationSectionDefinition {
  id: StationSection;
  path: string;
  label: string;
  scope: StationScope | null;
}

export const STATION_SECTIONS: readonly StationSectionDefinition[] = [
  { id: 'overview', path: STATION_PATH, label: 'Overview', scope: null },
  {
    id: 'fleet',
    path: STATION_FLEET_PATH,
    label: STATION_FLEET_LABEL,
    scope: null,
  },
  {
    id: 'devices',
    path: `${STATION_PATH}/devices`,
    label: 'Devices with access',
    scope: 'station',
  },
  {
    id: 'people',
    path: `${STATION_PATH}/people`,
    label: 'People',
    scope: 'station',
  },
  {
    id: 'stations',
    path: `${STATION_PATH}/other-stations`,
    label: 'Other Stations',
    scope: 'station',
  },
  {
    id: 'saved',
    path: `${STATION_PATH}/saved`,
    label: 'Stations you can open',
    scope: 'device',
  },
];

export function stationSectionPath(section: StationSection): string {
  return STATION_SECTIONS.find((entry) => entry.id === section)!.path;
}

export function stationSectionLabel(section: StationSection): string {
  return STATION_SECTIONS.find((entry) => entry.id === section)!.label;
}

export function visibleStationSection(
  section: StationSection,
  flags: ReadonlySet<string>,
): StationSection {
  return section === 'fleet' && !flags.has(STATION_FLEET_PREVIEW)
    ? 'overview'
    : section;
}

/** The section an address names, or null when it is not a Station page address. */
export function parseStationPath(path: string): StationSection | null {
  const trimmed =
    path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  return STATION_SECTIONS.find((entry) => entry.path === trimmed)?.id ?? null;
}
