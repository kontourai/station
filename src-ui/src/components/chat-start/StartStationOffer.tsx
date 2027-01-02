import type { ReactNode } from 'react';
import type { ExecutionStation } from '../../hooks/useExecutionStationCatalog';
import {
  peerPlacementRefusals,
  peerStationLabel,
} from '../../utils/executionPlacement';
import type { StationChoiceTrigger } from './StartStationControl';

export default function StartStationOffer({
  choice: {
    offers,
    onOpen,
    peerListUpdatedAt,
    refresh,
    onUnavailable,
    onUse,
    disabled,
  },
  checking,
  setChecking,
  content,
}: {
  choice: Parameters<typeof StationChoiceTrigger>[0];
  checking?: string;
  setChecking: (name?: string) => void;
  content: ReactNode;
}) {
  const checkStation = async (
    station: ExecutionStation,
    trigger: HTMLElement,
  ) => {
    setChecking(station.name);
    const result = await refresh();
    setChecking(undefined);
    const peer = result.isSuccess
      ? result.data.find((entry) => entry.environmentId === station.id)
      : undefined;
    if (
      peer?.readiness?.status !== 'online' ||
      peer.readiness.reason ||
      peerPlacementRefusals(peer).length ||
      peerStationLabel(peer) !== station.name
    ) {
      onUnavailable?.(
        `${station.name} isn’t connected. Choose another Station or an engine here.`,
      );
      return;
    }
    if (trigger.isConnected) onUse?.(station, trigger);
  };
  return (
    <button
      type="button"
      className="choice-trigger start-composer__station"
      aria-haspopup={offers.length > 1 ? 'dialog' : undefined}
      disabled={disabled || !!checking}
      onClick={(event) => {
        const trigger = event.currentTarget;
        if (offers.length === 1) void checkStation(offers[0], trigger);
        else
          onOpen(trigger, {
            stations: offers,
            peerListUpdatedAt,
            onChoose: (station) => void checkStation(station, trigger),
          });
      }}
    >
      {content}
    </button>
  );
}
