import type { AgentId } from './agent-identity.js';
import type { EnvironmentRef } from './execution-target.js';
import type { KnowledgeNamespaceConfig } from './knowledge.js';
import type {
  ProjectChatApprovalPosture,
  ProjectChatDefaultSelection,
} from './project-chat-defaults.js';
import type { ProjectLifecycle } from './project-lifecycle.js';
import type { ProjectMemberAction } from './project-membership.js';
import type { ProjectRoomCoordinatorSettings } from './project-room-coordinator.js';
import type { ProjectPullRequestWatchSettings } from './pull-request-watch.js';
import type { WorkspaceIsolationMode } from './workspace-isolation.js';

export interface ProjectToolDefaults {
  /** Existing configured MCP servers added to agents in this Project. */
  mcpServers?: string[];
  /** Omission enables Knowledge tools when a registered Project store exists. */
  knowledge?: boolean;
}

/** Initial user intent guides setup without granting execution or source access. */
export type ProjectStartIntent =
  | 'workspace'
  | 'knowledge'
  | 'connections'
  | 'blank';

export type RepositoryProvider = 'github' | 'gitlab';
export interface RepositoryProviderSelection {
  id: string;
  fullName: string;
  webUrl: string;
  httpsCloneUrl: string;
  sshCloneUrl: string;
  defaultBranch?: string;
  visibility: 'public' | 'private' | 'internal';
}
export interface RepositoryProviderPage {
  provider: RepositoryProvider;
  account: { id: string; login: string };
  repositories: RepositoryProviderSelection[];
  page: number;
  hasMore: boolean;
  observedAt: string;
}

/**
 * What Station runs to sign in to GitHub: GitHub's own tool, without a
 * terminal. `workflow` is what the tool adds by itself in a terminal when Git
 * may use the sign-in, so that pushing a workflow file works.
 */
export const GITHUB_SIGN_IN_COMMAND = [
  'gh',
  'auth',
  'login',
  '--hostname',
  'github.com',
  '--web',
  '--scopes',
  'workflow',
] as const;
/** Where GitHub asks for the code. Never read from the tool's output. */
export const GITHUB_SIGN_IN_URL = 'https://github.com/login/device';
export type GitHubSignInFailure =
  /** GitHub's tool isn't on this computer. */
  | 'tool-missing'
  /** Git isn't, and the tool needs it. */
  | 'git-missing'
  | 'not-started'
  /** The tool ended, or a minute passed, without a code. */
  | 'no-code'
  | 'expired'
  /** The tool ended, and GitHub doesn't confirm a sign-in. */
  | 'not-confirmed';
/** A sign-in to GitHub on the Station's computer, for its operator only. */
export interface GitHubSignIn {
  phase:
    | 'starting'
    | 'awaiting-approval'
    | 'checking'
    | 'completed'
    | 'failed'
    | 'cancelled';
  expiresAt: string;
  /** Only while it is to be entered at GitHub. */
  userCode?: string;
  /** Only with `failed`. */
  reason?: GitHubSignInFailure;
}
export interface GitHubSignInView {
  /** The running or the last one; `null` before the first. */
  signIn: GitHubSignIn | null;
  /**
   * Git's settings on the Station's computer name another sign-in for exactly
   * GitHub's address (a company's helper, say). Station leaves it alone, so
   * Git won't use this one. Absent when the settings can't be read.
   */
  gitKeepsOwnSignIn?: boolean;
  /**
   * The tool is Station's own copy: only Station uses the sign-in, and the
   * person's Git settings aren't touched.
   */
  onlyForStation?: true;
}

/** An immutable, explicitly shared read-only source registration. AWS credentials stay on the host. */
export interface ProjectS3Source {
  id: string;
  projectId: string;
  displayName: string;
  accountId: string;
  region: string;
  bucket: string;
  prefix: string;
  createdAt: string;
}

export interface ProjectS3ObjectReference {
  key: string;
  etag: string;
  bytes: number;
  modifiedAt?: string;
}

export interface ProjectS3ObjectPage {
  source: ProjectS3Source;
  objects: ProjectS3ObjectReference[];
  continuationToken?: string;
  observedAt: string;
  /** One bounded page, never a completeness or indexing claim. */
  truncated: boolean;
}

