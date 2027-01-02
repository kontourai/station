/**
 * "Track changes" for a Project folder that has no history: git's own first
 * commit of how the folder looks now.
 *
 * Only where there is no `.git` at all; any other history is left alone. A
 * look says what would be saved and what stays out, with a number for exactly
 * that. A press sends the number back, and a folder that looks different by
 * then is shown again. The rest is `first-history.ts`.
 *
 * It goes on when nobody watches: `offer` says that it does, and how it ended.
 */
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GitInstallPlan } from '@kontourai/station-contracts/acp';
import type {
  TrackChangesFailure,
  TrackChangesOffer,
  TrackChangesStart,
  TrackChangesUndo,
} from '@kontourai/station-contracts/track-changes';
import {
  gitIsReady,
  planGitInstall,
  readGitInstallHost,
} from '../../setup/git-install.js';
import { findGitEntryOnPath } from '../checkout-remote-reader.js';
import { type PersonSettings, personSettings } from './clean-git.js';
import {
  AlreadyThere,
  Changed,
  finishPlacing,
  hasHistory,
  makeFirstHistory,
  NotPrivate,
  ownFirstHistory,
  setAside,
} from './first-history.js';
import { assertPlace, type Look, lookAt, Refused } from './look.js';

const MAX_FILES = 50_000;
/** Names in one answer; the rest is a number. */
const MAX_NAMES = 1_000;

export type WorkInFolder = 'nobody' | 'somebody' | 'unknown';
/** Whether this person still may, and the Project still is this folder. */
export type StillAllowed = (folder: string) => Promise<boolean>;

class NotAllowed extends Error {}

interface TrackChangesDeps {
  stationHome: string;
  /** Whether an agent works in the folder, inside it or around it. */
  workIn: (folder: string) => Promise<WorkInFolder>;
  host?: {
    gitIsReady: () => Promise<boolean>;
    installPlan: () => Promise<GitInstallPlan>;
  };
  /** Test seam: how many files a first snapshot may hold. */
  maxFiles?: number;
  /** Test seam: called before each step of a start. */
  onStep?: (step: string) => Promise<void> | void;
}

const named = (leavesOut: readonly string[]) => ({
  leavesOut: leavesOut.slice(0, MAX_NAMES),
  ...(leavesOut.length > MAX_NAMES
    ? { leavesOutMore: leavesOut.length - MAX_NAMES }
    : {}),
});

export class TrackChanges {
  /** What runs now, and how the last start in a folder failed. */
  private readonly starts = new Map<string, 'saving' | TrackChangesFailure>();
  private readonly host: NonNullable<TrackChangesDeps['host']>;

  constructor(private readonly deps: TrackChangesDeps) {
    this.host = deps.host ?? {
      gitIsReady,
      installPlan: () => planGitInstall(readGitInstallHost()),
    };
  }

  async offer(requested: string): Promise<TrackChangesOffer> {
    return (await this.look(requested)).offer;
  }

  private async look(requested: string): Promise<{
    offer: TrackChangesOffer;
    look?: Look;
    person?: PersonSettings;
  }> {
    const { stationHome } = this.deps;
    const folder = await realpath(requested).catch(() => undefined);
    if (!folder) return { offer: { state: 'none' } };
    const last = this.starts.get(folder);
    if (last === 'saving') return { offer: { state: 'saving' } };
    try {
      return await withScratch(async (scratch) => {
        if (await hasHistory(stationHome, folder)) {
          await finishPlacing(stationHome, folder);
          const own =
            (await this.host.gitIsReady()) &&
            (await ownFirstHistory(stationHome, folder, scratch));
          return {
            offer: own
              ? { state: 'none', undo: true, ...named(own.leavesOut) }
              : { state: 'none' },
          };
        }
        // Part of a repository further up: the view shows that one.
        if (findGitEntryOnPath(dirname(folder)))
          return { offer: { state: 'none' } };
        await assertPlace(folder, stationHome);
        const failed = last ? { failed: last } : {};
        if (!(await this.host.gitIsReady()))
          return {
            offer: {
              state: 'offer',
              ...failed,
              install: await this.host.installPlan(),
              leavesOut: [],
            },
          };
        const person = await personSettings(scratch);
        const look = await lookAt(
          folder,
          scratch,
          person,
          this.deps.maxFiles ?? MAX_FILES,
        );
        return {
          offer: {
            state: 'offer',
            ...failed,
            files: look.files.size,
            fingerprint: look.fingerprint,
            ...named(look.leavesOut),
          },
          look,
          person,
        };
      });
    } catch (error) {
      if (!(error instanceof Refused))
        return { offer: { state: 'refused', reason: 'unreadable' } };
      const { path, ...counted } = error.about;
      return {
        offer: {
          state: 'refused',
          reason: error.reason,
          ...(path ? { path } : {}),
          ...counted,
        },
      };
    }
  }

