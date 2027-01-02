/**
 * Every top-level entry of a Station home, classified by what an update
 * rollback does with it (#2675 slice D).
 *
 * A supervised update stops the running version, snapshots the home, and
 * starts the new version as a trial. When the trial fails, the home is put
 * back exactly as the old version left it, except for the entries the
 * installed service and the process registry own while no Station runs:
 *
 * - `state`: product data. Backed up before the trial; on rollback, removed
 *   and restored from the backup, so nothing the trial wrote survives.
 *   `.station-home-schema.json` is state on purpose: a trial that migrates
 *   the home bumps it, and an old version refuses a newer schema, so a
 *   rollback that kept the trial's marker would leave the old version unable
 *   to boot.
 * - `live`: owned by a service, process, or external engine lifecycle.
 *   Never backed up and never touched by a rollback: the service
 *   manifests and the liveness entry the update window re-points to the
 *   launcher (instances.json) must stay exactly as they are, and logs are the
 *   record of what the failed trial did.
 * - `external`: content kept in the home that an update does not snapshot
 *   or roll back: the default project directories under `workspaces/`
 *   (users' repositories, with their `node_modules` and its symbolic links),
 *   left in place exactly as the trial left it. Versioned media-tools installs
 *   are also external: downloads for a new pin leave the old version intact. Copying it made every update
 *   backup as large as the user's code (#2675 D review).
 *   Accepted gap, stated plainly: `workspaces/` is NOT free of
 *   Station-versioned data. Station writes `<project>/.station/` stores into
 *   each project (diff comments, trust bundles, review-evidence receipts,
 *   survey-review sessions, flow-review evidence), and a trial can change
 *   their format; a rollback does not restore them. Projects in directories
 *   the user chose outside the home were never rolled back either, so the
 *   default location is treated the same. Nested external paths
 *   (`STATION_HOME_EXTERNAL_PATHS`) extend this below a `state` root.
 *
 * An entry this registry does not name is treated as `state` (backed up and
 * restored), the data-safe default; the completeness test in
 * `__tests__/station-home-store-registry.test.ts` fails CI when Station's own
 * source names a home root that is missing here.
 *
 * Both backup kinds omit `live` roots and downloads in `media-tools`, `engines` and `tools`. Full
 * home backups still include other in-home external content; update snapshots
 * omit all external paths.
 */
export type StationHomeRootClass = 'state' | 'live' | 'external';

export const STATION_HOME_ROOTS: Readonly<
  Record<string, StationHomeRootClass>
