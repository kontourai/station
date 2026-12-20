import { currentDeviceNoun } from '@kontourai/station-connect/current-device';
import { useFeaturePreviewsQuery } from '@kontourai/station-sdk';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '../../components/Button';
import { LazyBoundary } from '../../components/LazyBoundary';
import {
  PageEyebrowTrail,
  PageHeaderScope,
  usePageHeader,
} from '../../components/page-frame';
import { ErrorState, SkeletonBlock } from '../../components/state';
import { useNavigation } from '../../contexts/NavigationContext';
import { useThisStationName } from '../../hooks/useActiveStationName';
import { useIsMobile } from '../../hooks/useIsMobile';
import type { StationSection } from '../../types';
import { StationDevices } from './StationDevices';
import { StationIdentityLine } from './StationIdentityLine';
import { StationOtherStations } from './StationOtherStations';
import { StationOverview } from './StationOverview';
import { StationPeople } from './StationPeople';
import { StationSaved } from './StationSaved';
import {
  STATION_FLEET_PREVIEW,
  STATION_PATH,
  stationSectionLabel,
} from './station-sections';
import './station.css';

const loadStationFleet = () => import('./StationFleet');
const FLEET_SURFACE = { id: 'station-fleet', label: 'Station Fleet' };

/** What each section says it is, under its title. */
function sectionSubtitle(section: StationSection): string {
  switch (section) {
    case 'fleet':
      return 'Check task access, connections and activity across your Stations.';
    case 'people':
      return 'Who can sign in to this Station, and the role that caps what their devices can do.';
    case 'stations':
      return 'For Project tasks, the other Station also needs to share the folder and have an Agent available.';
    case 'saved':
      return `Saved ${currentDeviceNoun().location} only. Forgetting one removes it from ${currentDeviceNoun().noun}; the Station itself is not changed.`;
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
  section,
  onOpenUpdates,
}: {
  section: StationSection;
  onOpenUpdates: (target: 'server') => void;
}) {
  const { navigate } = useNavigation();
  const fleetRequested = section === 'fleet';
  const previews = useFeaturePreviewsQuery(undefined, {
    enabled: fleetRequested,
  });
  const fleetEnabled = previews.data?.some(
    (preview) => preview.id === STATION_FLEET_PREVIEW && preview.enabled,
  );
  useEffect(() => {
    if (fleetRequested && fleetEnabled === false) {
      navigate(STATION_PATH, undefined, { replace: true });
    }
  }, [fleetRequested, fleetEnabled, navigate]);
  const isMobile = useIsMobile();
  const name = useThisStationName() ?? 'This Station';
  const [renaming, setRenaming] = useState(false);
  const eyebrow = useMemo(
    () =>
      section === 'overview' ? undefined : (
        <PageEyebrowTrail
          segments={[
            { label: 'Station', onClick: () => navigate(STATION_PATH) },
            ...(section === 'devices' && name !== 'Station'
              ? [{ label: name }]
              : []),
          ]}
        />
      ),
    [section, navigate, name],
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
    subtitle: section === 'overview' ? identity : sectionSubtitle(section),
  });
  return (
    <PageHeaderScope>
      <div className={`station-page station-page--${section}`}>
        {section === 'overview' ? (
          <StationOverview
            phone={isMobile}
            onOpenUpdates={onOpenUpdates}
            renaming={renaming}
            onRenameDone={() => setRenaming(false)}
          />
        ) : fleetRequested ? (
          fleetEnabled ? (
            <LazyBoundary
              load={loadStationFleet}
              componentProps={{}}
              surface={FLEET_SURFACE}
              pending={<SkeletonBlock label="Loading Station Fleet" />}
              shareAcrossMounts
            />
          ) : fleetEnabled === undefined && previews.isError ? (
            <ErrorState
              variant="compact"
              title="Couldn't load feature previews"
              action={
                <Button onClick={() => void previews.refetch()}>Retry</Button>
              }
            />
          ) : (
            <SkeletonBlock label="Loading Station Fleet" />
          )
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
