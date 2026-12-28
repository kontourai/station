import { onlineManager } from '@tanstack/react-query';
import {
  getStreamConnectionState,
  subscribeStreamConnectionState,
} from '../../hooks/orchestration/streamConnectionState';

/**
 * What the app knows about the Station a write went to: when it is worth
 * looking again at once, and whether it was started again since.
 */

/** Set by the app shell for the Station on screen (`StationEvidenceSource`). */
export interface EvidenceSource {
  apiBase: string;
  /** The last read start ID and when it was read, if one was. */
  lastBoot: () => { id: string; at: number } | undefined;
  readBootId: () => Promise<string | undefined>;
}

let source: EvidenceSource | undefined;

export function setEvidenceSource(next: EvidenceSource | undefined): void {
  source = next;
}

/**
 * Call this when a write is sent. The answer says whether the Station has been
 * started again since, and only `true` is proof.
 *
 * The start ID counts as "at the time of sending" only when it was read while
 * the live stream was up and has stayed up until now: a stream cannot outlive
 * its Station. Otherwise the first ID seen afterwards is the one to compare
 * with. A Station that hands over to a new process while updating keeps its ID,
 * so an unchanged ID proves nothing.
 */
export function watchForRestart(): () => Promise<boolean> {
  const at = source;
  let first: string | undefined;
  if (at) {
    const stream = getStreamConnectionState(at.apiBase);
    const known = at.lastBoot();
    if (known && stream.phase === 'caught-up' && known.at >= stream.since)
      first = known.id;
  }
  return async () => {
    if (!at || at !== source) return false;
    const now = await at.readBootId();
    if (!now) return false;
    first ??= now;
    return now !== first;
  };
}

/** Settles when the Station on screen answers, and rejects when it doesn't. */
export async function stationAnswers(): Promise<void> {
  if (!(await source?.readBootId())) throw new Error('No answer.');
}

/** Calls `look` when the live stream of the Station on screen comes back. */
export function onStreamReturn(look: () => void): () => void {
  const apiBase = source?.apiBase;
  const live = () =>
    apiBase !== undefined &&
    getStreamConnectionState(apiBase).phase === 'caught-up';
  let wasLive = live();
  return subscribeStreamConnectionState(() => {
    const isLive = live();
    if (isLive && !wasLive) look();
    wasLive = isLive;
  });
}

/**
 * Calls `look` when the network, the page or the Station's own stream comes
 * back: the moments at which an answer that was out of reach is there again.
 */
export function onStationReturn(look: () => void): () => void {
  const stopStream = onStreamReturn(look);
  const stopOnline = onlineManager.subscribe((online) => {
    if (online) look();
  });
  const visible = () => {
    if (document.visibilityState === 'visible') look();
  };
  document.addEventListener('visibilitychange', visible);
  return () => {
    stopStream();
    stopOnline();
    document.removeEventListener('visibilitychange', visible);
  };
}