  /** `seen`: the number of what the person looked at. */
  async start(
    requested: string,
    seen: string | undefined,
    stillAllowed: StillAllowed,
  ): Promise<TrackChangesStart> {
    const { offer, look, person } = await this.look(requested);
    if (offer.state === 'saving') return offer;
    if (!look || !person || look.fingerprint !== seen)
      return { state: 'look-again', offer };
    const folder = await realpath(requested);
    const work = await this.deps.workIn(folder);
    if (work !== 'nobody')
      return {
        state: 'busy',
        ...(work === 'unknown' ? { unknown: true } : {}),
      };
    // Another press may have been quicker. From here on nothing is awaited.
    if (this.starts.get(folder) !== 'saving') {
      this.starts.set(folder, 'saving');
      void this.save(folder, look, person, stillAllowed).then(
        () => this.starts.delete(folder),
        (error) => {
          if (error instanceof AlreadyThere) this.starts.delete(folder);
          else this.starts.set(folder, failureOf(error));
        },
      );
    }
    return { state: 'saving' };
  }

  private async save(
    folder: string,
    look: Look,
    { branch }: PersonSettings,
    stillAllowed: StillAllowed,
  ): Promise<void> {
    const assertAllowed = async () => {
      if (!(await stillAllowed(folder))) throw new NotAllowed();
    };
    const { dev, ino } = await lstat(folder);
    await assertAllowed();
    await withScratch((scratch) =>
      makeFirstHistory({
        folder,
        stationHome: this.deps.stationHome,
        scratch,
        look,
        branch,
        assertAllowed: async () => {
          const now = await lstat(folder);
          if (now.dev !== dev || now.ino !== ino) throw new Changed(folder);
          await assertAllowed();
        },
        step: async (name) => this.deps.onStep?.(name),
      }),
    );
  }

  /** The way back, while Station's first snapshot is all there is. */
  async undo(
    requested: string,
    stillAllowed: StillAllowed,
  ): Promise<TrackChangesUndo> {
    const { stationHome } = this.deps;
    const folder = await realpath(requested).catch(() => undefined);
    if (!folder || this.starts.get(folder) === 'saving')
      return { state: 'not-possible' };
    const work = await this.deps.workIn(folder);
    if (work !== 'nobody')
      return {
        state: 'busy',
        ...(work === 'unknown' ? { unknown: true } : {}),
      };
    return withScratch(async (scratch) =>
      (await stillAllowed(folder)) &&
      (await ownFirstHistory(stationHome, folder, scratch))
        ? { state: 'undone', kept: await setAside(stationHome, folder) }
        : { state: 'not-possible' },
    );
  }
}

async function withScratch<T>(use: (scratch: string) => Promise<T>) {
  const scratch = await mkdtemp(join(tmpdir(), 'station-tracking-'));
  try {
    return await use(scratch);
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** What a person can do something about, from the system's or git's words. */
export function failureOf(error: unknown): TrackChangesFailure {
  if (error instanceof Changed) return 'changed';
  if (error instanceof NotPrivate) return 'not-private';
  if (error instanceof NotAllowed) return 'not-allowed';
  const { code, message, killed } = error as NodeJS.ErrnoException & {
    killed?: boolean;
  };
  if (
    ['ENOSPC', 'EDQUOT'].includes(code ?? '') ||
    /out of disk ?space|no space left|not enough space|disk (?:is )?full|quota exceeded/i.test(
      message,
    )
  )
    return 'no-room';
  if (
    ['EACCES', 'EPERM', 'EROFS'].includes(code ?? '') ||
    /permission denied|read-only file system|operation not permitted/i.test(
      message,
    )
  )
    return 'read-only';
  return killed ? 'too-slow' : 'failed';
}