export interface ProjectS3ObjectRead {
  source: ProjectS3Source;
  object: ProjectS3ObjectReference & { versionId?: string; sha256: string };
  text: string;
  observedAt: string;
  citation: string;
}

/** Historical verified acquisition used when this Project was created. */
export interface ProjectRepositorySource {
  acquisitionId: string;
  attempt: number;
  sourceUrl: string;
  sourceRef?: string;
  canonicalRemote: string;
  resolvedCommit: string;
  acquiredAt: string;
  subdirectory?: string;
}

/**
 * A Project's effort setting (#5068). Every engine that takes an effort
 * accepts these three words.
 */
export const PROJECT_EFFORTS = ['low', 'medium', 'high'] as const;
export type ProjectEffort = (typeof PROJECT_EFFORTS)[number];
export function isProjectEffort(value: unknown): value is ProjectEffort {
  return value === 'low' || value === 'medium' || value === 'high';
}
/**
 * Engines whose effort setting takes every {@link ProjectEffort} word at
 * session start (`PROVIDER_MODEL_OPTION_SUPPORT`). An ACP engine applies
 * effort only when its session advertises a thought level, and refuses it
 * otherwise, so a Project default never reaches one.
 */
const PROJECT_EFFORT_ENGINES: ReadonlySet<string> = new Set([
  'claude',
  'codex',
  'muse',
]);
export function projectEffortApplies(provider: string): boolean {
  return PROJECT_EFFORT_ENGINES.has(provider);
}
/** A new Project's coordinator effort: modest, because it runs on every message. */
export const DEFAULT_PROJECT_COORDINATOR_EFFORT: ProjectEffort = 'medium';
/**
 * The brief and model fields `PUT /projects/:slug` accepts `null` (or, for
 * text, an empty string) on, to drop the stored value.
 */
export const PROJECT_BRIEF_RECORD_FIELDS = [
  'goal',
  'instructions',
  'coordinatorEffort',
  'taskModel',
  'taskProviderId',
  'taskEffort',
] as const;

export interface ProjectViewPreferences {
  order?: string[];
  hidden?: string[];
}

