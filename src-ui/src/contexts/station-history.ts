import { attachStationHistory } from './station-history-bridge';

let detach: (() => void) | undefined;

type EntryKind = 'page' | 'layer';

type Trail = {
  id: string;
  connectionId: string | null;
  start: number;
  entries: EntryKind[];
};

const POSITION = '__stationHistoryPosition';
const STORAGE = 'station-navigation-history';
const MAX_ENTRIES = 48;

let trail: Trail | undefined;
let lastPosition: number | undefined;
let connectionId: string | null = null;
let pendingStep: number | undefined;
let pendingFragment:
  | { key: string; trail: Trail; position: number }
  | undefined;
let mounts = 0;
const listeners = new Set<() => void>();

function readPosition(value: unknown = window.history.state) {
  if (!trail || !value || typeof value !== 'object' || !(POSITION in value))
    return undefined;
  const stamp = value[POSITION];
  if (typeof stamp !== 'string' || !stamp.startsWith(`${trail.id}:`))
    return undefined;
  const position = Number(stamp.slice(trail.id.length + 1));
  if (
    Number.isSafeInteger(position) &&
    position >= trail.start &&
    position < trail.start + trail.entries.length
  )
    return position;
}

function publish() {
  for (const listener of listeners) listener();
}

function save() {
  try {
    if (trail) sessionStorage.setItem(STORAGE, JSON.stringify(trail));
    else sessionStorage.removeItem(STORAGE);
  } catch {
    // The current tab can still traverse its in-memory entries.
  }
}

function restore(): Trail | undefined {
  if (
    (
      performance.getEntriesByType('navigation')[0] as
        | PerformanceNavigationTiming
        | undefined
    )?.type !== 'reload'
  )
    return undefined;
  try {
    const saved: Trail | null = JSON.parse(
      sessionStorage.getItem(STORAGE) ?? 'null',
    );
    if (
      saved &&
      typeof saved.id === 'string' &&
      (saved.connectionId === null || typeof saved.connectionId === 'string') &&
      Number.isSafeInteger(saved.start) &&
      Array.isArray(saved.entries) &&
      saved.entries.length <= MAX_ENTRIES &&
      saved.entries.every((kind) => kind === 'page' || kind === 'layer')
    )
      return saved;
  } catch {
    // A reload without a usable snapshot starts a fresh trail.
  }
}

function stamp(id: string, position: number) {
  return `${id}:${position}`;
}

function newTrailId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function clearPendingStep() {
  window.clearTimeout(pendingStep);
  pendingStep = undefined;
}

function reset() {
  const id = newTrailId();
  trail = { id, connectionId, start: 0, entries: ['page'] };
  // Some WebViews throttle replaceState. Leave the arrows disabled if a
  // bookkeeping write fails, without interrupting the caller's navigation.
  try {
    window.history.replaceState(
      { ...window.history.state, [POSITION]: stamp(id, 0) },
      '',
    );
    lastPosition = 0;
  } catch {
    trail = undefined;
    lastPosition = undefined;
  }
  clearPendingStep();
  save();
  publish();
}

function handlePageShow(event: PageTransitionEvent) {
  if (event.persisted) reset();
}

function handleEntryChange(event: NavigationCurrentEntryChangeEvent) {
  if (event.navigationType !== 'push' || window.history.state != null) return;
  const entry = window.navigation.currentEntry;
  if (
    trail &&
    lastPosition !== undefined &&
    entry?.url &&
    entry.url !== event.from.url &&
    entry.url.split('#')[0] === event.from.url?.split('#')[0]
  ) {
    pendingFragment = { key: entry.key, trail, position: lastPosition };
  }
}

function handleHashChange() {
  const fragment = pendingFragment;
  pendingFragment = undefined;
  if (
    !fragment ||
    fragment.trail !== trail ||
    window.navigation.currentEntry?.key !== fragment.key
  )
    return;

  const current = fragment.trail;
  const position = fragment.position + 1;
  // Let the popstate listeners stamp dialog and reader state before adding ours.
  try {
    window.history.replaceState(
      { ...window.history.state, [POSITION]: stamp(current.id, position) },
      '',
    );
  } catch {
    return;
  }
  appendEntry(
    current,
    position,
    current.entries[fragment.position - current.start],
  );
  lastPosition = position;
  save();
  publish();
}

