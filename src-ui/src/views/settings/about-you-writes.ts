import type {
  UserProfileComfort,
  UserProfileRole,
  UserProfileSettings,
} from '@kontourai/station-contracts/user-profile';

export type AboutYouProfile = {
  role?: UserProfileRole;
  comfort?: UserProfileComfort;
};

export type AboutYouWriter = (
  profile: AboutYouProfile | null,
) => Promise<unknown>;

export interface AboutYouSnapshot {
  /** What the choices show: the latest choice while it is outstanding. */
  shown: AboutYouProfile;
  /** What the Station holds, as far as this tab knows. */
  stored: AboutYouProfile;
  /** Whether the Station's stored answers have been read into this owner. */
  known: boolean;
  status: 'idle' | 'saving' | 'saved' | 'error';
  error: string | null;
}

export const profileOf = (
  stored: UserProfileSettings | undefined,
): AboutYouProfile => ({
  ...(stored?.role ? { role: stored.role } : {}),
  ...(stored?.comfort ? { comfort: stored.comfort } : {}),
});
export const isEmptyProfile = (profile: AboutYouProfile) =>
  !profile.role && !profile.comfort;

/**
 * The one writer of About you answers for a Station. It lives outside any
 * component so that leaving Settings and coming back cannot start a second
 * queue beside one with a write still in flight: a second queue is how an older
 * PUT finished last and put an earlier answer back on disk.
 *
 * Writes go one at a time, in the order chosen. A choice made while one is in
 * flight replaces the waiting one (each write carries the whole profile), so the
 * last choice is the one that stays on disk. `status` is `saved` only when no
 * write is outstanding and the latest choice was accepted. A failed last write
 * puts the choices back to what the Station holds.
 */
export class AboutYouWrites {
  private snapshot: AboutYouSnapshot = {
    shown: {},
    stored: {},
    known: false,
    status: 'idle',
    error: null,
  };
  private listeners = new Set<() => void>();
  private waiting: AboutYouProfile | null = null;
  private writing = false;
  private writer: AboutYouWriter | null = null;
  private lastWriteAt = 0;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  /** The writer to use; the most recently mounted screen's is kept. */
  setWriter(writer: AboutYouWriter) {
    this.writer = writer;
  }

  /** Whether a write is in flight or waiting. */
  get busy() {
    return this.writing || this.waiting !== null;
  }

  /**
   * Takes what the Station holds, from a settled config read. Ignored while a
   * write of ours is outstanding, or when the read is older than our last
   * accepted write (a refetch still on its way), so a read never undoes a choice.
   */
  adopt(profile: AboutYouProfile, fetchedAt: number) {
    if (this.busy || fetchedAt < this.lastWriteAt) return;
    const same =
      this.snapshot.known &&
      this.snapshot.shown.role === profile.role &&
      this.snapshot.shown.comfort === profile.comfort &&
      this.snapshot.stored.role === profile.role &&
      this.snapshot.stored.comfort === profile.comfort;
    if (same) return;
    this.set({ shown: profile, stored: profile, known: true });
  }

  choose(next: AboutYouProfile, describeFailure: (failure: unknown) => string) {
    this.waiting = next;
    this.set({ shown: next });
    void this.drain(describeFailure);
  }

  private set(patch: Partial<AboutYouSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  private async drain(describeFailure: (failure: unknown) => string) {
    if (this.writing) return;
    this.writing = true;
    this.set({ status: 'saving', error: null });
    try {
      while (this.waiting) {
        const next = this.waiting;
        this.waiting = null;
        try {
          if (!this.writer) throw new Error('No writer');
          // `null` is the config route's clear signal: it removes the field.
          await this.writer(isEmptyProfile(next) ? null : next);
          this.lastWriteAt = Date.now();
          this.set({ stored: next });
        } catch (failure) {
          if (this.waiting) continue; // the next write carries the whole profile
          this.set({
            shown: this.snapshot.stored,
            status: 'error',
            error: describeFailure(failure),
          });
          return;
        }
      }
      this.set({ status: 'saved' });
    } finally {
      this.writing = false;
    }
  }
}

const owners = new Map<string, AboutYouWrites>();

/** The About you writer for a Station, one per Station for the life of the tab. */
export function aboutYouWritesFor(stationKey: string): AboutYouWrites {
  let owner = owners.get(stationKey);
  if (!owner) {
    owner = new AboutYouWrites();
    owners.set(stationKey, owner);
  }
  return owner;
}

/** Tests only: forget every owner so one test's writes cannot reach the next. */
export function resetAboutYouWritesForTests() {
  owners.clear();
}
