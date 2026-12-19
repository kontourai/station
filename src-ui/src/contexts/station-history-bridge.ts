interface StationHistoryHandlers {
  bindStationHistory(activeId: string): void;
  markStationHistoryPage(): void;
  observeStationHistoryPop(event: PopStateEvent): number | undefined;
  pushStationHistoryEntry(
    state: Record<string, unknown> | null,
    url: string,
    kind?: 'page' | 'layer',
  ): void;
  stationHistoryActive(): boolean;
}

let handlers: StationHistoryHandlers | undefined;
let activeStation: string | undefined;

export function attachStationHistory(next: StationHistoryHandlers): () => void {
  handlers = next;
  if (activeStation !== undefined) next.bindStationHistory(activeStation);
  return () => {
    if (handlers === next) handlers = undefined;
  };
}

export function bindStationHistory(connectionId: string) {
  activeStation = connectionId;
  handlers?.bindStationHistory(connectionId);
}

export function pushStationHistoryEntry(
  ...args: Parameters<StationHistoryHandlers['pushStationHistoryEntry']>
) {
  if (handlers) handlers.pushStationHistoryEntry(...args);
  else window.history.pushState(args[0], '', args[1]);
}

export function markStationHistoryPage() {
  handlers?.markStationHistoryPage();
}

export function observeStationHistoryPop(event: PopStateEvent) {
  return handlers?.observeStationHistoryPop(event);
}

export function stationHistoryActive() {
  return handlers?.stationHistoryActive() === true;
}