export interface ProjectConfig {
  /** Operator presentation preferences for Project tabs. */
  views?: ProjectViewPreferences;
  /** Project sharing status for a caller already authorized to read this Project. */
  sharingEnabled?: boolean;
  personalLayouts?: 'off' | 'project-panes' | 'allowed-plugins';
  personalLayoutAllowedPlugins?: string[];
  id: string;
  name: string;
  slug: string;
  icon?: string;
  /** Read-only, detected artwork; never a saved icon. */
  derivedIcon?: string;
  iconDisabled?: boolean;
  /** Full canonical remote of the manifest primary git resource. */
  repositoryDisplay?: string;
  description?: string;
  /**
   * The Project's goal, one line (#5062). Shown in the Project header and
   * Overview, and part of the brief every new Session starts from. Bounded by
   * `PROJECT_GOAL_MAX_CHARS` (`project-session-context.ts`).
   */
  goal?: string;
  /**
   * The Project brief's instructions (#5062): what every new Session in the
   * Project starts from, on every engine. Bounded by
   * `PROJECT_INSTRUCTIONS_MAX_CHARS`. Changes reach new Sessions only.
   */
  instructions?: string;
  /** Historical brief migration stamp. Some versions also stamped new Projects. */
  instructionsMigratedAt?: string;
  /** The operator’s saved choice for the legacy Rules namespace. */
  legacyRulesResolution?: 'copied' | 'dismissed';
  /**
   * Reasoning effort for the Project's own conversations (its coordinator,
   * #5068), applied to a new non-Task Session whose engine takes an effort
   * and whose start chose none.
   */
  coordinatorEffort?: ProjectEffort;
  /**
   * Model for a Task this Project dispatches (#5068), when the dispatch names
   * none and the Task's Agent runs on `taskProviderId`.
   */
  taskModel?: string;
  /** The engine `taskModel` belongs to. */
  taskProviderId?: string;
  /** Reasoning effort for a Task this Project dispatches. */
  taskEffort?: ProjectEffort;
  workingDirectory?: string;
  /**
   * Whether Station copies the chats you have in this Project's folder with
   * Claude Code, Codex and other tools into its own history. Only `false`
   * keeps them out; absent copies them. Chats already copied stay.
   */
  copyEngineChats?: boolean;
  repositorySource?: ProjectRepositorySource;
  /** Default workspace mode for newly started project threads. */
  defaultWorkspaceIsolation?: WorkspaceIsolationMode;
  /** Environment used when project execution does not select one explicitly. */
  defaultEnvironment?: EnvironmentRef;
  defaultProviderId?: string;
  defaultModel?: string;
  /**
   * How a new chat's model is preselected: the `defaultProviderId`/
   * `defaultModel` chain (`fixed`, the meaning of absent) or the model the
   * caller's last chat here started with (`last-used`). See
   * `project-chat-defaults.ts`.
   */
  defaultModelSelection?: ProjectChatDefaultSelection;
  /**
   * The approval mode a new chat here starts in, below the Agent's own
   * default and above `AppConfig.defaultApprovalMode`. Absent: the Project
   * does not decide.
   */
  defaultApprovalMode?: ProjectChatApprovalPosture;
  /** `fixed` (absent) applies `defaultApprovalMode`; `last-used` the caller's last start. */
  defaultApprovalModeSelection?: ProjectChatDefaultSelection;
  /** Agent used for new chats when this project has no remembered choice. */
  defaultAgent?: AgentId;
  defaultEmbeddingProviderId?: string;
  defaultEmbeddingModel?: string;
  similarityThreshold?: number;
  topK?: number;
  agents?: AgentId[];
  knowledgeNamespaces?: KnowledgeNamespaceConfig[];
  toolDefaults?: ProjectToolDefaults;
  /**
   * Days without activity before the Project Overview moves an Idle Task to
   * Resolved (#5064). `0` never does. Absent: the default,
   * `TASK_OVERVIEW_AUTO_RESOLVE_DEFAULT_DAYS` in `task-overview`.
   */
  overviewAutoResolveDays?: number;
  /**
   * #5066: whether this Project's Tasks watch the pull requests they keep
   * (CI and review), and how many fix attempts each gets. Absent: off. A
   * Task's own choice overrides it. Written only through
   * `PUT /api/projects/:slug/pull-request-watch`.
   */
  pullRequestWatch?: ProjectPullRequestWatchSettings;
  /**
   * #5063: the `#general` coordinator's limits, which Station enforces:
   * start without asking, Tasks working at once, and pull requests only
   * when asked. Absent: the defaults. Written only through
   * `PUT /api/projects/:slug/room-coordinator`.
   */
  roomCoordinator?: ProjectRoomCoordinatorSettings;
  /**
   * Server-owned explicit sidebar position (station#3315). Assigned by the
   * reorder operation; projects without one list after positioned ones, in
   * name order, so an unordered workspace stays deterministic.
   */
  position?: number;
  /**
   * #5069: paused or archived; absent is active. Written only by the
   * lifecycle route (`project-lifecycle.ts`).
   */
  lifecycle?: ProjectLifecycle;
  createdAt: string;
  updatedAt: string;
}

/** Observed result of one durable host-local Project creation intent. */
export interface ProjectCreationRequest {
  requestId: string;
  projectId: string;
  phase: 'created' | 'uncertain' | 'unavailable';
  project?: ProjectConfig;
  starter?: {
    catalogId: string;
    layoutId: string;
    phase: 'applied' | 'uncertain' | 'unavailable';
    layoutSlug?: string;
  };
}

