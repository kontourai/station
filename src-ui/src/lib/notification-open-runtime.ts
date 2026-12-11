import {
  getNotificationOpenNotice,
  markNotificationChat,
  type NotificationOpenNotice,
  type NotificationOpenRequest,
  type NotificationStationConnection,
  resolveNotificationStation,
  setNotificationOpenNotice,
} from './notificationStationOpen';

/* ── Opening ────────────────────────────────────────────────────────── */

export interface NotificationOpenDeps<C extends NotificationStationConnection> {
  connections(): readonly C[];
  active(): C | null;
  /** The active Station's verified environment id, when known. */
  activeEnvironmentId?(): string | null | undefined;
  /**
   * Selects a saved connection. It may resolve without committing it: the
   * connection provider resolves a selection a newer one overtook.
   */
  setActiveConnection(id: string): Promise<unknown>;
  /**
   * The connection the store holds active right now (a live read, not a
   * render's): what a resolved selection actually committed.
   */
  committedActiveId(): string | null;
  navigate(pathname: string, params: Record<string, string>): void;
}

export type NotificationOpenOutcome =
  | 'opened'
  | 'switched'
  | 'not-saved'
  | 'unconfirmed'
  | 'switch-failed'
  /** A newer tap took over while this one was switching. */
  | 'superseded';

/** Advances per open: only the newest tap may navigate after a switch. */
let openGeneration = 0;
/** Switches in flight; a tap for the active Station must overtake them. */
let switchesInFlight = 0;

/**
 * Opens `request` on its Station: navigates at once when that is the
 * active Station, switches first when it is another saved one, and shows
 * a notice when it is not saved, unconfirmed, or the switch fails. After a
 * switch it navigates only when this is still the newest tap and the store
 * committed the requested Station: the provider resolves an overtaken
 * selection silently, so resolving proves nothing. Resolves what it did.
 */
export async function openNotificationTarget<
  C extends NotificationStationConnection,
>(
  request: NotificationOpenRequest,
  deps: NotificationOpenDeps<C>,
): Promise<NotificationOpenOutcome> {
  const generation = ++openGeneration;
  const resolution = resolveNotificationStation(
    request,
    deps.connections(),
    deps.active(),
    deps.activeEnvironmentId?.(),
  );
  const open = (stationName?: string) => {
    if (request.params.chat)
      markNotificationChat(request.params.chat, stationName);
    deps.navigate(request.pathname, request.params);
  };
  const retry = () => void openNotificationTarget(request, deps);
  if (resolution.kind === 'not-saved') {
    setNotificationOpenNotice({ kind: 'not-saved' });
    return 'not-saved';
  }
  if (resolution.kind === 'unconfirmed') {
    setNotificationOpenNotice({ kind: 'unconfirmed', retry });
    return 'unconfirmed';
  }
  const active = deps.active();
  // A tap for the active Station while an earlier tap is still switching
  // away from it re-selects it, so that switch cannot land afterwards.
  const connection =
    resolution.kind === 'switch'
      ? resolution.connection
      : switchesInFlight > 0 && active
        ? active
        : null;
  if (!connection) {
    open();
    return 'opened';
  }
  const switching: NotificationOpenNotice = {
    kind: 'switching',
    stationName: connection.name,
  };
  setNotificationOpenNotice(switching);
  const failed = (): NotificationOpenOutcome => {
    setNotificationOpenNotice({
      kind: 'switch-failed',
      stationName: connection.name,
      retry,
    });
    return 'switch-failed';
  };
  switchesInFlight += 1;
  try {
    await deps.setActiveConnection(connection.id);
  } catch {
    return generation === openGeneration ? failed() : 'superseded';
  } finally {
    switchesInFlight -= 1;
  }
  if (generation !== openGeneration) return 'superseded';
  // Something else (the person, another tab) selected another Station
  // while this one was being prepared: never open this id over there.
  if (deps.committedActiveId() !== connection.id) return failed();
  open(resolution.kind === 'switch' ? connection.name : undefined);
  if (getNotificationOpenNotice() === switching)
    setNotificationOpenNotice(null);
  return resolution.kind === 'switch' ? 'switched' : 'opened';
}