> = Object.freeze({
  '.station-home-schema.json': 'state',
  // The installer's claim on this data root (install.sh writes it before
  // any Station runs). Restored byte for byte, like any state.
  '.station-portable-data-root': 'state',
  '.review-evidence-coordination': 'state',
  '.storage-transactions': 'state',
  'action-operations.json': 'state',
  'attention-counting.json': 'state',
  'attention-snoozes.json': 'state',
  'agent-plugin-data': 'state',
  agents: 'state',
  analytics: 'state',
  'app-homes': 'state',
  authentication: 'state',
  automation: 'state',
  browser: 'state',
  'checkpoint-restores.json': 'state',
  'checkpoint-retention.json': 'state',
  // Computer access (computer-access-service.ts): the operator's opt-in
  // and the per-runtime Cua Driver manifests, removed when a runtime exits.
  'computer-access': 'state',
  config: 'state',
  // #2494: Seatbelt-confined engine config homes and any credential enrolled
  // for confined use; like app-homes, product state.
  'confined-homes': 'state',
  // Copies Station can download again (the public agent registry index,
  // public-agent-registry.ts): small, so restored like any state.
  cache: 'state',
  'connection-smoke.json': 'state',
  'conversation-acknowledgements.json': 'state',
  'conversation-inbox-hidden.json': 'state',
  'conversation-intent-summaries': 'state',
  'conversation-pull-request-links.json': 'state',
  'conversation-work-state.json': 'state',
  coordination: 'state',
  data: 'state',
  'delegation-attempt-claims.json': 'state',
  'create-request-claims.json': 'state',
  devices: 'state',
  // Pinned, sha256-verified engine installs (managed-install.ts): read-only
  // and re-acquirable from the pin, like media-tools.
  engines: 'external',
  environments: 'state',
  feedback: 'state',
  // Finished alerts held, being written or recently released; a restart
  // replays them so none is lost or sent twice.
  'finished-alert-episodes.json': 'state',
  imports: 'state',
  integrations: 'state',
  kits: 'state',
  knowledge: 'state',
  // Import originals and per-document uncertain outcomes, not a derived index.
  'knowledge-document-imports': 'state',
  'knowledge-index': 'state',
  'knowledge-stores': 'state',
  layouts: 'state',
  'mcp-ui-render-grants.json': 'state',
  // Versioned, pinned downloads are re-acquirable; trials retain older pins.
  'media-tools': 'external',
  'notifications.json': 'state',
  // #5052: dedupe memory of notifications retention removed; it travels
  // with notifications.json so a pruned dismissal is not delivered again.
  'notification-tombstones.json': 'state',
  'principal-notifications.json': 'state',
  'open-factory': 'state',
  // Reviewed commands and started-effect receipts must survive maintenance.
  'operator-setup': 'state',
  'plugin-grants.json': 'state',
  'plugin-install-publication.mutation': 'state',
  // Install trust records; rolled back with the installation journal that
  // tracks their migration, so the two stay consistent.
  'plugin-trust.json': 'state',
  plugins: 'state',
  pricing: 'state',
  'project-creation-requests': 'state',
  'project-library': 'state',
  'project-resource-shadow.json': 'state',
  // Private source selections and AWS profile names; credentials stay with AWS.
  'project-s3-sources.json': 'state',
  'project-working-configuration': 'state',
  projects: 'state',
  prompts: 'state',
  'proposed-changes.json': 'state',
  // Pull request agent feedback: claims, observations and deliveries.
  'pull-request-feedback': 'state',
  'pull-request-guides': 'state',
  // Durable receipts are state; nested working copies are external below.
  // Remote task engine connections and the stored messages of their tasks
  // (docs/decisions/remote-task-engines.md); the vendor token is in
  // `security/`, not here.
  'remote-task-engines': 'state',
  'repository-acquisitions': 'state',
  runtime: 'state',
  'runtime-auth-health.json': 'state',
  scheduler: 'state',
  // POSIX and legacy Windows chat files remain part of home backups/rollback.
  scratch: 'state',
  security: 'state',
  'session-summaries': 'state',
  'setup-imports.json': 'state',
  skills: 'state',
  'station-home-recovery.json': 'state',
  'task-benchmark-runs.json': 'state',
  'task-captures': 'state',
  'task-recordings': 'state',
  // #4508: recorded GitHub follow-ups and their cursors, per Task.
  'task-follow-ups': 'state',
  'task-graph.json': 'state',
  'task-outputs': 'state',
  // Agent requests in Tasks: a file per Task, and guests' requests.
  'task-room-work': 'state',
  'task-room-work.json': 'state',
  // #4507: Task-owned worktree records, apart from the task store so an
  // older Station never reads them.
  'task-worktrees.json': 'state',
  'terminal-history': 'state',
  // Durable terminal session identities and their bounded output journals.
  'terminal-journals': 'state',
  'installation.json': 'state',
  'terminal-sessions.json': 'state',
  // Which histories Station made itself, so that only those can be undone.
  'track-changes': 'state',
  'turn-checkpoints': 'state',
  'turn-checkpoints-evicted': 'state',
  'turn-patch-comments': 'state',
  // #3483: durable untrusted-content marks per conversation. A protection,
  // so it is restored with the conversations it marks.
  'untrusted-conversation-marks.json': 'state',
  vectordb: 'state',
  'work-follow-up.json': 'state',
  'work-review-draft.json': 'state',
  workflows: 'state',
  'workspace-home-role.json': 'state',

  // Tools Station fetched for itself, re-acquirable per pin (github-tool.ts).
  tools: 'external',
  // Default project directories: users' repositories (project-service.ts).
  workspaces: 'external',

  // Provider-owned profiles can contain sign-in data and native transcripts.
  'engine-profiles': 'live',
  'instances.json': 'live',
  logs: 'live',
  monitoring: 'live',
  // station#3217: a store quarantined for corruption is kept for recovery,
  // not carried into every backup.
  quarantine: 'live',
  service: 'live',
  tmp: 'live',
  // What the look at the whole folder came to, for this very folder only
  // (station-home-folder.ts). A copy elsewhere has to be looked at anew.
  'data-folder-look.tmp': 'live',
  // #3851: the update restore marker (station-home-restore-marker.ts). Live,
  // so a backup leaves it out and the restore it triggers leaves it alone.
  'update-restore.json': 'live',
});

/**
 * A durable-JSON sidecar (`<file>.previous`, `<file>.mutation`) belongs with
 * the file it protects.
 */
const SIDECAR_SUFFIXES = ['.previous', '.mutation'] as const;

/** The class of a top-level home entry, or undefined when none is recorded. */
export function classifyStationHomeRoot(
  name: string,
): StationHomeRootClass | undefined {
  const direct = STATION_HOME_ROOTS[name];
  if (direct) return direct;
  for (const suffix of SIDECAR_SUFFIXES) {
    if (name.endsWith(suffix)) {
      const owner = STATION_HOME_ROOTS[name.slice(0, -suffix.length)];
      if (owner) return owner;
    }
  }
  return undefined;
}

/** Top-level entries a backup leaves out and a rollback leaves alone. */
export function isLiveStationHomeRoot(name: string): boolean {
  return classifyStationHomeRoot(name) === 'live';
}