export interface ProjectMetadata {
  views?: ProjectViewPreferences;
  /** Project sharing status for a caller already authorized to read this Project. */
  sharingEnabled?: boolean;
  /** Verified repository acquisition, when this Project has one. */
  repositorySource?: ProjectRepositorySource;
  id: string;
  slug: string;
  name: string;
  icon?: string;
  /** Read-only, detected artwork; never a saved icon. */
  derivedIcon?: string;
  iconDisabled?: boolean;
  /** Full canonical remote of the manifest primary git resource. */
  repositoryDisplay?: string;
  description?: string;
  hasWorkingDirectory: boolean;
  workingDirectory?: string;
  /** See {@link ProjectConfig.copyEngineChats}. */
  copyEngineChats?: boolean;
  layoutCount: number;
  /** A local document metadata file exists in the current or legacy layout. */
  hasKnowledge: boolean;
  /** Saved approval settings for new chats. The caller's resolved mode is read separately. */
  defaultApprovalMode?: ProjectChatApprovalPosture;
  defaultApprovalModeSelection?: ProjectChatDefaultSelection;
  defaultProviderId?: string;
  /**
   * The saved Agent new chats here start on ({@link ProjectConfig.defaultAgent}),
   * with the other new-chat defaults, so a list (an engine's **Default for**)
   * can name the Projects that start on an engine without reading each one.
   */
  defaultAgent?: AgentId;
  /** See {@link ProjectConfig.position}; the list route returns projects sorted by it. */
  position?: number;
  /** See {@link ProjectConfig.lifecycle}. */
  lifecycle?: ProjectLifecycle;
  /** Global agents available for selection. Absent allows all, empty allows none. */
  agents?: AgentId[];
}

/**
 * The directory a project resolves to on this Station, from the records the
 * session start reads (manifest, binding, working directory and the
 * manifest's `executionRoot`). The start's git identity check is NOT run, so
 * a path here is the directory the records name, not a verified checkout of
 * the project's repository: a start may still refuse it. It is also not
 * where every chat runs: a chat in a worktree-isolated project runs in its
 * own worktree, and a project with no directory leaves it to the agent.
 *
 * - `folder`: the project's own working directory, as stored.
 * - `execution-root`: a different directory the manifest selects, through a
 *   binding or its `executionRoot`; absolute.
 * - `none`: no directory; the agent decides (home, an ACP connection's
 *   folder, or a private Station-managed one).
 * - `unavailable`: a start would be refused (a missing folder or binding, an
 *   execution root outside its checkout…); `reason` says why.
 * - `unchecked`: Station did not find out this time, because the folder did
 *   not answer in time or other folders were still being checked. Not a
 *   refusal: the start resolves it for real. `reason` says which.
 */
export type ProjectRunsAt =
  | { kind: 'folder'; path: string }
  | { kind: 'execution-root'; path: string }
  | { kind: 'none' }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'unchecked'; reason: string };

/**
 * `GET /api/projects/run-locations` (#3391): each Project's {@link
 * ProjectRunsAt} by slug, for the operator only — a shared member gets an
 * empty map. Separate from the Project list so that list never waits on a
 * project folder.
 */
export type ProjectRunLocations = Record<string, ProjectRunsAt>;

export interface MemberProjectView {
  version: 'station.member-project/v1';
  kind: 'member-project';
  id: string;
  slug: string;
  name: string;
  icon?: string;
  description?: string;
  actions: readonly ProjectMemberAction[];
}

export interface ProjectIconCandidate {
  /** Path relative to the selected workspace; never exposes another directory. */
  relativePath: string;
  /** Same-origin, in-memory image payload. Station never uploads discovered artwork. */
  dataUrl: string;
  mediaType: string;
  source: 'manifest' | 'favicon' | 'app-icon' | 'logo';
}

/**
 * The one derivation of "that project name is already taken", shared by the
 * server (`POST /api/projects`'s 409) and by the New Project modal's pre-POST
 * check (4-HOME-007). Both sides answer the same sentence from the same
 * inputs, so the modal cannot promise something the route would contradict.
 *
 * It lives in contracts rather than in either half because both halves are
 * consumers: `src-server/routes/projects/projects.ts` computes it from the
 * project store, `src-ui`'s `useNewProjectSlugAvailability` from the already
 * cached `['projects']` list.
 */
export interface ProjectSlugConflict {
  /** The slug the request would have created, which is already in use. */
  takenSlug: string;
  /** The first free `<slug>-N`, computed from the SAME set of taken slugs. */
  suggestedSlug: string;
}

/**
 * First unused `<base>-2`, `<base>-3`, … for a base slug that is taken.
 * Mirrors `ProjectService.createProject`'s own suffix loop for a caller that
 * omits a slug, so a suggestion and an auto-derived slug never disagree.
 */
