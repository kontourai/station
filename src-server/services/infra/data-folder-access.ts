/**
 * Whether other accounts on this computer get into Station's data folder. It
 * is closed before the server writes there (`closeStationHomeSync`), so there
 * is something to tell only when that failed. While Station runs it only looks:
 * an agent may be at work with a right that comes from the folder.
 */
import type { DataFolderDisclosure } from '@kontourai/station-contracts/system-status';
import {
  lookAtStationHomeSync,
  othersChangedSoFar,
  type StationHomeClosing,
} from '@kontourai/station-shared/station-home-folder';

/** The owner may have put it right, and need not start again to be told. */
const LOOK_AGAIN_MS = 60_000;

let atStart: StationHomeClosing = { state: 'unknown' };

/** What closing it came to, for the notice: a later look may see less. */
export function closedAtStart(closing: StationHomeClosing): void {
  atStart = closing;
}

/** Seen neither as private nor as open. */
const isNoAnswer = (closing: StationHomeClosing): boolean =>
  closing.state === 'unknown' ||
  (closing.state === 'open' && closing.reason === 'unsure');

export class DataFolderAccess {
  private last: StationHomeClosing;
  private lookedAt: number;
  private changes = othersChangedSoFar();
  private askAgainAt = 0;

  constructor(
    private readonly homeDir: string,
    private readonly look: (
      homeDir: string,
    ) => StationHomeClosing = lookAtStationHomeSync,
    private readonly now: () => number = Date.now,
  ) {
    this.last = look(homeDir);
    if (
      this.last.state === 'unknown' ||
      (this.last.state === 'open' &&
        this.last.reason === 'unsure' &&
        atStart.state === 'open')
    )
      this.last = atStart;
    this.lookedAt = now();
  }

  /**
   * Nothing while the folder was private at the start: another program that
   * opens it later is dealt with at the next one, without a word. Only what
   * Station itself changed of another account's since then is told at once.
   */
  disclosure(): DataFolderDisclosure | undefined {
    const changes = othersChangedSoFar();
    if (changes !== this.changes && this.now() >= this.askAgainAt) {
      const now = this.look(this.homeDir);
      if (now.state === 'open' && now.others?.changed) {
        this.last = now;
        this.lookedAt = this.now();
        this.changes = changes;
      } else if (isNoAnswer(now)) this.askAgainAt = this.now() + LOOK_AGAIN_MS;
      else this.changes = changes;
    }
    if (this.last.state !== 'open') return undefined;
    if (this.now() - this.lookedAt >= LOOK_AGAIN_MS) {
      const now = this.look(this.homeDir);
      // A look without an answer doesn't take back what was found.
      if (!isNoAnswer(now)) this.last = now;
      this.lookedAt = this.now();
    }
    if (this.last.state !== 'open') return undefined;
    const { state: _state, ...told } = this.last;
    return told;
  }
}
