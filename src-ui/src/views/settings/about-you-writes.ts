import type {
  UserProfileComfort,
  UserProfileRole,
  UserProfileSettings,
} from '@kontourai/station-contracts/user-profile';
import { getJson, mutateJson } from '@kontourai/station-sdk';

export type AboutYouProfile = {
  role?: UserProfileRole;
  comfort?: UserProfileComfort;
};

/**
 * The Station and session a request is bound to: the public identity the SDK
 * checks before it dispatches and after it reads the response
 * (`useHostRequestAuthorityScope`). `isCurrent` turns false when the Station in
 * view is switched, the session signs out or its credential is replaced.
 */
export interface AboutYouAuthority {
  apiBase: string;
  authorityKey: string;
  isCurrent: () => boolean;
}

export interface AboutYouSnapshot {
  /** What the choices show: the latest choice while it is outstanding. */
  shown: AboutYouProfile;
  /** What the Station holds, as far as this tab knows. */
  stored: AboutYouProfile;
  /** Whether the Station's stored answers have been read. */
  known: boolean;
  status: 'idle' | 'saving' | 'saved' | 'error';
  error: string | null;
  /** The read of the stored answers failed. */
  loadError: string | null;
}

export const EMPTY_ABOUT_YOU_SNAPSHOT: AboutYouSnapshot = {
  shown: {},
  stored: {},
  known: false,
  status: 'idle',
  error: null,
  loadError: null,
};

export const profileOf = (
  stored: UserProfileSettings | undefined,
): AboutYouProfile => ({
  ...(stored?.role ? { role: stored.role } : {}),
  ...(stored?.comfort ? { comfort: stored.comfort } : {}),
});
export const isEmptyProfile = (profile: AboutYouProfile) =>
  !profile.role && !profile.comfort;
const sameProfile = (a: AboutYouProfile, b: AboutYouProfile) =>
  a.role === b.role && a.comfort === b.comfort;

/**
 * The one writer of About you answers for one Station and session. It lives
 * outside any component, so leaving Settings and coming back cannot start a
 * second queue beside a write still in flight, and it is keyed to the authority
 * it was made for, so one Station's or one session's answer is never sent to,
 * or shown for, another.
 *
 * - Every request carries the authority captured here (`requestScope`), so the
 *   SDK refuses to send it once that authority has retired, instead of
 *   resolving whichever Station is active at dispatch time.
 * - Writes go one at a time, in the order chosen. A choice made while one is in
 *   flight replaces the waiting one (each write carries the whole profile), so
 *   the last choice is the one that stays on disk. `saved` means no write is
 *   outstanding and the latest choice was accepted.
 * - A failed last write puts the choices back to what the Station holds.
 * - Reads are ordered by when they were issued, not when they arrived: a read
 *   issued before the last acknowledged write is discarded, whenever it lands,
 *   because it may describe the state before that write.
 */
export class AboutYouWrites {
  private snapshot: AboutYouSnapshot = EMPTY_ABOUT_YOU_SNAPSHOT;
  private listeners = new Set<() => void>();
  private waiting: AboutYouProfile | null = null;
  private writing = false;
  private retired = false;
  /** Issue order for reads and acknowledgements. */
  private counter = 0;
  private acknowledgedAt = 0;
  private onWritten: (() => void) | null = null;

  constructor(readonly authority: AboutYouAuthority) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  /** Called after a write is accepted (the screen refreshes shared caches). */
  setOnWritten(callback: () => void) {
    if (!this.retired) this.onWritten = callback;
  }

  get busy() {
    return this.writing || this.waiting !== null;
  }

  get isRetired() {
    return this.retired;
  }

  /**
   * The authority has gone: drop what was waiting (it is never sent anywhere
   * else), forget the answers and the callbacks, and stop telling anyone.
   */
  retire() {
    this.retired = true;
    this.waiting = null;
    this.onWritten = null;
    this.snapshot = EMPTY_ABOUT_YOU_SNAPSHOT;
    this.listeners.clear();
  }

  private url() {
    return `${this.authority.apiBase.replace(/\/$/, '')}/config/app`;
  }
  private scope() {
    return {
      apiBase: this.authority.apiBase,
      authorityKey: this.authority.authorityKey,
    };
  }

