import type { GitInstallPlan } from './acp.js';

/**
 * "Track changes" for a Project folder without a history: git's own first
 * commit of how the folder looks now, in one press.
 */

/** Why Station doesn't start a history in a folder. */
export type TrackChangesRefusal =
  /** The home folder, one above it, a disk, or one of the system's. */
  | 'not-a-project-folder'
  /** Station keeps its own data in it, or it is part of that data. */
  | 'station-folder'
  | 'too-many-files'
  | 'too-large'
  /** Jujutsu, Mercurial, Subversion and others already look after it. */
  | 'other-version-control'
  /** Repositories inside it: each has its own history. */
  | 'repositories-inside'
  /** Station can't open something in it. */
  | 'unreadable'
  /** `.gitattributes` asks for a tool such as Git LFS, or another encoding. */
  | 'needs-other-tools'
  /** So many files hold secrets that their names don't fit the rules. */
  | 'too-many-left-out';

/** Why the first snapshot wasn't saved. The same press tries again. */
export type TrackChangesFailure =
  | 'no-room'
  | 'read-only'
  | 'too-slow'
  /** Files came, went or became something else while it was saved. */
  | 'changed'
  /** This disk can't keep others from reading a history. */
  | 'not-private'
  /** The Project or the person's rights changed meanwhile. */
  | 'not-allowed'
  | 'failed';

export type TrackChangesOffer =
  /**
   * The folder has a history, or is gone: there is nothing to offer. `undo`
   * while Station's first snapshot is all there is, with what stayed out.
   */
  | {
      state: 'none';
      undo?: true;
      leavesOut?: string[];
      leavesOutMore?: number;
    }
  /** The first snapshot is being saved, whoever watches. */
  | { state: 'saving' }
  | {
      state: 'refused';
      reason: TrackChangesRefusal;
      /** What in the folder stands in the way, relative to it. */
      path?: string;
      /** How many files are here, and how many a first snapshot may hold. */
      found?: number;
      limit?: number;
    }
  | {
      state: 'offer';
      /** What came of the last press, when it wasn't saved. */
      failed?: TrackChangesFailure;
      /** Git is missing. Then nobody can say yet what goes in or stays out. */
      install?: GitInstallPlan;
      /** How many files a press saves. */
      files?: number;
      /** Names exactly these files and what stays out; a press sends it. */
      fingerprint?: string;
      /**
       * Files and folders that stay out, relative to the folder: what often
       * holds secrets, by its name or by how it begins, what a tool makes
       * again, very large files, and what the person's own ignore rules cover.
       */
      leavesOut: string[];
      /** How many more than `leavesOut` names. */
      leavesOutMore?: number;
    };

export type TrackChangesStart =
  /** Read the offer again to follow it. */
  | { state: 'saving' }
  /** An agent works in the folder. `unknown`: Station can't tell. */
  | { state: 'busy'; unknown?: true }
  /** Nothing was started: this is how the folder looks by now. */
  | { state: 'look-again'; offer: TrackChangesOffer };

export type TrackChangesUndo =
  /** The history was moved to this folder beside the files; none is deleted. */
  | { state: 'undone'; kept: string }
  | { state: 'busy'; unknown?: true }
  /** Something was saved since, or it isn't Station's: it stays. */
  | { state: 'not-possible' };

/** The first commit Station makes in a folder, and who it is from. */
export const TRACK_CHANGES_START = {
  message: 'Starting point',
  author: 'Station',
} as const;
