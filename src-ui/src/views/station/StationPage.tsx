import { useMemo } from 'react';
import {
  PageEyebrowTrail,
  PageHeaderScope,
  usePageHeader,
} from '../../components/page-frame';
import { useNavigation } from '../../contexts/NavigationContext';
import { useThisStationName } from '../../hooks/useActiveStationName';
import { useIsMobile } from '../../hooks/useIsMobile';
import type { StationSection } from '../../types';
import { StationDevices } from './StationDevices';
import { StationOtherStations } from './StationOtherStations';
import { StationOverview } from './StationOverview';
import { StationPeople } from './StationPeople';
import { StationSaved } from './StationSaved';
import { STATION_PATH, stationSectionLabel } from './station-sections';
import './station.css';

/** What each section says it is, under its title. */
const SECTION_SUBTITLE: Readonly<Record<StationSection, string>> = {
  overview: '',
  devices:
    'Phones, browsers and the station CLI that can use this Station. Kept on the Station, so every device sees the same list.',
  people:
    'Who can sign in to this Station, and the role that caps what their devices can do.',
  stations:
    'Other Stations this Station can send work to. A separate consent from opening one.',
  saved:
    'Saved in this browser only. Forgetting one removes it from this device; the Station itself is not changed.',
};

/**
 * The Station page: devices, people and other Stations, opened from the
 * header's Station chip. Its left list (in the Customize shell's frame) keeps
 * the two scopes apart; on a phone the overview holds the section list and
 * each section is its own screen with a way back.
 */
export function StationPage({ section }: { section: StationSection }) {
  const { navigate } = useNavigation();
  const isMobile = useIsMobile();
  const name = useThisStationName() ?? 'This Station';
  const eyebrow = useMemo(
    () =>
      section === 'overview' ? undefined : (
        <PageEyebrowTrail
          segments={[
            { label: 'Station', onClick: () => navigate(STATION_PATH) },
          ]}
        />
      ),
    [section, navigate],
  );
  usePageHeader({
    eyebrow,
    title: section === 'overview' ? name : stationSectionLabel(section),
    subtitle: section === 'overview' ? undefined : SECTION_SUBTITLE[section],
  });
  return (
    <PageHeaderScope>
      <div className={`station-page station-page--${section}`}>
        {section === 'overview' ? (
          <StationOverview phone={isMobile} />
        ) : section === 'devices' ? (
          <StationDevices />
        ) : section === 'people' ? (
          <StationPeople />
        ) : section === 'stations' ? (
          <StationOtherStations />
        ) : (
          <StationSaved />
        )}
      </div>
    </PageHeaderScope>
  );
}