  /** Reads the stored answers, bound to this authority and ordered by issue. */
  async refresh() {
    if (this.retired) return;
    const issued = ++this.counter;
    try {
      const response = await getJson(this.url(), {
        requestScope: this.scope(),
      });
      const result = await response.json();
      if (!result.success) throw new Error(result.error);
      this.adopt(profileOf(result.data?.userProfile), issued);
    } catch (failure) {
      if (this.retired || issued < this.acknowledgedAt || this.busy) return;
      if (!this.snapshot.known)
        this.set({
          loadError: `Station could not read your answers: ${message(failure)}`,
        });
    }
  }

  /**
   * Takes the stored answers from a read issued at `issued`. Ignored while a
   * write of ours is outstanding, and when the read was issued before our last
   * acknowledged write (it may describe the state before it).
   */
  private adopt(profile: AboutYouProfile, issued: number) {
    if (this.retired || this.busy || issued < this.acknowledgedAt) return;
    const unchanged =
      this.snapshot.known &&
      sameProfile(this.snapshot.shown, profile) &&
      sameProfile(this.snapshot.stored, profile);
    if (unchanged) {
      if (this.snapshot.loadError) this.set({ loadError: null });
      return;
    }
    const changesWhatIsShown = !sameProfile(this.snapshot.shown, profile);
    this.set({
      shown: profile,
      stored: profile,
      known: true,
      loadError: null,
      // A "Saved" does not describe answers this read just changed.
      ...(changesWhatIsShown ? { status: 'idle', error: null } : {}),
    });
  }

  choose(next: AboutYouProfile, describeFailure: (failure: unknown) => string) {
    if (this.retired) return;
    this.waiting = next;
    this.set({ shown: next });
    void this.drain(describeFailure);
  }

  private set(patch: Partial<AboutYouSnapshot>) {
    if (this.retired) return;
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  private async drain(describeFailure: (failure: unknown) => string) {
    if (this.writing) return;
    this.writing = true;
    this.set({ status: 'saving', error: null });
    try {
      while (this.waiting && !this.retired) {
        const next = this.waiting;
        this.waiting = null;
        // A retired authority sends nothing, here or anywhere else.
        if (!this.authority.isCurrent()) {
          this.retire();
          return;
        }
        try {
          await this.send(isEmptyProfile(next) ? null : next);
          this.acknowledgedAt = ++this.counter;
          this.set({ stored: next });
          this.onWritten?.();
        } catch (failure) {
          if (this.retired) return;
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

  private async send(profile: AboutYouProfile | null) {
    // `null` is the config route's clear signal: it removes the field.
    const response = await mutateJson(
      this.url(),
      'PUT',
      { requestScope: this.scope() },
      { userProfile: profile },
    );
    const result = await response.json();
    if (!result.success)
      throw Object.assign(new Error(result.error), { code: result.code });
  }
}

function message(failure: unknown): string {
  return failure instanceof Error && failure.message
    ? failure.message
    : 'Try again in a moment.';
}

const owners = new Map<string, AboutYouWrites>();
const ownerKey = (authority: AboutYouAuthority) =>
  JSON.stringify([authority.apiBase, authority.authorityKey]);

/** Retires every owner whose authority is gone (switched, signed out, replaced). */
export function evictRetiredAboutYouWrites() {
  for (const [key, owner] of owners) {
    if (owner.isRetired || !owner.authority.isCurrent()) {
      owner.retire();
      owners.delete(key);
    }
  }
}

/**
 * The About you writer for a Station and session, one for the life of that
 * authority. Owners whose authority has retired are evicted first, so a new
 * session never inherits the previous one's answers or "Saved".
 */
export function aboutYouWritesFor(
  authority: AboutYouAuthority,
): AboutYouWrites {
  evictRetiredAboutYouWrites();
  const key = ownerKey(authority);
  let owner = owners.get(key);
  if (!owner) {
    owner = new AboutYouWrites(authority);
    owners.set(key, owner);
  }
  return owner;
}

/** Tests only: forget every owner so one test's writes cannot reach the next. */
export function resetAboutYouWritesForTests() {
  for (const owner of owners.values()) owner.retire();
  owners.clear();
}