export function nextAvailableProjectSlug(
  baseSlug: string,
  takenSlugs: Iterable<string>,
): string {
  const taken = new Set(takenSlugs);
  if (!taken.has(baseSlug)) return baseSlug;
  let suffix = 2;
  while (taken.has(`${baseSlug}-${suffix}`)) suffix += 1;
  return `${baseSlug}-${suffix}`;
}

/**
 * Resolves a create request against the project slugs that exist, or
 * `undefined` when the slug is free. `undefined` means "nothing is taken",
 * never "unknown" — a caller that has not loaded the project list must not
 * call this at all rather than read a false clearance from it.
 */
export function findProjectSlugConflict(
  slug: string,
  takenSlugs: Iterable<string>,
): ProjectSlugConflict | undefined {
  const taken = new Set(takenSlugs);
  if (!taken.has(slug)) return undefined;
  return {
    takenSlug: slug,
    suggestedSlug: nextAvailableProjectSlug(slug, taken),
  };
}

/**
 * The sentence both halves render for {@link findProjectSlugConflict}: it names
 * the project, never its slug. The free slug rides in the conflict itself, for
 * a client that offers it as a name. The conflict stays a parameter so a caller
 * written against the earlier signature still compiles; the sentence no longer
 * reads it.
 */
export function describeProjectSlugConflict(
  name: string,
  _conflict?: ProjectSlugConflict,
): string {
  return `A project called '${name}' already exists.`;
}

/**
 * What a stored `ProjectConfig.icon` may be. ONE authority for a rule with
 * three callers on both sides of the wire: the create and update routes
 * refuse a value with a problem, the settings and New Project pickers refuse
 * it before the request, and `ProjectIcon` renders nothing it would refuse.
 *
 * Two shapes are icons, and nothing else is:
 *
 * - **A glyph**: an emoji or a short symbol, at most
 *   {@link PROJECT_ICON_MAX_GLYPH_LENGTH} UTF-16 code units, with no `/`,
 *   `\`, `:` or control character and no leading `~`. That alphabet is why
 *   no glyph can be a filesystem path, a URL or a `brand:` reference — the
 *   portable manifest copies `icon` verbatim and refuses an absolute or
 *   tilde path there (`validateProjectManifest`, §3.2), so a path stored here
 *   would make the project's manifest unreadable.
 *   It must also have a visible character, and contains no bidirectional
 *   control or lone surrogate (`glyph-characters`); a ZWJ joining emoji is
 *   fine.
 * - **An inline image**: a base64 `data:` URL of one of
 *   {@link PROJECT_ICON_IMAGE_MEDIA_TYPES}, whose decoded bytes start with
 *   that format's signature and number at most
 *   {@link PROJECT_ICON_MAX_IMAGE_BYTES}. This is the shape
 *   `project-icon-discovery.ts` produces and the bound it reads under, so
 *   every discovered candidate is storable and nothing larger is.
 *
 * Remote and same-origin URLs are refused rather than stored: the renderer
 * never hotlinks (`BrandIcon` loads no remote artwork), so a stored URL would
 * be an icon nothing could show; and a same-origin `/path` is an absolute
 * path to the manifest.
 */
export const PROJECT_ICON_MAX_GLYPH_LENGTH = 16;
/** Decoded image bytes; discovery reads candidates under the same bound. */
export const PROJECT_ICON_MAX_IMAGE_BYTES = 128 * 1024;
export const PROJECT_ICON_IMAGE_MEDIA_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/x-icon',
] as const;
export type ProjectIconImageMediaType =
  (typeof PROJECT_ICON_IMAGE_MEDIA_TYPES)[number];

export type ProjectIconProblem =
  | 'not-a-string'
  | 'empty'
  | 'glyph-too-long'
  | 'glyph-shape'
  | 'glyph-characters'
  | 'image-type'
  | 'image-encoding'
  | 'image-too-large'
  | 'image-signature';

