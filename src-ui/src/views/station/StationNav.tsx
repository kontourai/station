import type { MouseEvent } from 'react';
import { useNavigation } from '../../contexts/NavigationContext';
import { useThisStationName } from '../../hooks/useActiveStationName';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import type { StationSection } from '../../types';
import '../customize/customize.css';
import { STATION_SECTION_GLYPHS } from './station-glyphs';
import {
  STATION_FLEET_PREVIEW,
  STATION_SECTIONS,
  type StationScope,
  visibleStationSection,
} from './station-sections';
import { useStationCounts } from './useStationData';

const GROUPS: ReadonlyArray<{ scope: StationScope; label: string }> = [
  { scope: 'station', label: 'This Station' },
  { scope: 'device', label: 'On this device' },
];

/** The count a section shows beside its name, or null when it has none. */
export function stationSectionCount(
  counts: ReturnType<typeof useStationCounts>,
  section: StationSection,
): number | null {
  switch (section) {
    case 'devices':
      return counts.devices;
    case 'people':
      return counts.people;
    case 'stations':
      return counts.otherStations;
    case 'saved':
      return counts.saved;
    default:
      return null;
  }
}

/**
 * The Station page's left list: the Station's name, Overview, then the two
 * scopes under their own headings. "This Station" is kept on the Station and
 * the same for everyone; "On this device" is saved in this browser only.
 * Hidden on a phone, where the overview's section list is the way in.
 */
export function StationNav({
  section: requested,
}: {
  section: StationSection;
}) {
  const { navigate } = useNavigation();
  const flags = useSurfaceVisibilityFlags();
  const section = visibleStationSection(requested, flags);
  const name = useThisStationName() ?? 'This Station';
  const counts = useStationCounts();
  const go = (path: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    navigate(path);
  };
  const link = (id: StationSection) => {
    const entry = STATION_SECTIONS.find((candidate) => candidate.id === id)!;
    const count = stationSectionCount(counts, id);
    const needsAttention = id === 'devices' && counts.pending > 0;
    return (
      <a
        href={entry.path}
        className="customize-nav__item"
        aria-current={section === id ? 'page' : undefined}
        onClick={go(entry.path)}
      >
        {STATION_SECTION_GLYPHS[id]}
        <span className="customize-item__label">{entry.label}</span>
        {needsAttention ? (
          <span className="customize-item__dot" aria-hidden="true" />
        ) : null}
        {count !== null ? (
          <>
            {' '}
            <span className="customize-item__count">{count}</span>
          </>
        ) : null}
        {needsAttention ? (
          <span className="sr-only">
            , {counts.pending} {counts.pending === 1 ? 'request' : 'requests'}{' '}
            waiting
          </span>
        ) : null}
      </a>
    );
  };
  return (
    <nav className="customize-nav" aria-label="Station">
      <p className="customize-nav__title">{name}</p>
      {link('overview')}
      {flags.has(STATION_FLEET_PREVIEW) ? link('fleet') : null}
      {GROUPS.map((group) => (
        <section
          key={group.scope}
          className="customize-nav__group"
          aria-labelledby={`station-nav-${group.scope}`}
        >
          <h2
            id={`station-nav-${group.scope}`}
            className="customize-nav__group-label"
          >
            {group.label}
          </h2>
          <ul className="customize-nav__list">
            {STATION_SECTIONS.filter(
              (entry) => entry.scope === group.scope,
            ).map((entry) => (
              <li key={entry.id}>{link(entry.id)}</li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}