export function startStationHistory() {
  mounts++;
  if (!trail) {
    detach ??= attachStationHistory({
      bindStationHistory,
      markStationHistoryPage,
      observeStationHistoryPop,
      pushStationHistoryEntry,
      stationHistoryActive,
    });
    trail = restore();
    if (trail && connectionId !== null && trail.connectionId !== connectionId)
      trail = undefined;
    lastPosition = readPosition();
    if (!trail || lastPosition === undefined) reset();
    else publish();
  }
  window.addEventListener('pageshow', handlePageShow);
  window.addEventListener('hashchange', handleHashChange);
  window.navigation?.addEventListener('currententrychange', handleEntryChange);
  return () => {
    mounts--;
    queueMicrotask(() => {
      if (mounts > 0) return;
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('hashchange', handleHashChange);
      window.navigation?.removeEventListener(
        'currententrychange',
        handleEntryChange,
      );
      pendingFragment = undefined;
      detach?.();
      detach = undefined;
      trail = undefined;
      lastPosition = undefined;
      clearPendingStep();
      save();
      publish();
    });
  };
}

/** Start a new trail at the current entry on each Station switch. */
export function bindStationHistory(activeId: string) {
  connectionId = activeId;
  if (!trail || trail.connectionId === activeId) return;
  if (trail.connectionId === null) {
    trail.connectionId = activeId;
    save();
  } else {
    reset();
  }
}

export function stationHistoryActive(): boolean {
  return trail !== undefined;
}

function appendEntry(current: Trail, position: number, kind: EntryKind) {
  const entries = current.entries.slice(0, position - current.start);
  entries.push(kind);
  const drop = Math.max(0, entries.length - MAX_ENTRIES);
  current.start += drop;
  current.entries = entries.slice(drop);
}

export function pushStationHistoryEntry(
  state: Record<string, unknown> | null,
  url: string,
  kind: EntryKind = 'page',
) {
  if (!trail) {
    window.history.pushState(state, '', url);
    return;
  }

  const livePosition = readPosition();
  // An unstamped entry (for example a browser-created fragment) is a
  // boundary. Begin at the new entry rather than guessing what's behind it.
  const current = trail;
  const position = livePosition === undefined ? 0 : livePosition + 1;
  const id = livePosition === undefined ? newTrailId() : current.id;
  window.history.pushState(
    { ...state, [POSITION]: stamp(id, position) },
    '',
    url,
  );
  if (livePosition === undefined) {
    trail = {
      id,
      connectionId: current.connectionId,
      start: 0,
      entries: [kind],
    };
  } else {
    appendEntry(current, position, kind);
  }
  lastPosition = position;
  clearPendingStep();
  save();
  publish();
}

/** A closed dialog can leave a distinct route in its entry. */
export function markStationHistoryPage() {
  const position = readPosition();
  if (!trail || position === undefined) return;
  const slot = position - trail.start;
  if (trail.entries[slot] !== 'layer') return;
  trail.entries[slot] = 'page';
  save();
  publish();
}

/** Return the actual browser distance, including any intervening dialog layers. */
export function observeStationHistoryPop(
  event: PopStateEvent,
): number | undefined {
  if (!event.isTrusted || !trail) return undefined;
  const position = readPosition();
  const departed = lastPosition;
  lastPosition = position;
  clearPendingStep();
  if (position === undefined && departed !== undefined && !window.navigation) {
    // A browser-created entry may have truncated the Forward branch.
    trail.entries.splice(departed - trail.start + 1);
    save();
  }
  publish();
  if (position !== undefined && departed !== undefined)
    return position - departed;
}

export function stationHistoryStepSize(direction: -1 | 1): number {
  if (!trail) return 0;
  const position = readPosition();
  if (position === undefined) return 0;
  const index = position - trail.start;
  // The browser can evict entries at its own limit. Where it exposes their
  // positions, bound the delta by the actual entries on this side.
  const navigation = window.navigation;
  const nativeIndex = navigation?.currentEntry?.index;
  const maxDistance =
    nativeIndex === undefined || nativeIndex < 0
      ? MAX_ENTRIES
      : direction === -1
        ? nativeIndex
        : navigation.entries().length - nativeIndex - 1;
  for (
    let distance = 1, next = index + direction;
    distance <= maxDistance && next >= 0 && next < trail.entries.length;
    distance++, next += direction
  ) {
    if (trail.entries[next] === 'page') return distance * direction;
  }
  return 0;
}

export function stepStationHistory(direction: -1 | 1): boolean {
  if (pendingStep !== undefined) return true;
  const distance = stationHistoryStepSize(direction);
  if (distance === 0) return false;
  // A platform can refuse a traversal without reporting a pop.
  window.history.go(distance);
  pendingStep = window.setTimeout(clearPendingStep, 1000);
  return true;
}

export function subscribeStationHistory(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