/** The sentence each side shows for a {@link ProjectIconProblem}. */
export const PROJECT_ICON_PROBLEM_MESSAGES: Record<ProjectIconProblem, string> =
  {
    'not-a-string': 'A project icon must be text.',
    empty: 'A project icon cannot be blank.',
    'glyph-too-long': `Use an emoji or a symbol of at most ${PROJECT_ICON_MAX_GLYPH_LENGTH} characters.`,
    'glyph-shape':
      'Use an emoji or a short symbol. Links, file paths and text with /, \\ or : are not icons.',
    'glyph-characters':
      'Use an emoji or a symbol you can see. Hidden formatting characters are not icons.',
    'image-type': 'Use a PNG, JPEG, WebP or ICO image.',
    'image-encoding': 'That image could not be read.',
    'image-too-large': `Use an image of at most ${PROJECT_ICON_MAX_IMAGE_BYTES / 1024} KB.`,
    'image-signature': 'That file is not the image type it claims to be.',
  };

// The media type is captured loosely so that any type outside the allowed
// list, including a differently cased one, reports `image-type`.
const PROJECT_ICON_DATA_URL_PATTERN =
  /^data:([^;,]*);base64,([A-Za-z0-9+/]*={0,2})$/;
const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
// A control character, a separator a path or URL needs, or a leading tilde.
const GLYPH_FORBIDDEN_PATTERN = /[\p{Cc}/\\:]|^~/u;
// Bidirectional controls (they reorder the text drawn around the icon, which
// is how a name can be made to read as something else) and lone surrogates
// (half an emoji, which renders as a replacement box).
const GLYPH_HIDDEN_PATTERN =
  /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]|\p{Cs}/u;
// A character that draws something. Format characters (ZWJ, ZWSP, the word
// joiner), separators, combining marks and variation selectors only modify
// or space the characters around them, and the Hangul fillers draw blank.
// ZWJ inside an emoji sequence passes because the emoji beside it is visible.
const GLYPH_VISIBLE_PATTERN =
  /[^\p{Cf}\p{Z}\p{M}\p{Cc}\p{Cs}\u115F\u1160\u3164\uFFA0]/u;
const IMAGE_FILE_NAME_PATTERN = /\.(?:png|jpe?g|webp|ico|gif|svg)$/i;

/**
 * Whether `bytes` begin with the signature of `mediaType`. Shared with
 * workspace artwork discovery, which checks files before offering them.
 */
export function projectIconSignatureMatches(
  bytes: ArrayLike<number>,
  mediaType: string,
): boolean {
  const at = (index: number) => (index < bytes.length ? bytes[index] : -1);
  switch (mediaType) {
    case 'image/png':
      return [137, 80, 78, 71, 13, 10, 26, 10].every(
        (byte, index) => at(index) === byte,
      );
    case 'image/jpeg':
      return at(0) === 0xff && at(1) === 0xd8;
    case 'image/x-icon':
      return at(0) === 0 && at(1) === 0 && at(2) === 1 && at(3) === 0;
    case 'image/webp': {
      const ascii = (from: number, to: number) => {
        let text = '';
        for (let index = from; index < to; index += 1) {
          text += String.fromCharCode(at(index));
        }
        return text;
      };
      return ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP';
    }
    default:
      return false;
  }
}

/** Decodes only the first bytes of a base64 payload: enough for a signature. */
function decodeBase64Prefix(payload: string, byteCount: number): number[] {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of payload) {
    if (char === '=' || bytes.length >= byteCount) break;
    buffer = (buffer << 6) | BASE64_ALPHABET.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return bytes;
}

/**
 * Why `value` is not a storable project icon, or `undefined` when it is one.
 * An empty or absent icon is the CALLER's "no icon" (the routes read `''` and
 * `null` as a clear); it is never passed here as an icon to store.
 */
