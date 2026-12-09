import { useMemo, useState } from 'react';
import { LazyBoundary } from '../../components/LazyBoundary';
import {
  PageEyebrowTrail,
  PageHeaderScope,
  usePageHeader,
} from '../../components/page-frame';
import { SkeletonBlock } from '../../components/state';
import { useNavigation } from '../../contexts/NavigationContext';
import { useThisStationName } from '../../hooks/useActiveStationName';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useSurfaceVisibilityFlags } from '../../hooks/useSurfaceVisibilityFlags';
import type { StationSection } from '../../types';
import { StationDevices } from './StationDevices';
import { StationIdentityLine } from './StationIdentityLine';
import { StationOtherStations } from './StationOtherStations';
import { StationOverview } from './StationOverview';
import { StationPeople } from './StationPeople';
import { StationSaved } from './StationSaved';
import {
  STATION_PATH,
  stationSectionLabel,
  visibleStationSection,
} from './station-sections';
import './station.css';

const loadStationFleet = () => import('./StationFleet');
const FLEET_SURFACE = { id: 'station-fleet', label: 'Station Fleet' };

/** What each section says it is, under its title. */
function sectionSubtitle(section: StationSection, name: string): string {
  switch (section) {
    case 'fleet':
      return 'See where work runs and how each Station is doing.';
    case 'devices':
      return `Phones, browsers and the station CLI that can use ${name}. Kept on ${name}, so every device sees the same list.`;
    case 'people':
      return 'Who can sign in to this Station, and the role that caps what their devices can do.';
    case 'stations':
      return 'Other Stations this Station can send work to. A separate consent from opening one.';
    case 'saved':
      return 'Saved in this browser only. Forgetting one removes it from this device; the Station itself is not changed.';
    default:
      return '';
  }
}

/**
 * The Station page: devices, people and other Stations, opened from the
 * header's Station chip. Its left list (in the Customize shell's frame) keeps
 * the two scopes apart; on a phone the overview holds the section list and
 * each section is its own screen with a way back.
 */
export function StationPage({
  section: requested,
}: {
  section: StationSection;
}) {
  const { navigate } = useNavigation();
  const section = visibleStationSection(requested, useSurfaceVisibilityFlags());
  const isMobile = useIsMobile();
  const name = useThisStationName() ?? 'This Station';
  const [renaming, setRenaming] = useState(false);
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
  // The overview's subtitle is the identity line (state, how it is reached,
  // Rename), like every other page's subtitle; the editor Rename opens is in
  // the body. Memoised: the header store compares the node by identity.
  const identity = useMemo(
    () => (
      <StationIdentityLine
        renaming={renaming}
        onRename={() => setRenaming(true)}
      />
    ),
    [renaming],
  );
  usePageHeader({
    eyebrow,
    title: section === 'overview' ? name : stationSectionLabel(section),
    subtitle:
      section === 'overview' ? identity : sectionSubtitle(section, name),
  });
  return (
    <PageHeaderScope>
      <div className={`station-page station-page--${section}`}>
        {section === 'overview' ? (
          <StationOverview
            phone={isMobile}
            renaming={renaming}
            onRenameDone={() => setRenaming(false)}
          />
        ) : section === 'fleet' ? (
          <LazyBoundary
            load={loadStationFleet}
            componentProps={{}}
            surface={FLEET_SURFACE}
            pending={<SkeletonBlock label="Loading Station Fleet" />}
            shareAcrossMounts
          />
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
