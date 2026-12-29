import { createHash } from 'node:crypto';
import { isAbsolute, join, relative, resolve } from 'node:path';
import type { NoProjectChatFolder } from '@kontourai/station-contracts/config';
import {
  canonicalPathThroughExistingAncestor,
  isCanonicalPathWithin,
} from '../../utils/path-containment.js';
import { resolveHomeDir } from '../../utils/paths.js';
import {
  isManagedEngineWorkspace,
  prepareStationChatWorkspaceRoot,
  prepareStationPrivateFolder,
  stationChatWorkspaceRoot,
} from '../infra/managed-engine-workspace.js';

/**
 * #4389: where a chat with no Project runs. A new no-project chat used to
 * start in the person's whole home folder; it now gets a private scratch
 * folder of its own. Windows keeps it outside private Station data so shells
 * can normalize cwd without gaining access to Station credentials.
 * `AppConfig.noProjectChatFolder: 'home'` is the explicit opt-out.
 *
 * Only a NEW conversation is placed here. A conversation that already ran
 * keeps the folder it recorded (`OrchestrationService`'s caller reads it
 * first), and recovery of a session with no recorded folder keeps the home
 * default, so no existing chat moves.
 *
 * This is the same kind of Station-made chat folder #4448 gives an unbound
 * confined Codex session (`managed-engine-workspace.ts`), at a location named
 * for the conversation. It is prepared by that module's
 * `prepareStationPrivateFolder`, and the Codex adapter keeps any folder
 * `isStationChatFolder` recognizes rather than preparing a second one, so a
 * no-project Codex chat has exactly one private folder. The `'home'` opt-out
 * leaves the chat unbound (`cwdDefaulted`), so a confined Codex session still
 * gets its #4448 workspace instead of a sandbox rooted at HOME; other engines,
 * and Codex on the host, run in the home folder.
 */
export const DEFAULT_NO_PROJECT_CHAT_FOLDER: NoProjectChatFolder = 'private';

/** A conversation id used as-is: no separators, no dot-only names. */
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/**
 * Recognizes scratch folders of `stationHome`. Its roots are the chat
 * workspace root, then the home itself (the same path off Windows). Each root
 * is canonicalized at most once, and only when a candidate is not already
 * inside an earlier root. As in a single check, a root that cannot be
 * canonicalized refuses every candidate not already inside an earlier root.
 */
function scratchMatcher(stationHome: string): (cwd: string) => boolean {
  const homes = [stationChatWorkspaceRoot(stationHome), resolve(stationHome)];
  const roots: Array<{ path: string } | { failed: true }> = [];
  const rootAt = (index: number) => {
    let root = roots[index];
    if (!root) {
      try {
        root = {
          path: join(
            canonicalPathThroughExistingAncestor(homes[index]!),
            'scratch',
          ),
        };
      } catch {
        root = { failed: true };
      }
      roots[index] = root;
    }
    return root;
  };
  return (cwd) => {
    if (!isAbsolute(cwd)) return false;
    let candidate: string;
    try {
      candidate = canonicalPathThroughExistingAncestor(cwd);
    } catch {
      return false;
    }
    for (let index = 0; index < homes.length; index += 1) {
      // Off Windows both roots are one path: its answer is already known.
      if (index > 0 && homes[index] === homes[index - 1]) continue;
      const root = rootAt(index);
      if ('failed' in root) return false;
      if (
        relative(root.path, candidate) !== '' &&
        isCanonicalPathWithin(root.path, candidate)
      )
        return true;
    }
    return false;
  };
}

/** Whether `cwd` is a scratch folder this Station home made for a chat. */
function isNoProjectChatScratch(
  cwd: string,
  stationHome: string = resolveHomeDir(),
): boolean {
  if (!isAbsolute(cwd)) return false;
  try {
    return scratchMatcher(stationHome)(cwd);
  } catch {
    return false;
  }
}

/**
 * Whether `cwd` is a folder Station made for one chat: a managed engine
 * workspace (#4448, archive#1403) or a no-project scratch folder (#4389).
 * The session summary marks such a folder (`cwdManagedWorkspace`), so that no
 * client shows its path as if somebody had chosen it, and the Codex adapter does not replace it.
 */
export function isStationChatFolder(
  cwd: string,
  stationHome: string = resolveHomeDir(),
): boolean {
  return (
    isManagedEngineWorkspace(cwd, stationHome) ||
    isNoProjectChatScratch(cwd, stationHome)
  );
}

/**
 * {@link isStationChatFolder} for one list build. Each scratch root is
 * canonicalized at most once, when first needed, and each distinct cwd once.
 * Answers reflect the filesystem as this build observed it, so a builder must
 * create a new classifier for every build and never keep one.
 */
export function stationChatFolderClassifier(
  stationHome: string = resolveHomeDir(),
): (cwd: string) => boolean {
  let scratch: ((cwd: string) => boolean) | undefined;
  const answers = new Map<string, boolean>();
  return (cwd) => {
    let answer = answers.get(cwd);
    if (answer === undefined) {
      if (isManagedEngineWorkspace(cwd, stationHome)) answer = true;
      else if (!isAbsolute(cwd)) answer = false;
      else {
        try {
          scratch ??= scratchMatcher(stationHome);
          answer = scratch(cwd);
        } catch {
          answer = false;
        }
      }
      answers.set(cwd, answer);
    }
    return answer;
  };
}

/** The folder name for a conversation: its id when plain, else a digest of it. */
function noProjectChatScratchName(conversationId: string): string {
  return PLAIN_ID.test(conversationId)
    ? conversationId
    : createHash('sha256').update(conversationId).digest('hex');
}

/**
 * Create (or reuse) the private scratch folder for `conversationId` and
 * return its real path, through the same safeguards as a managed engine
 * workspace (0700, no symbolic links, contained by its workspace root). Fails
 * closed: a caller never replaces a failure with the home folder.
 */
export async function prepareNoProjectChatScratch(
  conversationId: string,
  stationHome: string = resolveHomeDir(),
): Promise<string> {
  const home = await prepareStationChatWorkspaceRoot(stationHome);
  const root = join(home, 'scratch');
  return prepareStationPrivateFolder(home, [
    { directory: root, label: 'Station scratch root', restrict: true },
    {
      directory: join(root, noProjectChatScratchName(conversationId)),
      label: 'Chat scratch folder',
      restrict: true,
    },
  ]);
}