export function projectIconProblem(
  value: unknown,
): ProjectIconProblem | undefined {
  if (typeof value !== 'string') return 'not-a-string';
  if (value.trim().length === 0) return 'empty';
  if (value.startsWith('data:')) {
    const match = PROJECT_ICON_DATA_URL_PATTERN.exec(value);
    if (!match) return 'image-encoding';
    const [, mediaType, payload] = match;
    if (
      !(PROJECT_ICON_IMAGE_MEDIA_TYPES as readonly string[]).includes(mediaType)
    ) {
      return 'image-type';
    }
    if (payload.length === 0 || payload.length % 4 !== 0) {
      return 'image-encoding';
    }
    const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
    const byteLength = (payload.length / 4) * 3 - padding;
    if (byteLength > PROJECT_ICON_MAX_IMAGE_BYTES) return 'image-too-large';
    if (
      !projectIconSignatureMatches(decodeBase64Prefix(payload, 12), mediaType)
    )
      return 'image-signature';
    return undefined;
  }
  if (
    value !== value.trim() ||
    GLYPH_FORBIDDEN_PATTERN.test(value) ||
    IMAGE_FILE_NAME_PATTERN.test(value)
  ) {
    return 'glyph-shape';
  }
  if (GLYPH_HIDDEN_PATTERN.test(value) || !GLYPH_VISIBLE_PATTERN.test(value)) {
    return 'glyph-characters';
  }
  if (value.length > PROJECT_ICON_MAX_GLYPH_LENGTH) return 'glyph-too-long';
  return undefined;
}

/** Whether a stored icon is an inline image (vs a glyph). Assumes it is valid. */
export function isProjectIconImage(icon: string): boolean {
  return icon.startsWith('data:');
}

/** Host-local repository acquisition; this record is never portable identity. */
export interface RepositoryAcquisitionRequest {
  /** Caller retains this UUID across uncertain responses. */
  requestId: string;
  /** Explicit HTTPS, SSH or absolute local mirror source. Never inferred from identity. */
  sourceUrl: string;
  /** A branch or tag; omission uses the remote's default branch. */
  sourceRef?: string;
  /** Optional repository-relative working directory, using forward slashes. */
  subdirectory?: string;
  /** What the clone's folder is called after. Omitted: the repository's name. */
  projectName?: string;
  /** Where that folder is made. Omitted: the place chosen last. */
  parentDirectory?: string;
}

/** Where Station would make a new Project's folder. Paths under home start with `~`. */
export interface NewProjectFolder {
  parent: string;
  /** The first free one. Whoever creates decides again: it may be another. */
  folder: string;
  /** What has the name already, in `parent`; `folder` got a number then. */
  taken?: string;
  /** Station's own folder for Projects, when this place is another one. */
  usual?: string;
  /** No folder can be made there. */
  problem?: 'missing-parent' | 'not-writable' | 'inside-station';
}

export interface RepositoryAcquisition {
  schemaVersion: 1;
  request: RepositoryAcquisitionRequest;
  phase: 'acquiring' | 'ready' | 'failed' | 'cancelled';
  attempt: number;
  /** Owned directory. Failures retain it for diagnosis until explicitly cancelled. Cancellation and interruption request cleanup. */
  checkoutPath: string;
  /** Verified starting directory within the owned checkout. */
  workingDirectory?: string;
  resolvedCommit?: string;
  canonicalRemote?: string;
  /** Fixed UI-safe summary; subprocess output is never returned here. */
  error?: string;
  /**
   * Set when the address is not at fault: the Station computer has no git, or
   * its git has no sign-in at all for GitHub, which this repository needs.
   */
  cause?: 'git-missing' | 'github-sign-in';
  interrupted?: true;
  cleanup?: 'pending';
  updatedAt: string;
}

/** Local operator setup; this is not a portable preparation guarantee. */
export interface OperatorSetupReceipt {
  id: string;
  projectId: string;
  projectSlug: string;
  cwd: string;
  command: string;
  inputs: Array<{ path: string; sha256: string | null }>;
  sourceCommit: string;
  timeoutSeconds: number;
  inputDigest: string;
  phase:
    | 'previewed'
    | 'running'
    | 'uncertain'
    | 'succeeded'
    | 'failed'
    | 'stale';
  updatedAt: string;
  exitCode?: number;
  observedDigest?: string;
}

/** Whether the previous Rules source has been replaced or switched off. */
export function projectLegacyRulesResolved(
  project: Pick<
    ProjectConfig,
    | 'legacyRulesResolution'
    | 'instructionsMigratedAt'
    | 'createdAt'
    | 'instructions'
  >,
): boolean {
  if (project.legacyRulesResolution) return true;
  return Boolean(
    project.instructionsMigratedAt &&
      project.instructionsMigratedAt !== project.createdAt &&
      project.instructions?.trim(),
  );
}