/**
 * Every path, in segments, that an update neither snapshots nor rolls back
 * (the `external` class). Beyond the external top-level roots, parts of a
 * `state` root whose bytes belong to another program:
 *
 * - `browser/chromium`: the Chromium build Station downloads
 *   (chromium-acquisition.ts), a large cache any version can fetch again.
 * - `browser/profiles`: Chromium's own profile directories
 *   (browser-session-registry.ts), in Chromium's format, which hold its
 *   `Singleton*` symbolic links and can grow to gigabytes.
 *
 * Acquisition working copies under `repository-acquisitions/<uuid>/checkout-N`
 * follow the same policy dynamically, and so do their separate copies, which
 * lie beside them in `checkout-N-worktrees`; their receipts remain state. Only
 * real directories qualify at the walk, never a file or a symbolic link.
 *
 * The rest of `browser/` (sessions.json, local-targets.json,
 * project-settings.json) is Station's and stays `state`.
 */
export const STATION_HOME_EXTERNAL_PATHS: readonly (readonly string[])[] =
  Object.freeze([
    ...Object.entries(STATION_HOME_ROOTS)
      .filter(([, value]) => value === 'external')
      .map(([name]) => Object.freeze([name])),
    Object.freeze(['browser', 'chromium']),
    Object.freeze(['browser', 'profiles']),
  ]);

function startsWith(
  segments: readonly string[],
  prefix: readonly string[],
): boolean {
  return (
    prefix.length <= segments.length &&
    prefix.every((segment, index) => segments[index] === segment)
  );
}

// Matches RepositoryAcquisitionService's UUID request IDs and checkout-${attempt}
// layout, independently of receipts: missing receipts must not expose user work.
function acquisitionCheckoutParent(segments: readonly string[]): boolean {
  return (
    segments[0] === 'repository-acquisitions' &&
    (segments.length === 1 ||
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        segments[1],
      ))
  );
}

/**
 * Whether a validated home path is, or is inside, an `external` path.
 * Segments are raw names: the archive validates platform-specific safety.
 */
export function isExternalStationHomePath(
  segments: readonly string[],
  isDirectory = false,
): boolean {
  return (
    STATION_HOME_EXTERNAL_PATHS.some((external) =>
      startsWith(segments, external),
    ) ||
    (segments.length >= 3 &&
      acquisitionCheckoutParent(segments) &&
      /^checkout-[1-9][0-9]*(?:-worktrees)?$/.test(segments[2]) &&
      (segments.length > 3 || isDirectory))
  );
}

/** Whether a home directory holds an `external` path somewhere below it. */
export function containsExternalStationHomePath(
  segments: readonly string[],
): boolean {
  return (
    STATION_HOME_EXTERNAL_PATHS.some(
      (external) =>
        external.length > segments.length && startsWith(external, segments),
    ) ||
    (segments.length > 0 &&
      segments.length < 3 &&
      acquisitionCheckoutParent(segments))
  );
}

/**
 * The SQLite databases Station keeps under a home, in path segments. A
 * backup must checkpoint each before copying it, because a WAL-mode store's
 * newest commits live in its `-wal` sidecar, which the backup does not copy
 * (see `isSqliteStoreEntry` in station-home-archive.ts). Every one lives
 * under a `state` root (asserted by the registry test).
 */
export const STATION_HOME_SQLITE_STORES: readonly (readonly string[])[] =
  Object.freeze([
    // Includes chat-app links, bindings, kill switches and delivery receipts.
    ['data', 'orchestration.sqlite'],
    ['data', 'agent-runtime', 'steps.sqlite'],
    ['scheduler', 'scheduler.sqlite'],
    ['automation', 'automation.sqlite'],
    ['automation', 'reactive-watches.sqlite'],
    // #4508: Task tracker follow-ups. Created at the first poll with the
    // preview on.
    ['task-follow-ups', 'task-follow-ups.sqlite'],
    // Pull request agent feedback. Created at the first switch turned on.
    ['pull-request-feedback', 'pull-request-feedback.sqlite'],
    ['authentication', 'application-sessions.sqlite'],
    ['authentication', 'local-accounts.sqlite'],
    ['authentication', 'local-account-authority.sqlite'],
    ['authentication', 'relay-enrollment.sqlite'],
    ['authentication', 'native-relay-enrollment.sqlite'],
    // #3257: operator passkey public keys. Created at the first enrollment.
    ['authentication', 'operator-passkeys.sqlite'],
    ['authentication', 'outside-agent-oauth.sqlite'],
    ['security', 'project-membership.sqlite'],
    ['security', 'project-room-agent.sqlite'],
    ['security', 'project-room-coordinator.sqlite'],
    ['security', 'project-rooms.sqlite'],
    ['security', 'native-surfaces.sqlite'],
    ['security', 'native-device-proof-replay.sqlite'],
    // sqlite-vec knowledge index; a `.db`, not a `.sqlite`.
    ['knowledge-index', 'index.db'],
  ]);
