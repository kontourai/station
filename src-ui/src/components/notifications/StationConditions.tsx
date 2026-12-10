import { useConnections } from '@kontourai/station-connect';
import { useEffect, useState } from 'react';
import {
  BANNER_IDS,
  BANNER_PRIORITY,
  type BannerItem,
  useBanners,
} from '../../contexts/banner-store';
import {
  useActiveStationName,
  useCachedStationStatus,
} from '../../hooks/useActiveStationName';
import { useIsMobile } from '../../hooks/useIsMobile';
import {
  OPEN_CONNECTIONS_MODAL_EVENT,
  openConnectionsModal,
} from '../../lib/connectionModalEvents';
import { Button } from '../Button';
import { Dialog } from '../Dialog';
import {
  OPEN_STATION_DETAILS_EVENT,
  openStationDetails,
} from './stationDetailsEvents';
import './StationConditions.css';

function isStationCondition(item: BannerItem) {
  return (
    item.id.startsWith('chrome:connection:') ||
    item.id.startsWith('chrome:onboarding:') ||
    item.id === BANNER_IDS.homeRecovery ||
    item.id.startsWith(`${BANNER_IDS.deferredCapability}:`)
  );
}

export function useStationConditions() {
  return useBanners().filter(isStationCondition);
}

function Condition({
  item,
  onLeaveDetails,
  foldActions = false,
}: {
  item: BannerItem;
  onLeaveDetails?: () => void;
  foldActions?: boolean;
}) {
  const actions = item.actions?.map((action, index) =>
    action.href ? (
      <a key={index} href={action.href}>
        {action.label}
      </a>
    ) : (
      <Button
        key={index}
        variant={action.variant === 'danger' ? 'danger' : 'secondary'}
        aria-label={action.ariaLabel}
        onClick={() => {
          if (action.closesDetails) onLeaveDetails?.();
          action.onClick?.();
        }}
        onBlur={action.onBlur}
      >
        {action.label}
      </Button>
    ),
  );
  return (
    <section
      className="station-condition"
      aria-label={item.badge ?? 'Station status'}
    >
      <p>{item.message}</p>
      {item.detail && (
        <p className="station-condition__detail">{item.detail}</p>
      )}
      {actions?.length ? (
        <div className="station-condition__actions">
          {foldActions && actions.length > 1 ? (
            <>
              {actions[0]}
              <details className="station-condition__more">
                <summary>Details</summary>
                <div className="station-condition__actions">
                  {actions.slice(1)}
                </div>
              </details>
            </>
          ) : (
            actions
          )}
        </div>
      ) : null}
    </section>
  );
}

/** Local connection facts remain readable when the selected server is unavailable. */
export function StationDetailsHost() {
  const { activeConnection, apiBase } = useConnections();
  const activeStationName = useActiveStationName();
  const build = useCachedStationStatus()?.build;
  const conditions = useStationConditions();
  const scope = JSON.stringify([activeConnection?.id, apiBase]);
  const [openScope, setOpenScope] = useState<string | null>(null);
  useEffect(() => {
    const show = () => setOpenScope(scope);
    window.addEventListener(OPEN_STATION_DETAILS_EVENT, show);
    const close = () => setOpenScope(null);
    window.addEventListener(OPEN_CONNECTIONS_MODAL_EVENT, close);
    return () => {
      window.removeEventListener(OPEN_STATION_DETAILS_EVENT, show);
      window.removeEventListener(OPEN_CONNECTIONS_MODAL_EVENT, close);
    };
  }, [scope]);
  useEffect(() => {
    setOpenScope((current) => (current === scope ? current : null));
  }, [scope]);
  if (openScope !== scope) return null;
  return (
    <Dialog
      title="Station details"
      closeLabel="Close Station details"
      onClose={() => setOpenScope(null)}
      size="sm"
      footer={
        !conditions.some((item) =>
          item.actions?.some((action) => action.label === 'Manage Stations'),
        ) && (
          <Button onClick={() => openConnectionsModal({ mode: 'list' })}>
            Manage Stations
          </Button>
        )
      }
    >
      <p>{activeStationName || 'Selected Station'}</p>
      <p className="station-condition__detail">
        {activeConnection?.url ?? apiBase}
      </p>
      {/* #4402: which build this Station runs, when it reports one. */}
      {build?.shortSha && (
        <p className="station-condition__detail">
          {`Build ${build.channel ? `${build.channel} · ` : ''}${build.shortSha}`}
        </p>
      )}
      {conditions.length ? (
        conditions.map((item) => (
          <Condition
            key={item.id}
            item={item}
            onLeaveDetails={() => setOpenScope(null)}
          />
        ))
      ) : (
        <p>No additional Station notices.</p>
      )}
    </Dialog>
  );
}

/** Explain a restriction where it affects work; details and repair stay in the Station control. */
export function WorkspaceStationState() {
  const conditions = useStationConditions();
  const condition = conditions.find(
    (item) =>
      item.id === BANNER_IDS.homeRecovery ||
      item.id === BANNER_IDS.compat ||
      item.id.startsWith(`${BANNER_IDS.deferredCapability}:`) ||
      (item.priority >= BANNER_PRIORITY.connectionBlocking &&
        item.tone !== 'info'),
  );
  if (!condition) return null;
  return (
    <div className="workspace-station-state" role="status">
      <span>{condition.message}</span>
      <Button size="sm" onClick={openStationDetails}>
        Review Station
      </Button>
    </div>
  );
}

export function SetupReturnNotice() {
  const phone = useIsMobile();
  const items = useBanners().filter((item) =>
    item.id.startsWith('chrome:new-chat:setup-return:'),
  );
  if (!items.length) return null;
  return (
    <div className="setup-return-notice">
      {items.map((item) => (
        <Condition key={item.id} item={item} foldActions={phone} />
      ))}
    </div>
  );
}
